"""Tests for scripts/publications.py: the list refreshed from the PI's ORCID
record and from OpenAlex. Run: python3 -m unittest discover -s tests/publications -v

fixtures/real/ holds the answers of the two sources as they were on 2026-12-03,
cut down to the fields the script reads, and the list of that day. The first
group runs the script over them; the second lays made-up works over a small
list to hold each rule of the merge; the third makes the sources fail.
"""

import contextlib
import io
import json
import shutil
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import publications as pb  # noqa: E402

REAL = Path(__file__).resolve().parent / "fixtures" / "real"
NO_ANSWERS = {"accept": set(), "reject": set(), "add": set()}


def run(argv):
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        code = pb.main(argv)
    return code, buf.getvalue()


class RepoCase(unittest.TestCase):
    """A temporary repo: the config, the team files, and the list of the fixtures."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.repo = Path(self.tmp.name) / "repo"
        (self.repo / "src" / "data").mkdir(parents=True)
        shutil.copy(ROOT / "src" / "site.config.ts", self.repo / "src" / "site.config.ts")
        shutil.copytree(ROOT / "src" / "content" / "team", self.repo / "src" / "content" / "team")
        self.data = self.repo / "src" / "data"
        shutil.copy(REAL / "publications.json", self.data / "publications.json")
        self.pubs = json.loads((self.data / "publications.json").read_text(encoding="utf-8"))
        (self.data / "publications-seen.json").write_text(
            json.dumps({pb._key(p["title"]): None for p in self.pubs}, indent=2) + "\n", encoding="utf-8")
        import os
        os.environ.pop("GITHUB_STEP_SUMMARY", None)

    def tree(self):
        return {p.name: p.read_bytes() for p in sorted(self.data.iterdir())}

    def main(self, *args, fixture=REAL):
        return run(["--repo", str(self.repo), "--fixture", str(fixture), *args])


class TestRealAnswers(RepoCase):
    def test_dry_run_reports_and_writes_nothing(self):
        before = self.tree()
        code, out = self.main("--dry-run")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.tree(), before)
        self.assertIn("::notice::Dry run — nothing written. 60 listed, 49 found in OpenAlex (54 works, 21 in the ORCID record), 0 added, 1 waiting", out)
        self.assertIn("citations 4716 -> 4556", out)

    def test_a_run_keeps_every_record_and_fills_what_openalex_knows(self):
        code, out = self.main()
        self.assertEqual(code, 0, out)
        new = json.loads((self.data / "publications.json").read_text(encoding="utf-8"))
        # nothing left the list, no title and no author list was rewritten, the order stayed
        self.assertEqual([(p["title"], p["authors"], p["year"]) for p in new], [(p["title"], p["authors"], p["year"]) for p in self.pubs])
        matched = [p for p in new if p.get("openalex")]
        self.assertEqual(len(matched), 49)
        for p in matched:
            self.assertRegex(p["openalex"], r"^W\d+$")
            self.assertEqual(list(p)[:6], ["year", "title", "authors", "venue", "url", "citations"])
        self.assertTrue(all(pb.DOI_RE.fullmatch(p["doi"]) and p["doi"] == p["doi"].lower() for p in new if "doi" in p))
        self.assertGreaterEqual(sum(1 for p in new if "doi" in p), 45)
        self.assertEqual(sum(p["citations"] for p in new), 4556)
        # a record OpenAlex does not know keeps its count and gains nothing
        old = {p["title"]: p for p in self.pubs}
        for p in new:
            if not p.get("openalex"):
                self.assertEqual(p, old[p["title"]])
        # a link that was there stays; an empty one is filled
        self.assertTrue(all(p["url"] == old[p["title"]]["url"] for p in new if old[p["title"]]["url"]))
        # the written file is the list as the site reads it: two spaces, no new line at the end
        raw = (self.data / "publications.json").read_text(encoding="utf-8")
        self.assertEqual(raw, json.dumps(new, indent=2, ensure_ascii=False))

        pending = json.loads((self.data / "publications-pending.json").read_text(encoding="utf-8"))
        self.assertEqual(sorted(pending), ["papers", "unresolved", "v"])
        self.assertEqual([p["title"] for p in pending["papers"]], ["Bioacoustics for detection of wood-boring insect pests."])
        self.assertRegex(pending["papers"][0]["ref"], r"^(doi:10\.|oa:W)")
        self.assertIn("no other lab member", pending["papers"][0]["reason"])
        self.assertEqual(pending["unresolved"], [])
        # no new title, so no first-seen entry and no news
        self.assertEqual(len(json.loads((self.data / "publications-seen.json").read_text(encoding="utf-8"))), 60)

        before = self.tree()
        code, out = self.main()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.tree(), before, "a second run over the same answers changed a file")
        self.assertIn("citations 4556 -> 4556", out)


# --------------------------------------------------------------------------
# The merge on made-up works
# --------------------------------------------------------------------------


def rec(title, year=2020, venue="Journal of Things", url="https://example.org/a", citations=10, **more):
    return {"year": year, "title": title, "authors": "Ann Smith and Sariel Hübner", "venue": venue, "url": url, "citations": citations, **more}


def work(n, title, year=2020, kind="article", citations=50, doi=None, authors=("Sariel Hübner", "Someone Else"), orcids=(), venue="Journal of Works", date=""):
    doi = f"10.1000/w{n}" if doi is None else doi
    return {"openalex": f"W{n}", "doi": doi, "title": title, "year": year, "date": date, "type": kind, "citations": citations, "venue": venue,
            "url": f"https://doi.org/{doi}" if doi else "", "authors": list(authors), "orcids": list(orcids)}


TEAM = ({pb.name_key("Evgenii Potapenko"), pb.name_key("Guy Ben-Zvi")}, {"0009-0008-4878-930X"})


def merge(pubs, works, orcid=(), team=TEAM, answers=NO_ANSWERS, seed=False):
    orcid_works = [{"key": pb._key(t), "doi": d, "title": t} for t, d in orcid]
    return pb.merge(pubs, works, orcid_works, team, answers, seed=seed)


class TestMatching(unittest.TestCase):
    def test_a_work_is_matched_by_its_id_its_doi_the_link_the_title_and_a_near_title(self):
        pubs = [
            rec("By stored id", openalex="W1"),
            rec("By stored doi", doi="10.1000/w2"),
            rec("By the DOI in the link", url="https://academic.oup.com/x/article-pdf/doi/10.1000/w3/123/w3.pdf"),
            rec("By the same title, whatever the case!"),
            rec("By a title that is nearly the same as the other one", year=2021),
            rec("Nothing like any of them"),
        ]
        works = [
            work(1, "Another title altogether"), work(2, "Yet another title"), work(3, "A third unrelated title"),
            work(4, "by the SAME title whatever the case"), work(5, "By a title that is nearly the same as the other", year=2020),
        ]
        out, pending, report = merge(pubs, works)
        self.assertEqual(report["matched"], 5)
        self.assertEqual([p.get("openalex") for p in out], ["W5", "W1", "W2", "W3", "W4", None])   # sorted by year, stable
        self.assertEqual(report["unmatched"], ["Nothing like any of them"])
        self.assertEqual((report["added"], pending), ([], []))

    def test_a_matched_record_takes_the_count_and_fills_only_what_is_empty(self):
        pubs = [rec("Full record"), rec("Bare record", venue="", url="")]
        out, _, _ = merge(pubs, [work(1, "Full record"), work(2, "Bare record")])
        full, bare = out
        self.assertEqual((full["title"], full["authors"], full["venue"], full["url"], full["citations"]),
                         ("Full record", "Ann Smith and Sariel Hübner", "Journal of Things", "https://example.org/a", 50))
        self.assertEqual((full["doi"], full["openalex"]), ("10.1000/w1", "W1"))
        self.assertEqual((bare["venue"], bare["url"]), ("Journal of Works", "https://doi.org/10.1000/w2"))
        self.assertEqual(pubs[0]["citations"], 10, "merge changed the list it was given")

    def test_a_matched_record_takes_the_day_and_a_year_is_listed_newest_first(self):
        pubs = [rec("Older year", year=2019, date="2019-12-30"), rec("No day"), rec("Early", date="2019-01-01"), rec("Late")]
        out, _, _ = merge(pubs, [work(1, "Early", date="2020-02-03"), work(2, "Late", date="2020-11-05"), work(3, "No day")])
        self.assertEqual([(p["title"], p.get("date")) for p in out],
                         [("Late", "2020-11-05"), ("Early", "2020-02-03"), ("No day", None), ("Older year", "2019-12-30")])

    def test_a_doi_that_only_starts_the_same_is_not_in_the_link(self):
        self.assertTrue(pb._doi_in_url("10.1093/molbev/msag051", "https://academic.oup.com/mbe/article-pdf/doi/10.1093/molbev/msag051/67287342/msag051.pdf"))
        self.assertTrue(pb._doi_in_url("10.1371/journal.pone.0001", "https://journals.plos.org/plosone/article?id=10.1371%2Fjournal.pone.0001"))
        self.assertFalse(pb._doi_in_url("10.1093/molbev/msag05", "https://academic.oup.com/doi/10.1093/molbev/msag051"))
        self.assertFalse(pb._doi_in_url("10.1000/x", ""))

    def test_one_work_for_one_record(self):
        pubs = [rec("The same paper")]
        out, pending, report = merge(pubs, [work(1, "The same paper", citations=80), work(2, "The same paper", citations=3)])
        self.assertEqual((len(out), out[0]["openalex"], out[0]["citations"]), (1, "W1", 80))   # the one the world cites
        self.assertEqual((report["duplicates"], pending), (1, []))

    def test_things_that_are_no_papers_are_left_out(self):
        out, pending, report = merge([rec("A paper")], [work(1, "Data from: a paper", kind="dataset"), work(2, "Review of a paper", kind="peer-review")])
        self.assertEqual((len(out), pending, report["other_types"]), (1, [], 2))


class TestPreprints(unittest.TestCase):
    def test_a_listed_preprint_becomes_its_article(self):
        pubs = [rec("A study of barley", venue="bioRxiv", url="https://www.biorxiv.org/content/10.1101/2020.01.01.1v1", citations=2)]
        out, _, report = merge(pubs, [work(7, "A study of barley", venue="Nature Plants", citations=40, authors=("Ann Smith", "Sariel Hübner"))])
        self.assertEqual(len(out), 1)
        self.assertEqual(out[0], {"year": 2020, "title": "A study of barley", "authors": "Ann Smith and Sariel Hübner", "venue": "Nature Plants",
                                  "url": "https://doi.org/10.1000/w7", "citations": 40, "doi": "10.1000/w7", "openalex": "W7"})
        self.assertEqual(report["replaced"], [("A study of barley", "A study of barley")])

    def test_a_preprint_never_takes_the_place_of_its_listed_article(self):
        pubs = [rec("A study of barley", citations=40)]
        preprint = work(8, "A study of barley", kind="preprint", venue="bioRxiv", citations=2, doi="10.1101/2020.01.01.1")
        out, pending, report = merge(pubs, [preprint])
        self.assertEqual((out, pending), (pubs, []))
        self.assertEqual(report["dropped"], ["A study of barley"])
        # also when the article comes in the same answer, whatever the order
        article = work(9, "A study of barley", citations=45)
        for works in ([preprint, article], [article, preprint]):
            out, pending, report = merge(pubs, works)
            self.assertEqual((len(out), out[0]["openalex"], out[0]["citations"], pending), (1, "W9", 45, []))

    def test_a_new_preprint_with_a_title_near_a_listed_article_is_left_out(self):
        pubs = [rec("Genomic basis of adaptation in wild barley populations")]
        out, pending, report = merge(pubs, [work(8, "The genomic basis of adaptation in wild barley", kind="preprint", venue="bioRxiv", doi="10.1101/x")])
        self.assertEqual((len(out), pending, len(report["dropped"])), (1, [], 1))

    def test_a_listed_preprint_stays_a_preprint_while_only_the_preprint_is_known(self):
        pubs = [rec("A study of barley", venue="bioRxiv", url="https://www.biorxiv.org/content/10.1101/2020.01.01.1v1", citations=2)]
        out, _, report = merge(pubs, [work(8, "A study of barley", kind="preprint", venue="bioRxiv", citations=6, doi="10.1101/2020.01.01.1")])
        self.assertEqual((out[0]["venue"], out[0]["citations"], out[0]["openalex"], report["replaced"]), ("bioRxiv", 6, "W8", []))


class TestNewPapers(unittest.TestCase):
    PUBS = [rec("An old paper", year=2015)]

    def test_a_paper_of_the_orcid_record_goes_on_by_itself(self):
        by_doi = work(1, "In the record by its DOI")
        by_title = work(2, "In the record by its title", doi="")
        out, pending, report = merge(self.PUBS, [by_doi, by_title], orcid=[("whatever", "10.1000/w1"), ("In the Record, by its title", "")])
        self.assertEqual(sorted(report["added"]), ["In the record by its DOI", "In the record by its title"])
        self.assertEqual(pending, [])
        added = next(p for p in out if p["title"] == "In the record by its title")
        self.assertEqual(list(added), ["year", "title", "authors", "venue", "url", "citations", "openalex"])   # no empty doi key

    def test_a_paper_with_another_lab_member_goes_on_by_itself(self):
        by_name = work(1, "With a member by name", authors=("Sariel Hübner", "Evgenii V. Potapenko"))
        by_orcid = work(2, "With a member by ORCID", authors=("S Hübner", "E P"), orcids=("0000-0003-3660-4634", "0009-0008-4878-930X"))
        out, pending, report = merge(self.PUBS, [by_name, by_orcid])
        self.assertEqual(sorted(report["added"]), ["With a member by ORCID", "With a member by name"])
        self.assertEqual(pending, [])

    def test_the_pi_alone_is_not_enough_and_the_paper_waits(self):
        lone = work(1, "Somebody else's S Hübner", authors=("Sariel Hübner", "A Stranger"), orcids=("0000-0003-3660-4634",), date="2020-05-01")
        out, pending, report = merge(self.PUBS, [lone])
        self.assertEqual((out, report["added"]), (self.PUBS, []))
        self.assertEqual(len(pending), 1)
        self.assertEqual(pending[0], {"ref": "doi:10.1000/w1", "year": 2020, "title": "Somebody else's S Hübner", "authors": "Sariel Hübner and A Stranger",
                                      "venue": "Journal of Works", "url": "https://doi.org/10.1000/w1", "citations": 50, "doi": "10.1000/w1", "openalex": "W1", "date": "2020-05-01",
                                      "reason": "it is not in the PI's ORCID record and no other lab member is among its authors"})

    def test_an_admins_answer_wins(self):
        lone = work(1, "Waiting paper")
        orcid_one = work(2, "Paper of the record")
        for ref in ("doi:10.1000/w1", "oa:W1", "t:waitingpaper"):
            out, pending, report = merge(self.PUBS, [lone], answers={"accept": {ref}, "reject": set()})
            self.assertEqual((report["added"], pending), (["Waiting paper"], []), ref)
        for ref in ("doi:10.1000/w2", "oa:W2", "t:paperoftherecord"):
            out, pending, report = merge(self.PUBS, [orcid_one], orcid=[("Paper of the record", "")], answers={"accept": set(), "reject": {ref}})
            self.assertEqual((out, pending, report["rejected"]), (self.PUBS, [], 1), ref)

    def test_a_paper_that_may_be_a_listed_one_waits_with_the_name_of_that_one(self):
        pubs = [rec("Genomic basis of adaptation in wild barley populations of the Levant", year=2015)]
        near = work(1, "Genomic basis of adaptation in wild barley populations", year=2019)
        out, pending, report = merge(pubs, [near], orcid=[("Genomic basis of adaptation in wild barley populations", "")])
        self.assertEqual((len(out), len(pending)), (1, 1))
        self.assertIn('may be the same paper as "Genomic basis of adaptation in wild barley populations of the Levant" (2015)', pending[0]["reason"])

    def test_more_than_five_at_once_all_wait_and_the_seed_run_adds_them(self):
        works = [work(n, f"New paper number {n}") for n in range(1, 7)]
        orcid = [(w["title"], "") for w in works]
        out, pending, report = merge(self.PUBS, works, orcid=orcid)
        self.assertEqual((len(out), report["added"], len(pending)), (1, [], 6))
        self.assertIn("more than 5 at once", pending[0]["reason"])
        out, pending, report = merge(self.PUBS, works[:5], orcid=orcid)
        self.assertEqual((len(out), len(report["added"]), pending), (6, 5, []))
        out, pending, report = merge(self.PUBS, works, orcid=orcid, seed=True)
        self.assertEqual((len(out), len(report["added"]), pending), (7, 6, []))

    def test_the_list_is_sorted_by_year_and_the_order_inside_a_year_stays(self):
        pubs = [rec("B", year=2021), rec("A", year=2021), rec("Old", year=2010)]
        out, _, _ = merge(pubs, [work(1, "Newest", year=2026), work(2, "Late arrival", year=2021)], orcid=[("Newest", ""), ("Late arrival", "")])
        self.assertEqual([p["title"] for p in out], ["Newest", "B", "A", "Late arrival", "Old"])

    def test_the_waiting_list_is_sorted_and_carries_no_date(self):
        works = [work(3, "Zeta"), work(1, "Alpha"), work(2, "Mid", doi="")]
        _, pending, _ = merge(self.PUBS, works)
        self.assertEqual([p["ref"] for p in pending], ["doi:10.1000/w1", "doi:10.1000/w3", "oa:W2"])
        self.assertFalse(any("date" in key.lower() or "seen" in key.lower() for p in pending for key in p))


# --------------------------------------------------------------------------
# Reading the sources, and their failures
# --------------------------------------------------------------------------


class TestReading(unittest.TestCase):
    def setUp(self):
        import os
        os.environ.pop("GITHUB_STEP_SUMMARY", None)

    def quiet(self, fn, *args, **kw):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            return fn(*args, **kw), buf.getvalue()

    def test_openalex_works_become_plain_records(self):
        raw = {"meta": {"count": 2}, "results": [
            {"id": "https://openalex.org/W12", "doi": "https://doi.org/10.1111/EVA.12367", "title": "Wild <i>Hordeum</i> &amp; its   relatives", "publication_year": 2016,
             "publication_date": "2016-02-29", "type": "review", "cited_by_count": 980, "primary_location": {"landing_page_url": "https://x.example/a", "source": {"display_name": "Evolutionary Applications"}},
             "authorships": [{"author": {"display_name": "Sariel Hübner", "orcid": "https://orcid.org/0000-0003-3660-4634"}}, {"author": {"display_name": "No Orcid", "orcid": None}}]},
            {"id": "https://openalex.org/W13", "doi": None, "title": "No DOI", "publication_year": 2020, "publication_date": "2020-02-30", "type": "article", "cited_by_count": None,
             "primary_location": None, "authorships": []},
        ]}
        (works, said) = self.quiet(pb.read_openalex, raw)
        self.assertEqual(works[0], {"openalex": "W12", "doi": "10.1111/eva.12367", "title": "Wild Hordeum & its relatives", "year": 2016, "date": "2016-02-29", "type": "review", "citations": 980,
                                    "venue": "Evolutionary Applications", "url": "https://doi.org/10.1111/eva.12367", "authors": ["Sariel Hübner", "No Orcid"], "orcids": ["0000-0003-3660-4634"]})
        self.assertEqual((works[1]["doi"], works[1]["url"], works[1]["citations"], works[1]["venue"], works[1]["authors"]), ("", "", 0, "", []))
        self.assertEqual(works[1]["date"], "")   # 30 February is no day
        self.assertEqual(said, "")

    def test_one_malformed_work_is_left_out_with_a_warning(self):
        good = {"id": "https://openalex.org/W1", "doi": None, "title": "Good", "publication_year": 2020, "type": "article", "cited_by_count": 1, "authorships": []}
        raw = {"meta": {"count": 4}, "results": [good, {"id": "https://openalex.org/W2", "title": None, "publication_year": 2020}, {"title": "No id", "publication_year": 2020}, "text"]}
        (works, said) = self.quiet(pb.read_openalex, raw)
        self.assertEqual([w["title"] for w in works], ["Good"])
        self.assertEqual(said.count("::warning::one work of the OpenAlex answer could not be read"), 3)

    def test_an_answer_of_the_wrong_shape_or_the_wrong_size_is_bad_data(self):
        for raw in (None, [], {}, {"results": []}, {"meta": {"count": 0}, "results": []}, {"meta": {"count": 300}, "results": [{}] * 200},
                    {"meta": {"count": "2"}, "results": [{}, {}]}, {"meta": {"count": 1}, "results": "x"}):
            with self.assertRaises(pb.BadData, msg=str(raw)[:60]):
                self.quiet(pb.read_openalex, raw)
        for raw in (None, [], {}, {"group": "x"}, {"group": []}):
            with self.assertRaises(pb.BadData, msg=str(raw)[:60]):
                self.quiet(pb.read_orcid, raw)

    def test_orcid_works_give_their_title_key_and_doi(self):
        raw = json.loads((REAL / "orcid.json").read_text(encoding="utf-8"))
        (works, _) = self.quiet(pb.read_orcid, raw)
        self.assertEqual(len(works), 21)
        self.assertTrue(all(w["key"] and set(w) == {"key", "doi", "title"} for w in works))
        self.assertGreaterEqual(sum(1 for w in works if w["doi"]), 15)
        self.assertEqual(pb.bare_doi("https://doi.org/10.1093/JXB/erag141"), "10.1093/jxb/erag141")
        self.assertEqual([pb.bare_doi(v) for v in ("", None, "not a doi", "doi:10.1/x", "10.12/short")], ["", "", "", "", ""])

    def test_the_team_is_everybody_but_the_pi(self):
        keys, orcids = pb.read_team(ROOT)
        self.assertIn(pb.name_key("Evgenii Potapenko"), keys)
        self.assertNotIn(pb.name_key("Sariel Hübner"), keys)
        self.assertIn("0009-0008-4878-930X", orcids)
        self.assertEqual(pb.read_pi_orcid(ROOT), "0000-0003-3660-4634")

    def test_the_names_of_a_person_are_matched_as_the_site_matches_them(self):
        for name, key in json.loads((REAL.parent / "names.json").read_text(encoding="utf-8")):
            self.assertEqual(pb.name_key(name), key, name)

    def test_answers_are_read_from_the_decisions_file_and_a_missing_file_is_no_answers(self):
        with tempfile.TemporaryDirectory() as d:
            path = Path(d) / "publications-decisions.json"
            self.assertEqual(pb.read_decisions(path), NO_ANSWERS)
            path.write_text('{"v": 1, "accept": ["doi:10.1/x", 7], "reject": ["oa:W1"], "add": ["10.2/y"], "hide": []}')
            self.assertEqual(pb.read_decisions(path), {"accept": {"doi:10.1/x"}, "reject": {"oa:W1"}, "add": {"10.2/y"}})
            path.write_text("garbled")
            self.assertEqual(pb.read_decisions(path), NO_ANSWERS)


class TestFailures(RepoCase):
    def fixture(self, **files):
        d = Path(self.tmp.name) / "answers"
        d.mkdir(exist_ok=True)
        for name in ("orcid.json", "openalex.json"):
            shutil.copy(REAL / name, d / name)
        for name, content in files.items():
            (d / name.replace("_", ".")).write_text(content if isinstance(content, str) else json.dumps(content), encoding="utf-8")
        return d

    def test_a_source_that_refuses_or_is_down_is_a_warning_and_touches_nothing(self):
        import urllib.error
        before = self.tree()
        for error in (urllib.error.HTTPError("u", 429, "Too Many", {}, None), urllib.error.HTTPError("u", 403, "Forbidden", {}, None),
                      urllib.error.HTTPError("u", 503, "Down", {}, None), urllib.error.URLError("no route"), TimeoutError("slow")):
            with mock.patch.object(pb.urllib.request, "urlopen", side_effect=error):
                code, out = run(["--repo", str(self.repo)])
            self.assertEqual(code, 0, out)
            self.assertIn("::warning::Publications not refreshed, a source could not be reached", out)
            self.assertEqual(self.tree(), before)

    def test_bad_data_is_an_error_and_touches_nothing(self):
        before = self.tree()
        cases = {
            "an empty OpenAlex answer": self.fixture(openalex_json={"meta": {"count": 0}, "results": []}),
            "a count that does not add up": self.fixture(openalex_json={"meta": {"count": 80}, "results": json.loads((REAL / "openalex.json").read_text())["results"]}),
            "an answer that is not JSON": self.fixture(openalex_json="<html>blocked</html>"),
            "an ORCID record without works": self.fixture(orcid_json={"group": []}),
        }
        for name, d in cases.items():
            code, out = self.main(fixture=d)
            self.assertEqual(code, 1, f"{name}: {out}")
            self.assertIn("::error::Publications not refreshed", out, name)
            self.assertEqual(self.tree(), before, name)
        with mock.patch.object(pb.urllib.request, "urlopen", side_effect=pb.urllib.error.HTTPError("u", 404, "Not Found", {}, None)):
            code, out = run(["--repo", str(self.repo)])
        self.assertEqual(code, 1, out)   # a wrong ORCID id is not "try again tomorrow"

    def test_a_list_that_is_no_list_is_an_error(self):
        (self.data / "publications.json").write_text('{"not": "a list"}')
        before = self.tree()
        code, out = self.main()
        self.assertEqual((code, self.tree()), (1, before))

    def test_a_request_names_no_person_and_no_key(self):
        asked = []

        class Answer:
            def __init__(self, body):
                self.body = body

            def read(self):
                return self.body

            def __enter__(self):
                return self

            def __exit__(self, *a):
                return False

        def fake(req, timeout):
            asked.append((req.full_url, dict(req.header_items())))
            name = "orcid.json" if "orcid.org" in req.full_url else "openalex.json"
            return Answer((REAL / name).read_bytes())

        with mock.patch.object(pb.urllib.request, "urlopen", side_effect=fake):
            code, out = run(["--repo", str(self.repo), "--dry-run"])
        self.assertEqual(code, 0, out)
        self.assertEqual([url.split("?")[0] for url, _ in asked], ["https://pub.orcid.org/v3.0/0000-0003-3660-4634/works", "https://api.openalex.org/works"])
        for url, headers in asked:
            self.assertEqual(headers.get("User-agent"), "hubner-lab-site-publications")
            everything = url + json.dumps(headers)
            for forbidden in ("@", "mailto", "api_key", "email"):
                self.assertNotIn(forbidden, everything.lower(), url)
        self.assertIn("filter=author.orcid:0000-0003-3660-4634&per-page=200&select=", asked[1][0])


class TestFirstSeen(RepoCase):
    """A paper that joins the list is news once: the day goes into the first-seen file."""

    def with_new_work(self, year):
        raw = json.loads((REAL / "openalex.json").read_text(encoding="utf-8"))
        raw["results"].append({"id": "https://openalex.org/W999", "doi": "https://doi.org/10.1000/new", "title": "A brand new paper of the lab", "publication_year": year,
                               "type": "article", "cited_by_count": 0, "primary_location": {"source": {"display_name": "New Journal"}},
                               "authorships": [{"author": {"display_name": "Evgenii Potapenko", "orcid": None}}, {"author": {"display_name": "Sariel Hübner", "orcid": None}}]})
        raw["meta"]["count"] += 1
        d = Path(self.tmp.name) / "answers"
        d.mkdir(exist_ok=True)
        shutil.copy(REAL / "orcid.json", d / "orcid.json")
        (d / "openalex.json").write_text(json.dumps(raw), encoding="utf-8")
        return d

    def seen(self):
        return json.loads((self.data / "publications-seen.json").read_text(encoding="utf-8"))

    def test_a_new_paper_of_this_year_is_dated_today(self):
        from datetime import datetime, timezone
        year = datetime.now(timezone.utc).year
        code, out = self.main(fixture=self.with_new_work(year))
        self.assertEqual(code, 0, out)
        self.assertIn("added: A brand new paper of the lab", out)
        new = json.loads((self.data / "publications.json").read_text(encoding="utf-8"))
        self.assertEqual(len(new), 61)
        self.assertEqual(sum(1 for p in new if p["title"] == "A brand new paper of the lab"), 1)
        self.assertEqual(self.seen()["abrandnewpaperofthelab"], datetime.now(timezone.utc).date().isoformat())
        self.assertIn("::notice::First seen on", out)

    def test_an_old_paper_that_joins_late_and_a_seed_run_are_not_dated(self):
        code, out = self.main(fixture=self.with_new_work(2012))
        self.assertEqual(code, 0, out)
        self.assertIsNone(self.seen()["abrandnewpaperofthelab"])

    def test_the_seed_run_dates_nothing(self):
        from datetime import datetime, timezone
        code, out = self.main("--seed", fixture=self.with_new_work(datetime.now(timezone.utc).year))
        self.assertEqual(code, 0, out)
        self.assertIsNone(self.seen()["abrandnewpaperofthelab"])
        self.assertIn("recorded without a date", out)

    def test_a_missing_or_broken_dates_file_does_not_stop_the_list(self):
        from datetime import datetime, timezone
        (self.data / "publications-seen.json").write_text("garbled")
        code, out = self.main(fixture=self.with_new_work(datetime.now(timezone.utc).year))
        self.assertEqual(code, 0, out)
        self.assertEqual(len(json.loads((self.data / "publications.json").read_text(encoding="utf-8"))), 61)
        self.assertIn("::warning::first-seen dates not updated", out)
        self.assertEqual((self.data / "publications-seen.json").read_text(), "garbled")


if __name__ == "__main__":
    unittest.main()
