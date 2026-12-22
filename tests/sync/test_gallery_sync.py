"""Tests for the Gallery in the members sync (scripts/sync_gallery.py, run by
scripts/members_sync.py). Run: python3 -m unittest discover -s tests/sync -v
"""

import contextlib
import hashlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

import make_fixtures as mf

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))
import members_sync as ms  # noqa: E402

A, B, C = "photoAaaaaaaaaaaaaaa1", "photoBbbbbbbbbbbbbbb2", "photoCcccccccccccccc3"


def picture(width=1600, height=1200, extra=3000, tail=b""):
    """A JPEG-shaped blob of the given size: the sync reads only the header."""
    sof = b"\xff\xc0" + (11).to_bytes(2, "big") + b"\x08" + height.to_bytes(2, "big") + width.to_bytes(2, "big") + b"\x01\x01\x11\x00"
    return b"\xff\xd8" + sof + tail + b"\xff\xda\x00\x02" + b"c" * extra + b"\xff\xd9"


def rev(data):
    return hashlib.sha256(data).hexdigest()[:16]


def photo(item_id, data=None, **over):
    """(public copy, picture) as the portal writes them. `over` replaces a field of the copy; None leaves it out."""
    data = picture() if data is None else data
    fields = {"v": 1, "caption": "Harvest", "alt": "People in a barley field", "date": "2026-12-01",
              "photoRev": rev(data), "rev": "0123456789abcdef", **over}
    return item_id, {k: v for k, v in fields.items() if v is not None}, data


class Gallery(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.repo = self.root / "repo"
        (self.repo / "src" / "data").mkdir(parents=True)
        (self.repo / "src" / "data" / "firebase-config.json").write_text('{"projectId": "demo-members"}\n')
        self.fix = self.root / "fixture"
        self.content = self.repo / "src" / "content" / "gallery"
        self.assets = self.repo / "src" / "assets" / "gallery"

    def save(self, *photos, pictures=True):
        """The saved responses: no cards, and these photos."""
        mf.build(self.fix, [])
        for old in self.fix.glob("gallery*.json"):
            old.unlink()
        docs = [{"name": f"{mf.DOCS}/gallery_published/{i}", "fields": {k: mf.enc(v) for k, v in f.items()}} for i, f, _ in photos]
        (self.fix / "gallery_published.json").write_text(json.dumps({"documents": docs} if docs else {}))
        for item_id, fields, data in photos:
            if pictures:
                body = {"name": f"{mf.DOCS}/gallery_images/{item_id}", "fields": {"data": mf.enc(data), "rev": mf.enc(rev(data))}}
                (self.fix / f"gallery_images.{item_id}.json").write_text(json.dumps(body))

    def sync(self, *args):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            code = ms.main(["--fixture", str(self.fix), "--repo", str(self.repo), *args])
        return code, out.getvalue()

    def files(self):
        return sorted(str(p.relative_to(self.repo)) for d in (self.content, self.assets) if d.is_dir() for p in d.iterdir())

    def test_a_photo_becomes_a_file_and_a_picture(self):
        self.save(photo(A))
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.files(), [f"src/assets/gallery/{A}.jpg", f"src/content/gallery/{A}.md"])
        self.assertEqual((self.assets / f"{A}.jpg").read_bytes(), picture())
        self.assertEqual((self.content / f"{A}.md").read_text(encoding="utf-8").split("\n"), [
            "---", 'date: "2026-12-01"', 'caption: "Harvest"', 'alt: "People in a barley field"',
            f'photo: "../../assets/gallery/{A}.jpg"', f'item: "{A}"', 'rev: "0123456789abcdef"', "---", ""])

    def test_a_second_run_changes_nothing_and_fetches_no_picture(self):
        self.save(photo(A))
        self.sync()
        (self.fix / f"gallery_images.{A}.json").unlink()
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("1 published gallery photo(s), no changes", out)

    def test_a_new_caption_rewrites_the_file_only(self):
        self.save(photo(A))
        self.sync()
        self.save(photo(A, caption="", rev="fedcba9876543210"), pictures=False)
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("0 added, 1 updated", out)
        self.assertNotIn("caption:", (self.content / f"{A}.md").read_text(encoding="utf-8"))

    def test_a_photo_taken_down_is_removed_and_a_file_written_by_hand_stays(self):
        self.save(photo(A), photo(B))
        self.sync()
        (self.content / "by-hand.md").write_text('---\ndate: 2026-01-01\nalt: "x"\n---\n')
        self.save(photo(B))
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual(self.files(), [f"src/assets/gallery/{B}.jpg", "src/content/gallery/by-hand.md", f"src/content/gallery/{B}.md"])

    def test_more_than_two_removals_need_allow_shrink(self):
        self.save(photo(A), photo(B), photo(C))
        self.sync()
        self.save()
        before = self.files()
        code, out = self.sync()
        self.assertEqual(code, 1, out)
        self.assertIn("3 synced gallery photos would be removed", out)
        self.assertEqual(self.files(), before)
        code, out = self.sync("--allow-shrink")
        self.assertEqual(code, 0, out)
        self.assertEqual(self.files(), [])

    def test_a_dry_run_writes_nothing(self):
        self.save(photo(A))
        code, out = self.sync("--dry-run")
        self.assertEqual(code, 0, out)
        self.assertIn("would write", out)
        self.assertEqual(self.files(), [])

    def test_what_is_refused_is_skipped_and_the_rest_is_written(self):
        small, wide, big = picture(300, 300), picture(1600, 700), picture(extra=65000, tail=b"\xff\xfe" + (65535).to_bytes(2, "big") + b"c" * 65533 + (b"\xff\xfe" + (65535).to_bytes(2, "big") + b"c" * 65533) * 3)
        exif = picture(tail=b"Exif\x00\x00")  # outside any header: it cannot be taken out
        self.assertGreater(len(big), 307200)
        cases = {
            "unsupported schema version v": photo("x1", v=2),
            "alt is not a string": photo("x2", alt=None),
            "alt length 0": photo("x3", alt=""),
            "caption is more than one line": photo("x4", caption="a\nb"),
            "not a day of the calendar": photo("x5", date="2026-02-30"),
            "invalid photoRev": photo("x6", photoRev="short"),
            "does not match its rev": photo("x7", photoRev="aaaaaaaaaaaaaaaa"),
            "picture is 300x300": photo("x8", small),
            "picture is 1600x700": photo("x9", wide),
            "outside 2000-307200": photo("x10", big),
            "cannot be removed": photo("x11", exif),
        }
        self.save(photo(A), *cases.values())
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        for reason in cases:
            self.assertIn(reason, out)
        self.assertEqual(self.files(), [f"src/assets/gallery/{A}.jpg", f"src/content/gallery/{A}.md"])

    def test_camera_data_is_taken_out_and_the_next_run_changes_nothing(self):
        stored = picture(tail=b"\xff\xe1\x00\x08Exif\x00\x00")
        self.save(photo(A, stored))
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertEqual((self.assets / f"{A}.jpg").read_bytes(), picture())
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("1 published gallery photo(s), no changes", out)
        self.assertNotIn("wrote", out)

    def test_a_missing_picture_skips_the_photo(self):
        self.save(photo(A), pictures=False)
        code, out = self.sync()
        self.assertEqual(code, 0, out)
        self.assertIn("the picture document does not exist", out)
        self.assertEqual(self.files(), [])


if __name__ == "__main__":
    unittest.main()
