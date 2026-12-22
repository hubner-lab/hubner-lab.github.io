"""
What every kind of the members sync shares: reading the portal's public
Firestore documents over REST (no credentials), decoding them, and writing
files. Used by members_sync.py (team cards), sync_gallery.py (the Gallery), sync_site.py (the site documents) and sync_pubs.py (answers about publications).
Python standard library only. See docs/members-sync.md.
"""

import base64
import binascii
import json
import os
import re
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

DEFAULT_BASE_URL = "https://firestore.googleapis.com"
PAGE_SIZE = 300
MAX_PAGES = 100
TRIES = 3
RETRY_DELAY = 2  # seconds, multiplied by the attempt number
TIMEOUT = 30  # seconds per request
USER_AGENT = "hubner-lab-members-sync"

COLLECTION_RE = re.compile(r"^[a-z][a-z_]{0,40}$")
HEX16_RE = re.compile(r"^[0-9a-f]{16}$")


class Invalid(Exception):
    """A document that does not satisfy its contract."""


class FetchError(Exception):
    """Network or HTTP failure after all tries."""


class NotFound(FetchError):
    """HTTP 404: the document does not exist."""


def annotate(level, message):
    """Emit a GitHub Actions annotation so every path of the job is visible in
    the run, and append the same line to the job summary."""
    print(f"::{level}::{message}")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as fh:
            fh.write(f"- **{level}** — {message}\n")


def set_output(name, value):
    path = os.environ.get("GITHUB_OUTPUT")
    if path:
        with open(path, "a", encoding="utf-8") as fh:
            fh.write(f"{name}={value}\n")


# --------------------------------------------------------------------------
# Firestore REST access
# --------------------------------------------------------------------------


def _collection(name):
    if not COLLECTION_RE.fullmatch(name):
        raise ValueError(f"refusing collection name {name!r}")
    return name


class HttpSource:
    def __init__(self, base_url, project_id, retry_delay=None):
        self.docs_url = f"{base_url.rstrip('/')}/v1/projects/{project_id}/databases/(default)/documents"
        self.retry_delay = RETRY_DELAY if retry_delay is None else retry_delay

    def _get(self, url):
        last = None
        for attempt in range(1, TRIES + 1):
            try:
                req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "application/json"})
                with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                    return json.loads(resp.read().decode("utf-8"))
            except urllib.error.HTTPError as e:
                if e.code == 404:
                    raise NotFound(f"HTTP 404 for {url}") from e
                last = f"HTTP {e.code}"
                if 400 <= e.code < 500 and e.code != 429:
                    break  # a client error will not fix itself
            except (urllib.error.URLError, OSError, ValueError) as e:
                last = f"{type(e).__name__}: {e}"
            if attempt < TRIES:
                time.sleep(self.retry_delay * attempt)
        raise FetchError(f"{last} for {url}")

    def has(self, collection):
        """The network has every collection: one without documents lists as empty."""
        return True

    def list(self, collection):
        """Every document of a collection, all pages."""
        docs, token, seen = [], None, set()
        for _ in range(MAX_PAGES):
            url = f"{self.docs_url}/{_collection(collection)}?pageSize={PAGE_SIZE}"
            if token:
                url += "&pageToken=" + urllib.parse.quote(token, safe="")
            page = self._get(url)
            docs.extend(page.get("documents", []))
            token = page.get("nextPageToken")
            if not token:
                return docs
            if token in seen:
                raise FetchError("pagination did not advance")
            seen.add(token)
        raise FetchError(f"more than {MAX_PAGES} pages of {collection}")

    def get(self, path):
        """One document by its path, e.g. `site/facts`. NotFound when it does not exist."""
        quoted = "/".join(urllib.parse.quote(part, safe="") for part in path.split("/"))
        return self._get(f"{self.docs_url}/{quoted}")


class FixtureSource:
    """Saved REST responses in one folder: <collection>.json and
    <collection>.<pageToken>.json for a list, <collection>.<id>.json for one
    document (the path `site/facts` is the file site.facts.json)."""

    def __init__(self, directory):
        self.dir = Path(directory)

    def _load(self, name):
        path = self.dir / name
        if not path.is_file():
            raise NotFound(f"fixture {name} not found")
        return json.loads(path.read_text(encoding="utf-8"))

    def has(self, collection):
        """A set of fixtures covers the collections it holds a first page of."""
        return (self.dir / f"{_collection(collection)}.json").is_file()

    def list(self, collection):
        docs, token, seen = [], None, set()
        while True:
            name = f"{_collection(collection)}.json" if token is None else f"{collection}.{token}.json"
            try:
                page = self._load(name)
            except NotFound as e:
                raise FetchError(str(e)) from e
            docs.extend(page.get("documents", []))
            token = page.get("nextPageToken")
            if not token:
                return docs
            if token in seen:
                raise FetchError("pagination did not advance")
            seen.add(token)

    def get(self, path):
        return self._load(path.replace("/", ".") + ".json")


# --------------------------------------------------------------------------
# Decoding
# --------------------------------------------------------------------------


def decode_value(v):
    """Unwrap one Firestore REST value."""
    if not isinstance(v, dict) or len(v) != 1:
        raise Invalid("malformed Firestore value")
    ((kind, val),) = v.items()
    if kind == "stringValue":
        if not isinstance(val, str):
            raise Invalid("malformed stringValue")
        return val
    if kind == "booleanValue":
        if type(val) is not bool:
            raise Invalid("malformed booleanValue")
        return val
    if kind == "integerValue":
        if not isinstance(val, str) or not re.fullmatch(r"-?[0-9]{1,19}", val):
            raise Invalid("malformed integerValue")
        return int(val)
    if kind == "doubleValue":
        if type(val) not in (int, float):
            raise Invalid("malformed doubleValue")
        return float(val)
    if kind == "nullValue":
        return None
    if kind in ("timestampValue", "referenceValue"):
        if not isinstance(val, str):
            raise Invalid(f"malformed {kind}")
        return val
    if kind == "bytesValue":
        if not isinstance(val, str):
            raise Invalid("malformed bytesValue")
        try:
            return base64.b64decode(val, validate=True)
        except (binascii.Error, ValueError) as e:
            raise Invalid("bytesValue is not base64") from e
    if kind == "mapValue":
        return decode_fields(val)
    if kind == "arrayValue":
        if not isinstance(val, dict):
            raise Invalid("malformed arrayValue")
        return [decode_value(x) for x in val.get("values", [])]
    if kind == "geoPointValue":
        return val
    raise Invalid(f"unknown value type {kind}")


def decode_fields(container):
    fields = container.get("fields") if isinstance(container, dict) else None
    if fields is None:
        return {}
    if not isinstance(fields, dict):
        raise Invalid("malformed fields")
    return {k: decode_value(v) for k, v in fields.items()}


def doc_id(doc):
    name = doc.get("name") if isinstance(doc, dict) else None
    if not isinstance(name, str) or "/" not in name:
        raise Invalid("document has no name")
    return name.rsplit("/", 1)[-1]


def _clean_text(key, s):
    for ch in s:
        cat = unicodedata.category(ch)
        if (cat in ("Cc", "Cs") and ch not in "\n\t") or ch in "\ufffe\uffff\ufeff":
            raise Invalid(f"{key} contains a control character")


def tidy(s):
    """One line as it is written to a file: composed characters (NFC), every run
    of white space one space, none at the ends."""
    return " ".join(unicodedata.normalize("NFC", s).split())


# APP1 (Exif, with the camera and the place; XMP), APP13 (Photoshop, IPTC) and comments.
_JPEG_DROPPED = (0xE1, 0xED, 0xFE)


def strip_jpeg_metadata(data):
    """The same JPEG without its metadata segments, the picture data untouched.
    The rule of src/members/jpeg.ts, applied again here for a photo stored before
    the portal stripped it. A file with nothing to drop, and anything that does
    not read as a JPEG, comes back unchanged."""
    if len(data) < 4 or data[:2] != b"\xff\xd8":
        return data
    kept, at, dropped = [data[:2]], 2, False
    while at + 4 <= len(data) and data[at] == 0xFF:
        marker = data[at + 1]
        if marker in (0xDA, 0xD9):
            break  # the picture data starts: no more headers
        if marker == 0xFF:
            at += 1  # fill byte before a marker
            continue
        alone = marker == 0x01 or 0xD0 <= marker <= 0xD8
        end = at + 2 if alone else at + 2 + int.from_bytes(data[at + 2:at + 4], "big")
        if end > len(data) or (not alone and end < at + 4):
            return data
        if marker in _JPEG_DROPPED:
            dropped = True
        else:
            kept.append(data[at:end])
        at = end
    return b"".join(kept + [data[at:]]) if dropped else data


# --------------------------------------------------------------------------
# Output
# --------------------------------------------------------------------------


def js(value):
    """JSON text that is also a valid YAML flow scalar."""
    text = json.dumps(value, ensure_ascii=False)
    return text.replace("\u0085", "\\u0085").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def write_atomic(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, path)
    finally:
        if tmp.exists():
            tmp.unlink()


_FM_RE = re.compile(r"\A---\r?\n(.*?)\r?\n---[ \t]*(?:\r?\n|\Z)", re.S)


def frontmatter_value(text, key):
    """The string a front matter holds under `key` on a line of its own, or None.
    Enough to tell a synced file (`uid:` of a card) from
    a hand-written one; it is not a YAML parser."""
    m = _FM_RE.match(text)
    if not m:
        return None
    km = re.search(rf"^{re.escape(key)}:[ \t]*(.+?)[ \t]*$", m.group(1), re.M)
    if not km:
        return None
    raw = km.group(1)
    if raw.startswith('"'):
        try:
            val = json.loads(raw)
        except ValueError:
            return None
    else:
        val = raw.strip("'\"")
    return val if isinstance(val, str) and val else None


class Plan:
    """What one kind of document wants to do to the repository, worked out in
    memory before anything is written.

    ops      [(kind, label, callable)], kind is "write" or "delete"
    skipped  [(id, reason)]: documents left out one by one; their files stay
    refused  the message of a tripped guard, or None; a refused plan writes nothing
    notice   the line that sums the run up
    """

    def __init__(self, noun):
        self.noun = noun
        self.ops = []
        self.skipped = []
        self.refused = None
        self.notice = ""
