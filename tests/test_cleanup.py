import io
import json
import os
import unittest
from unittest.mock import patch

from collector.cleanup import main


class CleanupTests(unittest.TestCase):
    def test_only_obsolete_state_and_pages_are_deleted(self):
        listing = {"artifacts": [
            {"id": 1, "name": "github-pages", "created_at": "2026-12-15T01:00:00Z", "expired": False},
            {"id": 2, "name": "github-pages", "created_at": "2026-12-15T02:00:00Z", "expired": False},
            {"id": 3, "name": "github-pages", "created_at": "2026-12-15T03:00:00Z", "expired": False},
            {"id": 4, "name": "ah-state-legacy", "created_at": "2026-12-15T01:00:00Z", "expired": False},
            {"id": 5, "name": "ah-state-slot-0", "created_at": "2026-12-15T02:00:00Z", "expired": False},
            {"id": 6, "name": "ah-state-slot-1", "created_at": "2026-12-15T03:00:00Z", "expired": False},
            {"id": 7, "name": "ah-snapshot-hour", "created_at": "2026-12-15T01:00:00Z", "expired": False},
            {"id": 8, "name": "ah-assets-current", "created_at": "2026-12-15T01:00:00Z", "expired": False},
            {"id": 9, "name": "unrelated-test-output", "created_at": "2026-12-15T01:00:00Z", "expired": False},
        ]}
        deleted = []
        def request(req, timeout):
            if req.get_method() == "DELETE":
                deleted.append(int(req.full_url.rsplit("/", 1)[-1]))
                return io.BytesIO(b"")
            return io.BytesIO(json.dumps(listing).encode())
        with patch.dict(os.environ, {"GITHUB_REPOSITORY": "owner/repo", "GH_TOKEN": "test-only"}), patch("urllib.request.urlopen", side_effect=request):
            main()
        self.assertEqual(sorted(deleted), [1, 4])


if __name__ == "__main__":
    unittest.main()
