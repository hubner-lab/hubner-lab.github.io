"""Builds saved Firestore REST responses for the members-sync tests.

`python3 tests/sync/make_fixtures.py` regenerates tests/sync/fixtures/ (the
committed base set: four cards over two pages, two with photos, one of them
still in the old 16-field shape; three news posts over two pages; the shared
facts and the page texts; and four answers about publications). The tests
import `build()`, `build_news()`, `build_site()` and `build_decisions()` and
write their own variants into temporary directories.
"""

import base64
import hashlib
import json
import random
import sys
from pathlib import Path

PROJECT = "demo-members"
DOCS = f"projects/{PROJECT}/databases/(default)/documents"


def jpeg(side=640, seed=1, extra=2000):
    """A JPEG-shaped blob: SOI, JFIF, a comment, SOF0 with the given size, SOS, EOI.
    The sync reads only the header, so no real image data is needed."""
    rnd = random.Random(seed)
    comment = bytes(rnd.randrange(32, 127) for _ in range(extra))
    sof = b"\xff\xc0" + (11).to_bytes(2, "big") + b"\x08" + side.to_bytes(2, "big") + side.to_bytes(2, "big") + b"\x01\x01\x11\x00"
    return (
        b"\xff\xd8"
        + b"\xff\xe0" + (16).to_bytes(2, "big") + b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
        + b"\xff\xfe" + (len(comment) + 2).to_bytes(2, "big") + comment
        + sof
        + b"\xff\xda" + (8).to_bytes(2, "big") + b"\x01\x01\x00\x00\x3f\x00"
        + bytes(rnd.randrange(256) for _ in range(64))
        + b"\xff\xd9"
    )


def enc(value):
    if isinstance(value, bool):
        return {"booleanValue": value}
    if value is None:
        return {"nullValue": None}
    if isinstance(value, int):
        return {"integerValue": str(value)}
    if isinstance(value, bytes):
        return {"bytesValue": base64.b64encode(value).decode()}
    if isinstance(value, list):
        return {"arrayValue": {"values": [enc(v) for v in value]} if value else {}}
    if isinstance(value, dict):
        return {"mapValue": {"fields": {k: enc(v) for k, v in value.items()}}}
    return {"stringValue": value}


def rev_of(content):
    return hashlib.sha256(json.dumps(content, sort_keys=True, separators=(",", ":")).encode()).hexdigest()[:16]


# The five fields a card held before it was trimmed, with the values of an empty form.
LEGACY = {"alumni": False, "website": "", "linkedin": "", "yearLeft": None, "currentPosition": ""}


def spec(uid, slug, name, role, group, **kw):
    """One published card. `role` is a job title of the person's own, empty for most.
    kw overrides any field; `photo` is a JPEG side (or None); `legacy` (a dict, may be
    empty) makes it a document of the old 16-field shape, with these values over LEGACY."""
    photo = kw.pop("photo", None)
    legacy = kw.pop("legacy", None)
    fields = {
        "name": name, "role": role, "group": group, "bio": "", "interests": "",
        "email": "", "orcid": "", "scholar": "", "github": "", "yearJoined": None, "photoRev": "",
    }
    if legacy is not None:
        fields.update({**LEGACY, **legacy})
    fields.update({k: v for k, v in kw.items() if k in fields})
    photo_bytes = kw.get("photo_bytes")
    if photo is not None and photo_bytes is None:
        photo_bytes = jpeg(photo, seed=sum(uid.encode()))
    if photo_bytes is not None and "photoRev" not in kw:
        fields["photoRev"] = hashlib.sha256(photo_bytes).hexdigest()[:16]
    meta = {"v": 1, "slug": slug, "rev": rev_of(fields), "order": kw.get("order"), "publishedAt": None}
    meta.update({k: v for k, v in kw.items() if k in meta})
    return {"uid": uid, "fields": {**fields, **meta}, "photo_bytes": photo_bytes, "photo_rev": kw.get("photo_doc_rev")}


def base_specs():
    return [
        spec("uidJane0000000000000000001", "jane-doe", "Jane Doe", "", "phd", bio="Studies wild barley.",
             interests="wild barley, local adaptation", email="jane@example.org", orcid="0000-0001-2345-6789",
             scholar="AbCdEfGhIjKl", github="janedoe", yearJoined=2023, order=3, photo=640),
        # Written by the old form: a title typed as text, and the five fields that left the card.
        spec("uidJohn0000000000000000002", "john-roe", "John Roe", "Research Assistant", "staff", yearJoined=2018,
             legacy={"alumni": True, "yearLeft": 2022, "currentPosition": "Analyst, Example Ltd",
                     "website": "https://example.org/john", "linkedin": "john-roe"}),
        spec("uidAna00000000000000000003", "ana-lopez", "Ana López", "", "postdoc", yearJoined=2024, photo=512),
        spec("uidKim00000000000000000004", "kim-park", "Kim Park", "", "msc", interests=" soil ,, microbes "),
    ]


def doc_of(s):
    return {"name": f"{DOCS}/published/{s['uid']}", "fields": {k: enc(v) for k, v in s["fields"].items()},
            "createTime": "2026-11-01T10:00:00Z", "updateTime": "2026-11-01T10:00:00Z"}


def photo_doc_of(s):
    rev = s["photo_rev"] or s["fields"]["photoRev"]
    return {"name": f"{DOCS}/published_photos/{s['uid']}",
            "fields": {"data": enc(s["photo_bytes"]), "rev": enc(rev), "w": enc(640), "h": enc(640),
                       "updatedAt": {"timestampValue": "2026-11-01T10:00:00Z"}}}


def build(directory, specs=None, pages=None):
    """Write published.json, published.page2.json, ... and published_photos.<uid>.json.
    `pages` is a list of lists of specs; default: two per page."""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    for old in directory.glob("published*.json"):  # the cards and their photos; the news files stay
        old.unlink()
    specs = base_specs() if specs is None else specs
    if pages is None:
        pages = [specs[i:i + 2] for i in range(0, len(specs), 2)] or [[]]
    for n, page in enumerate(pages, start=1):
        body = {"documents": [doc_of(s) for s in page]} if page else {}
        if n < len(pages):
            body["nextPageToken"] = f"page{n + 1}"
        name = "published.json" if n == 1 else f"published.page{n}.json"
        (directory / name).write_text(json.dumps(body, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    for s in (s for page in pages for s in page):
        if s["photo_bytes"] is not None:
            (directory / f"published_photos.{s['uid']}.json").write_text(
                json.dumps(photo_doc_of(s), indent=2) + "\n", encoding="utf-8")


# ---------------------------------------------------------------------------
# News posts: the `news_published` collection
# ---------------------------------------------------------------------------

NEWS_KEYS = ("title", "date", "summary", "tags", "body")


def news_spec(post_id, slug, title, day, body, **kw):
    """One published news post. kw overrides any field of the document; a key
    given as None is left out of it."""
    content = {"title": title, "date": day, "summary": "", "tags": "", "body": body}
    content.update({k: v for k, v in kw.items() if k in content})
    fields = {**content, "v": 1, "slug": slug, "rev": rev_of(content)}
    fields.update({k: v for k, v in kw.items() if k not in content})
    return {"id": post_id, "fields": {k: v for k, v in fields.items() if v is not None}}


def base_news_specs():
    return [
        news_spec("postAaaaaaaaaaaaaaaa01", "2026-11-02-field-season", "Field season is over", "2026-11-02",
                  "We are back from the field.\n\nThe collection of *Hordeum spontaneum* grew by 212 accessions.",
                  summary="Four weeks, nine sites, 212 new accessions.", tags="field work, wild barley"),
        news_spec("postBbbbbbbbbbbbbbbb02", "2026-11-20-open-position", "PhD position open", "2026-11-20",
                  "We are looking for a PhD student.\n\n- start: spring 2027\n- write to [the lab](/contact/)"),
        news_spec("postCcccccccccccccccc03", "2026-12-01-seminar", "Seminar: genomics of adaptation", "2026-12-01",
                  "The seminar is on **Thursday** at 14:00.", tags="seminar"),
    ]


def news_doc_of(s):
    fields = {k: enc(v) for k, v in s["fields"].items()}
    fields["publishedAt"] = {"timestampValue": "2026-12-01T10:00:00Z"}
    return {"name": f"{DOCS}/news_published/{s['id']}", "fields": fields,
            "createTime": "2026-12-01T10:00:00Z", "updateTime": "2026-12-01T10:00:00Z"}


def build_news(directory, specs=None, pages=None):
    """Write news_published.json, news_published.page2.json, ... `pages` is a
    list of lists of specs; default: two per page."""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    for old in directory.glob("news_published*.json"):
        old.unlink()
    specs = base_news_specs() if specs is None else specs
    if pages is None:
        pages = [specs[i:i + 2] for i in range(0, len(specs), 2)] or [[]]
    for n, page in enumerate(pages, start=1):
        body = {"documents": [news_doc_of(s) for s in page]} if page else {}
        if n < len(pages):
            body["nextPageToken"] = f"page{n + 1}"
        name = "news_published.json" if n == 1 else f"news_published.page{n}.json"
        (directory / name).write_text(json.dumps(body, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


# ---------------------------------------------------------------------------
# Site documents: `site/facts`
# ---------------------------------------------------------------------------


def base_facts():
    """The content of site/facts as the form writes it (without v, rev and the time)."""
    return {
        "name": "Hübner Lab",
        "title": "Hübner Lab | Evolutionary and landscape genomics",
        "description": "Hübner Lab: evolutionary and landscape genomics at Tel-Hai College and Migal.",
        "nav": ["Research", "Team", "Publications", "News", "Contact"],
        "piName": "Sariel Hübner", "piTitle": "Associate Professor", "piEmail": "pi@example.org",
        "address": ["Migal – Galilee Research Institute", "2 Hamaarag St.", "Kiryat Shmona 1101600", "Israel"],
        "city": "Kiryat Shmona, Israel",
        "affiliations": [
            {"name": "Tel-Hai College", "short": "", "url": "https://www.tel-hai.ac.il"},
            {"name": "Migal – Galilee Research Institute", "short": "Migal", "url": "https://www.migal.org.il"},
        ],
        "funders": [],
        "joinEnabled": False, "joinTitle": "Join the lab", "joinText": "We welcome enquiries from students and postdocs.",
        "labAuthors": "",
    }


def base_texts():
    """The content of site/texts as the form writes it (without v, rev and the time)."""
    long = ("How do populations diverge into distinct species? We investigate the genomic architecture of reproductive "
            "isolation, admixture barriers and chromosomal rearrangements in *Hordeum spontaneum*.")
    question = lambda title: {"title": title, "text": long, "species": ["Hordeum spontaneum", "Helianthus annuus"]}  # noqa: E731
    return {
        "heroTitle": "Evolutionary and landscape genomics",
        "heroTag": "Decoding the genomic basis of plant adaptation, speciation, and domestication.",
        "missionTitle": "Understanding how plants adapt and diversify across landscapes",
        "missionText": "Our research integrates population genomics, landscape ecology, and quantitative genetics.",
        "researchTitle": "The genomics of plant evolution",
        "researchLead": "We study how selection, drift, gene flow, and the environment shape genetic variation.",
        "questions": [question("Speciation"), question("Adaptation"), question("Domestication")],
        "systems": [
            {"name": "Wild barley", "latin": "Hordeum spontaneum"},
            {"name": "Wild emmer wheat", "latin": ""},
            {"name": "Sunflower", "latin": "Helianthus annuus"},
        ],
    }


def site_doc(name, content, **over):
    """The saved response for the document site/<name>. `over` replaces any field,
    `v` and `rev` included; a key given as None is left out."""
    fields = {**content, "v": 1, "rev": rev_of(content), **over}
    encoded = {k: enc(v) for k, v in fields.items() if v is not None}
    encoded["updatedAt"] = {"timestampValue": "2026-12-01T10:00:00Z"}
    return {"name": f"{DOCS}/site/{name}", "fields": encoded,
            "createTime": "2026-12-01T10:00:00Z", "updateTime": "2026-12-01T10:00:00Z"}


def build_site(directory, **docs):
    """Write site.<name>.json for every document given (`facts=...`, `texts=...`); a name given
    as None, or not given, has no file: the document does not exist."""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    for old in directory.glob("site.*.json"):
        old.unlink()
    for name, doc in docs.items():
        if doc is not None:
            (directory / f"site.{name}.json").write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


# ---------------------------------------------------------------------------
# Answers about publications: the `pub_decisions` collection
# ---------------------------------------------------------------------------

DECISION_LETTER = {"accept": "p", "reject": "p", "add": "a", "hide": "h"}


def decision_id(kind, ref):
    return f"{DECISION_LETTER.get(kind, 'p')}-{hashlib.sha256(str(ref).encode('utf-8')).hexdigest()[:20]}"


def decision_spec(kind, ref, title="A paper", **over):
    """One answer. `over` replaces any field of the document, or its id (`id=`);
    a key given as None is left out."""
    ident = over.pop("id", None) or decision_id(kind, ref)
    fields = {"v": 1, "kind": kind, "ref": ref, "title": title, **over}
    return {"id": ident, "fields": {k: v for k, v in fields.items() if v is not None}}


def base_decision_specs():
    return [
        decision_spec("accept", "doi:10.1186/s13059-026-04315-4", "A paper that is ours"),
        decision_spec("reject", "oa:W3048553132", "Bioacoustics for detection of wood-boring insect pests."),
        decision_spec("add", "doi:10.1093/jxb/erag141", "10.1093/jxb/erag141"),
        decision_spec("hide", "t:hybridizationandextinction", "Hybridization and extinction"),
    ]


def decision_doc_of(s):
    fields = {k: enc(v) for k, v in s["fields"].items()}
    fields["decidedAt"] = {"timestampValue": "2026-12-04T10:00:00Z"}
    return {"name": f"{DOCS}/pub_decisions/{s['id']}", "fields": fields,
            "createTime": "2026-12-04T10:00:00Z", "updateTime": "2026-12-04T10:00:00Z"}


def build_decisions(directory, specs=None, pages=None):
    """Write pub_decisions.json, pub_decisions.page2.json, ... `pages` is a list
    of lists of specs; default: three per page."""
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    for old in directory.glob("pub_decisions*.json"):
        old.unlink()
    specs = base_decision_specs() if specs is None else specs
    if pages is None:
        pages = [specs[i:i + 3] for i in range(0, len(specs), 3)] or [[]]
    for n, page in enumerate(pages, start=1):
        body = {"documents": [decision_doc_of(s) for s in page]} if page else {}
        if n < len(pages):
            body["nextPageToken"] = f"page{n + 1}"
        name = "pub_decisions.json" if n == 1 else f"pub_decisions.page{n}.json"
        (directory / name).write_text(json.dumps(body, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


if __name__ == "__main__":
    out = Path(__file__).resolve().parent / "fixtures"
    build(out)
    build_news(out)
    build_site(out, facts=site_doc("facts", base_facts()), texts=site_doc("texts", base_texts()))
    build_decisions(out)
    print(f"wrote {len(list(out.glob('*.json')))} fixture files to {out}", file=sys.stderr)
