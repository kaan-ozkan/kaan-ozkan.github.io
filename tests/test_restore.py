import io
import gzip
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.request
import zipfile

from collector.restore import ScopedRedirect, main, restore_assets, restore_checkpoint
from collector.collect import collect
from collector.history import update_history
from test_collector import NOW, config, fetcher


class RestoreTests(unittest.TestCase):
    def test_redirect_drops_token_outside_github(self):
        request = urllib.request.Request('https://api.github.com/artifact',headers={'Authorization':'Bearer test-only'})
        redirect = ScopedRedirect().redirect_request(request,None,302,'Found',{},'https://storage.example/archive.zip')
        self.assertFalse(redirect.has_header('Authorization'))
        internal = ScopedRedirect().redirect_request(request,None,302,'Found',{},'https://api.github.com/next')
        self.assertEqual(internal.get_header('Authorization'),'Bearer test-only')

    def test_restore_latest_unexpired_state_exact_member(self):
        settings = config()
        snapshot, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        compressed = gzip.compress(json.dumps(snapshot).encode())
        archive = io.BytesIO()
        with zipfile.ZipFile(archive,'w') as handle:
            handle.writestr('state.json.gz',compressed)
            handle.writestr('../ignored.txt',b'never extracted')
        listing = {'artifacts':[
            {'name':'ah-snapshot-uploaded-after-state','expired':False,'created_at':'2026-12-16','archive_download_url':'https://api.github.com/newer-history','size_in_bytes':100},
            {'name':'ah-state-latest','expired':False,'created_at':'2026-12-15','archive_download_url':'https://api.github.com/latest','size_in_bytes':100},
            {'name':'ah-state-expired','expired':True,'created_at':'2026-12-17','archive_download_url':'https://api.github.com/expired','size_in_bytes':100},
        ]}
        class Opener:
            def open(self,request,timeout):
                if '/actions/artifacts?' not in request.full_url:
                    assert request.full_url == 'https://api.github.com/latest'
                return io.BytesIO(json.dumps(listing).encode() if '/actions/artifacts?' in request.full_url else archive.getvalue())
        with tempfile.TemporaryDirectory() as directory:
            prior = Path.cwd()
            try:
                os.chdir(directory)
                with patch.dict(os.environ,{'GITHUB_REPOSITORY':'owner/repo','GH_TOKEN':'test-only'}), patch('urllib.request.build_opener',return_value=Opener()):
                    main()
                self.assertEqual(Path('.local/previous/snapshot.json.gz').read_bytes(),compressed)
                self.assertFalse(Path('ignored.txt').exists())
            finally:
                os.chdir(prior)

    def test_slot_requires_complete_pair_and_wrong_market_fails(self):
        settings = config()
        snapshot, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as handle:
            handle.writestr('state.json.gz', gzip.compress(json.dumps(snapshot).encode()))
        with tempfile.TemporaryDirectory() as folder, self.assertRaises(ValueError):
            restore_checkpoint(archive.getvalue(), 'ah-state-slot-0', folder)
        snapshot['region'] = 'US'
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as handle:
            handle.writestr('state.json.gz', gzip.compress(json.dumps(snapshot).encode()))
        with tempfile.TemporaryDirectory() as folder, self.assertRaises(ValueError):
            restore_checkpoint(archive.getvalue(), 'ah-state-old', folder)

    def test_slot_restores_compiled_history_with_snapshot(self):
        settings = config()
        snapshot, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        history = update_history(snapshot, now_ms=int(NOW.timestamp() * 1000))
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as handle:
            handle.writestr('state.json.gz', gzip.compress(json.dumps(snapshot).encode()))
            handle.writestr('history-state.json.gz', gzip.compress(json.dumps(history).encode()))
        with tempfile.TemporaryDirectory() as folder:
            restore_checkpoint(archive.getvalue(), 'ah-state-slot-0', folder)
            self.assertTrue((Path(folder) / 'history-state.json.gz').exists())

    def test_asset_archive_path_traversal_is_rejected(self):
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as handle:
            handle.writestr('../escape.jpg', b'bad')
        with tempfile.TemporaryDirectory() as folder, self.assertRaises(ValueError):
            restore_assets(archive.getvalue(), folder)

    def test_corrupt_latest_slot_falls_back_to_previous_complete_slot(self):
        settings = config()
        snapshot, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        history = update_history(snapshot, now_ms=int(NOW.timestamp() * 1000))
        valid_archive = io.BytesIO()
        with zipfile.ZipFile(valid_archive, 'w') as handle:
            handle.writestr('state.json.gz', gzip.compress(json.dumps(snapshot).encode()))
            handle.writestr('history-state.json.gz', gzip.compress(json.dumps(history).encode()))
        listing = {'artifacts': [
            {'name': 'ah-state-slot-1', 'expired': False, 'created_at': '2026-12-15T09:00:00Z', 'archive_download_url': 'https://api.github.com/broken', 'size_in_bytes': 1},
            {'name': 'ah-state-slot-0', 'expired': False, 'created_at': '2026-12-15T08:00:00Z', 'archive_download_url': 'https://api.github.com/valid', 'size_in_bytes': 100},
        ]}
        class Opener:
            def open(self, request, timeout):
                if '/actions/artifacts?' in request.full_url:
                    return io.BytesIO(json.dumps(listing).encode())
                return io.BytesIO(b'not a zip' if request.full_url.endswith('/broken') else valid_archive.getvalue())
        with tempfile.TemporaryDirectory() as folder:
            prior = Path.cwd()
            try:
                os.chdir(folder)
                with patch.dict(os.environ, {'GITHUB_REPOSITORY': 'owner/repo', 'GH_TOKEN': 'test-only'}), patch('urllib.request.build_opener', return_value=Opener()):
                    main()
                restored = json.loads(gzip.decompress(Path('.local/previous/snapshot.json.gz').read_bytes()))
                self.assertEqual(restored['fingerprint'], snapshot['fingerprint'])
                self.assertTrue(Path('.local/previous/history-state.json.gz').exists())
            finally:
                os.chdir(prior)


if __name__ == '__main__':
    unittest.main()
