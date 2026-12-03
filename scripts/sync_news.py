"""
News posts of the members sync: the public `news_published` documents become
src/content/news/<slug>.md. Pure: it validates, renders and plans; the caller
(members_sync.py) fetches the documents and carries the plan out.

A synced file is front matter only. The text of the post is the string `text`,
which the site sets with its own small parser (src/lib/richtext.ts), never as
Markdown: nothing an admin types can put markup into a page or stop the build.
See docs/members-sync.md.
"""

import re
import unicodedata
from datetime import date

from portal_rest import HEX16_RE, Invalid, Plan, _clean_text, decode_fields, doc_id, frontmatter_value, js, tidy, write_atomic

MAX_REMOVALS = 2  # more than this in one run needs --allow-shrink

# `<day>-<title as slug>`, as isNewsSlug of firebase/firestore.rules.
NEWS_SLUG_RE = re.compile(r"^[0-9]{4}-[0-9]{2}-[0-9]{2}-[a-z0-9]+(-[a-z0-9]+)*$")
NEWS_SLUG_MAX = 80
POST_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
DAY_RE = re.compile(r"^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$")
YEAR_MIN, YEAR_MAX = 2000, 2099

# name -> (min, max) length, as validNews of the rules. The first three are one line each.
LINE_LIMITS = {"title": (1, 120), "summary": (0, 300), "tags": (0, 160)}
BODY_LIMITS = (1, 20000)

# Front-matter key order of a synced post. Never a `slug` key: Astro would take
# it as the id of the entry, and the address of a post is the name of its file.
KEY_ORDER = ("title", "date", "tags", "summary", "text", "post", "rev")


def _string(fields, key, lo, hi):
    val = fields.get(key)
    if not isinstance(val, str):
        raise Invalid(f"{key} is not a string")
    if not lo <= len(val) <= hi:
        raise Invalid(f"{key} length {len(val)} outside {lo}-{hi}")
    return val


def validate_post(post_id, fields):
    """Re-check a decoded `news_published` document. Returns the post as a dict
    of repo values. Keys the contract does not name are not read."""
    if fields.get("v") != 1 or type(fields.get("v")) is not int:
        raise Invalid("unsupported schema version v")
    slug = fields.get("slug")
    if not isinstance(slug, str) or len(slug) > NEWS_SLUG_MAX or not NEWS_SLUG_RE.fullmatch(slug):
        raise Invalid("invalid slug")
    rev = fields.get("rev")
    if not isinstance(rev, str) or not HEX16_RE.fullmatch(rev):
        raise Invalid("invalid rev")

    post = {"slug": slug, "rev": rev, "post": post_id}
    for key, (lo, hi) in LINE_LIMITS.items():
        val = _string(fields, key, lo, hi)
        if re.search(r"[\n\r\t]", val):
            raise Invalid(f"{key} is more than one line")
        _clean_text(key, val)
        post[key] = tidy(val)
    if not post["title"]:
        raise Invalid("title is empty")
    post["tags"] = list(dict.fromkeys(t for t in (tidy(part) for part in post["tags"].split(",")) if t))

    day = fields.get("date")
    if not isinstance(day, str) or not DAY_RE.fullmatch(day):
        raise Invalid("date is not a day (YYYY-MM-DD)")
    try:
        year = date.fromisoformat(day).year
    except ValueError as e:
        raise Invalid(f"date {day} is not a day of the calendar") from e
    if not YEAR_MIN <= year <= YEAR_MAX:
        raise Invalid(f"date outside {YEAR_MIN}-{YEAR_MAX}")
    post["date"] = day

    body = _string(fields, "body", *BODY_LIMITS)
    # Line ends as one kind, lines without trailing blanks, no empty lines around the text.
    body = unicodedata.normalize("NFC", body.replace("\r\n", "\n").replace("\r", "\n"))
    _clean_text("body", body)
    body = "\n".join(line.rstrip() for line in body.split("\n")).strip("\n")
    if not body.strip():
        raise Invalid("body is empty")
    post["text"] = body
    return post


def render_post(post):
    lines = ["---"]
    for key in KEY_ORDER:
        val = post[key]
        if val == "" or val == []:
            continue
        lines.append(f"{key}: {js(val)}")
    lines.append("---")
    return "\n".join(lines) + "\n"


class NewsTree:
    """The news folder of a repo, with checked paths."""

    def __init__(self, repo):
        self.news = repo / "src" / "content" / "news"

    def md(self, slug):
        if not NEWS_SLUG_RE.fullmatch(slug) or len(slug) > NEWS_SLUG_MAX:
            raise ValueError(f"refusing unsafe slug {slug!r}")
        path = self.news / f"{slug}.md"
        if path.parent != self.news:
            raise ValueError(f"refusing path outside {self.news}")
        return path

    def scan(self):
        """[(slug, post id or None)] for every .md file in the news folder. A file
        in a folder below it is hand-written by definition and is never listed."""
        out = []
        if self.news.is_dir():
            for path in sorted(self.news.glob("*.md")):
                if path.is_symlink() or not path.is_file() or not NEWS_SLUG_RE.fullmatch(path.stem):
                    out.append((path.stem, None))  # never touched as a synced file
                    continue
                text = path.read_text(encoding="utf-8", errors="replace")
                out.append((path.stem, frontmatter_value(text, "post")))
        return out


def plan(docs, tree, allow_shrink):
    """The plan for the news folder, from the listed `news_published` documents."""
    p = Plan("news post")

    # 1. Decode and validate every document in memory.
    published_ids = set()
    claims = {}  # slug -> [post id] over every document that names a well-formed slug
    posts = {}
    for doc in docs:
        try:
            pid = doc_id(doc)
        except Invalid as e:
            p.skipped.append(("?", str(e)))
            continue
        published_ids.add(pid)
        try:
            if not POST_ID_RE.fullmatch(pid):
                raise Invalid("document id is not a valid post id")
            fields = decode_fields(doc)
            slug = fields.get("slug")
            if isinstance(slug, str) and len(slug) <= NEWS_SLUG_MAX and NEWS_SLUG_RE.fullmatch(slug):
                claims.setdefault(slug, []).append(pid)
            posts[pid] = validate_post(pid, fields)
        except Invalid as e:
            p.skipped.append((pid, str(e)))

    # 2. Two documents with one slug: neither is written.
    for slug, pids in claims.items():
        if len(pids) > 1:
            for pid in pids:
                if pid in posts:
                    del posts[pid]
                    p.skipped.append((pid, f"slug '{slug}' is used by {len(pids)} posts"))

    existing = tree.scan()  # [(slug, post id | None)]
    synced = [(slug, pid) for slug, pid in existing if pid]

    # 3. Guards, before anything is planned. An empty collection is what a wrong
    # project or an emptied database looks like, and also what unpublishing the
    # last post looks like. Up to MAX_REMOVALS posts go without a question, an
    # empty read included: an admin must be able to take the last post down
    # from the portal alone, and what a wrong project could remove this way is
    # two files that the next good run writes back. More than that needs an
    # explicit --allow-shrink.
    if not published_ids and len(synced) > MAX_REMOVALS and not allow_shrink:
        p.refused = (f"Firestore returned 0 published news posts while {len(synced)} synced file(s) exist; refusing to "
                     "delete them (rerun with --allow-shrink if they were all unpublished on purpose)")
        return p
    removals = [(slug, pid) for slug, pid in synced if pid not in published_ids]
    if len(removals) > MAX_REMOVALS and not allow_shrink:
        p.refused = f"{len(removals)} synced news posts would be removed (limit {MAX_REMOVALS}); rerun with --allow-shrink if this is intended"
        return p

    # 4. A post may not take a slug held by another post's file that stays.
    holder = {slug: pid for slug, pid in synced}
    while True:
        vacating = {slug for slug, pid in synced if pid not in published_ids or (pid in posts and posts[pid]["slug"] != slug)}
        blocked = [pid for pid, post in posts.items() if post["slug"] not in vacating and holder.get(post["slug"]) not in (None, pid)]
        if not blocked:
            break
        for pid in blocked:
            p.skipped.append((pid, f"slug '{posts[pid]['slug']}' belongs to the file of another post"))
            del posts[pid]

    # 5. Plan: deletes first, then writes.
    targets = {post["slug"] for post in posts.values()}
    writes = []
    added = updated = unchanged = 0
    for pid, post in sorted(posts.items(), key=lambda kv: kv[1]["slug"]):
        path = tree.md(post["slug"])
        text = render_post(post).encode("utf-8")
        old = path.read_bytes() if path.is_file() else None
        if old == text:
            unchanged += 1
            continue
        writes.append(("write", f"src/content/news/{post['slug']}.md", lambda p_=path, t=text: write_atomic(p_, t)))
        if old is None:
            added += 1
        else:
            updated += 1
    deletes = []
    for slug, pid in synced:
        gone = pid not in published_ids
        moved = pid in posts and posts[pid]["slug"] != slug
        if (gone or moved) and slug not in targets:
            deletes.append(("delete", f"src/content/news/{slug}.md", lambda p_=tree.md(slug): p_.unlink()))
    p.ops = deletes + writes

    if p.ops:
        p.notice = f"Fetched {len(docs)} published news post(s): {added} added, {updated} updated, {len(removals)} removed, {unchanged} unchanged"
    else:
        p.notice = f"Fetched {len(docs)} published news post(s), no changes"
    return p
