"""Bound Actions storage after a successful deployment; keep recovery copies."""
import json
import os
import urllib.request


def main():
    repository = os.environ["GITHUB_REPOSITORY"]
    token = os.environ["GH_TOKEN"]
    root = f"https://api.github.com/repos/{repository}/actions/artifacts"
    headers = {"Authorization": f"Bearer {token}", "User-Agent": "KaanPersonalArbitrage/2.0",
               "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}
    artifacts = []
    for page in range(1, 11):
        with urllib.request.urlopen(urllib.request.Request(f"{root}?per_page=100&page={page}", headers=headers), timeout=30) as response:
            batch = json.load(response)["artifacts"]
        artifacts += [a for a in batch if not a["expired"]]
        if len(batch) < 100:
            break
    removed = 0
    for group in ([a for a in artifacts if a["name"] == "github-pages"],
                  [a for a in artifacts if a["name"].startswith("ah-state-")]):
        ordered = sorted(group, key=lambda a: a["created_at"], reverse=True)
        for artifact in ordered[2:]:
            request = urllib.request.Request(f"{root}/{artifact['id']}", headers=headers, method="DELETE")
            with urllib.request.urlopen(request, timeout=30):
                pass
            removed += 1
    print(f"Removed {removed} obsolete state/Pages artifacts; latest two retained.")


if __name__ == "__main__":
    main()
