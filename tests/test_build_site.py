from pathlib import Path
import tempfile
import unittest

from collector.build_site import stage_site


class BuildTests(unittest.TestCase):
    def make_source(self, folder):
        root = Path(folder)
        for name, data in {
            "index.html": "<html>Dashboard</html>", "indexbg.html": "<html>Timer</html>",
            "assets/app.js": "console.log('public')", ".local/output/latest.json": "{}",
            ".local/output/latest.json.gz": "gzip fixture", ".local/output/history/2589.json": "{}",
            ".local/output/status.json": "{}",
            ".local/assets/catalog.json": "{}", ".local/assets/icons/aaaaaaaaaaaaaaaaaaaaaaaa.jpg": "image fixture",
            "README.md": "private setup notes", "collector/config.json": "private code",
        }.items():
            path = root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(data)
        return root

    def test_full_build_is_incremental_and_excludes_private_files(self):
        with tempfile.TemporaryDirectory() as folder:
            root = self.make_source(folder)
            first = stage_site(root)
            second = stage_site(root)
            self.assertGreater(first["copied"], 0)
            self.assertEqual(second["copied"], 0)
            self.assertTrue((root / "_site/data/history/2589.json").exists())
            self.assertTrue((root / "_site/data/latest.json.gz").exists())
            self.assertTrue((root / "_site/data/status.json").exists())
            self.assertFalse((root / "_site/README.md").exists())
            self.assertFalse((root / "_site/collector").exists())
            self.assertFalse((root / "_site/.build-manifest.json").exists())

    def test_ui_only_preserves_data_and_updates_changed_source(self):
        with tempfile.TemporaryDirectory() as folder:
            root = self.make_source(folder)
            stage_site(root)
            (root / "assets/app.js").write_text("console.log('updated public')")
            result = stage_site(root, ui_only=True)
            self.assertEqual(result["copied"], 1)
            self.assertTrue((root / "_site/data/history/2589.json").exists())
            self.assertIn("updated", (root / "_site/assets/app.js").read_text())

    def test_full_build_removes_obsolete_and_unapproved_output(self):
        with tempfile.TemporaryDirectory() as folder:
            root = self.make_source(folder)
            stage_site(root)
            (root / "_site/private.txt").write_text("never publish")
            (root / ".local/output/history/2589.json").unlink()
            result = stage_site(root)
            self.assertGreaterEqual(result["removed"], 2)
            self.assertFalse((root / "_site/private.txt").exists())
            self.assertFalse((root / "_site/data/history/2589.json").exists())


if __name__ == "__main__":
    unittest.main()
