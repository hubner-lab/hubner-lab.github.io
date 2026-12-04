"""Tests for the answers about publications in the members sync
(scripts/sync_pubs.py, run by scripts/members_sync.py).
Run: python3 -m unittest discover -s tests/sync -v

What an admin answered in the Site tab (the `pub_decisions` collection) becomes
src/data/publications-decisions.json. The documents the job accepts and refuses
are tests/shared/decision-documents.json, the list the form's own check runs
through as well (tests/portal/sitelimits.test.mjs).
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
import sync_pubs as sp  # noqa: E402

ms.RETRY_DELAY = 0

SHARED = json.loads((ROOT / "tests" / "shared" / "decision-documents.json").read_text(encoding="utf-8"))


def expand(value):
    """A value of the shared list: {"repeat": [unit, n]} is the unit written n times, and a list of parts is joined."""
    if isinstance(value, dict) and list(value) == ["repeat"]:
        return value["repeat"][0] * value["repeat"][1]
    if isinstance(value, list):
        return "".join(expand(part) for part in value)
    return value


def shared_case(case):
    """(id, fields) of a case of the shared list."""
    fields = {**SHARED["base"], **{k: expand(v) for k, v in case["set"].items()}}
    for key in case.get("drop", []):
        del fields[key]
    ident = case.get("id") or mf.decision_id(fields.get("kind"), fields.get("ref"))
    if "letter" in case:
        ident = case["letter"] + ident[1:]
    return ident, fields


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
        self.file = self.repo / "src" / "data" / "publications-decisions.json"
        self.fix = self.root / "fixture"
        mf.build(self.fix, [])
        self.specs = mf.base_decision_specs()
        self.build()
        self.out_file = self.root / "github_output"
        patcher = mock.patch.dict(os.environ, {"GITHUB_OUTPUT": str(self.out_file)})
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("GITHUB_STEP_SUMMARY", None)

    def build(self, specs=None):
        mf.build_decisions(self.fix, self.specs if specs is None else specs)

    def sync(self, *args):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = ms.main(["--repo", str(self.repo), "--fixture", str(self.fix), *args])
        return code, buf.getvalue()

    def tree(self):
        return {str(p.relative_to(self.repo)): p.read_bytes() for p in sorted(self.repo.rglob("*")) if p.is_file()}

    def held(self):
        return json.loads(self.file.read_text(encoding="utf-8"))

    def output(self, name):
        for line in self.out_file.read_text().splitlines()[::-1]:
            if line.startswith(f"{name}="):
                return int(line.split("=")[1])
        self.fail(f"no {name}= line in GITHUB_OUTPUT")


class TestRun(Base):
    def test_first_run_writes_the_file_and_a_second_run_changes_nothing(self):
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("wrote src/data/publications-decisions.json", out)
        self.assertIn("::notice::Fetched 4 answer(s) about publications: 4 new or changed, 0 taken back", out)
        raw = self.file.read_bytes()
        self.assertEqual(self.held(), {
            "v": 1,
            "accept": ["doi:10.1186/s13059-026-04315-4"],
            "reject": ["oa:W3048553132"],
            "add": ["doi:10.1093/jxb/erag141"],
            "hide": ["t:hybridizationandextinction"],
        })
        # sorted keys, two spaces, a new line at the end; no label and no time of any kind
        self.assertEqual(raw, (json.dumps(self.held(), ensure_ascii=False, indent=2, sort_keys=True) + "\n").encode("utf-8"))
        for needle in (b"decidedAt", b"title", b"Bioacoustics", b"2026-12"):
            self.assertNotIn(needle, raw)
        self.assertEqual((self.output("skipped"), self.output("refused")), (0, 0))

        before = self.tree()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("::notice::Fetched 4 answer(s) about publications, no changes", out)
        self.assertNotIn("wrote", out)
        self.assertEqual(self.tree(), before)

    def test_the_references_of_a_kind_are_sorted_whatever_the_order_of_the_documents(self):
        refs = ["doi:10.1000/b", "oa:W2", "doi:10.1000/a", "oa:W10"]
        self.build([mf.decision_spec("accept", ref) for ref in refs])
        self.sync()
        first = self.file.read_bytes()
        self.assertEqual(self.held()["accept"], sorted(refs))
        self.build([mf.decision_spec("accept", ref) for ref in reversed(refs)])
        self.sync()
        self.assertEqual(self.file.read_bytes(), first)

    def test_a_dry_run_writes_nothing(self):
        code, out = self.sync("--dry-run")
        self.assertEqual(code, 0, out)
        self.assertIn("would write src/data/publications-decisions.json", out)
        self.assertFalse(self.file.exists())

    def test_nothing_answered_and_no_file_makes_no_file(self):
        self.build([])
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertFalse(self.file.exists())
        self.assertNotIn("answer", out)

    def test_a_folder_of_saved_responses_without_answers_leaves_the_file_alone(self):
        self.sync()
        before = self.tree()
        for page in self.fix.glob("pub_decisions*.json"):
            page.unlink()
        code, out = self.sync()
        self.assertEqual((code, self.tree()), (0, before), out)

    def test_an_answer_that_changes_sides_is_no_removal(self):
        self.sync()
        specs = [mf.decision_spec("reject", "doi:10.1186/s13059-026-04315-4", "A paper that is ours after all not"), *self.specs[1:]]
        self.assertEqual(specs[0]["id"], self.specs[0]["id"], "ours and not ours share one document")
        self.build(specs)
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("1 new or changed, 0 taken back", out)
        self.assertEqual((self.held()["accept"], self.held()["reject"]), ([], ["doi:10.1186/s13059-026-04315-4", "oa:W3048553132"]))

    def test_a_garbled_file_is_written_whole_again(self):
        self.sync()
        good = self.file.read_bytes()
        for garbled in ("not json", "[]", '{"v": 1, "accept": "doi:10.1000/x", "hide": [7, "t:UPPER"]}'):
            self.file.write_text(garbled)
            code, out = self.sync()
            self.assertEqual((code, self.file.read_bytes()), (0, good), garbled)


class TestGuards(Base):
    def test_one_or_two_answers_are_taken_back_without_a_question_the_last_ones_included(self):
        self.sync()
        self.build(self.specs[:2])
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("0 new or changed, 2 taken back", out)
        self.assertEqual((self.held()["add"], self.held()["hide"]), ([], []))
        self.build([])   # the last two, and with them an empty read
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.held(), {"v": 1, "accept": [], "reject": [], "add": [], "hide": []})
        self.assertEqual(self.output("refused"), 0)

    def test_more_than_two_at_once_need_allow_shrink(self):
        self.sync()
        before = self.tree()
        self.build(self.specs[:1])
        code, out = self.sync()
        self.assertEqual(code, 1, out)
        self.assertIn("::error::3 answers about publications would be dropped (limit 2); rerun with --allow-shrink if this is intended", out)
        self.assertEqual((self.tree(), self.output("refused")), (before, 1))
        code, out = self.sync("--allow-shrink")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.held()["reject"], [])

    def test_an_empty_read_over_more_than_two_answers_is_refused(self):
        self.sync()
        before = self.tree()
        self.build([])
        code, out = self.sync()
        self.assertEqual(code, 1, out)
        self.assertIn("::error::Firestore returned 0 answers about publications while the file holds 4", out)
        self.assertEqual(self.tree(), before)
        code, out = self.sync("--allow-shrink")
        self.assertEqual((code, self.held()["accept"]), (0, []), out)

    def test_a_refusal_holds_back_only_the_answers(self):
        self.sync()
        mf.build(self.fix)        # four cards arrive in the same run
        self.build([])
        answers = self.file.read_bytes()
        code, out = self.sync()
        self.assertEqual(code, 1, out)
        self.assertEqual(self.file.read_bytes(), answers)
        self.assertTrue((self.repo / "src" / "content" / "team" / "jane-doe.md").is_file(), "the cards were held back too")
        self.assertEqual(self.output("refused"), 1)


class TestValidation(Base):
    def test_the_id_is_the_letter_of_the_kind_and_twenty_hex_of_the_reference(self):
        self.assertGreaterEqual(len(SHARED["ids"]), 5)
        for kind, ref, ident in SHARED["ids"]:
            self.assertEqual(sp.decision_id(kind, ref), ident, ref)
            self.assertRegex(ident, sp.ID_RE)
        self.assertEqual(sp.decision_id("accept", "oa:W1"), sp.decision_id("reject", "oa:W1"))

    def test_every_document_of_the_shared_list_is_accepted_or_refused_as_it_says(self):
        self.assertGreaterEqual(len(SHARED["accepted"]), 15)
        self.assertGreaterEqual(len(SHARED["refused"]), 45)
        for case in SHARED["accepted"]:
            ident, fields = shared_case(case)
            with self.subTest(case["name"]):
                self.assertEqual(sp.validate_decision(ident, fields), (fields["kind"], fields["ref"]))
        for case in SHARED["refused"]:
            ident, fields = shared_case(case)
            with self.subTest(case["name"]):
                with self.assertRaises(pr.Invalid):
                    sp.validate_decision(ident, fields)

    def test_a_refused_document_is_left_out_and_the_others_are_written(self):
        good = mf.decision_spec("hide", "t:akeptpaper", "A kept paper")
        for n, case in enumerate(SHARED["refused"]):
            ident, fields = shared_case(case)
            if not isinstance(ident, str):
                continue
            with self.subTest(case["name"]):
                if self.file.exists():
                    self.file.unlink()
                self.build([good, {"id": ident, "fields": fields}])
                code, out = self.sync()
                self.assertEqual(code, 0, out)
                self.assertIn(f"::warning::Skipped answer about a publication {ident}:", out)
                self.assertEqual(self.held(), {"v": 1, "accept": [], "reject": [], "add": [], "hide": ["t:akeptpaper"]})
                self.assertEqual(self.output("skipped"), 1)

    def test_a_document_that_fails_keeps_the_answer_the_file_held_under_its_id(self):
        self.sync()
        before = self.tree()
        broken = {"id": self.specs[3]["id"], "fields": {**self.specs[3]["fields"], "v": 2}}
        self.build([*self.specs[:3], broken])
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("unsupported schema version v", out)
        self.assertEqual((self.tree(), self.output("skipped")), (before, 1), "the hidden paper came back because its document is broken")

    def test_a_label_never_reaches_the_file(self):
        self.build([mf.decision_spec("reject", "oa:W77", 'A "quoted" <b>label</b> with a \\ and a ü')])
        self.sync()
        self.assertEqual(self.file.read_text(encoding="utf-8").count("label"), 0)
        self.assertEqual(self.held()["reject"], ["oa:W77"])


if __name__ == "__main__":
    unittest.main()
