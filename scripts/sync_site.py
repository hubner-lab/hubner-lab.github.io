"""
The documents of `site/` in the members sync: what an admin saved in the Site
tab of /members becomes a JSON file in src/data/site/ that the site reads at
build time. `site/facts` (the facts the pages share) becomes facts.json.
Pure: it validates, renders and plans; members_sync.py fetches and writes.

The file belongs to the job as a whole. No document: nothing changes, and a
file is never deleted. A document that fails its check is left out, its file
stays as it was, and the run is flagged. The limits are those of the form
(src/lib/sitecontent.ts) and of the rules (validFacts), and the site checks
every field of the file once more when it reads it. See docs/members-sync.md.
"""

import json
import re

from portal_rest import HEX16_RE, Invalid, Plan, _clean_text, decode_fields, tidy, write_atomic

FACTS_KEYS = (
    "name", "title", "description", "nav", "piName", "piTitle", "piEmail", "address", "city",
    "affiliations", "funders", "joinEnabled", "joinTitle", "joinText", "labAuthors",
)
# The most characters a line may hold, and the most entries a list may hold: FACTS_MAX of src/lib/sitecontent.ts.
FACTS_MAX = {
    "name": 40, "title": 70, "description": 200, "navLabel": 20, "piName": 60, "piTitle": 60,
    "addressLine": 80, "addressLines": 6, "city": 60,
    "orgName": 80, "orgShort": 40, "orgUrl": 200, "affiliations": 4, "funders": 8,
    "joinTitle": 60, "joinText": 300, "labAuthor": 80, "labAuthors": 40, "labAuthorsLine": 1500,
}
NAV_COUNT = 5
EMAIL_RE = re.compile(r"^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,50}[.][A-Za-z]{2,10}$")
# The same pattern as ORG_URL_RE in src/lib/sitecontent.ts.
ORG_URL_RE = re.compile(r"""^https?:\/\/([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?[.])+[A-Za-z]{2,24}(:[0-9]{1,5})?(\/[^\s\\<>"'`]*)?$""")


def _line(key, val, lo, hi):
    """One line of lo to hi characters, tidied."""
    if not isinstance(val, str):
        raise Invalid(f"{key} is not a string")
    if re.search(r"[\n\r\t]", val):
        raise Invalid(f"{key} is more than one line")
    _clean_text(key, val)
    out = tidy(val)
    if len(val) > hi or len(out) < lo:
        raise Invalid(f"{key} length outside {lo}-{hi}")
    return out


def _lines(key, val, lo, hi, each):
    if not isinstance(val, list) or not lo <= len(val) <= hi:
        raise Invalid(f"{key} is not a list of {lo} to {hi} lines")
    return [_line(f"{key}[{i}]", item, 1, each) for i, item in enumerate(val)]


def _orgs(key, val, lo, hi):
    if not isinstance(val, list) or not lo <= len(val) <= hi:
        raise Invalid(f"{key} is not a list of {lo} to {hi} entries")
    out = []
    for i, item in enumerate(val):
        where = f"{key}[{i}]"
        if not isinstance(item, dict):
            raise Invalid(f"{where} is not an entry")
        url = item.get("url", "")
        if not isinstance(url, str) or len(url) > FACTS_MAX["orgUrl"]:
            raise Invalid(f"{where}.url is not a link of at most {FACTS_MAX['orgUrl']} characters")
        _clean_text(f"{where}.url", url)
        if url != "" and not ORG_URL_RE.fullmatch(url):
            raise Invalid(f"{where}.url is not a web address")
        out.append({
            "name": _line(f"{where}.name", item.get("name"), 1, FACTS_MAX["orgName"]),
            "short": _line(f"{where}.short", item.get("short", ""), 0, FACTS_MAX["orgShort"]),
            "url": url,
        })
    return out


def validate_facts(fields):
    """Re-check a decoded `site/facts` document. Returns what the file holds:
    the fifteen facts, tidied, with `v` and `rev`. Keys the contract does not
    name are not read."""
    if fields.get("v") != 1 or type(fields.get("v")) is not int:
        raise Invalid("unsupported schema version v")
    rev = fields.get("rev")
    if not isinstance(rev, str) or not HEX16_RE.fullmatch(rev):
        raise Invalid("invalid rev")

    out = {"v": 1, "rev": rev}
    for key in ("name", "title", "description", "piName", "piTitle", "city", "joinTitle", "joinText"):
        out[key] = _line(key, fields.get(key), 1, FACTS_MAX[key])
    # The title of the home page names the lab.
    if out["name"] not in out["title"]:
        raise Invalid("title does not contain the name of the lab")

    out["nav"] = _lines("nav", fields.get("nav"), NAV_COUNT, NAV_COUNT, FACTS_MAX["navLabel"])
    email = fields.get("piEmail")
    if not isinstance(email, str) or not EMAIL_RE.fullmatch(email):
        raise Invalid("piEmail is not an email address")
    out["piEmail"] = email
    out["address"] = _lines("address", fields.get("address"), 1, FACTS_MAX["addressLines"], FACTS_MAX["addressLine"])
    out["affiliations"] = _orgs("affiliations", fields.get("affiliations"), 1, FACTS_MAX["affiliations"])
    out["funders"] = _orgs("funders", fields.get("funders"), 0, FACTS_MAX["funders"])
    if type(fields.get("joinEnabled")) is not bool:
        raise Invalid("joinEnabled is not true or false")
    out["joinEnabled"] = fields["joinEnabled"]

    authors = fields.get("labAuthors")
    if not isinstance(authors, str) or len(authors) > FACTS_MAX["labAuthorsLine"] or re.search(r"[\n\r\t]", authors):
        raise Invalid(f"labAuthors is not one line of at most {FACTS_MAX['labAuthorsLine']} characters")
    _clean_text("labAuthors", authors)
    names = [n for n in (tidy(part) for part in authors.split(",")) if n]
    if len(names) > FACTS_MAX["labAuthors"]:
        raise Invalid(f"labAuthors holds more than {FACTS_MAX['labAuthors']} names")
    if any(len(n) > FACTS_MAX["labAuthor"] for n in names):
        raise Invalid(f"labAuthors holds a name of more than {FACTS_MAX['labAuthor']} characters")
    out["labAuthors"] = ", ".join(names)
    return out


def render_json(content):
    """The file of a site document: sorted keys, two spaces, a new line at the end.
    The same document always gives the same bytes, so a quiet run commits nothing."""
    return (json.dumps(content, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


# name of the document under `site/` -> its check
KINDS = {"facts": validate_facts}


def plan(docs, repo):
    """The plan for src/data/site/. `docs` is {name: the fetched document, or
    None when it does not exist}."""
    p = Plan("site document")
    folder = repo / "src" / "data" / "site"
    written = unchanged = 0
    for name, check in KINDS.items():
        doc = docs.get(name)
        if doc is None:
            continue
        try:
            text = render_json(check(decode_fields(doc)))
        except Invalid as e:
            p.skipped.append((f"site/{name}", str(e)))
            continue
        path = folder / f"{name}.json"
        if path.is_file() and path.read_bytes() == text:
            unchanged += 1
            continue
        p.ops.append(("write", f"src/data/site/{name}.json", lambda p_=path, t=text: write_atomic(p_, t)))
        written += 1
    saved = sum(1 for name in KINDS if docs.get(name) is not None)
    if saved:
        p.notice = f"Read {saved} site document(s): {written} written, {unchanged} unchanged"
    return p
