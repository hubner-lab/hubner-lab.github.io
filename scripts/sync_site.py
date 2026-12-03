"""
The documents of `site/` in the members sync: what an admin saved in the Site
tab of /members becomes a JSON file in src/data/site/ that the site reads at
build time. `site/facts` (the facts the pages share) becomes facts.json, and
`site/texts` (the texts of the home and Research pages) becomes texts.json.
Pure: it validates, renders and plans; members_sync.py fetches and writes.

The file belongs to the job as a whole. No document: nothing changes, and a
file is never deleted. A document that fails its check is left out, its file
stays as it was, and the run is flagged. The limits are those of the form
(src/lib/sitecontent.ts) and of the rules (validFacts, validTexts), and the
site checks every field of the file once more when it reads it. See
docs/members-sync.md.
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


TEXTS_KEYS = ("heroTitle", "heroTag", "missionTitle", "missionText", "researchTitle", "researchLead", "questions", "systems")
# The most characters a text may hold, and how many entries the two lists hold: TEXTS_MAX of src/lib/sitecontent.ts.
TEXTS_MAX = {
    "heroTitle": 60, "heroTag": 200, "missionTitle": 110, "missionText": 700, "researchTitle": 60, "researchLead": 500,
    "questions": 3, "questionTitle": 40, "questionTextMin": 125, "questionText": 600, "speciesMin": 2, "species": 5,
    "systemsMin": 3, "systems": 12, "systemName": 40, "latin": 60,
}
PLAIN_KEYS = ("heroTitle", "missionTitle", "researchTitle")   # written without italics
MARKED_KEYS = ("heroTag", "missionText", "researchLead")      # may mark a Latin name with stars
LATIN_RE = re.compile(r"^[A-Z][a-z]+ [a-z]+$")
MARK_RE = re.compile(r"\*([A-Z][a-z]+ [a-z]+)\*")


def _marked(key, val, lo, hi):
    """A text that may mark Latin names as *Genus species*: every star is part of such a mark."""
    out = _line(key, val, lo, hi)
    if "*" in MARK_RE.sub(r"\1", out):
        raise Invalid(f"{key} has a star that marks no Latin name")
    return out


def _plain(key, val, lo, hi):
    """A heading or a common name: no star."""
    out = _line(key, val, lo, hi)
    if "*" in out:
        raise Invalid(f"{key} holds a star")
    return out


def _latin(key, val):
    if not isinstance(val, str) or len(val) > TEXTS_MAX["latin"] or not LATIN_RE.fullmatch(val):
        raise Invalid(f"{key} is not a Latin name of two words")
    return val


def validate_texts(fields):
    """Re-check a decoded `site/texts` document. Returns what the file holds:
    the eight texts, tidied, with `v` and `rev`."""
    if fields.get("v") != 1 or type(fields.get("v")) is not int:
        raise Invalid("unsupported schema version v")
    rev = fields.get("rev")
    if not isinstance(rev, str) or not HEX16_RE.fullmatch(rev):
        raise Invalid("invalid rev")

    out = {"v": 1, "rev": rev}
    for key in PLAIN_KEYS:
        out[key] = _plain(key, fields.get(key), 1, TEXTS_MAX[key])
    for key in MARKED_KEYS:
        out[key] = _marked(key, fields.get(key), 1, TEXTS_MAX[key])

    questions = fields.get("questions")
    if not isinstance(questions, list) or len(questions) != TEXTS_MAX["questions"]:
        raise Invalid(f"questions is not a list of {TEXTS_MAX['questions']} entries")
    out["questions"] = []
    for i, q in enumerate(questions):
        where = f"questions[{i}]"
        if not isinstance(q, dict):
            raise Invalid(f"{where} is not an entry")
        text = _marked(f"{where}.text", q.get("text"), 1, TEXTS_MAX["questionText"])
        if len(tidy(MARK_RE.sub(r"\1", text))) < TEXTS_MAX["questionTextMin"]:
            raise Invalid(f"{where}.text is shorter than {TEXTS_MAX['questionTextMin']} characters")
        species = q.get("species")
        if not isinstance(species, list) or not TEXTS_MAX["speciesMin"] <= len(species) <= TEXTS_MAX["species"]:
            raise Invalid(f"{where}.species is not a list of {TEXTS_MAX['speciesMin']} to {TEXTS_MAX['species']} names")
        names = [_latin(f"{where}.species[{j}]", name) for j, name in enumerate(species)]
        if len(set(names)) != len(names):
            raise Invalid(f"{where}.species names a species twice")
        out["questions"].append({"title": _plain(f"{where}.title", q.get("title"), 1, TEXTS_MAX["questionTitle"]), "text": text, "species": names})

    systems = fields.get("systems")
    if not isinstance(systems, list) or not TEXTS_MAX["systemsMin"] <= len(systems) <= TEXTS_MAX["systems"]:
        raise Invalid(f"systems is not a list of {TEXTS_MAX['systemsMin']} to {TEXTS_MAX['systems']} entries")
    out["systems"] = []
    for i, s in enumerate(systems):
        where = f"systems[{i}]"
        if not isinstance(s, dict):
            raise Invalid(f"{where} is not an entry")
        name = _plain(f"{where}.name", s.get("name"), 1, TEXTS_MAX["systemName"])
        if re.search(r"[()<>]", name):
            raise Invalid(f"{where}.name holds a bracket")
        latin = s.get("latin", "")
        out["systems"].append({"name": name, "latin": "" if latin == "" else _latin(f"{where}.latin", latin)})
    if len({s["name"] for s in out["systems"]}) != len(out["systems"]):
        raise Invalid("systems lists a study system twice")

    # What the pages write without italics may not hold a name that is in italics elsewhere.
    italics = set()
    for key in MARKED_KEYS:
        italics.update(MARK_RE.findall(out[key]))
    for q in out["questions"]:
        italics.update(MARK_RE.findall(q["text"]))
        italics.update(q["species"])
    italics.update(s["latin"] for s in out["systems"] if s["latin"])
    upright = [(key, out[key]) for key in PLAIN_KEYS]
    upright += [(f"questions[{i}].title", q["title"]) for i, q in enumerate(out["questions"])]
    upright += [(f"systems[{i}].name", s["name"]) for i, s in enumerate(out["systems"])]
    for key, text in upright:
        for name in italics:
            if name in text:
                raise Invalid(f"{key} holds \"{name}\", which is in italics elsewhere")
    return out


def render_json(content):
    """The file of a site document: sorted keys, two spaces, a new line at the end.
    The same document always gives the same bytes, so a quiet run commits nothing."""
    return (json.dumps(content, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


# name of the document under `site/` -> its check
KINDS = {"facts": validate_facts, "texts": validate_texts}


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
