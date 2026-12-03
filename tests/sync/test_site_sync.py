"""Tests for the site documents of the members sync (scripts/sync_site.py, run
by scripts/members_sync.py). Run: python3 -m unittest discover -s tests/sync -v

`site/facts`, the facts the pages share, becomes src/data/site/facts.json, and
`site/texts`, the texts of the home and Research pages, becomes texts.json.
The documents the job accepts and refuses are tests/shared/facts-documents.json
and tests/shared/texts-documents.json, the lists the site's own checks run
through as well (tests/site/sitecontent.test.mjs).
"""

import contextlib
import io
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import make_fixtures as mf

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import members_sync as ms  # noqa: E402
import portal_rest as pr  # noqa: E402
import sync_site as ss  # noqa: E402

ms.RETRY_DELAY = 0

SHARED = json.loads((ROOT / "tests" / "shared" / "facts-documents.json").read_text(encoding="utf-8"))
SHARED_TEXTS = json.loads((ROOT / "tests" / "shared" / "texts-documents.json").read_text(encoding="utf-8"))


def expand(value):
    """A value of the shared list: {"repeat": [unit, n]} is the unit written n times, at any depth."""
    if isinstance(value, dict):
        if list(value) == ["repeat"]:
            return value["repeat"][0] * value["repeat"][1]
        return {k: expand(v) for k, v in value.items()}
    if isinstance(value, list):
        return [expand(v) for v in value]
    return value


def shared_fields(case, shared=SHARED):
    fields = {**shared["base"], **{k: expand(v) for k, v in case["set"].items()}}
    for key in case.get("drop", []):
        del fields[key]
    return fields


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = self.root / "repo"
        (self.repo / "src" / "data").mkdir(parents=True)
        (self.repo / "src" / "data" / "firebase-config.json").write_text('{"projectId": "demo-members"}\n')
        (self.repo / "src" / "content" / "team").mkdir(parents=True)
        (self.repo / "src" / "content" / "news").mkdir(parents=True)
        self.file = self.repo / "src" / "data" / "site" / "facts.json"
        self.fix = self.root / "fixture"
        mf.build(self.fix, [])
        mf.build_news(self.fix, [])
        self.facts = mf.base_facts()
        self.texts = None   # no texts document, unless a test saves one
        self.build()
        self.out_file = self.root / "github_output"
        patcher = mock.patch.dict(os.environ, {"GITHUB_OUTPUT": str(self.out_file)})
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("GITHUB_STEP_SUMMARY", None)

    def build(self, texts_over=None, **over):
        mf.build_site(
            self.fix,
            facts=None if self.facts is None else mf.site_doc("facts", self.facts, **over),
            texts=None if self.texts is None else mf.site_doc("texts", self.texts, **(texts_over or {})),
        )

    def sync(self, *args):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = ms.main(["--repo", str(self.repo), "--fixture", str(self.fix), *args])
        return code, buf.getvalue()

    def tree(self):
        return {str(p.relative_to(self.repo)): p.read_bytes() for p in sorted(self.repo.rglob("*")) if p.is_file()}

    def output(self, name):
        for line in self.out_file.read_text().splitlines()[::-1]:
            if line.startswith(f"{name}="):
                return int(line.split("=")[1])
        self.fail(f"no {name}= line in GITHUB_OUTPUT")


class TestRun(Base):
    def test_first_run_writes_the_file_and_a_second_run_changes_nothing(self):
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("wrote src/data/site/facts.json", out)
        self.assertIn("::notice::Read 1 site document(s): 1 written, 0 unchanged", out)
        raw = self.file.read_bytes()
        data = json.loads(raw)
        self.assertEqual(data, {**self.facts, "v": 1, "rev": mf.rev_of(self.facts)})
        # sorted keys, two spaces, real letters, a new line at the end, no time of any kind
        self.assertEqual(raw, (json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8"))
        self.assertIn("Hübner Lab".encode("utf-8"), raw)
        self.assertNotIn(b"updatedAt", raw)
        self.assertEqual(self.output("skipped"), 0)

        before = self.tree()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("Read 1 site document(s): 0 written, 1 unchanged", out)
        self.assertNotIn("wrote", out)
        self.assertEqual(self.tree(), before)

    def test_a_change_rewrites_the_file(self):
        self.sync()
        self.facts["address"] = ["Tel-Hai College", "Upper Galilee 1220800", "Israel"]
        self.facts["joinEnabled"] = True
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        data = json.loads(self.file.read_text(encoding="utf-8"))
        self.assertEqual(data["address"], ["Tel-Hai College", "Upper Galilee 1220800", "Israel"])
        self.assertIs(data["joinEnabled"], True)

    def test_values_are_tidied_on_the_way_to_the_file(self):
        self.facts.update({
            "city": "  Kiryat   Shmona,  Israel ", "labAuthors": " Jane Doe ,, John  Roe , ",
            "affiliations": [{"name": " Tel-Hai  College ", "url": "https://www.tel-hai.ac.il"}],
        })
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        data = json.loads(self.file.read_text(encoding="utf-8"))
        self.assertEqual(data["city"], "Kiryat Shmona, Israel")
        self.assertEqual(data["labAuthors"], "Jane Doe, John Roe")
        self.assertEqual(data["affiliations"], [{"name": "Tel-Hai College", "short": "", "url": "https://www.tel-hai.ac.il"}])

    def test_keys_the_contract_does_not_name_are_not_written(self):
        self.build(extra="x", updatedBy="somebody@example.org")
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(sorted(json.loads(self.file.read_text(encoding="utf-8"))), sorted([*ss.FACTS_KEYS, "v", "rev"]))

    def test_dry_run_writes_nothing(self):
        code, out = self.sync("--dry-run")
        self.assertEqual(code, 0, out)
        self.assertIn("would write src/data/site/facts.json", out)
        self.assertFalse(self.file.exists())


class TestGuards(Base):
    def test_no_document_changes_nothing_and_says_nothing(self):
        self.facts = None
        self.build()
        before = self.tree()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertNotIn("site document", out)
        self.assertEqual(self.tree(), before)

    def test_the_file_is_never_deleted_when_the_document_is_gone(self):
        self.sync()
        before = self.file.read_bytes()
        self.facts = None
        self.build()
        code, out = self.sync("--allow-shrink")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.file.read_bytes(), before)

    def test_an_invalid_document_leaves_the_file_as_it_was_and_flags_the_run(self):
        self.sync()
        before = self.file.read_bytes()
        self.facts["title"] = "A title without the name of the lab"
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.file.read_bytes(), before)
        self.assertIn("::warning::Skipped site document site/facts: title does not contain the name of the lab", out)
        self.assertEqual(self.output("skipped"), 1)   # the workflow turns the run red on this

    def test_an_invalid_document_does_not_stop_the_cards_and_the_news(self):
        mf.build(self.fix, mf.base_specs())
        mf.build_news(self.fix, mf.base_news_specs())
        self.build(v=2)
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertFalse(self.file.exists())
        self.assertIn("4 added", out)
        self.assertIn("3 added", out)
        self.assertIn("unsupported schema version v", out)

    def test_nothing_but_the_one_file_is_touched(self):
        (self.repo / "src" / "data" / "publications.json").write_text("[]\n")
        (self.repo / "src" / "data" / "site").mkdir()
        (self.repo / "src" / "data" / "site" / "notes.txt").write_text("keep\n")
        before = self.tree()
        self.sync()
        after = self.tree()
        self.assertEqual(sorted(set(after) - set(before)), ["src/data/site/facts.json"])
        self.assertEqual({k: v for k, v in after.items() if k in before}, before)


class TestTexts(Base):
    def setUp(self):
        super().setUp()
        self.texts = mf.base_texts()
        self.texts_file = self.repo / "src" / "data" / "site" / "texts.json"
        self.build()

    def test_the_texts_become_their_own_file_beside_the_facts(self):
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("wrote src/data/site/texts.json", out)
        self.assertIn("Read 2 site document(s): 2 written, 0 unchanged", out)
        raw = self.texts_file.read_bytes()
        data = json.loads(raw)
        self.assertEqual(data, {**self.texts, "v": 1, "rev": mf.rev_of(self.texts)})
        self.assertEqual(raw, (json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8"))
        # the stars of a marked Latin name stay in the file: the site drops them when it sets the name
        self.assertIn("*Hordeum spontaneum*", data["questions"][0]["text"])
        before = self.tree()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("Read 2 site document(s): 0 written, 2 unchanged", out)
        self.assertEqual(self.tree(), before)

    def test_values_are_tidied_and_a_missing_latin_name_is_an_empty_one(self):
        self.texts["heroTitle"] = "  Evolutionary   and landscape genomics "
        self.texts["systems"].append({"name": " Tef "})
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        data = json.loads(self.texts_file.read_text(encoding="utf-8"))
        self.assertEqual(data["heroTitle"], "Evolutionary and landscape genomics")
        self.assertEqual(data["systems"][-1], {"name": "Tef", "latin": ""})

    def test_invalid_texts_leave_their_file_as_it_was_and_do_not_stop_the_facts(self):
        self.sync()
        before = self.texts_file.read_bytes()
        self.texts["researchTitle"] = "The genomics of Hordeum spontaneum"   # a heading may not hold a name that is in italics
        self.facts["city"] = "Haifa, Israel"
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.texts_file.read_bytes(), before)
        self.assertIn('::warning::Skipped site document site/texts: researchTitle holds "Hordeum spontaneum", which is in italics elsewhere', out)
        self.assertEqual(json.loads(self.file.read_text(encoding="utf-8"))["city"], "Haifa, Israel")
        self.assertEqual(self.output("skipped"), 1)

    def test_the_texts_file_is_never_deleted(self):
        self.sync()
        before = self.texts_file.read_bytes()
        self.texts = None
        self.build()
        code, out = self.sync("--allow-shrink")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.texts_file.read_bytes(), before)
        self.assertIn("Read 1 site document(s): 0 written, 1 unchanged", out)


class TestShared(unittest.TestCase):
    def test_every_document_of_the_shared_list_is_accepted_or_refused_as_it_says(self):
        self.assertGreaterEqual(len(SHARED["accepted"]), 15)
        self.assertGreaterEqual(len(SHARED["refused"]), 50)
        for case in SHARED["accepted"]:
            with self.subTest(accepted=case["name"]):
                content = ss.validate_facts(shared_fields(case))
                self.assertEqual(sorted(content), sorted([*ss.FACTS_KEYS, "v", "rev"]))
                self.assertEqual(json.loads(ss.render_json(content)), content)
        for case in SHARED["refused"]:
            with self.subTest(refused=case["name"]):
                with self.assertRaises(pr.Invalid):
                    ss.validate_facts(shared_fields(case))

    def test_every_texts_document_of_the_shared_list_is_accepted_or_refused_as_it_says(self):
        self.assertGreaterEqual(len(SHARED_TEXTS["accepted"]), 15)
        self.assertGreaterEqual(len(SHARED_TEXTS["refused"]), 45)
        for case in SHARED_TEXTS["accepted"]:
            with self.subTest(accepted=case["name"]):
                content = ss.validate_texts(shared_fields(case, SHARED_TEXTS))
                self.assertEqual(sorted(content), sorted([*ss.TEXTS_KEYS, "v", "rev"]))
                self.assertEqual(ss.validate_texts(content), content)   # tidying twice changes nothing
        for case in SHARED_TEXTS["refused"]:
            with self.subTest(refused=case["name"]):
                with self.assertRaises(pr.Invalid):
                    ss.validate_texts(shared_fields(case, SHARED_TEXTS))

    def test_what_the_job_writes_passes_its_own_check_again(self):
        # the file is a document too: tidying it twice changes nothing
        for case in SHARED["accepted"]:
            once = ss.validate_facts(shared_fields(case))
            self.assertEqual(ss.validate_facts(once), once, case["name"])


if __name__ == "__main__":
    unittest.main()
