"""
Photos of the members sync: each public `gallery_published` document becomes
src/content/gallery/<id>.md and src/assets/gallery/<id>.jpg. The picture is a
document of its own, `gallery_images/<id>`, fetched only when the file in the
repo is not the one the copy names. members_sync.py fetches the list and carries
the plan out. See docs/members-sync.md.
"""

import hashlib
import re
from datetime import date

from portal_rest import HEX16_RE, Invalid, NotFound, Plan, _clean_text, decode_fields, doc_id, frontmatter_value, js, strip_jpeg_metadata, tidy, write_atomic

MAX_REMOVALS = 2  # more than this in one run needs --allow-shrink

ITEM_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
DAY_RE = re.compile(r"^[0-9]{4}-(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])$")

# name -> (min, max) length, one line each, as validGallery of the rules.
LINE_LIMITS = {"caption": (0, 140), "alt": (1, 200)}

# The picture, as validGalleryImage of the rules.
IMAGE_MIN_BYTES = 2000
IMAGE_MAX_BYTES = 307200
IMAGE_MAX_SIDE = 1600
IMAGE_MIN_LONG_SIDE = 400
IMAGE_MAX_RATIO = 2

# Front-matter key order of a synced photo.
KEY_ORDER = ("date", "caption", "alt", "photo", "item", "rev")


def validate_item(item_id, fields):
    """Re-check a decoded `gallery_published` document. Returns the photo as a
    dict of repo values. Keys the contract does not name are not read."""
    if fields.get("v") != 1 or type(fields.get("v")) is not int:
        raise Invalid("unsupported schema version v")
    for key in ("rev", "photoRev"):
        val = fields.get(key)
        if not isinstance(val, str) or not HEX16_RE.fullmatch(val):
            raise Invalid(f"invalid {key}")
    item = {"item": item_id, "rev": fields["rev"], "photoRev": fields["photoRev"], "photo": f"../../assets/gallery/{item_id}.jpg"}
    for key, (lo, hi) in LINE_LIMITS.items():
        val = fields.get(key)
        if not isinstance(val, str):
            raise Invalid(f"{key} is not a string")
        if not lo <= len(val) <= hi:
            raise Invalid(f"{key} length {len(val)} outside {lo}-{hi}")
        if re.search(r"[\n\r\t]", val):
            raise Invalid(f"{key} is more than one line")
        _clean_text(key, val)
        item[key] = tidy(val)
    if not item["alt"]:
        raise Invalid("alt is empty")
    day = fields.get("date")
    if not isinstance(day, str) or not DAY_RE.fullmatch(day):
        raise Invalid("date is not a day (YYYY-MM-DD)")
    try:
        date.fromisoformat(day)
    except ValueError as e:
        raise Invalid(f"date {day} is not a day of the calendar") from e
    item["date"] = day
    return item


def validate_image(doc, photo_rev, jpeg_size):
    """Bytes of a validated picture document as they go into the repo (without
    metadata), or Invalid."""
    fields = decode_fields(doc)
    data = fields.get("data")
    if not isinstance(data, bytes):
        raise Invalid("picture document has no data")
    if not IMAGE_MIN_BYTES <= len(data) <= IMAGE_MAX_BYTES:
        raise Invalid(f"picture is {len(data)} bytes, outside {IMAGE_MIN_BYTES}-{IMAGE_MAX_BYTES}")
    width, height = jpeg_size(data)
    long, short = max(width, height), min(width, height)
    if not IMAGE_MIN_LONG_SIDE <= long <= IMAGE_MAX_SIDE or long > IMAGE_MAX_RATIO * short:
        raise Invalid(f"picture is {width}x{height}, outside the sizes the gallery takes")
    if hashlib.sha256(data).hexdigest()[:16] != photo_rev:
        raise Invalid("picture hash does not match its rev")
    # The hash names the stored bytes; the file is written without their metadata.
    data = strip_jpeg_metadata(data)
    if b"Exif\x00\x00" in data:
        raise Invalid("picture carries camera data (Exif) that cannot be removed")
    if len(data) < IMAGE_MIN_BYTES:
        raise Invalid(f"picture is {len(data)} bytes without its metadata, under {IMAGE_MIN_BYTES}")
    return data


def render_item(item):
    lines = ["---"]
    for key in KEY_ORDER:
        if item[key] != "":
            lines.append(f"{key}: {js(item[key])}")
    lines.append("---")
    return "\n".join(lines) + "\n"


class GalleryTree:
    """The two gallery folders of a repo, with checked paths."""

    def __init__(self, repo):
        self.content = repo / "src" / "content" / "gallery"
        self.assets = repo / "src" / "assets" / "gallery"

    def _path(self, folder, item_id, suffix):
        if not ITEM_ID_RE.fullmatch(item_id):
            raise ValueError(f"refusing unsafe name {item_id!r}")
        return folder / f"{item_id}{suffix}"

    def md(self, item_id):
        return self._path(self.content, item_id, ".md")

    def jpg(self, item_id):
        return self._path(self.assets, item_id, ".jpg")

    def photo_rev(self, item_id):
        path = self.jpg(item_id)
        return hashlib.sha256(path.read_bytes()).hexdigest()[:16] if path.is_file() else None

    def synced(self):
        """The ids of the files the job wrote: those that name themselves in `item`."""
        out = []
        if self.content.is_dir():
            for path in sorted(self.content.glob("*.md")):
                if path.is_symlink() or not path.is_file() or not ITEM_ID_RE.fullmatch(path.stem):
                    continue
                if frontmatter_value(path.read_text(encoding="utf-8", errors="replace"), "item") == path.stem:
                    out.append(path.stem)
        return out


def plan(docs, source, tree, allow_shrink, jpeg_size):
    """The plan for the gallery folders, from the listed `gallery_published`
    documents. `jpeg_size` is the header reader the card photos use."""
    p = Plan("gallery photo")

    published, items = set(), {}
    for doc in docs:
        try:
            item_id = doc_id(doc)
        except Invalid as e:
            p.skipped.append(("?", str(e)))
            continue
        published.add(item_id)
        try:
            if not ITEM_ID_RE.fullmatch(item_id):
                raise Invalid("document id is not a valid photo id")
            items[item_id] = validate_item(item_id, decode_fields(doc))
        except Invalid as e:
            p.skipped.append((item_id, str(e)))

    # Guard, before anything is planned: see MAX_REMOVALS. A wrong project or an
    # emptied database reads as an empty collection, and so does taking down the
    # last photo; up to two go without a question.
    synced = tree.synced()
    removals = [i for i in synced if i not in published]
    if len(removals) > MAX_REMOVALS and not allow_shrink:
        p.refused = f"{len(removals)} synced gallery photos would be removed (limit {MAX_REMOVALS}); rerun with --allow-shrink if this is intended"
        return p

    pictures, writes = [], []
    added = updated = unchanged = 0
    for item_id, item in sorted(items.items()):
        picture = None
        if tree.photo_rev(item_id) != item["photoRev"]:
            try:
                picture = validate_image(source.get(f"gallery_images/{item_id}"), item["photoRev"], jpeg_size)
            except NotFound:
                p.skipped.append((item_id, "the picture document does not exist"))
                continue
            except Invalid as e:
                p.skipped.append((item_id, str(e)))
                continue
            # See plan_cards: a stored picture with metadata is read every run.
            path = tree.jpg(item_id)
            if path.is_file() and path.read_bytes() == picture:
                picture = None
        md = tree.md(item_id)
        text = render_item(item).encode("utf-8")
        old = md.read_bytes() if md.is_file() else None
        if picture is not None:
            pictures.append(("write", f"src/assets/gallery/{item_id}.jpg", lambda p_=tree.jpg(item_id), t=picture: write_atomic(p_, t)))
        if old != text:
            writes.append(("write", f"src/content/gallery/{item_id}.md", lambda p_=md, t=text: write_atomic(p_, t)))
        if old is None:
            added += 1
        elif old != text or picture is not None:
            updated += 1
        else:
            unchanged += 1

    deletes = []
    for item_id in removals:
        deletes.append(("delete", f"src/content/gallery/{item_id}.md", lambda p_=tree.md(item_id): p_.unlink()))
        if tree.jpg(item_id).is_file():
            deletes.append(("delete", f"src/assets/gallery/{item_id}.jpg", lambda p_=tree.jpg(item_id): p_.unlink()))
    # The picture before the file that names it.
    p.ops = deletes + pictures + writes

    if p.ops:
        p.notice = f"Fetched {len(docs)} published gallery photo(s): {added} added, {updated} updated, {len(removals)} removed, {unchanged} unchanged"
    else:
        p.notice = f"Fetched {len(docs)} published gallery photo(s), no changes"
    return p
