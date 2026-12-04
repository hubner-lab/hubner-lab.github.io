"""
The answers about publications in the members sync: what an admin answered in
the Site tab of /members (the `pub_decisions` collection) becomes
src/data/publications-decisions.json. Pure: it validates, renders and plans;
members_sync.py fetches the documents and carries the plan out.

An answer is one of four kinds: `accept` ("ours": a waiting paper goes onto
the list), `reject` ("not ours": it is left out for good), `add` (a paper
named by its DOI goes onto the list) and `hide` (a listed paper is not shown).
The file is {"v": 1, "accept": [...], "reject": [...], "add": [...],
"hide": [...]}: the references of each kind, sorted, with no time and no
label, so the same answers always give the same bytes. scripts/publications.py
reads the first three (--apply-only, run by the same job right after this
one), and the site reads `hide` when it is built. See docs/members-sync.md.
"""

import hashlib
import json
import re

from portal_rest import Invalid, Plan, _clean_text, decode_fields, doc_id, write_atomic

MAX_REMOVALS = 2  # more answers than this taken back in one run needs --allow-shrink

KINDS = ("accept", "reject", "add", "hide")
# The letter an id starts with: an answer to a waiting paper, an added DOI, a hidden paper.
PREFIX = {"accept": "p", "reject": "p", "add": "a", "hide": "h"}
ID_RE = re.compile(r"^[pah]-[0-9a-f]{20}$")
# What an answer may point at, as validDecision of firebase/firestore.rules.
REF_RE = {
    "accept": re.compile(r'^(doi:10[.][0-9]{4,9}/[^ "<>]{1,200}|oa:W[0-9]{1,15})$'),
    "reject": re.compile(r'^(doi:10[.][0-9]{4,9}/[^ "<>]{1,200}|oa:W[0-9]{1,15})$'),
    "add": re.compile(r'^doi:10[.][0-9]{4,9}/[^ "<>]{1,200}$'),
    "hide": re.compile(r"^t:[a-z0-9]{1,300}$"),
}
REF_MAX = 320
TITLE_MAX = 300


def decision_id(kind, ref):
    """The id of the document that holds this answer: the letter of its kind
    and the first 20 hex of the SHA-256 of its reference. `accept` and `reject`
    share the letter, so a paper has one answer at a time."""
    return f"{PREFIX[kind]}-{hashlib.sha256(ref.encode('utf-8')).hexdigest()[:20]}"


def validate_decision(doc_ident, fields):
    """Re-check a decoded `pub_decisions` document. Returns (kind, ref).
    Keys the contract does not name are not read."""
    if fields.get("v") != 1 or type(fields.get("v")) is not int:
        raise Invalid("unsupported schema version v")
    kind = fields.get("kind")
    if kind not in KINDS:
        raise Invalid("unknown kind")
    ref = fields.get("ref")
    if not isinstance(ref, str) or len(ref) > REF_MAX or not REF_RE[kind].fullmatch(ref):
        raise Invalid(f"ref is not what an answer of the kind '{kind}' points at")
    # One spelling of a DOI: no white space, no capital letter.
    if re.search(r"\s", ref) or (not ref.startswith("oa:") and ref != ref.lower()):
        raise Invalid("ref holds white space or a capital letter")
    _clean_text("ref", ref)
    title = fields.get("title")
    if not isinstance(title, str) or len(title) > TITLE_MAX or re.search(r"[\n\r\t]", title):
        raise Invalid(f"title is not one line of at most {TITLE_MAX} characters")
    _clean_text("title", title)
    if not isinstance(doc_ident, str) or not ID_RE.fullmatch(doc_ident) or doc_ident != decision_id(kind, ref):
        raise Invalid("the id does not belong to this kind and reference")
    return kind, ref


def render(entries):
    """The file for a set of (kind, ref): sorted keys and lists, two spaces, a new line at the end."""
    content = {"v": 1, **{kind: sorted(ref for k, ref in entries if k == kind) for kind in KINDS}}
    return (json.dumps(content, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8")


def read_file(path):
    """The (kind, ref) pairs a decisions file holds. A missing or unreadable
    file, or one of another shape, holds none: the job writes it whole."""
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return set()
    out = set()
    if isinstance(data, dict):
        for kind in KINDS:
            refs = data.get(kind)
            if isinstance(refs, list):
                out.update((kind, ref) for ref in refs if isinstance(ref, str) and REF_RE[kind].fullmatch(ref))
    return out


def plan(docs, repo, allow_shrink):
    """The plan for src/data/publications-decisions.json, from the listed
    `pub_decisions` documents."""
    p = Plan("answer about a publication")
    path = repo / "src" / "data" / "publications-decisions.json"

    # 1. Decode and validate every document in memory.
    fetched = set()   # every id the collection holds, valid or not
    answers = {}      # id -> (kind, ref)
    for doc in docs:
        try:
            ident = doc_id(doc)
        except Invalid as e:
            p.skipped.append(("?", str(e)))
            continue
        fetched.add(ident)
        try:
            answers[ident] = validate_decision(ident, decode_fields(doc))
        except Invalid as e:
            p.skipped.append((ident, str(e)))

    old = read_file(path)
    old_ids = {decision_id(kind, ref): (kind, ref) for kind, ref in old}

    # 2. Guards. An empty collection is what a wrong project or an emptied
    # database looks like, and also what taking the last answer back looks
    # like. Up to MAX_REMOVALS answers go without a question, an empty read
    # included (as for the news posts): an admin must be able to undo an answer
    # from the portal alone, and what a wrong project could do this way is show
    # two hidden papers again until the next good run. More needs --allow-shrink.
    gone = [ident for ident in old_ids if ident not in fetched]
    if len(gone) > MAX_REMOVALS and not allow_shrink:
        if not fetched:
            p.refused = (f"Firestore returned 0 answers about publications while the file holds {len(old)}; refusing to "
                         "drop them (rerun with --allow-shrink if they were all taken back on purpose)")
        else:
            p.refused = (f"{len(gone)} answers about publications would be dropped (limit {MAX_REMOVALS}); "
                         "rerun with --allow-shrink if this is intended")
        return p

    # 3. The file: every valid answer, and for a document that failed its check
    # the answer the file held under its id, so one bad document changes nothing.
    entries = set(answers.values())
    entries.update(pair for ident, pair in old_ids.items() if ident in fetched and ident not in answers)
    if not entries and not path.is_file():
        return p  # nothing was ever answered: no file is made for it
    text = render(entries)
    if path.is_file() and path.read_bytes() == text:
        p.notice = f"Fetched {len(docs)} answer(s) about publications, no changes"
        return p
    p.ops.append(("write", "src/data/publications-decisions.json", lambda: write_atomic(path, text)))
    p.notice = (f"Fetched {len(docs)} answer(s) about publications: "
                f"{len(entries - old)} new or changed, {len(gone)} taken back")
    return p
