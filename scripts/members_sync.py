#!/usr/bin/env python3
"""
Copy what the members portal published from Firestore into the repo: approved
member cards (`published`) become src/content/team/<slug>.md and
src/assets/team/<slug>.jpg; photos of the Gallery (`gallery_published`) become
src/content/gallery/ and src/assets/gallery/ (scripts/sync_gallery.py); the shared facts and the
page texts (`site/facts`, `site/texts`) become src/data/site/*.json
(scripts/sync_site.py); the answers about publications (`pub_decisions`)
become src/data/publications-decisions.json (scripts/sync_pubs.py).

Run by .github/workflows/members-sync.yml (every hour, and by hand). The site itself
never reads Firebase; this job is the only bridge, so git stays the published
truth. Python standard library only. See docs/members-sync.md.

Every collection is fetched and every kind is planned in memory before the
first write. Exit codes: 0 = done (or portal not configured), 1 = unreachable,
or a kind was refused by a guard (that kind writes nothing; the others proceed).
Documents that fail validation are skipped one by one (exit 0, `skipped=<n>`
written to $GITHUB_OUTPUT) so one bad document never blocks the others;
`refused=<n>` counts the kinds a guard refused.
"""

import argparse
import hashlib
import json
import re
import sys
from datetime import date
from pathlib import Path

# The parts of the job sit beside this file; a test loads it by its path.
sys.path.insert(0, str(Path(__file__).resolve().parent))

import sync_gallery  # noqa: E402
import sync_pubs  # noqa: E402
import sync_site  # noqa: E402
from portal_rest import (  # noqa: E402,F401  (re-exported: the tests and the docs name them here)
    DEFAULT_BASE_URL, HEX16_RE, MAX_PAGES, PAGE_SIZE, RETRY_DELAY, TIMEOUT, TRIES, USER_AGENT,
    FetchError, FixtureSource, HttpSource, Invalid, NotFound, Plan,
    _clean_text, annotate, decode_fields, decode_value, doc_id, frontmatter_value, js, set_output, strip_jpeg_metadata, tidy, write_atomic,
)

MAX_REMOVALS = 2  # more than this in one run needs --allow-shrink

SLUG_RE = re.compile(r"^[a-z0-9]+(-[a-z0-9]+)*$")
SLUG_MAX = 48
UID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
PROJECT_RE = re.compile(r"^[a-z][a-z0-9-]{3,62}$")

# The positions a card may hold. `alumni` is a position like the others.
GROUPS = ("pi", "postdoc", "phd", "msc", "undergrad", "staff", "visitor", "alumni")
# name -> (min, max) length; a missing optional string counts as ''. `role` is a
# job title of the person's own and is empty for most: the Team page then prints
# the name of the position.
STRING_LIMITS = {
    "name": (1, 80),
    "role": (0, 80),
    "bio": (0, 600),
    "interests": (0, 200),
    "email": (0, 120),
    "orcid": (0, 19),
    "scholar": (0, 20),
    "github": (0, 39),
}
# Fields a card held before it was trimmed (2026-12). A document written by the
# old form still carries them: they are not read, not checked and not written.
LEGACY_KEYS = ("alumni", "website", "linkedin", "yearLeft", "currentPosition")
YEAR_MIN = 1950

PHOTO_MAX_BYTES = 262144
PHOTO_FILE_MIN_BYTES = 2000  # as firebase/firestore.rules and tests/team/photos.test.mjs
PHOTO_MIN_SIDE = 256
PHOTO_MAX_SIDE = 1024

# Front-matter key order of a synced file (the contract's example).
KEY_ORDER = (
    "name", "role", "group", "bio", "interests", "email", "orcid", "scholar",
    "github", "yearJoined", "photo", "order", "uid", "rev",
)


def validate_card(uid, fields, max_year):
    """Re-check a decoded `published` document against the card contract.
    Returns the normalised card as a dict of repo values. The LEGACY_KEYS of a
    document in the old shape are left unread, whatever they hold."""
    if fields.get("v") != 1 or type(fields.get("v")) is not int:
        raise Invalid("unsupported schema version v")
    slug = fields.get("slug")
    if not isinstance(slug, str) or len(slug) > SLUG_MAX or not SLUG_RE.fullmatch(slug):
        raise Invalid("invalid slug")
    rev = fields.get("rev")
    if not isinstance(rev, str) or not HEX16_RE.fullmatch(rev):
        raise Invalid("invalid rev")

    card = {"slug": slug, "rev": rev, "uid": uid}
    for key, (lo, hi) in STRING_LIMITS.items():
        val = fields.get(key, "")
        if val is None:
            val = ""
        if not isinstance(val, str):
            raise Invalid(f"{key} is not a string")
        if not lo <= len(val) <= hi:
            raise Invalid(f"{key} length {len(val)} outside {lo}-{hi}")
        _clean_text(key, val)
        card[key] = val

    if fields.get("group") not in GROUPS:
        raise Invalid("invalid group")
    card["group"] = fields["group"]

    year = fields.get("yearJoined")
    if year is not None and (type(year) is not int or not YEAR_MIN <= year <= max_year):
        raise Invalid(f"yearJoined outside {YEAR_MIN}-{max_year}")
    card["yearJoined"] = year

    photo_rev = fields.get("photoRev", "")
    if photo_rev is None:
        photo_rev = ""
    if not isinstance(photo_rev, str) or (photo_rev and not HEX16_RE.fullmatch(photo_rev)):
        raise Invalid("invalid photoRev")
    card["photoRev"] = photo_rev

    order = fields.get("order")
    if order is not None and (type(order) is not int or abs(order) > 1_000_000):
        raise Invalid("invalid order")
    card["order"] = order
    return card


_SOF_MARKERS = {m for m in range(0xC0, 0xD0) if m not in (0xC4, 0xC8, 0xCC)}


def jpeg_size(data):
    """(width, height) from the first frame header of a JPEG."""
    if data[:3] != b"\xff\xd8\xff":
        raise Invalid("photo is not a JPEG")
    n, i = len(data), 2
    while i < n:
        if data[i] != 0xFF:
            raise Invalid("photo has a malformed JPEG segment")
        while i < n and data[i] == 0xFF:
            i += 1
        if i >= n:
            break
        marker = data[i]
        i += 1
        if marker == 0x01 or 0xD0 <= marker <= 0xD8:
            continue
        if marker in (0xD9, 0xDA):
            break
        if i + 2 > n:
            break
        length = int.from_bytes(data[i:i + 2], "big")
        if length < 2:
            raise Invalid("photo has a malformed JPEG segment")
        if marker in _SOF_MARKERS:
            if length < 8 or i + 7 > n:
                raise Invalid("photo has a malformed JPEG frame header")
            height = int.from_bytes(data[i + 3:i + 5], "big")
            width = int.from_bytes(data[i + 5:i + 7], "big")
            return width, height
        i += length
    raise Invalid("photo has no JPEG frame header")


def validate_photo(doc, photo_rev):
    """Bytes of a validated photo document as they go into the repo (without
    metadata), or Invalid."""
    fields = decode_fields(doc)
    data = fields.get("data")
    if not isinstance(data, bytes):
        raise Invalid("photo document has no data")
    if len(data) > PHOTO_MAX_BYTES:
        raise Invalid(f"photo is {len(data)} bytes, over {PHOTO_MAX_BYTES}")
    width, height = jpeg_size(data)
    if width != height or not PHOTO_MIN_SIDE <= width <= PHOTO_MAX_SIDE:
        raise Invalid(f"photo is {width}x{height}, need a square of {PHOTO_MIN_SIDE}-{PHOTO_MAX_SIDE} px")
    digest = hashlib.sha256(data).hexdigest()[:16]
    if digest != photo_rev or fields.get("rev") != photo_rev:
        raise Invalid("photo hash does not match its rev")
    # The hash names the stored bytes; the file is written without their metadata.
    data = strip_jpeg_metadata(data)
    if b"Exif\x00\x00" in data:
        raise Invalid("photo carries camera data (Exif) that cannot be removed")
    if len(data) < PHOTO_FILE_MIN_BYTES:
        raise Invalid(f"photo is {len(data)} bytes without its metadata, under {PHOTO_FILE_MIN_BYTES}")
    return data


# --------------------------------------------------------------------------
# Output files
# --------------------------------------------------------------------------


def render_card(card, has_photo):
    values = {
        "name": card["name"],
        "role": card["role"],
        "group": card["group"],
        "bio": card["bio"],
        "interests": [s.strip() for s in card["interests"].split(",") if s.strip()],
        "email": card["email"],
        "orcid": card["orcid"],
        "scholar": card["scholar"],
        "github": card["github"],
        "yearJoined": card["yearJoined"],
        "photo": f"../../assets/team/{card['slug']}.jpg" if has_photo else "",
        "order": card["order"],
        "uid": card["uid"],
        "rev": card["rev"],
    }
    lines = ["---"]
    for key in KEY_ORDER:
        val = values[key]
        if val is None or val == "" or val == []:
            continue
        lines.append(f"{key}: {js(val)}")
    lines.append("---")
    return "\n".join(lines) + "\n"


def frontmatter_uid(text):
    """The `uid` of a synced file, or None for a hand-written one."""
    return frontmatter_value(text, "uid")


class Tree:
    """The two target folders of a repo, with checked paths."""

    def __init__(self, repo):
        self.team = repo / "src" / "content" / "team"
        self.assets = repo / "src" / "assets" / "team"

    def md(self, slug):
        return self._path(self.team, slug, ".md")

    def jpg(self, slug):
        return self._path(self.assets, slug, ".jpg")

    @staticmethod
    def _path(folder, slug, ext):
        if not SLUG_RE.fullmatch(slug) or len(slug) > SLUG_MAX:
            raise ValueError(f"refusing unsafe slug {slug!r}")
        path = folder / f"{slug}{ext}"
        if path.parent != folder:
            raise ValueError(f"refusing path outside {folder}")
        return path

    def scan(self):
        """[(slug, uid or None)] for every .md file in the team folder."""
        out = []
        if self.team.is_dir():
            for path in sorted(self.team.glob("*.md")):
                if path.is_symlink() or not path.is_file() or not SLUG_RE.fullmatch(path.stem):
                    out.append((path.stem, None))  # never touched as a synced file
                    continue
                text = path.read_text(encoding="utf-8", errors="replace")
                out.append((path.stem, frontmatter_uid(text)))
        return out

    def photo_rev(self, slug):
        path = self.jpg(slug)
        if not path.is_file():
            return None
        return hashlib.sha256(path.read_bytes()).hexdigest()[:16]


# --------------------------------------------------------------------------
# The sync
# --------------------------------------------------------------------------


def plan_cards(docs, source, tree, allow_shrink, today_year):
    """The plan for the two team folders, from the listed `published` documents.
    Fetches the photos that differ from the repo; writes nothing."""
    plan = Plan("card")
    skipped = plan.skipped  # (uid, reason)

    # 1. Decode and validate every document in memory.
    published_ids = set()
    claims = {}  # slug -> [uid] over every document that names a well-formed slug
    cards = {}
    for doc in docs:
        try:
            uid = doc_id(doc)
        except Invalid as e:
            skipped.append(("?", str(e)))
            continue
        published_ids.add(uid)
        try:
            if not UID_RE.fullmatch(uid):
                raise Invalid("document id is not a valid uid")
            fields = decode_fields(doc)
            slug = fields.get("slug")
            if isinstance(slug, str) and len(slug) <= SLUG_MAX and SLUG_RE.fullmatch(slug):
                claims.setdefault(slug, []).append(uid)
            cards[uid] = validate_card(uid, fields, today_year)
        except Invalid as e:
            skipped.append((uid, str(e)))

    # 2. Two documents with one slug: neither is written.
    for slug, uids in claims.items():
        if len(uids) > 1:
            for uid in uids:
                if uid in cards:
                    del cards[uid]
                    skipped.append((uid, f"slug '{slug}' is used by {len(uids)} cards"))

    existing = tree.scan()  # [(slug, uid|None)]
    synced = [(slug, uid) for slug, uid in existing if uid]

    # 3. Guards, before anything is planned.
    # An empty collection is what a wrong project or an emptied database looks
    # like, so it never empties the roster by itself. It is also what the take
    # down of the last card looks like: only an explicit --allow-shrink accepts it.
    if not published_ids and synced and not allow_shrink:
        plan.refused = f"Firestore returned 0 published cards while {len(synced)} synced file(s) exist; refusing to delete them (rerun with --allow-shrink if the last card was taken down on purpose)"
        return plan
    removals = [(slug, uid) for slug, uid in synced if uid not in published_ids]
    if len(removals) > MAX_REMOVALS and not allow_shrink:
        plan.refused = f"{len(removals)} synced cards would be removed (limit {MAX_REMOVALS}); rerun with --allow-shrink if this is intended"
        return plan

    # 4. Photos: fetch only what differs from the file in the repo.
    photos = {}  # uid -> bytes
    for uid in list(cards):
        card = cards[uid]
        if not card["photoRev"] or tree.photo_rev(card["slug"]) == card["photoRev"]:
            continue
        try:
            data = validate_photo(source.get(f"published_photos/{uid}"), card["photoRev"])
            # A stored photo with metadata never hashes to the file without it:
            # it is read every run, and written only when the file differs.
            path = tree.jpg(card["slug"])
            if not path.is_file() or path.read_bytes() != data:
                photos[uid] = data
        except NotFound:
            del cards[uid]
            skipped.append((uid, "photoRev is set but the photo document does not exist"))
        except Invalid as e:
            del cards[uid]
            skipped.append((uid, str(e)))

    # 5. A card may not take a slug held by another card's file that stays.
    holder = {slug: uid for slug, uid in synced}
    while True:
        vacating = {slug for slug, uid in synced if uid not in published_ids or (uid in cards and cards[uid]["slug"] != slug)}
        blocked = [
            uid for uid, c in cards.items()
            if c["slug"] not in vacating and holder.get(c["slug"]) not in (None, uid)
        ]
        if not blocked:
            break
        for uid in blocked:
            skipped.append((uid, f"slug '{cards[uid]['slug']}' belongs to the file of another card"))
            del cards[uid]
            photos.pop(uid, None)

    # 6. Plan.
    targets = {c["slug"] for c in cards.values()}
    photo_targets = {c["slug"] for c in cards.values() if c["photoRev"]}
    own_slug = {uid: slug for slug, uid in synced}
    photo_ops, ops = [], []  # (kind, label, callable)
    added = updated = unchanged = 0
    for uid, card in sorted(cards.items(), key=lambda kv: kv[1]["slug"]):
        slug = card["slug"]
        md_path = tree.md(slug)
        text = render_card(card, bool(card["photoRev"])).encode("utf-8")
        old = md_path.read_bytes() if md_path.is_file() else None
        changed = False
        if old != text:
            changed = True
            ops.append(("write", f"src/content/team/{slug}.md", lambda p=md_path, t=text: write_atomic(p, t)))
        if uid in photos:
            changed = True
            photo_ops.append(("write", f"src/assets/team/{slug}.jpg", lambda p=tree.jpg(slug), t=photos[uid]: write_atomic(p, t)))
        elif not card["photoRev"] and own_slug.get(uid) == slug and tree.jpg(slug).is_file():
            changed = True
            ops.append(("delete", f"src/assets/team/{slug}.jpg", lambda p=tree.jpg(slug): p.unlink()))
        if not changed:
            unchanged += 1
        elif old is None:
            added += 1
        else:
            updated += 1

    deletes = []
    for slug, uid in synced:
        gone = uid not in published_ids
        moved = uid in cards and cards[uid]["slug"] != slug
        if not (gone or moved):
            continue
        if slug not in targets:
            deletes.append(("delete", f"src/content/team/{slug}.md", lambda p=tree.md(slug): p.unlink()))
        if slug not in photo_targets and tree.jpg(slug).is_file():
            deletes.append(("delete", f"src/assets/team/{slug}.jpg", lambda p=tree.jpg(slug): p.unlink()))
    plan.ops = deletes + photo_ops + ops

    if plan.ops:
        plan.notice = f"Fetched {len(docs)} published card(s): {added} added, {updated} updated, {len(removals)} removed, {unchanged} unchanged"
    else:
        plan.notice = f"Fetched {len(docs)} published card(s), no changes"
    return plan


def finish(plans, dry_run):
    """Report every plan and carry it out. A refused plan writes nothing and
    makes the run red; the others proceed."""
    verb = {"write": "would write" if dry_run else "wrote", "delete": "would delete" if dry_run else "deleted"}
    prefix = "Dry run — nothing written. " if dry_run else ""
    code = 0
    for plan in plans:
        for ident, reason in plan.skipped:
            annotate("warning", f"Skipped {plan.noun} {ident}: {reason}")
        if plan.refused:
            annotate("error", plan.refused)
            code = 1
            continue
        if not dry_run:
            for kind, label, fn in plan.ops:
                fn()
        for kind, label, fn in plan.ops:
            print(f"{verb[kind]} {label}")
        if plan.notice:
            annotate("notice", prefix + plan.notice)
    set_output("skipped", sum(len(plan.skipped) for plan in plans))
    # Written last: with this line in the outputs the workflow knows that every
    # plan that was not refused has been carried out in full.
    set_output("refused", sum(1 for plan in plans if plan.refused))
    return code


def load_project_id(config):
    try:
        data = json.loads(config.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise FetchError(f"cannot read {config.name}: {e}") from e
    pid = data.get("projectId") if isinstance(data, dict) else None
    if not isinstance(pid, str) or not PROJECT_RE.fullmatch(pid):
        raise FetchError(f"{config.name} has no valid projectId")
    return pid


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--dry-run", action="store_true", help="report what would change, write nothing")
    ap.add_argument("--fixture", metavar="DIR", help="read saved REST responses from DIR instead of the network")
    ap.add_argument("--base-url", default=DEFAULT_BASE_URL, help="replace the Firestore host (e.g. the emulator)")
    ap.add_argument("--allow-shrink", action="store_true", help=f"accept the removal of more than {MAX_REMOVALS} cards, gallery photos or answers about publications, or of the last card")
    ap.add_argument("--repo", default=str(Path(__file__).resolve().parent.parent), help="repo root (default: the repo this script sits in)")
    args = ap.parse_args(argv)

    repo = Path(args.repo).resolve()
    config = repo / "src" / "data" / "firebase-config.json"
    if not config.is_file():
        annotate("notice", "members portal not configured (no src/data/firebase-config.json); nothing to sync")
        set_output("skipped", 0)
        return 0
    try:
        project_id = load_project_id(config)
        if args.fixture:
            source = FixtureSource(args.fixture)
        else:
            if not re.match(r"^https?://", args.base_url):
                raise FetchError("--base-url must start with http:// or https://")
            source = HttpSource(args.base_url, project_id, retry_delay=RETRY_DELAY)
        # Fetch every collection, then plan every kind, all before the first write:
        # a failed request ends the run with nothing changed.
        card_docs = source.list("published")
        # A set of saved responses covers the kinds it holds; the network has them all.
        gallery_docs = source.list("gallery_published") if source.has("gallery_published") else None
        decision_docs = source.list("pub_decisions") if source.has("pub_decisions") else None
        # A site document that was never saved does not exist: that is no failure.
        site_docs = {}
        for name in sync_site.KINDS:
            try:
                site_docs[name] = source.get(f"site/{name}")
            except NotFound:
                site_docs[name] = None
        plans = [plan_cards(card_docs, source, Tree(repo), args.allow_shrink, date.today().year + 1)]
        if gallery_docs is not None:
            plans.append(sync_gallery.plan(gallery_docs, source, sync_gallery.GalleryTree(repo), args.allow_shrink, jpeg_size))
        plans.append(sync_site.plan(site_docs, repo))
        if decision_docs is not None:
            plans.append(sync_pubs.plan(decision_docs, repo, args.allow_shrink))
    except FetchError as e:
        annotate("error", f"Members sync failed: {e}")
        return 1
    return finish(plans, args.dry_run)


if __name__ == "__main__":
    sys.exit(main())
