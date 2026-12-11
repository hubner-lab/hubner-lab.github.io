#!/usr/bin/env python3
"""
Refresh src/data/publications.json from the PI's ORCID record and from OpenAlex.
Called by .github/workflows/publications.yml once a day. Python standard
library only; no key, no contact address, a generic client name.

The present list is the base, and nothing ever leaves it by itself. A run
  - gives every listed paper it can match its citation count from OpenAlex,
    and fills an empty DOI, OpenAlex id, venue or link (never a title or an
    author list);
  - turns a listed preprint into its article when the article arrives, and
    drops a new preprint of an article that is listed;
  - adds a new paper by itself when it is in the PI's ORCID record, when a
    lab member other than the PI is among its authors, or when an admin said
    "ours"; a paper an admin said "not ours" to is left out;
  - puts every other new paper into src/data/publications-pending.json, where
    the Site tab of /members asks an admin "ours / not ours". More than
    MAX_NEW_AT_ONCE additions in one run all wait as well (the first run,
    `--seed`, adds them, without a first-seen date).

Both sources are read before anything is written. A source that is down, slow
or refuses (403, 429) ends the run with a warning, exit 0, and no file touched;
an answer of the wrong shape, an empty one or a count that does not add up
ends it with an error, exit 1, and no file touched.

`--apply-only` is the hourly part, run by .github/workflows/members-sync.yml
right after the sync wrote src/data/publications-decisions.json (the answers
of the Site tab). It reads no source unless an admin added a paper by its DOI:
  - a waiting paper an admin said "ours" to goes onto the list, one an admin
    said "not ours" to leaves the waiting file;
  - a DOI an admin added is looked up (OpenAlex, then doi.org; at most
    MAX_LOOKUPS a run) and its paper goes onto the list. A DOI that nobody
    knows is listed as unresolved in the waiting file, and the daily run asks
    again.
The daily run does the same after its merge. A paper that the site's own tests
would refuse (no author, a spelling of the PI's name the site does not know)
never goes on by itself: it waits, with the reason, for the site's owner.

After the list is written, src/data/publications-seen.json gets the day each
new paper was first seen (stamp_seen): that is what puts it among the new papers on the home page.
"""

import argparse
import difflib
import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from portal_rest import frontmatter_value, tidy  # noqa: E402

REPO = Path(__file__).resolve().parent.parent
OUTPUT = REPO / "src" / "data" / "publications.json"
TIMEOUT = 30  # seconds per request
USER_AGENT = "hubner-lab-site-publications"
ORCID_API = "https://pub.orcid.org/v3.0"
OPENALEX_API = "https://api.openalex.org"
DOI_ORG = "https://doi.org"
OPENALEX_FIELDS = "id,doi,title,publication_year,publication_date,type,cited_by_count,primary_location,authorships"
PAGE = 200  # one page of OpenAlex; more works than this is a count that does not add up

# First-seen dates: a flat map from _key(title) to the day ("YYYY-MM-DD") a new
# paper was first seen, or to null for a paper that is listed but was never news:
# it was there before dates were kept, it came with a rebuild of the list, or it
# is an older paper that joined the list late. Append-only: a key is added once
# and its value never changes. A separate file, because publications.json is
# rewritten whole on every run.
SEEN = OUTPUT.with_name("publications-seen.json")
PENDING = OUTPUT.with_name("publications-pending.json")
DECISIONS = OUTPUT.with_name("publications-decisions.json")
# More new titles than this in one run is the list being rebuilt (a first fetch,
# a changed filter, an emptied dates file), not news: they get no date, and
# since the list comes from OpenAlex they wait for an admin instead of going on.
MAX_NEW_AT_ONCE = 5
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")

PREPRINT_VENUE = re.compile(r"biorxiv|arxiv|research\s*square|preprints?\.org|ssrn", re.I)
PREPRINT_URL = re.compile(
    r"biorxiv\.org|researchsquare|europepmc\.org/article/ppr/|preprints?\.org|arxiv\.org|10\.1101/|10\.21203/", re.I
)
# What OpenAlex calls a work that the Publications page lists.
LISTED_TYPES = ("article", "review", "preprint", "book-chapter", "book", "letter", "editorial")
SAME_RATIO = 0.92      # titles this close, a year apart at most, are one paper
MAYBE_RATIO = 0.75     # this close: maybe one paper, an admin decides
ORCID_RE = re.compile(r"^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$")
OPENALEX_ID_RE = re.compile(r"^W\d{1,12}$")
DOI_RE = re.compile(r"^10\.\d{4,9}/\S+$")
# A DOI the Publications page can make a link of (tests/site/publications.test.mjs holds every
# stored DOI to this shape). A DOI of another shape is not stored: the record keeps its link.
PLAIN_DOI_RE = re.compile(r"^10\.\d{4,9}/[A-Za-z0-9][A-Za-z0-9._;()/:-]*[A-Za-z0-9)]$")
MAX_LOOKUPS = 3        # DOIs looked up in one run
# A DOI an answer of the Site tab may name (validDecision of firebase/firestore.rules).
ANSWERABLE_DOI_RE = re.compile(r'^10[.][0-9]{4,9}/[^\s"<>]{1,200}$')
# How the reason of a paper starts that was answered "ours" and still cannot go on.
HELD = "it cannot go onto the list by itself: "


class Unavailable(Exception):
    """A source is down, slow or refuses: nothing is wrong with the data, try tomorrow."""


class BadData(Exception):
    """A source answered with something this script does not understand."""


class Missing(BadData):
    """HTTP 404: the source does not know what was asked for."""


def is_preprint(pub):
    return bool(PREPRINT_VENUE.search(pub.get("venue") or "")) or bool(
        PREPRINT_URL.search(pub.get("url") or "")
    )


def _key(title):
    return re.sub(r"[^a-z0-9]", "", (title or "").lower())


def annotate(level, message):
    """Emit a GitHub Actions annotation, and the same line in the job summary."""
    print(f"::{level}::{message}")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as fh:
            fh.write(f"- **{level}** — {message}\n")


# --------------------------------------------------------------------------
# First-seen dates (unchanged from the Scholar job: the new papers on the home
# page hang on these keys)
# --------------------------------------------------------------------------


def _is_recent(pub, today):
    """Published in the year of `today` ("YYYY-MM-DD") or the year before."""
    try:
        return int(pub.get("year") or 0) >= int(today[:4]) - 1
    except (TypeError, ValueError):
        return False


def stamp_seen(seen, pubs, today):
    """Give every paper that has no entry yet its entry.

    Pure. Returns (new map, added keys); `seen` is not modified, an existing
    entry is never changed, and new keys go to the end in the order of `pubs`.
    A new paper gets `today` as its first-seen date. It gets None instead when
    it is not news: an older paper (see _is_recent) that joined the list late or
    was retitled, or one of more than MAX_NEW_AT_ONCE that arrive together. With
    `today` None nothing is dated (the seed of the list).
    """
    out = dict(seen)
    added = []
    for pub in pubs:
        k = _key(pub.get("title"))
        if k and k not in out:
            out[k] = today if today and _is_recent(pub, today) else None
            added.append(k)
    if len(added) > MAX_NEW_AT_ONCE:
        for k in added:
            out[k] = None
    return out, added


def load_seen(path):
    """Read and check the first-seen file. Raises ValueError on anything else
    than a map from key to an ISO date or null."""
    seen = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(seen, dict):
        raise ValueError("not a JSON object")
    for k, day in seen.items():
        if day is not None and not (isinstance(day, str) and ISO_DATE.match(day)):
            raise ValueError(f"bad date {day!r} for {k!r}")
    return seen


def dump_seen(path, seen):
    """Write the first-seen file whole, through a temporary file, so a run that
    dies half-way never leaves a broken one."""
    path = Path(path)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(json.dumps(seen, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def update_seen(pubs, path=None, today=None, seed=False):
    """Stamp first-seen dates for the papers just written. Returns the number of
    new entries. Never raises: publications.json is already on disk, and a
    problem here must not turn a good run into a failed one. With `seed` the
    new entries get no date."""
    try:
        path = Path(path or SEEN)
        if not path.exists():
            # A missing file must not make every listed paper "new" today.
            annotate("warning", f"{path.name} is missing, no first-seen date recorded")
            return 0
        seen = load_seen(path)
        today = None if seed else (today or datetime.now(timezone.utc).date().isoformat())
        stamped, added = stamp_seen(seen, pubs, today)
        if not added:
            return 0
        dump_seen(path, stamped)
        dated = sum(1 for k in added if stamped[k])
        if seed:
            annotate("notice", f"{len(added)} paper(s) joined the list with the seed run, recorded without a date")
        elif len(added) > MAX_NEW_AT_ONCE:
            annotate("warning", f"{len(added)} papers had no first-seen entry at once, recorded without a date")
        elif dated:
            annotate("notice", f"First seen on {today}: {dated} paper(s)")
        if not seed and dated < len(added) <= MAX_NEW_AT_ONCE:
            annotate("notice", f"{len(added) - dated} older paper(s) joined the list, recorded without a date")
        return len(added)
    except Exception as e:
        try:
            annotate("warning", f"first-seen dates not updated — {e!r}")
        except Exception:
            pass  # not even the warning may stop the run
        return 0


# --------------------------------------------------------------------------
# Names: the matcher of src/lib/publications.ts, in Python. Both are held to
# tests/publications/fixtures/names.json.
# --------------------------------------------------------------------------


def fold_text(text):
    """Lower case with the accents off."""
    import unicodedata
    return "".join(ch for ch in unicodedata.normalize("NFD", text) if not unicodedata.category(ch).startswith("M")).lower()


def name_key(name):
    """What identifies a person in an author list: accents off, lower case,
    hyphens and dots read as spaces, middle initials left out."""
    words = [w for w in re.split(r"[^\w]+", re.sub(r"['’ʼ`]", "", fold_text(name)).replace("_", " "), flags=re.UNICODE) if w]
    return " ".join(w for i, w in enumerate(words) if len(w) > 1 or i == 0 or i == len(words) - 1)


# --------------------------------------------------------------------------
# The sources
# --------------------------------------------------------------------------


def _get_json(url, accept="application/json"):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": accept})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
            body = resp.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        if e.code in (403, 429) or e.code >= 500:
            raise Unavailable(f"HTTP {e.code} from {urllib.parse.urlsplit(url).netloc}") from e
        if e.code == 404:
            raise Missing(f"HTTP 404 from {urllib.parse.urlsplit(url).netloc}") from e
        raise BadData(f"HTTP {e.code} from {urllib.parse.urlsplit(url).netloc}") from e
    except (urllib.error.URLError, OSError) as e:
        raise Unavailable(f"{type(e).__name__} from {urllib.parse.urlsplit(url).netloc}: {e}") from e
    try:
        return json.loads(body)
    except ValueError as e:
        raise BadData(f"{urllib.parse.urlsplit(url).netloc} did not answer with JSON") from e


def _fixture_name(doi):
    """A DOI as part of a file name."""
    return re.sub(r"[^a-z0-9]+", "_", doi.lower()).strip("_")


class HttpSources:
    """The three requests of a daily run, at most, and the two a DOI may take."""

    def orcid_works(self, orcid):
        return _get_json(f"{ORCID_API}/{orcid}/works")

    def openalex_works(self, orcid):
        return _get_json(f"{OPENALEX_API}/works?filter=author.orcid:{orcid}&per-page={PAGE}&select={OPENALEX_FIELDS}")

    def openalex_by_id(self, ids):
        return _get_json(f"{OPENALEX_API}/works?filter=openalex:{'|'.join(ids)}&per-page={PAGE}&select={OPENALEX_FIELDS}")

    def openalex_doi(self, doi):
        """One work by its DOI. Missing when OpenAlex does not have it."""
        return _get_json(f"{OPENALEX_API}/works/doi:{urllib.parse.quote(doi, safe='/')}?select={OPENALEX_FIELDS}")

    def doi_org(self, doi):
        """What the registry of the DOI says about it, as CSL JSON. Missing when no such DOI is registered."""
        return _get_json(f"{DOI_ORG}/{urllib.parse.quote(doi, safe='/')}", accept="application/vnd.citationstyles.csl+json")


class FixtureSources:
    """Saved answers: orcid.json, openalex.json, and openalex-ids.json when a
    test wants the third request answered."""

    def __init__(self, directory):
        self.dir = Path(directory)

    def _load(self, name):
        path = self.dir / name
        if not path.is_file():
            raise Unavailable(f"fixture {name} not found")
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except ValueError as e:
            raise BadData(f"fixture {name} is not JSON") from e

    def orcid_works(self, orcid):
        return self._load("orcid.json")

    def openalex_works(self, orcid):
        return self._load("openalex.json")

    def openalex_by_id(self, ids):
        return self._load("openalex-ids.json")

    # A DOI nobody saved an answer for is a DOI the source does not know.
    def _doi(self, prefix, doi):
        name = f"{prefix}.{_fixture_name(doi)}.json"
        if not (self.dir / name).is_file():
            raise Missing(f"fixture {name} not found")
        return self._load(name)

    def openalex_doi(self, doi):
        return self._doi("doi-openalex", doi)

    def doi_org(self, doi):
        return self._doi("doi-csl", doi)


def bare_doi(value):
    """"https://doi.org/10.1/X" -> "10.1/x"; "" when it is no DOI."""
    if not isinstance(value, str):
        return ""
    doi = re.sub(r"^(https?://(dx\.)?doi\.org/|doi:)", "", value.strip(), flags=re.I).lower()
    return doi if DOI_RE.fullmatch(doi) else ""


def _clean_title(title):
    """A title as the list holds one: no markup, entities read, one line."""
    return tidy(html.unescape(re.sub(r"<[^>]+>", "", title)))


def read_orcid(data):
    """The works of an ORCID record: [{"key", "doi", "title"}]. BadData when the
    answer is not a list of works or holds none."""
    groups = data.get("group") if isinstance(data, dict) else None
    if not isinstance(groups, list):
        raise BadData("the ORCID answer has no list of works")
    out = []
    for group in groups:
        try:
            title = group["work-summary"][0]["title"]["title"]["value"]
            ids = (group.get("external-ids") or {}).get("external-id") or []
            doi = next((bare_doi(e.get("external-id-value")) for e in ids if e.get("external-id-type") == "doi"), "")
            out.append({"key": _key(title), "doi": doi, "title": _clean_title(title)})
        except (KeyError, IndexError, TypeError, AttributeError):
            annotate("warning", "one work of the ORCID record could not be read and was left out")
    if not out:
        raise BadData("the ORCID record lists no work")
    return out


def _date(value):
    """"YYYY-MM-DD" when value is a real day written so, else ""."""
    text = str(value or "")
    if not ISO_DATE.fullmatch(text):
        return ""
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError:
        return ""
    return text


def _newest_first(record):
    """The sort key of the list, to use with reverse=True: the year, then the
    day of publication. A record without a day stands after those of its year."""
    return record["year"], record.get("date") or ""


def read_openalex(data, expect_all=True):
    """The works of an OpenAlex answer as plain records. BadData when the answer
    has the wrong shape, is empty, or holds fewer works than it counts."""
    results = data.get("results") if isinstance(data, dict) else None
    count = (data.get("meta") or {}).get("count") if isinstance(data, dict) else None
    if not isinstance(results, list) or not isinstance(count, int):
        raise BadData("the OpenAlex answer has no list of works")
    if expect_all and (count != len(results) or not results):
        raise BadData(f"OpenAlex counts {count} works and sent {len(results)}")
    works = []
    for r in results:
        try:
            oa = str(r["id"]).rsplit("/", 1)[-1]
            title = _clean_title(r["title"])
            year = int(r["publication_year"])
            if not OPENALEX_ID_RE.fullmatch(oa) or not title or not 1900 <= year <= 2100:
                raise ValueError("id, title or year")
            location = r.get("primary_location") or {}
            source = location.get("source") or {}
            authors = [a for a in (r.get("authorships") or []) if isinstance(a, dict) and isinstance(a.get("author"), dict)]
            doi = bare_doi(r.get("doi"))
            works.append({
                "openalex": oa,
                "doi": doi,
                "title": title,
                "year": year,
                "date": _date(r.get("publication_date")),
                "type": str(r.get("type") or ""),
                "citations": max(0, int(r.get("cited_by_count") or 0)),
                "venue": tidy(str(source.get("display_name") or "")),
                "url": f"https://doi.org/{doi}" if doi else str(location.get("landing_page_url") or ""),
                "authors": [tidy(str(a["author"].get("display_name") or "")) for a in authors if a["author"].get("display_name")],
                "orcids": [str(a["author"].get("orcid") or "").rsplit("/", 1)[-1] for a in authors if a["author"].get("orcid")],
            })
        except (KeyError, TypeError, ValueError):
            annotate("warning", "one work of the OpenAlex answer could not be read and was left out")
    return works


def read_csl(data, doi):
    """The work a DOI names, from the CSL JSON of doi.org, as read_openalex
    gives one (without an OpenAlex id and a citation count). BadData when it
    has no title or no year."""
    if not isinstance(data, dict):
        raise BadData("the answer of doi.org is not a record")

    def first(value):
        if isinstance(value, list):
            value = value[0] if value else ""
        return value if isinstance(value, str) else ""

    year = None
    for key in ("issued", "published", "published-print", "published-online", "created"):
        try:
            year = int(data[key]["date-parts"][0][0])
            break
        except (KeyError, IndexError, TypeError, ValueError):
            continue
    title = _clean_title(first(data.get("title")))
    if not title or year is None:
        raise BadData("the answer of doi.org has no title or no year")
    authors = []
    for a in data.get("author") if isinstance(data.get("author"), list) else []:
        if isinstance(a, dict):
            name = tidy(" ".join(str(a.get(k) or "") for k in ("given", "family"))) or tidy(str(a.get("literal") or a.get("name") or ""))
            if name:
                authors.append(name)
    date = ""
    try:
        parts = data["issued"]["date-parts"][0]
        date = _date("{:04d}-{:02d}-{:02d}".format(*(int(n) for n in parts[:3])))
    except (KeyError, IndexError, TypeError, ValueError):
        pass   # a year or a month alone is not a day

    return {
        "openalex": "",
        "doi": doi,
        "title": title,
        "year": year,
        "date": date,
        "type": "preprint" if data.get("type") == "posted-content" else "article",
        "citations": 0,
        "venue": tidy(first(data.get("container-title"))),
        "url": f"https://doi.org/{doi}",
        "authors": authors,
        "orcids": [],
    }


def lookup_doi(sources, doi):
    """The work a DOI names: OpenAlex first, then the registry of the DOI.
    None when neither knows it. Unavailable and BadData pass through."""
    try:
        works = read_openalex({"results": [sources.openalex_doi(doi)], "meta": {"count": 1}})
        if works:
            # The DOI that was asked for is the one the record keeps.
            return {**works[0], "doi": doi, "url": f"https://doi.org/{doi}"}
    except Missing:
        pass
    try:
        return read_csl(sources.doi_org(doi), doi)
    except Missing:
        return None


# --------------------------------------------------------------------------
# The repository: the team, the decisions
# --------------------------------------------------------------------------


def read_pi_orcid(repo):
    """`pi.orcid` of src/site.config.ts."""
    text = (repo / "src" / "site.config.ts").read_text(encoding="utf-8")
    m = re.search(r"^\s*orcid:\s*'(\d{4}-\d{4}-\d{4}-\d{3}[\dX])',", text, re.M)
    if not m:
        raise BadData("src/site.config.ts names no ORCID id of the PI (pi.orcid)")
    return m.group(1)


def read_team(repo):
    """The lab members other than the PI: (name keys, ORCID ids), from the team
    files and from the extra names an admin saved (labAuthors of the facts)."""
    keys, orcids = set(), set()
    folder = repo / "src" / "content" / "team"
    for path in sorted(folder.glob("*.md")) if folder.is_dir() else []:
        text = path.read_text(encoding="utf-8", errors="replace")
        if frontmatter_value(text, "group") == "pi":
            continue
        name = frontmatter_value(text, "name")
        if name and name_key(name):
            keys.add(name_key(name))
        orcid = frontmatter_value(text, "orcid")
        if orcid and ORCID_RE.fullmatch(orcid):
            orcids.add(orcid)
    facts = repo / "src" / "data" / "site" / "facts.json"
    if facts.is_file():
        try:
            line = json.loads(facts.read_text(encoding="utf-8")).get("labAuthors", "")
            keys.update(name_key(n) for n in str(line).split(",") if name_key(n))
        except (ValueError, AttributeError):
            pass
    return keys, orcids


def read_pi_names(repo):
    """(the PI's surname as a name key, the name keys the Publications page
    knows a lab member by): what tests/site/publications.test.mjs checks an
    author list against. An author with the PI's surname whose name is not
    among the keys is a spelling the site does not know."""
    text = (repo / "src" / "site.config.ts").read_text(encoding="utf-8")
    block = re.search(r"^  pi: \{\n(\s+name: '.*?)^  \},", text, re.M | re.S)   # the values, not the type above them
    name = re.search(r"^\s*name:\s*'([^']+)',", block.group(1), re.M) if block else None
    spellings = re.search(r"^\s*spellings:\s*\[([^\]]*)\],", block.group(1), re.M) if block else None
    if not name or not spellings:
        raise BadData("src/site.config.ts names no PI with spellings (pi.name, pi.spellings)")
    keys = {name_key(n) for n in re.findall(r"'([^']+)'", spellings.group(1))}
    folder = repo / "src" / "content" / "team"
    for path in sorted(folder.glob("*.md")) if folder.is_dir() else []:
        member = frontmatter_value(path.read_text(encoding="utf-8", errors="replace"), "name")
        if member:
            keys.add(name_key(member))
    facts = repo / "src" / "data" / "site" / "facts.json"
    if facts.is_file():
        try:
            saved = json.loads(facts.read_text(encoding="utf-8"))
            keys.update(name_key(n) for n in str(saved.get("labAuthors", "")).split(","))
            keys.add(name_key(str(saved.get("piName", ""))))
        except (ValueError, AttributeError):
            pass
    keys.discard("")
    return name_key(name.group(1)).split(" ")[-1], keys


def why_not_listable(record, pi_names):
    """Why this record may not go onto the list by itself, or None. The site's
    own tests (tests/site/publications.test.mjs) refuse such a record, and the
    update job commits nothing while they fail: so it waits instead."""
    surname, known = pi_names
    try:
        year_ok = 1900 < int(record.get("year")) < 2100
    except (TypeError, ValueError):
        year_ok = False
    if not tidy(str(record.get("title") or "")) or not year_ok:
        return "its record has no title or no year of publication"
    authors = [a for a in (tidy(a) for a in re.split(r"\s+and\s+", str(record.get("authors") or ""))) if a]
    if not authors:
        return "its record names no author"
    odd = [a for a in authors if surname in name_key(a).split(" ") and name_key(a) not in known]
    if odd:
        return (f"its author list spells the name of the PI in a way the site does not know (\"{odd[0]}\"): "
                "the site's owner adds the spelling to pi.spellings in src/site.config.ts")
    return None


def read_decisions(path):
    """{"accept", "reject", "add": sets of refs} from the answers the Site tab
    saved (the sync job writes the file). A missing file is no answers."""
    out = {"accept": set(), "reject": set(), "add": set()}
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return out
    for kind in out:
        refs = data.get(kind) if isinstance(data, dict) else None
        if isinstance(refs, list):
            out[kind] = {r for r in refs if isinstance(r, str)}
    return out


def read_pending(path):
    """{"papers": [...], "unresolved": [...]} of the waiting file. A missing
    file holds nothing; an entry of another shape is left out."""
    out = {"papers": [], "unresolved": []}
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return out
    if isinstance(data, dict):
        papers = data.get("papers")
        out["papers"] = [p for p in papers if isinstance(p, dict) and isinstance(p.get("ref"), str)
                         and isinstance(p.get("title"), str) and isinstance(p.get("year"), int)] if isinstance(papers, list) else []
        unresolved = data.get("unresolved")
        out["unresolved"] = [u for u in unresolved if isinstance(u, dict) and isinstance(u.get("doi"), str)
                             and isinstance(u.get("reason"), str)] if isinstance(unresolved, list) else []
    return out


def refs_of(work):
    """Every name an answer may know a paper by."""
    refs = {f"t:{_key(work['title'])}"}
    if work.get("openalex"):
        refs.add(f"oa:{work['openalex']}")
    if work.get("doi"):
        refs.add(f"doi:{work['doi']}")
    return refs


# --------------------------------------------------------------------------
# The merge (pure)
# --------------------------------------------------------------------------


def _doi_in_url(doi, url):
    """The link of a record holds this DOI, whole."""
    text = urllib.parse.unquote(url or "").lower()
    at = text.find(doi)
    if at == -1:
        return False
    after = text[at + len(doi):at + len(doi) + 1]
    return not re.match(r"[a-z0-9]", after)


def _ratio(a, b):
    return difflib.SequenceMatcher(None, a, b).ratio()


def _record(work):
    """A new record of the list, from a work of OpenAlex."""
    return {
        "year": work["year"],
        "title": work["title"],
        "authors": " and ".join(work["authors"]),
        "venue": work["venue"],
        "url": work["url"],
        "citations": work["citations"],
        **({"doi": work["doi"]} if PLAIN_DOI_RE.fullmatch(work["doi"] or "") else {}),
        **({"openalex": work["openalex"]} if work["openalex"] else {}),
        **({"date": work["date"]} if work.get("date") else {}),
    }


def _work_is_preprint(work):
    return work["type"] == "preprint" or is_preprint(work)


def merge(pubs, works, orcid_works, team, decisions, seed=False, pi_names=None):
    """Lay the works of OpenAlex over the list. Pure: returns (new list,
    waiting papers, report) and changes nothing it was given.

    pubs         the records of publications.json
    works        read_openalex(...)
    orcid_works  read_orcid(...)
    team         (name keys, ORCID ids) of the lab members other than the PI
    decisions    read_decisions(...)
    pi_names     read_pi_names(...): with it, a paper the site's tests would
                 refuse waits instead of going on (why_not_listable)
    """
    out = [dict(p) for p in pubs]
    keys = [_key(p.get("title")) for p in out]
    taken = set()      # index of a record -> a work was laid over it
    report = {"matched": 0, "replaced": [], "dropped": [], "added": [], "waiting": [], "other_types": 0, "rejected": 0, "duplicates": 0, "unmatched": []}
    orcid_dois = {w["doi"] for w in orcid_works if w["doi"]}
    orcid_keys = {w["key"] for w in orcid_works if w["key"]}
    team_keys, team_orcids = team

    def find(work):
        """The record this work is, or None. The surest sign first."""
        wkey = _key(work["title"])
        free = [i for i in range(len(out)) if i not in taken]
        for i in free:
            if out[i].get("openalex") == work["openalex"] or (work["doi"] and out[i].get("doi") == work["doi"]):
                return i
        if work["doi"]:
            for i in free:
                if _doi_in_url(work["doi"], out[i].get("url")):
                    return i
        for i in free:
            if wkey and keys[i] == wkey:
                return i
        best = max(free, key=lambda i: _ratio(wkey, keys[i]), default=None)
        if best is not None and _ratio(wkey, keys[best]) >= SAME_RATIO and abs(int(out[best].get("year") or 0) - work["year"]) <= 1:
            return best
        return None

    # A paper that is listed is matched before a paper that is new, and an
    # article before a preprint, so that a preprint never takes its article's place.
    order = sorted(works, key=lambda w: (_work_is_preprint(w), -w["citations"], w["openalex"]))
    fresh = []
    for work in order:
        if work["type"] not in LISTED_TYPES:
            report["other_types"] += 1
            continue
        i = find(work)
        if i is None:
            fresh.append(work)
            continue
        record = out[i]
        if _work_is_preprint(work) and not is_preprint(record):
            report["dropped"].append(work["title"])   # a preprint of a listed article
            continue
        taken.add(i)
        report["matched"] += 1
        if is_preprint(record) and not _work_is_preprint(work):
            # The article of a listed preprint: the record becomes the article.
            report["replaced"].append((record.get("title"), work["title"]))
            out[i] = _record(work)
            keys[i] = _key(work["title"])
            continue
        record["citations"] = work["citations"]
        if work.get("date"):
            record["date"] = work["date"]
        for field in ("doi", "openalex", "venue", "url"):
            if not record.get(field) and work[field] and (field != "doi" or PLAIN_DOI_RE.fullmatch(work[field])):
                record[field] = work[field]

    additions, waiting = [], []
    for work in fresh:
        wkey = _key(work["title"])
        refs = refs_of(work)
        if refs & decisions["reject"]:
            report["rejected"] += 1
            continue
        # A second record of a paper that is listed (OpenAlex keeps some papers twice).
        if any(keys[i] == wkey for i in range(len(out))):
            report["duplicates"] += 1
            continue
        near = max(range(len(out)), key=lambda i: _ratio(wkey, keys[i]), default=None)
        close = near is not None and _ratio(wkey, keys[near]) >= MAYBE_RATIO
        if _work_is_preprint(work) and close and not is_preprint(out[near]):
            report["dropped"].append(work["title"])
            continue
        if refs & decisions["accept"]:
            ours = True
        elif close:
            waiting.append((work, f"may be the same paper as \"{out[near].get('title')}\" ({out[near].get('year')}), which is listed"))
            continue
        elif (work["doi"] and work["doi"] in orcid_dois) or wkey in orcid_keys:
            ours = True
        else:
            ours = bool(set(work["orcids"]) & team_orcids) or any(name_key(a) in team_keys for a in work["authors"])
        why = why_not_listable(_record(work), pi_names) if ours and pi_names else None
        if why:
            waiting.append((work, HELD + why))
        elif ours:
            additions.append(work)
        else:
            waiting.append((work, "it is not in the PI's ORCID record and no other lab member is among its authors"))

    if len(additions) > MAX_NEW_AT_ONCE and not seed:
        waiting = [(w, f"it arrived together with {len(additions) - 1} other new papers (more than {MAX_NEW_AT_ONCE} at once wait for a look)") for w in additions] + waiting
        additions = []
    for work in additions:
        out.append(_record(work))
        report["added"].append(work["title"])
    report["waiting"] = [(w["title"], why) for w, why in waiting]
    report["unmatched"] = [out[i].get("title") for i in range(len(pubs)) if i not in taken]

    out.sort(key=_newest_first, reverse=True)   # stable: records without a day keep their order
    pending = sorted(
        ({"ref": f"doi:{w['doi']}" if ANSWERABLE_DOI_RE.fullmatch(w["doi"] or "") else f"oa:{w['openalex']}", **_record(w), "reason": why}
         for w, why in waiting),
        key=lambda p: p["ref"],
    )
    return out, pending, report


# --------------------------------------------------------------------------
# The answers of the Site tab (pure, but for the look-up it is handed)
# --------------------------------------------------------------------------


def _find_listed(out, work):
    """The index of the record of the list that is this work, or None."""
    for i, p in enumerate(out):
        if work.get("openalex") and p.get("openalex") == work["openalex"]:
            return i
        if work.get("doi") and (p.get("doi") == work["doi"] or _doi_in_url(work["doi"], p.get("url"))):
            return i
    key = _key(work["title"])
    for i, p in enumerate(out):
        other = _key(p.get("title"))
        if key and (other == key or (_ratio(key, other) >= SAME_RATIO and abs(int(p.get("year") or 0) - work["year"]) <= 1)):
            return i
    return None


def apply_answers(pubs, pending, decisions, lookup=None, pi_names=None, retry=False):
    """Carry out what the admins answered in the Site tab. Returns (new list,
    the content of the waiting file, report) and changes nothing it was given.

    pending    read_pending(...): the waiting papers and the unresolved DOIs
    decisions  read_decisions(...)
    lookup     DOI -> a work, or None when no source knows the DOI; it may
               raise Unavailable or BadData. Without one no DOI is looked up.
    pi_names   read_pi_names(...): a paper the site's tests would refuse is
               held back with the reason, whatever was answered
    retry      also ask again for the DOIs that were not found before
    """
    out = [dict(p) for p in pubs]
    report = {"accepted": [], "rejected": [], "added": [], "held": [], "unresolved": [], "unavailable": None}

    def blocked(record):
        return why_not_listable(record, pi_names) if pi_names else None

    def listed_doi(doi):
        return any(p.get("doi") == doi or _doi_in_url(doi, p.get("url")) for p in out)

    # 1. The waiting papers: "not ours" leaves, "ours" (or its DOI added) goes onto the list.
    papers = []
    for paper in pending["papers"]:
        refs = {paper["ref"]} | refs_of(paper)
        if refs & decisions["reject"]:
            report["rejected"].append(paper["title"])
            continue
        if refs & (decisions["accept"] | decisions["add"]):
            record = {k: v for k, v in paper.items() if k not in ("ref", "reason")}
            why = blocked(record)
            if why is None:
                out.append(record)
                report["accepted"].append(paper["title"])
                continue
            paper = {**paper, "reason": HELD + why}
            report["held"].append(paper["title"])
        papers.append(paper)

    # 2. The DOIs an admin added. One that is on the list or waits above needs
    # nothing; one that was not found stays in `unresolved` with the reason.
    wanted = sorted(ref[4:] for ref in decisions["add"] if ref.startswith("doi:"))
    waits = {p.get("doi") for p in papers}
    unresolved = {u["doi"]: u["reason"] for u in pending["unresolved"] if u["doi"] in wanted and not listed_doi(u["doi"])}
    todo = [d for d in wanted if d not in unresolved and d not in waits and not listed_doi(d)]
    if retry:
        todo += sorted(unresolved)
    for doi in todo[:MAX_LOOKUPS] if lookup else []:
        try:
            work = lookup(doi)
        except Unavailable as e:
            report["unavailable"] = str(e)   # nothing is recorded: the next run asks again
            break
        except BadData:
            unresolved[doi] = "the record of this DOI could not be read"
            continue
        if work is None:
            unresolved[doi] = "no paper was found under this DOI"
            continue
        i = _find_listed(out, work)
        if i is not None:
            if not out[i].get("doi") and PLAIN_DOI_RE.fullmatch(doi):
                out[i]["doi"] = doi   # the listed paper is now known by this DOI
                unresolved.pop(doi, None)
            else:
                unresolved[doi] = f"it is \"{out[i].get('title')}\" ({out[i].get('year')}), which is on the list"
            continue
        record = _record(work)
        why = blocked(record)
        if why:
            unresolved[doi] = HELD + why
            continue
        out.append(record)
        unresolved.pop(doi, None)
        report["added"].append(work["title"])

    if len(out) != len(pubs):
        out.sort(key=_newest_first, reverse=True)   # stable: records without a day keep their order
    report["unresolved"] = sorted(unresolved)
    content = {"v": 1, "papers": papers, "unresolved": [{"doi": doi, "reason": unresolved[doi]} for doi in sorted(unresolved)]}
    return out, content, report


# --------------------------------------------------------------------------
# The run
# --------------------------------------------------------------------------


def write_json(path, data, newline=True):
    path = Path(path)
    tmp = path.with_name(path.name + ".tmp")
    tmp.write_text(_json_text(data, newline), encoding="utf-8")
    os.replace(tmp, path)


def _json_text(data, newline=True):
    return json.dumps(data, indent=2, ensure_ascii=False) + ("\n" if newline else "")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Refresh the publication list from ORCID and OpenAlex.")
    ap.add_argument("--dry-run", action="store_true", help="report what would change, write nothing")
    ap.add_argument("--seed", action="store_true", help="the first run: new papers go on however many they are, without a first-seen date")
    ap.add_argument("--apply-only", action="store_true",
                    help="the hourly part: carry out the answers of the Site tab and read no source, unless a DOI was added")
    ap.add_argument("--fixture", metavar="DIR", help="read saved answers from DIR instead of the network")
    ap.add_argument("--save", metavar="DIR", help="also save the answers of the two sources into DIR")
    ap.add_argument("--repo", default=str(REPO), help="repo root (default: the repo this script sits in)")
    args = ap.parse_args(argv)

    repo = Path(args.repo).resolve()
    data = repo / "src" / "data"
    output, seen_path, pending_path = data / OUTPUT.name, data / SEEN.name, data / PENDING.name
    sources = FixtureSources(args.fixture) if args.fixture else HttpSources()
    what = "Answers about publications not carried out" if args.apply_only else "Publications not refreshed"
    raw_orcid = raw_works = raw_ids = None
    try:
        pubs = json.loads(output.read_text(encoding="utf-8"))
        if not isinstance(pubs, list) or not all(isinstance(p, dict) and p.get("title") and isinstance(p.get("year"), int) for p in pubs):
            raise BadData(f"{output.name} is not a list of records")
        pi_names = read_pi_names(repo)
        decisions = read_decisions(data / DECISIONS.name)
        old_pending = read_pending(pending_path)
        if args.apply_only:
            merged, waiting, report = pubs, old_pending["papers"], None
        else:
            orcid = read_pi_orcid(repo)
            raw_orcid = sources.orcid_works(orcid)
            raw_works = sources.openalex_works(orcid)
            orcid_works = read_orcid(raw_orcid)
            works = read_openalex(raw_works)
            # Listed papers that carry an OpenAlex id and did not come with the PI's works.
            got = {w["openalex"] for w in works}
            missing = sorted({p["openalex"] for p in pubs if OPENALEX_ID_RE.fullmatch(str(p.get("openalex") or "")) and p["openalex"] not in got})[:100]
            raw_ids = sources.openalex_by_id(missing) if missing else None
            if raw_ids is not None:
                works += read_openalex(raw_ids, expect_all=False)
            merged, waiting, report = merge(pubs, works, orcid_works, read_team(repo), decisions, seed=args.seed, pi_names=pi_names)
        # The answers of the Site tab. The daily run also asks again for the DOIs nobody knew.
        new_pubs, new_pending, applied = apply_answers(
            merged, {"papers": waiting, "unresolved": old_pending["unresolved"]}, decisions,
            lookup=lambda doi: lookup_doi(sources, doi), pi_names=pi_names, retry=not args.apply_only)
    except Unavailable as e:
        annotate("warning", f"{what}, a source could not be reached — {e}")
        return 0
    except (BadData, OSError, ValueError) as e:
        annotate("error", f"{what} — {e}")
        return 1

    if args.save and raw_orcid is not None:
        save = Path(args.save)
        save.mkdir(parents=True, exist_ok=True)
        write_json(save / "orcid.json", raw_orcid)
        write_json(save / "openalex.json", raw_works)
        if raw_ids is not None:
            write_json(save / "openalex-ids.json", raw_ids)

    for title in applied["accepted"]:
        print(f"added, an admin said it is ours: {title}")
    for title in applied["added"]:
        print(f"added by its DOI: {title}")
    for title in applied["rejected"]:
        print(f"left out, an admin said it is not ours: {title}")
    for title in applied["held"]:
        print(f"held back although an admin said it is ours: {title}")
    for item in new_pending["unresolved"]:
        print(f"DOI not resolved: {item['doi']} — {item['reason']}")
    if applied["unavailable"]:
        annotate("warning", f"A DOI an admin added could not be looked up, a source did not answer — {applied['unavailable']}; the next run asks again")
    answers = (
        f"{len(applied['accepted'])} added on an admin's word, {len(applied['added'])} added by DOI, "
        f"{len(applied['rejected'])} left out, {len(new_pending['papers'])} waiting, {len(new_pending['unresolved'])} DOI(s) not resolved"
    )
    prefix = "Dry run — nothing written. " if args.dry_run else ""

    if args.apply_only:
        pubs_changed = new_pubs != pubs
        pending_text = _json_text(new_pending)
        had = pending_path.read_text(encoding="utf-8") if pending_path.is_file() else None
        pending_changed = had != pending_text and not (had is None and not new_pending["papers"] and not new_pending["unresolved"])
        if not pubs_changed and not pending_changed:
            annotate("notice", f"{prefix}No answer about publications to carry out ({len(new_pending['papers'])} waiting)")
            return 0
        if args.dry_run:
            annotate("notice", f"{prefix}Answers about publications: {answers}")
            return 0
        if len(new_pubs) < len(pubs):
            annotate("error", f"{what} — the new list is shorter than the old one, which must never happen")
            return 1
        if pubs_changed:
            write_json(output, new_pubs, newline=False)
        if pending_changed:
            write_json(pending_path, new_pending)
        annotate("notice", f"Answers about publications carried out: {answers}")
        if pubs_changed:
            update_seen(new_pubs, seen_path)
        return 0

    before, after = sum(int(p.get("citations") or 0) for p in pubs), sum(int(p.get("citations") or 0) for p in new_pubs)
    for old, new in report["replaced"]:
        print(f"preprint became its article: {old!r} -> {new!r}")
    for title in report["added"]:
        print(f"added: {title}")
    for item in new_pending["papers"]:
        print(f"waits: {item['title']} — {item['reason']}")
    for title in report["dropped"]:
        print(f"left out, a preprint of a listed article: {title}")
    for title in report["unmatched"]:
        print(f"not found in OpenAlex, kept as it is: {title}")
    added = len(report["added"]) + len(applied["accepted"]) + len(applied["added"])
    summary = (
        f"{len(pubs)} listed, {report['matched']} found in OpenAlex ({len(works)} works, {len(orcid_works)} in the ORCID record), "
        f"{added} added, {len(new_pending['papers'])} waiting, {len(report['replaced'])} preprint(s) became articles; "
        f"citations {before} -> {after}"
    )
    if new_pending["unresolved"]:
        summary += f"; {len(new_pending['unresolved'])} added DOI(s) not resolved"
    if args.dry_run:
        annotate("notice", f"Dry run — nothing written. {summary}")
        return 0
    if len(new_pubs) < len(pubs):
        annotate("error", "Publications not refreshed — the new list is shorter than the old one, which must never happen")
        return 1

    # The list as the Scholar job wrote it: two spaces, no new line at the end.
    write_json(output, new_pubs, newline=False)
    write_json(pending_path, new_pending)
    annotate("notice", f"Publications refreshed: {summary}")
    update_seen(new_pubs, seen_path, seed=args.seed)
    return 0


if __name__ == "__main__":
    sys.exit(main())
