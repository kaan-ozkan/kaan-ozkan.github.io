"""Restore the most recent snapshot artifact; never rely on an Actions cache."""
import io
import json
import os
from pathlib import Path
import urllib.parse
import urllib.request
import zipfile


class ScopedRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        redirected = super().redirect_request(request, fp, code, message, headers, new_url)
        if redirected and urllib.parse.urlparse(new_url).hostname != "api.github.com":
            redirected.remove_header("Authorization")
        return redirected


def main():
    repository = os.environ["GITHUB_REPOSITORY"]
    token = os.environ["GH_TOKEN"]
    opener = urllib.request.build_opener(ScopedRedirect())

    def get(url):
        request = urllib.request.Request(url, headers={
            "Authorization": f"Bearer {token}", "User-Agent": "KaanPersonalArbitrage/1.0",
            "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
        })
        with opener.open(request, timeout=45) as response:
            body = response.read(12_000_001)
            if len(body) > 12_000_000:
                raise ValueError("Snapshot artifact exceeds the restore size limit")
            return body

    result = json.loads(get(f"https://api.github.com/repos/{repository}/actions/artifacts?per_page=100"))
    artifacts = [a for a in result["artifacts"] if a["name"].startswith(("ah-state-", "ah-snapshot-")) and not a["expired"]]
    if not artifacts:
        print("First collection: no snapshot artifact to restore.")
        return
    # History is uploaded after state in the same run, but omits item metadata.
    # Prefer complete state even when the accompanying history is a little newer.
    states = [a for a in artifacts if a["name"].startswith("ah-state-")]
    artifact = max(states or artifacts, key=lambda a: a["created_at"])
    with zipfile.ZipFile(io.BytesIO(get(artifact["archive_download_url"]))) as archive:
        member = "state.json.gz" if artifact["name"].startswith("ah-state-") else "history.json.gz"
        info = archive.getinfo(member)
        if info.file_size > 10_000_000:
            raise ValueError("Unexpectedly large snapshot file")
        target = Path(".local/previous/snapshot.json.gz")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(archive.read(info))
    print(f"Restored {artifact['name']} ({artifact['size_in_bytes']:,} bytes).")


if __name__ == "__main__":
    main()
