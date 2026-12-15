import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import urllib.request
import zipfile

from collector.restore import ScopedRedirect, main


class RestoreTests(unittest.TestCase):
    def test_redirect_drops_token_outside_github(self):
        request = urllib.request.Request('https://api.github.com/artifact',headers={'Authorization':'Bearer test-only'})
        redirect = ScopedRedirect().redirect_request(request,None,302,'Found',{},'https://storage.example/archive.zip')
        self.assertFalse(redirect.has_header('Authorization'))
        internal = ScopedRedirect().redirect_request(request,None,302,'Found',{},'https://api.github.com/next')
        self.assertEqual(internal.get_header('Authorization'),'Bearer test-only')

    def test_restore_latest_unexpired_state_exact_member(self):
        archive = io.BytesIO()
        with zipfile.ZipFile(archive,'w') as handle:
            handle.writestr('state.json.gz',b'expected compressed state')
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
                self.assertEqual(Path('.local/previous/snapshot.json.gz').read_bytes(),b'expected compressed state')
                self.assertFalse(Path('ignored.txt').exists())
            finally:
                os.chdir(prior)


if __name__ == '__main__':
    unittest.main()
