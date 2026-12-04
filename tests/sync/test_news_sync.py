"""Tests for the news posts of the members sync (scripts/sync_news.py, run by
scripts/members_sync.py). Run: python3 -m unittest discover -s tests/sync -v

Every case runs against a temporary repo tree (the config file, the team
folders and the news folder with one hand-written post), fed by saved REST
responses built by make_fixtures.py. The documents the job accepts and refuses
are the list of tests/shared/news-documents.json.
"""

import contextlib
import http.server
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.parse
from pathlib import Path
from unittest import mock

import make_fixtures as mf

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import members_sync as ms  # noqa: E402
import portal_rest as pr  # noqa: E402
import sync_news as sn  # noqa: E402

ms.RETRY_DELAY = 0

LAUNCH = "2026-04-08-site-launch"
HAND_WRITTEN = (
    "---\n"
    "title: New lab website launched\n"
    "date: 2026-04-08\n"
    "tags: [lab news]\n"
    "summary: The lab has a new website.\n"
    "---\n\n"
    "We are excited to announce the launch of our new lab website.\n"
)
FIELD_MD = (
    '---\n'
    'title: "Field season is over"\n'
    'date: "2026-11-02"\n'
    'tags: ["field work", "wild barley"]\n'
    'summary: "Four weeks, nine sites, 212 new accessions."\n'
    'text: "We are back from the field.\\n\\nThe collection of *Hordeum spontaneum* grew by 212 accessions."\n'
    'post: "postAaaaaaaaaaaaaaaa01"\n'
    'rev: "{rev}"\n'
    '---\n'
)
SHARED = json.loads((ROOT / "tests" / "shared" / "news-documents.json").read_text(encoding="utf-8"))


def expand(value):
    """A value of the shared list: {"repeat": [unit, n]} is the unit written n times."""
    if isinstance(value, dict) and list(value) == ["repeat"]:
        return value["repeat"][0] * value["repeat"][1]
    return value


def shared_fields(case):
    fields = {**SHARED["base"], **{k: expand(v) for k, v in case["set"].items()}}
    for key in case.get("drop", []):
        del fields[key]
    return fields


def front_matter(text):
    """{key: value} of a synced file: every line between the fences is `key: <JSON>`."""
    lines = text.split("\n")
    assert lines[0] == "---" and lines[-2:] == ["---", ""], text[:80]
    out = {}
    for line in lines[1:-2]:
        key, _, raw = line.partition(": ")
        out[key] = json.loads(raw)
    return out


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = self.root / "repo"
        (self.repo / "src" / "data").mkdir(parents=True)
        (self.repo / "src" / "data" / "firebase-config.json").write_text('{"projectId": "demo-members"}\n')
        self.team = self.repo / "src" / "content" / "team"
        self.team.mkdir(parents=True)
        self.news = self.repo / "src" / "content" / "news"
        self.news.mkdir(parents=True)
        (self.news / f"{LAUNCH}.md").write_text(HAND_WRITTEN, encoding="utf-8")
        self.fix = self.root / "fixture"
        self.cards = []
        self.posts = mf.base_news_specs()
        self.build()
        self.out_file = self.root / "github_output"
        patcher = mock.patch.dict(os.environ, {"GITHUB_OUTPUT": str(self.out_file)})
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("GITHUB_STEP_SUMMARY", None)

    def build(self, pages=None):
        mf.build(self.fix, self.cards)
        mf.build_news(self.fix, self.posts, pages)

    def sync(self, *args):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = ms.main(["--repo", str(self.repo), "--fixture", str(self.fix), *args])
        return code, buf.getvalue()

    def files(self):
        return {p.name: p.read_text(encoding="utf-8") for p in sorted(self.news.iterdir()) if p.is_file()}

    def tree(self):
        """Every file of the repo, to see that nothing else was touched."""
        return {str(p.relative_to(self.repo)): p.read_bytes() for p in sorted(self.repo.rglob("*")) if p.is_file()}

    def skipped(self):
        for line in self.out_file.read_text().splitlines()[::-1]:
            if line.startswith("skipped="):
                return int(line.split("=")[1])
        self.fail("no skipped= line in GITHUB_OUTPUT")

    def post(self, slug):
        return next(s for s in self.posts if s["fields"].get("slug") == slug)


class TestRun(Base):
    def test_first_run_writes_the_posts_and_a_second_run_changes_nothing(self):
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        files = self.files()
        self.assertEqual(sorted(files), [
            "2026-04-08-site-launch.md", "2026-11-02-field-season.md", "2026-11-20-open-position.md", "2026-12-01-seminar.md",
        ])
        rev = self.post("2026-11-02-field-season")["fields"]["rev"]
        self.assertEqual(files["2026-11-02-field-season.md"], FIELD_MD.format(rev=rev))
        self.assertEqual(files[f"{LAUNCH}.md"], HAND_WRITTEN)
        self.assertIn("Fetched 3 published news post(s): 3 added, 0 updated, 0 removed, 0 unchanged", out)
        self.assertIn("wrote src/content/news/2026-12-01-seminar.md", out)
        self.assertEqual(self.skipped(), 0)
        self.assertEqual(self.out_file.read_text().splitlines()[-1], "refused=0")

        # empty keys are not written; the text of a post is one line of the file
        position = files["2026-11-20-open-position.md"]
        self.assertNotIn("tags:", position)
        self.assertNotIn("summary:", position)
        self.assertEqual(front_matter(position)["text"], self.post("2026-11-20-open-position")["fields"]["body"])
        # Astro would take a `slug` key as the id of the entry: the address is the file name
        for name, text in files.items():
            self.assertNotIn("\nslug:", text, name)
            self.assertTrue(text.endswith("---\n") or name == f"{LAUNCH}.md", name)

        before = self.tree()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("Fetched 3 published news post(s), no changes", out)
        self.assertEqual(self.tree(), before)

    def test_changed_post_rewrites_only_its_file(self):
        self.sync()
        before = self.files()
        self.post("2026-12-01-seminar")["fields"]["title"] = "Seminar moved to Friday"
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        after = self.files()
        self.assertIn('title: "Seminar moved to Friday"', after["2026-12-01-seminar.md"])
        self.assertEqual({k for k in after if after[k] != before[k]}, {"2026-12-01-seminar.md"})
        self.assertIn("0 added, 1 updated, 0 removed, 2 unchanged", out)

    def test_unpublished_post_removes_its_file(self):
        self.sync()
        self.posts = [s for s in self.posts if s["fields"]["slug"] != "2026-11-20-open-position"]
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(sorted(self.files()), ["2026-04-08-site-launch.md", "2026-11-02-field-season.md", "2026-12-01-seminar.md"])
        self.assertIn("deleted src/content/news/2026-11-20-open-position.md", out)
        self.assertIn("1 removed", out)

    def test_dry_run_writes_nothing(self):
        before = self.tree()
        code, out = self.sync("--dry-run")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.tree(), before)
        self.assertIn("would write src/content/news/2026-11-02-field-season.md", out)
        self.assertIn("Dry run", out)

    def test_values_are_tidied_on_the_way_to_the_file(self):
        self.posts = [mf.news_spec(
            "postTidy0000000000001", "2026-12-02-tidy", "  Two   spaces  ", "2026-12-02",
            "\r\n\r\nfirst line   \r\nsecond\rthird\n\n\n",
            summary=" a  summary ", tags=" barley ,, wheat ,barley,  two  words ",
        )]
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        fm = front_matter(self.files()["2026-12-02-tidy.md"])
        self.assertEqual(fm["title"], "Two spaces")
        self.assertEqual(fm["summary"], "a summary")
        self.assertEqual(fm["tags"], ["barley", "wheat", "two words"])
        self.assertEqual(fm["text"], "first line\nsecond\nthird")
        self.assertEqual(list(fm), ["title", "date", "tags", "summary", "text", "post", "rev"])

    def test_text_that_would_break_yaml_or_markdown_is_one_safe_line(self):
        hostile = (
            '---\ntitle: other\n---\n\n<script>alert("x")</script>\n\n# heading\n\n'
            "it's: a #comment {brace} [bracket] & *star !bang |pipe >fold %percent @at `tick`\n\n"
            "back\\slash \u2028 separator \u2029 paragraph \u00a0 nbsp \U0001f33e emoji"
        )
        self.posts = [mf.news_spec("postHost0000000000001", "2026-12-02-hostile", 'A "quoted": title #1 \\', "2026-12-02", hostile,
                                   summary="--- 'x' \u2028", tags='a"b, c: d, [e], #f')]
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        raw = (self.news / "2026-12-02-hostile.md").read_bytes().decode("utf-8")
        self.assertEqual(len(raw.split("\n")), 10, "a value of the front matter runs over a line")
        for sep in ("\u2028", "\u2029", "\r"):
            self.assertNotIn(sep, raw)
        self.assertIn("\\u2028", raw)
        fm = front_matter(raw)
        self.assertEqual(fm["title"], 'A "quoted": title #1 \\')
        self.assertEqual(fm["text"], hostile)
        self.assertEqual(fm["tags"], ['a"b', "c: d", "[e]", "#f"])
        self.assertEqual(fm["summary"], "--- 'x'")  # U+2028 is white space: tidied away at the end

    def test_http_lists_the_news_collection_page_by_page(self):
        fix, hits = self.fix, []

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                hits.append(self.path)
                url = urllib.parse.urlparse(self.path)
                prefix = "/v1/projects/demo-members/databases/(default)/documents/"
                token = urllib.parse.parse_qs(url.query).get("pageToken", [None])[0]
                name = url.path[len(prefix):] + (".json" if token is None else f".{token}.json")
                f = fix / name
                code, body = (200, f.read_bytes()) if url.path.startswith(prefix) and f.is_file() else (404, b"{}")
                if url.path == prefix + "pub_decisions":
                    code, body = 200, b"{}"  # a collection without documents, as Firestore lists it
                self.send_response(code)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            code = ms.main(["--repo", str(self.repo), "--base-url", f"http://127.0.0.1:{server.server_port}"])
        self.assertEqual(code, 0, buf.getvalue())
        self.assertIn("3 added", buf.getvalue())
        listed = [h for h in hits if "/documents/news_published?" in h]
        self.assertEqual(len(listed), 2)
        self.assertIn("pageSize=300", listed[0])
        self.assertIn("pageToken=page2", listed[1])


class TestGuards(Base):
    def test_zero_posts_refused_while_synced_files_exist(self):
        self.sync()
        before = self.tree()
        self.posts = []
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 1)
        self.assertIn("::error::Firestore returned 0 published news posts while 3 synced file(s) exist", out)
        self.assertIn("--allow-shrink", out)
        self.assertEqual(self.tree(), before)

    def test_the_last_one_or_two_posts_are_taken_down_without_a_question(self):
        # An admin unpublishes the only post of the portal: the job must not need a run by hand.
        for left in (1, 2):
            with self.subTest(synced=left):
                self.posts = mf.base_news_specs()[:left]
                self.build()
                self.sync("--allow-shrink")   # start from exactly these files
                self.assertEqual(len(self.files()), left + 1)
                self.posts = []
                self.build()
                code, out = self.sync()
                self.assertEqual(code, 0, out)
                self.assertEqual(self.files(), {f"{LAUNCH}.md": HAND_WRITTEN})
                self.assertIn(f"{left} removed", out)
                self.assertNotIn("::error::", out)
                self.assertEqual(self.out_file.read_text().splitlines()[-1], "refused=0")

    def test_zero_posts_accepted_with_allow_shrink_and_the_hand_written_post_stays(self):
        self.sync()
        self.posts = []
        self.build()
        code, out = self.sync("--allow-shrink")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.files(), {f"{LAUNCH}.md": HAND_WRITTEN})
        self.assertIn("3 removed", out)

    def test_zero_posts_fine_without_synced_files(self):
        self.posts = []
        self.build()
        before = self.tree()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("::notice::Fetched 0 published news post(s), no changes", out)
        self.assertEqual(self.tree(), before)

    def test_more_than_two_removals_refused_without_allow_shrink(self):
        self.posts += [mf.news_spec("postDddddddddddddddd04", "2026-12-02-four", "Four", "2026-12-02", "Four.")]
        self.build()
        self.sync()
        before = self.tree()
        self.posts = self.posts[:1]
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 1)
        self.assertIn("::error::3 synced news posts would be removed (limit 2)", out)
        self.assertEqual(self.tree(), before)
        code, out = self.sync("--allow-shrink")
        self.assertEqual(code, 0, out)
        self.assertEqual(sorted(self.files()), ["2026-04-08-site-launch.md", "2026-11-02-field-season.md"])

    def test_two_removals_allowed(self):
        self.sync()
        self.posts = self.posts[:1]
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("2 removed", out)

    def test_refused_news_does_not_stop_the_cards(self):
        self.sync()
        self.posts = []
        self.cards = mf.base_specs()
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 1)
        self.assertIn("published news posts while 3 synced file(s) exist", out)
        self.assertIn("Fetched 4 published card(s): 4 added", out)
        self.assertTrue((self.team / "jane-doe.md").is_file())
        self.assertEqual(len(self.files()), 4)
        # the workflow reads this line: one kind refused, the other carried out in full
        self.assertEqual(self.out_file.read_text().splitlines()[-1], "refused=1")

    def test_refused_cards_do_not_stop_the_news(self):
        self.cards = mf.base_specs()
        self.posts = []
        self.build()
        self.sync()
        self.cards = []
        self.posts = mf.base_news_specs()
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 1)
        self.assertIn("::error::Firestore returned 0 published cards", out)
        self.assertTrue((self.team / "jane-doe.md").is_file())
        self.assertIn("Fetched 3 published news post(s): 3 added", out)
        self.assertEqual(len(self.files()), 4)

    def test_failed_fetch_of_the_news_writes_nothing_at_all(self):
        self.cards = mf.base_specs()
        self.build()
        (self.fix / "news_published.page2.json").unlink()
        before = self.tree()
        code, out = self.sync()
        self.assertEqual(code, 1)
        self.assertIn("::error::Members sync failed", out)
        self.assertEqual(self.tree(), before)  # the cards were fetched and are fine, and still not written

    def test_fixtures_without_news_leave_the_news_folder_alone(self):
        self.sync()
        before = self.files()
        for f in self.fix.glob("news_published*.json"):
            f.unlink()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertNotIn("news post", out)
        self.assertEqual(self.files(), before)


class TestSkips(Base):
    def test_every_document_of_the_shared_list_is_accepted_or_refused_as_it_says(self):
        for case in SHARED["accepted"]:
            with self.subTest(accepted=case["name"]):
                post = sn.validate_post("postShared00000000001", shared_fields(case))
                text = sn.render_post(post)
                self.assertEqual(front_matter(text)["post"], "postShared00000000001")
                self.assertNotIn("\r", text)
        for case in SHARED["refused"]:
            with self.subTest(refused=case["name"]):
                with self.assertRaises(pr.Invalid):
                    sn.validate_post("postShared00000000001", shared_fields(case))

    def test_refused_documents_are_skipped_one_by_one_and_never_written(self):
        bad = []
        for n, case in enumerate(SHARED["refused"]):
            fields = shared_fields(case)
            if "slug" not in case["set"] and "slug" not in case.get("drop", []):
                fields["slug"] = f"2026-11-02-bad-{n}"  # a slug of its own: two posts with one slug are both skipped
            bad.append({"id": f"postBad{n:014d}", "fields": fields})
        self.posts += bad
        self.build(pages=[self.posts])
        before_other = {str(p.relative_to(self.repo)) for p in self.repo.rglob("*") if p.is_file() and p.parent != self.news}
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.skipped(), len(bad))
        self.assertEqual(sorted(self.files()), [
            "2026-04-08-site-launch.md", "2026-11-02-field-season.md", "2026-11-20-open-position.md", "2026-12-01-seminar.md",
        ])
        self.assertEqual(out.count("::warning::Skipped news post postBad"), len(bad))
        self.assertIn("Fetched 47 published news post(s): 3 added", out)
        after_other = {str(p.relative_to(self.repo)) for p in self.repo.rglob("*") if p.is_file() and p.parent != self.news}
        self.assertEqual(after_other, before_other)  # a slug that climbs out of the folder wrote nothing anywhere

    def test_reasons_name_the_field(self):
        self.posts = [
            mf.news_spec("postR00000000000000001", "2026-12-02-a", "x" * 121, "2026-12-02", "Text."),
            mf.news_spec("postR00000000000000002", "2026-12-02-b", "Title", "2026-02-30", "Text."),
            mf.news_spec("postR00000000000000003", "2026-12-02-c", "Title", "2026-12-02", " \n "),
            mf.news_spec("postR00000000000000004", "2026-12-02-d", "Title", "2026-12-02", "Text.", tags="a\nb"),
            mf.news_spec("bad id!", "2026-12-02-e", "Title", "2026-12-02", "Text."),
            mf.news_spec("postR00000000000000006", "2026-12-02-f", "Title", "2026-12-02", "next\u0085line"),
        ]
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        for reason in ("title length 121 outside 1-120", "date 2026-02-30 is not a day of the calendar", "body is empty",
                       "tags is more than one line", "document id is not a valid post id", "body contains a control character"):
            self.assertIn(reason, out)
        self.assertEqual(self.skipped(), 6)
        self.assertEqual(sorted(self.files()), ["2026-04-08-site-launch.md"])

    def test_keys_the_contract_does_not_name_are_not_read(self):
        spec = mf.news_spec("postExtra000000000001", "2026-12-02-extra", "Title", "2026-12-02", "Text.", status="published", slugs=7)
        self.posts = [spec]
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        text = self.files()["2026-12-02-extra.md"]
        self.assertNotIn("status", text)
        self.assertNotIn("slugs", text)

    def test_two_posts_with_one_slug_are_both_skipped_and_the_previous_file_kept(self):
        self.sync()
        before = self.files()["2026-12-01-seminar.md"]
        self.post("2026-12-01-seminar")["fields"]["title"] = "Changed"
        self.posts.append(mf.news_spec("postTwin0000000000001", "2026-12-01-seminar", "Twin", "2026-12-01", "Twin."))
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.files()["2026-12-01-seminar.md"], before)
        self.assertEqual(out.count("slug '2026-12-01-seminar' is used by 2 posts"), 2)
        self.assertEqual(self.skipped(), 2)

    def test_skipped_post_keeps_its_previous_file_and_is_not_a_removal(self):
        self.sync()
        before = self.files()
        self.post("2026-12-01-seminar")["fields"]["date"] = "2026-02-31"
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.files(), before)
        self.assertEqual(self.skipped(), 1)
        self.assertIn("no changes", out)

    def test_slug_held_by_another_posts_file_is_not_taken(self):
        self.sync()
        before = self.files()["2026-12-01-seminar.md"]
        # the seminar's own document lost its slug (its file stays), and another post now claims it
        del self.post("2026-12-01-seminar")["fields"]["slug"]
        self.posts.append(mf.news_spec("postThief000000000001", "2026-12-01-seminar", "Thief", "2026-12-01", "Thief."))
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.files()["2026-12-01-seminar.md"], before)
        self.assertIn("belongs to the file of another post", out)
        self.assertEqual(self.skipped(), 2)


class TestOwnership(Base):
    def test_hand_written_post_is_never_deleted(self):
        self.posts = []
        self.build()
        code, out = self.sync("--allow-shrink")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.files(), {f"{LAUNCH}.md": HAND_WRITTEN})

    def test_published_post_takes_over_a_hand_written_file_with_its_slug(self):
        self.posts.append(mf.news_spec("postLaunch00000000001", LAUNCH, "New lab website launched", "2026-04-08",
                                       "We are excited to announce the launch of our new lab website.", tags="lab news"))
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        fm = front_matter(self.files()[f"{LAUNCH}.md"])
        self.assertEqual(fm["post"], "postLaunch00000000001")
        self.assertEqual(fm["text"], "We are excited to announce the launch of our new lab website.")
        # from here on the file is the document's: unpublishing it removes the file
        self.posts.pop()
        self.build()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertNotIn(f"{LAUNCH}.md", self.files())

    def test_files_the_job_does_not_own_are_never_touched(self):
        (self.news / "drafts").mkdir()
        nested = self.news / "drafts" / "2026-12-02-nested.md"
        nested.write_text('---\ntitle: "Nested"\ndate: "2026-12-02"\npost: "postGone0000000000001"\n---\n', encoding="utf-8")
        odd = self.news / "Notes.md"
        odd.write_text('---\ntitle: "Odd name"\ndate: "2026-12-02"\npost: "postGone0000000000002"\n---\n', encoding="utf-8")
        (self.news / "readme.txt").write_text("keep\n")
        self.posts = []
        self.build()
        code, out = self.sync("--allow-shrink")
        self.assertEqual(code, 0, out)
        self.assertTrue(nested.is_file())
        self.assertTrue(odd.is_file())
        self.assertTrue((self.news / "readme.txt").is_file())
        self.assertIn("no changes", out)

    def test_nothing_outside_the_news_folder_is_touched(self):
        (self.repo / "src" / "data" / "publications.json").write_text("[]\n")
        before = {k: v for k, v in self.tree().items() if not k.startswith("src/content/news/")}
        self.sync()
        after = {k: v for k, v in self.tree().items() if not k.startswith("src/content/news/")}
        self.assertEqual(after, before)


class TestUnits(unittest.TestCase):
    def test_tidy(self):
        self.assertEqual(pr.tidy("  a \t b\u00a0\u2028c  "), "a b c")
        self.assertEqual(pr.tidy("e\u0301"), "\u00e9")  # composed (NFC)
        self.assertEqual(pr.tidy("   "), "")

    def test_frontmatter_value(self):
        text = '---\ntitle: "T"\npost: "abc"\nuid: plain\n---\nbody\npost: "in the body"\n'
        self.assertEqual(pr.frontmatter_value(text, "post"), "abc")
        self.assertEqual(pr.frontmatter_value(text, "uid"), "plain")
        self.assertIsNone(pr.frontmatter_value(text, "rev"))
        self.assertIsNone(pr.frontmatter_value('---\npost: ""\n---\n', "post"))
        self.assertIsNone(pr.frontmatter_value('---\npost: "broken\n---\n', "post"))
        self.assertIsNone(pr.frontmatter_value("no front matter\npost: x\n", "post"))
        self.assertIsNone(pr.frontmatter_value('---\nsubpost: "x"\n---\n', "post"))

    def test_fixture_source_covers_what_it_holds(self):
        with tempfile.TemporaryDirectory() as d:
            mf.build(d, [])
            src = pr.FixtureSource(d)
            self.assertTrue(src.has("published"))
            self.assertFalse(src.has("news_published"))
            self.assertEqual(src.list("published"), [])
            with self.assertRaises(pr.FetchError):
                src.list("news_published")
            with self.assertRaises(pr.NotFound):
                src.get("site/facts")
            (Path(d) / "site.facts.json").write_text('{"name": "x/site/facts", "fields": {}}')
            self.assertEqual(src.get("site/facts")["name"], "x/site/facts")
            with self.assertRaises(ValueError):
                src.list("../etc")

    def test_tree_refuses_a_path_outside_the_news_folder(self):
        tree = sn.NewsTree(Path("/tmp/repo"))
        self.assertEqual(tree.md("2026-12-02-ok").name, "2026-12-02-ok.md")
        for slug in ("../2026-12-02-x", "2026-12-02-x/y", "2026-12-02-X", "x", "", "2026-12-02-" + "a" * 70):
            with self.assertRaises(ValueError):
                tree.md(slug)


if __name__ == "__main__":
    unittest.main()
