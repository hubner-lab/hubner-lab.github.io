"""Tests for the hourly part of scripts/publications.py (`--apply-only`): the
answers an admin gave in the Site tab of /members are carried out.
Run: python3 -m unittest discover -s tests/publications -v

The first group holds each rule of apply_answers on made-up papers; the second
reads the two saved answers for a real DOI (fixtures/doi/, as OpenAlex and
doi.org gave them on 2026-12-04, cut down to what the script reads); the third
runs the script itself over a temporary repository.
"""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import publications as pb  # noqa: E402
from test_publications import REAL, RepoCase, rec, run, work  # noqa: E402

DOI_ANSWERS = Path(__file__).resolve().parent / "fixtures" / "doi"
PI = ("hubner", {pb.name_key(n) for n in ("Sariel Hübner", "S Hübner", "Evgenii Potapenko")})
WHY_WAITS = "it is not in the PI's ORCID record and no other lab member is among its authors"


def waiting(n, title, year=2020, **more):
    """A paper as the waiting file holds one."""
    return {"ref": f"doi:10.1000/w{n}", "year": year, "title": title, "authors": "Sariel Hübner and A Stranger", "venue": "Journal of Works",
            "url": f"https://doi.org/10.1000/w{n}", "citations": 5, "doi": f"10.1000/w{n}", "openalex": f"W{n}", "reason": WHY_WAITS, **more}


def answers(**kinds):
    return {"accept": set(), "reject": set(), "add": set(), **{k: set(v) for k, v in kinds.items()}}


def pending(papers=(), unresolved=()):
    return {"papers": list(papers), "unresolved": [{"doi": d, "reason": why} for d, why in unresolved]}


class Lookup:
    """A look-up that answers from a dict and remembers what it was asked."""

    def __init__(self, known=None):
        self.known = known or {}
        self.asked = []

    def __call__(self, doi):
        self.asked.append(doi)
        found = self.known.get(doi)
        if isinstance(found, Exception):
            raise found
        return found


class TestApply(unittest.TestCase):
    PUBS = [rec("An old paper", year=2019, url="https://example.org/old"), rec("An older paper", year=2012, url="https://doi.org/10.1000/listed")]

    def apply(self, papers=(), unresolved=(), lookup=None, pubs=None, retry=False, **kinds):
        return pb.apply_answers(self.PUBS if pubs is None else pubs, pending(papers, unresolved), answers(**kinds), lookup=lookup, pi_names=PI, retry=retry)

    def test_without_an_answer_nothing_changes(self):
        paper = waiting(1, "Waiting paper")
        out, content, report = self.apply([paper], lookup=Lookup())
        self.assertEqual(out, self.PUBS)
        self.assertEqual(content, {"v": 1, "papers": [paper], "unresolved": []})
        self.assertEqual(report, {"accepted": [], "rejected": [], "added": [], "held": [], "unresolved": [], "unavailable": None})

    def test_ours_puts_the_paper_onto_the_list_as_a_plain_record(self):
        paper = waiting(1, "Waiting paper", year=2015)
        for ref in ("doi:10.1000/w1", "oa:W1"):
            out, content, report = self.apply([paper], accept=[ref])
            self.assertEqual([p["title"] for p in out], ["An old paper", "Waiting paper", "An older paper"], ref)   # by year, newest first
            self.assertEqual(out[1], {k: v for k, v in paper.items() if k not in ("ref", "reason")})
            self.assertEqual((content["papers"], report["accepted"]), ([], ["Waiting paper"]))
        self.assertEqual(len(self.PUBS), 2, "the list it was given changed")

    def test_not_ours_takes_the_paper_out_of_the_waiting_file_and_leaves_the_list(self):
        out, content, report = self.apply([waiting(1, "Waiting paper"), waiting(2, "Another one")], reject=["oa:W1"])
        self.assertEqual(out, self.PUBS)
        self.assertEqual(([p["title"] for p in content["papers"]], report["rejected"]), (["Another one"], ["Waiting paper"]))

    def test_an_added_doi_is_looked_up_and_its_paper_goes_onto_the_list(self):
        lookup = Lookup({"10.1000/w7": work(7, "A paper added by hand", year=2024)})
        out, content, report = self.apply(lookup=lookup, add=["doi:10.1000/w7"])
        self.assertEqual(lookup.asked, ["10.1000/w7"])
        self.assertEqual(out[0], {"year": 2024, "title": "A paper added by hand", "authors": "Sariel Hübner and Someone Else", "venue": "Journal of Works",
                                  "url": "https://doi.org/10.1000/w7", "citations": 50, "doi": "10.1000/w7", "openalex": "W7"})
        self.assertEqual((content["unresolved"], report["added"]), ([], ["A paper added by hand"]))
        # the next run finds the DOI on the list and asks nobody
        again = Lookup()
        self.assertEqual(self.apply(pubs=out, lookup=again, add=["doi:10.1000/w7"])[0], out)
        self.assertEqual(again.asked, [])

    def test_a_doi_nobody_knows_is_unresolved_and_only_the_daily_run_asks_again(self):
        out, content, report = self.apply(lookup=Lookup(), add=["doi:10.1000/nobody"])
        self.assertEqual(out, self.PUBS)
        self.assertEqual(content["unresolved"], [{"doi": "10.1000/nobody", "reason": "no paper was found under this DOI"}])
        hourly = Lookup()
        again = self.apply(unresolved=[("10.1000/nobody", "no paper was found under this DOI")], lookup=hourly, add=["doi:10.1000/nobody"])
        self.assertEqual((hourly.asked, again[1]), ([], content), "the hourly run asked again, or the file changed")
        daily = Lookup({"10.1000/nobody": work(9, "Found at last", year=2026)})
        out, content, report = self.apply(unresolved=[("10.1000/nobody", "no paper was found under this DOI")], lookup=daily, retry=True, add=["doi:10.1000/nobody"])
        self.assertEqual((daily.asked, content["unresolved"], report["added"]), (["10.1000/nobody"], [], ["Found at last"]))

    def test_a_source_that_does_not_answer_records_nothing_and_ends_the_look_ups(self):
        lookup = Lookup({"10.1000/a": pb.Unavailable("HTTP 429 from api.openalex.org"), "10.1000/b": work(2, "Second")})
        out, content, report = self.apply(lookup=lookup, add=["doi:10.1000/a", "doi:10.1000/b"])
        self.assertEqual((out, content["unresolved"], lookup.asked), (self.PUBS, [], ["10.1000/a"]))
        self.assertEqual(report["unavailable"], "HTTP 429 from api.openalex.org")

    def test_an_answer_that_cannot_be_read_is_unresolved(self):
        out, content, report = self.apply(lookup=Lookup({"10.1000/a": pb.BadData("no title")}), add=["doi:10.1000/a"])
        self.assertEqual(content["unresolved"], [{"doi": "10.1000/a", "reason": "the record of this DOI could not be read"}])

    def test_at_most_three_dois_are_looked_up_in_a_run_and_new_ones_come_first(self):
        self.assertEqual(pb.MAX_LOOKUPS, 3)
        lookup = Lookup()
        add = [f"doi:10.1000/n{n}" for n in range(1, 6)]
        out, content, report = self.apply(unresolved=[("10.1000/n1", "no paper was found under this DOI")], lookup=lookup, retry=True, add=add)
        self.assertEqual(lookup.asked, ["10.1000/n2", "10.1000/n3", "10.1000/n4"])
        self.assertEqual([u["doi"] for u in content["unresolved"]], ["10.1000/n1", "10.1000/n2", "10.1000/n3", "10.1000/n4"])

    def test_a_doi_that_is_on_the_list_or_waits_is_not_looked_up(self):
        lookup = Lookup()
        pubs = self.PUBS + [rec("With a stored DOI", doi="10.1000/stored")]
        out, content, report = self.apply([waiting(1, "Waiting paper")], lookup=lookup, pubs=pubs,
                                          add=["doi:10.1000/stored", "doi:10.1000/listed", "doi:10.1000/w1"])
        self.assertEqual(lookup.asked, [])
        # the DOI of a waiting paper says "ours" as well
        self.assertEqual((report["accepted"], content["papers"]), (["Waiting paper"], []))

    def test_a_doi_of_a_listed_paper_is_stored_on_it_or_named_as_listed(self):
        same = work(8, "An old paper", year=2019, doi="10.1000/other")
        out, content, report = self.apply(lookup=Lookup({"10.1000/other": same}), add=["doi:10.1000/other"])
        self.assertEqual((len(out), out[0].get("doi"), content["unresolved"]), (2, "10.1000/other", []))
        pubs = [rec("An old paper", year=2019, doi="10.1000/first")]
        out, content, report = self.apply(lookup=Lookup({"10.1000/other": same}), pubs=pubs, add=["doi:10.1000/other"])
        self.assertEqual(out, pubs)
        self.assertEqual(content["unresolved"], [{"doi": "10.1000/other", "reason": 'it is "An old paper" (2019), which is on the list'}])

    def test_an_answer_that_was_taken_back_leaves_no_unresolved_doi_behind(self):
        out, content, report = self.apply(unresolved=[("10.1000/gone", "no paper was found under this DOI")], lookup=Lookup())
        self.assertEqual(content["unresolved"], [])

    def test_a_paper_the_sites_tests_would_refuse_is_held_back_with_the_reason(self):
        # no author: the Publications page has a test that every paper names one
        nobody = waiting(1, "Nobody wrote this", authors="")
        out, content, report = self.apply([nobody], accept=["oa:W1"])
        self.assertEqual((out, report["held"]), (self.PUBS, ["Nobody wrote this"]))
        self.assertEqual(content["papers"][0]["reason"], "it cannot go onto the list by itself: its record names no author")
        # carried out again, the file is the same
        self.assertEqual(self.apply(content["papers"], accept=["oa:W1"])[1], content)
        # a spelling of the PI's name the site does not know
        odd = work(3, "Spelled another way", authors=("Sarri Hübner", "Someone Else"))
        out, content, report = self.apply(lookup=Lookup({"10.1000/w3": odd}), add=["doi:10.1000/w3"])
        self.assertEqual(out, self.PUBS)
        self.assertIn('spells the name of the PI in a way the site does not know ("Sarri Hübner")', content["unresolved"][0]["reason"])

    def test_a_doi_the_page_could_not_link_is_not_stored_and_is_still_found_on_the_list(self):
        doi = "10.1000/odd[1]+2"
        found = {**work(4, "An odd DOI"), "doi": doi, "url": f"https://doi.org/{doi}"}
        out, content, report = self.apply(lookup=Lookup({doi: found}), add=[f"doi:{doi}"])
        self.assertNotIn("doi", out[0])
        again = Lookup()
        self.apply(pubs=out, lookup=again, add=[f"doi:{doi}"])
        self.assertEqual(again.asked, [])


class TestListable(unittest.TestCase):
    def test_the_names_the_site_knows_the_pi_and_the_lab_by(self):
        surname, known = pb.read_pi_names(ROOT)
        self.assertEqual(surname, "hubner")
        for name in ("Sariel Hübner", "S. Hübner", "Sariel Huebner", "Evgenii Potapenko"):
            self.assertIn(pb.name_key(name), known, name)

    def test_what_may_go_onto_the_list_by_itself(self):
        ok = rec("A fine paper")
        self.assertIsNone(pb.why_not_listable(ok, PI))
        self.assertIsNone(pb.why_not_listable({**ok, "authors": "S. Hübner and Ann Smith"}, PI))
        self.assertIsNone(pb.why_not_listable({**ok, "authors": "Ann Smith and Bob Jones"}, PI), "a paper without the PI is the admin's call")
        for bad in ({**ok, "title": " "}, {**ok, "year": 1900}, {**ok, "year": 2100}, {**ok, "year": "2020a"}):
            self.assertEqual(pb.why_not_listable(bad, PI), "its record has no title or no year of publication", bad)
        self.assertEqual(pb.why_not_listable({**ok, "authors": " "}, PI), "its record names no author")
        self.assertIn("pi.spellings", pb.why_not_listable({**ok, "authors": "Ann Smith and Christian Hübner"}, PI))

    def test_the_daily_merge_holds_such_a_paper_back_as_well(self):
        odd = work(5, "Of the record, spelled another way", authors=("Sarri Hübner", "Someone Else"))
        out, waits, report = pb.merge([rec("Listed")], [odd], [{"key": pb._key(odd["title"]), "doi": "", "title": odd["title"]}], (set(), set()),
                                      answers(), pi_names=PI)
        self.assertEqual((len(out), report["added"]), (1, []))
        self.assertTrue(waits[0]["reason"].startswith(pb.HELD), waits[0]["reason"])


class TestDoiAnswers(unittest.TestCase):
    DOI = "10.1111/eva.12367"

    def test_openalex_is_asked_first_and_the_record_keeps_the_doi_that_was_asked_for(self):
        found = pb.lookup_doi(pb.FixtureSources(DOI_ANSWERS), self.DOI)
        self.assertEqual((found["openalex"], found["title"], found["year"], found["venue"]), ("W2287803853", "Hybridization and extinction", 2016, "Evolutionary Applications"))
        self.assertEqual((found["doi"], found["url"], len(found["authors"])), (self.DOI, f"https://doi.org/{self.DOI}", 11))
        self.assertIn("Sariel Hübner", found["authors"])

    def test_the_registry_of_the_doi_answers_when_openalex_does_not_know_it(self):
        with tempfile.TemporaryDirectory() as d:
            name = f"doi-csl.{pb._fixture_name(self.DOI)}.json"
            (Path(d) / name).write_bytes((DOI_ANSWERS / name).read_bytes())
            found = pb.lookup_doi(pb.FixtureSources(d), self.DOI)
            self.assertEqual(found, {
                "openalex": "", "doi": self.DOI, "title": "Hybridization and extinction", "year": 2016, "date": "2016-02-22", "type": "article", "citations": 0,
                "venue": "Evolutionary Applications", "url": f"https://doi.org/{self.DOI}", "orcids": [],
                # the registry spells two of the names in its own way: the record is what the source says
                "authors": ["Marco Todesco", "Mariana A. Pascual", "Gregory L. Owens", "Katherine L. Ostevik", "Brook T. Moyers", "Sariel Hübner",
                            "Sylvia M. Heredia", "Min A. Hahn", "Celine Caseys", "Dan G. Bock", "Loren H. Rieseberg"],
            })
            # a record made of it carries no OpenAlex id
            self.assertNotIn("openalex", pb._record(found))
            self.assertIsNone(pb.lookup_doi(pb.FixtureSources(d), "10.1000/nobody"))

    def test_a_record_of_the_registry_without_a_title_or_a_year_is_bad_data(self):
        good = {"title": ["A <i>title</i> in a list"], "issued": {"date-parts": [[2021]]}, "author": [{"literal": "The Consortium"}, {"given": "Ann"}, 7]}
        found = pb.read_csl(good, "10.1000/x")
        self.assertEqual((found["title"], found["year"], found["authors"], found["venue"]), ("A title in a list", 2021, ["The Consortium", "Ann"], ""))
        # a day only when the registry gives all of it
        self.assertEqual(found["date"], "")
        self.assertEqual(pb.read_csl({**good, "issued": {"date-parts": [[2021, 3, 5]]}}, "10.1000/x")["date"], "2021-03-05")
        for bad in ({"title": "", "issued": {"date-parts": [[2021]]}}, {"title": "No year"}, {"title": "A year that is none", "issued": {"date-parts": [["soon"]]}}, [], "text"):
            with self.assertRaises(pb.BadData, msg=str(bad)):
                pb.read_csl(bad, "10.1000/x")

    def test_the_waiting_file_is_read_whatever_it_holds(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "publications-pending.json"
            self.assertEqual(pb.read_pending(path), {"papers": [], "unresolved": []})
            paper = waiting(1, "Waiting paper")
            path.write_text(json.dumps({"v": 1, "papers": [paper, {"ref": "oa:W2"}, "text", {**paper, "year": "2020"}],
                                        "unresolved": [{"doi": "10.1/x", "reason": "why"}, {"doi": "10.1/y"}, 7]}))
            self.assertEqual(pb.read_pending(path), {"papers": [paper], "unresolved": [{"doi": "10.1/x", "reason": "why"}]})
            for garbled in ("garbled", "[]", '{"papers": 7, "unresolved": {}}'):
                path.write_text(garbled)
                self.assertEqual(pb.read_pending(path), {"papers": [], "unresolved": []}, garbled)


class TestApplyOnly(RepoCase):
    """The script itself, as the sync job runs it every hour."""

    PAPER = {"ref": "oa:W3048553132", "year": 2014, "title": "Bioacoustics for detection of wood-boring insect pests.",
             "authors": "M. Brandstetter and Sariel Hübner", "venue": "", "url": "https://www.cabidigitallibrary.org/doi/10.5555/20153085533",
             "citations": 1, "openalex": "W3048553132", "reason": WHY_WAITS}

    def setUp(self):
        super().setUp()
        self.pending = self.data / "publications-pending.json"
        self.pending.write_text(json.dumps({"v": 1, "papers": [self.PAPER], "unresolved": []}, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    def answer(self, **kinds):
        content = {"v": 1, "accept": [], "reject": [], "add": [], "hide": [], **kinds}
        (self.data / "publications-decisions.json").write_text(json.dumps(content, indent=2, sort_keys=True) + "\n", encoding="utf-8")

    def apply(self, *args, fixture=DOI_ANSWERS):
        return run(["--repo", str(self.repo), "--apply-only", "--fixture", str(fixture), *args])

    def titles(self):
        return [p["title"] for p in json.loads((self.data / "publications.json").read_text(encoding="utf-8"))]

    def waits(self):
        return json.loads(self.pending.read_text(encoding="utf-8"))

    def test_without_an_answer_no_file_is_touched_and_nobody_is_asked(self):
        before = self.tree()
        for answered in (False, True):
            if answered:
                self.answer(hide=["t:hybridizationandextinction"])   # hiding is the site's business, not this script's
            with mock.patch.object(pb.urllib.request, "urlopen", side_effect=AssertionError("the network was asked")):
                code, out = run(["--repo", str(self.repo), "--apply-only"])
            self.assertEqual(code, 0, out)
            self.assertIn("::notice::No answer about publications to carry out (1 waiting)", out)
            self.assertEqual({k: v for k, v in self.tree().items() if k != "publications-decisions.json"}, before)

    def test_ours_moves_the_paper_onto_the_list_and_a_second_run_changes_nothing(self):
        self.answer(accept=["oa:W3048553132"])
        code, out = self.apply()
        self.assertEqual(code, 0, out)
        self.assertIn("::notice::Answers about publications carried out: 1 added on an admin's word, 0 added by DOI, 0 left out, 0 waiting, 0 DOI(s) not resolved", out)
        pubs = json.loads((self.data / "publications.json").read_text(encoding="utf-8"))
        self.assertEqual(len(pubs), 61)
        added = next(p for p in pubs if p["title"] == self.PAPER["title"])
        self.assertEqual(added, {k: v for k, v in self.PAPER.items() if k not in ("ref", "reason")})
        self.assertEqual([p["year"] for p in pubs], sorted((p["year"] for p in pubs), reverse=True))
        self.assertEqual(self.waits(), {"v": 1, "papers": [], "unresolved": []})
        # a paper of 2014 that joins late is listed, and is not news
        seen = json.loads((self.data / "publications-seen.json").read_text(encoding="utf-8"))
        self.assertIsNone(seen[pb._key(self.PAPER["title"])])
        before = self.tree()
        code, out = self.apply()
        self.assertEqual((code, self.tree()), (0, before), out)
        self.assertIn("No answer about publications to carry out (0 waiting)", out)

    def test_not_ours_empties_the_waiting_file_and_leaves_the_list(self):
        self.answer(reject=["oa:W3048553132"])
        before = self.tree()
        code, out = self.apply()
        self.assertEqual(code, 0, out)
        self.assertIn("0 added on an admin's word, 0 added by DOI, 1 left out, 0 waiting", out)
        after = self.tree()
        self.assertEqual(self.waits()["papers"], [])
        self.assertEqual({k: v for k, v in after.items() if k != "publications-pending.json"}, {k: v for k, v in before.items() if k != "publications-pending.json"})

    def test_a_dry_run_reports_and_writes_nothing(self):
        self.answer(accept=["oa:W3048553132"])
        before = self.tree()
        code, out = self.apply("--dry-run")
        self.assertEqual((code, self.tree()), (0, before), out)
        self.assertIn("::notice::Dry run — nothing written. Answers about publications: 1 added on an admin's word", out)

    def test_an_added_doi_is_looked_up_once_and_a_doi_nobody_knows_is_unresolved(self):
        # "Hybridization and extinction" is on the list of the fixtures, under its publisher's link: take it off to add it by its DOI
        pubs = [p for p in self.pubs if p["title"] != "Hybridization and extinction"]
        (self.data / "publications.json").write_text(json.dumps(pubs, indent=2, ensure_ascii=False), encoding="utf-8")
        seen_path = self.data / "publications-seen.json"
        seen = json.loads(seen_path.read_text(encoding="utf-8"))
        del seen["hybridizationandextinction"]
        seen_path.write_text(json.dumps(seen, indent=2) + "\n", encoding="utf-8")
        self.answer(add=["doi:10.1111/eva.12367", "doi:10.1000/nobody"])
        code, out = self.apply()
        self.assertEqual(code, 0, out)
        self.assertIn("added by its DOI: Hybridization and extinction", out)
        self.assertIn("0 added on an admin's word, 1 added by DOI, 0 left out, 1 waiting, 1 DOI(s) not resolved", out)
        added = next(p for p in json.loads((self.data / "publications.json").read_text(encoding="utf-8")) if p["title"] == "Hybridization and extinction")
        self.assertEqual((added["doi"], added["openalex"], added["url"], added["year"]), ("10.1111/eva.12367", "W2287803853", "https://doi.org/10.1111/eva.12367", 2016))
        self.assertEqual(self.waits()["unresolved"], [{"doi": "10.1000/nobody", "reason": "no paper was found under this DOI"}])
        self.assertEqual(self.waits()["papers"], [self.PAPER])
        # the paper of 2016 is no news; the second run asks nobody and changes nothing
        self.assertIsNone(json.loads(seen_path.read_text(encoding="utf-8"))["hybridizationandextinction"])
        before = self.tree()
        with mock.patch.object(pb.urllib.request, "urlopen", side_effect=AssertionError("the network was asked")):
            code, out = run(["--repo", str(self.repo), "--apply-only"])
        self.assertEqual((code, self.tree()), (0, before), out)

    def test_the_daily_run_keeps_the_unresolved_dois_and_asks_for_them_again(self):
        self.answer(add=["doi:10.1000/nobody"])
        self.apply()
        self.assertEqual([u["doi"] for u in self.waits()["unresolved"]], ["10.1000/nobody"])
        asked = []
        real = pb.FixtureSources.doi_org
        with mock.patch.object(pb.FixtureSources, "doi_org", lambda self_, doi: asked.append(doi) or real(self_, doi)):
            code, out = self.main()   # the daily run over the answers of 2026-12-03
        self.assertEqual(code, 0, out)
        self.assertEqual(asked, ["10.1000/nobody"])
        self.assertIn("1 added DOI(s) not resolved", out)
        self.assertEqual(self.waits()["unresolved"], [{"doi": "10.1000/nobody", "reason": "no paper was found under this DOI"}])
        self.assertEqual([p["title"] for p in self.waits()["papers"]], [self.PAPER["title"]])

    def test_a_look_up_names_no_person_and_no_key(self):
        self.answer(add=["doi:10.1000/a(b)c"])
        asked = []

        def fake(req, timeout=None):
            asked.append(req)
            raise pb.urllib.error.HTTPError(req.full_url, 404, "Not Found", {}, None)

        with mock.patch.object(pb.urllib.request, "urlopen", side_effect=fake):
            code, out = run(["--repo", str(self.repo), "--apply-only"])
        self.assertEqual(code, 0, out)
        self.assertEqual([r.full_url.split("?")[0] for r in asked], ["https://api.openalex.org/works/doi:10.1000/a%28b%29c", "https://doi.org/10.1000/a%28b%29c"])
        self.assertEqual(asked[1].get_header("Accept"), "application/vnd.citationstyles.csl+json")
        for req in asked:
            self.assertEqual(req.get_header("User-agent"), "hubner-lab-site-publications")
            for needle in ("mailto", "email", "api_key", "@"):
                self.assertNotIn(needle, req.full_url.lower())
                self.assertNotIn(needle, " ".join(f"{k}: {v}" for k, v in req.header_items()).lower())
        self.assertEqual(self.waits()["unresolved"], [{"doi": "10.1000/a(b)c", "reason": "no paper was found under this DOI"}])

    def test_a_source_that_is_down_is_a_warning_and_touches_nothing(self):
        self.answer(add=["doi:10.1000/x"])
        before = self.tree()
        for error in (pb.urllib.error.HTTPError("u", 429, "Too Many", {}, None), pb.urllib.error.URLError("no route"), TimeoutError("slow")):
            with mock.patch.object(pb.urllib.request, "urlopen", side_effect=error):
                code, out = run(["--repo", str(self.repo), "--apply-only"])
            self.assertEqual((code, self.tree()), (0, before), out)
            self.assertIn("::warning::A DOI an admin added could not be looked up, a source did not answer", out)

    def test_a_list_that_is_no_list_is_an_error(self):
        self.answer(accept=["oa:W3048553132"])
        (self.data / "publications.json").write_text('{"not": "a list"}')
        before = self.tree()
        code, out = self.apply()
        self.assertEqual((code, self.tree()), (1, before), out)
        self.assertIn("::error::Answers about publications not carried out", out)


if __name__ == "__main__":
    unittest.main()
