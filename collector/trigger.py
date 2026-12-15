"""A small independent timer dispatches collection only when its check is due."""
from datetime import datetime, timezone
import json
import os
import urllib.error
import urllib.request

if __package__ in (None, ""):
    from freshness import provider_versions, source_advanced
else:
    from .freshness import provider_versions, source_advanced

STATUS_URL = "https://kaan-ozkan.github.io/data/status.json"
WORKFLOW = "auction-house.yml"
INTERVAL_SECONDS = 3600
DISPATCH_LEAD_SECONDS = 60  # Collector waits up to 90s for its actual poll window.


def refresh_due(status, now, versions=None):
    """Publication time cannot stand in for the last actual provider fetch."""
    if versions is not None:
        advanced = source_advanced(status, versions)
        return advanced, "New provider snapshot available" if advanced else "Published markets match the provider"
    try:
        if status.get("schemaVersion") != 1:
            return True, "No supported freshness status"
        fetched = datetime.fromisoformat(status["checkedAt"].replace("Z", "+00:00"))
        if fetched.tzinfo is None:
            return True, "Collector check has no timezone"
        elapsed = (now - fetched).total_seconds()
        if elapsed < -300:
            return True, "Collector check is in the future"
        return elapsed >= INTERVAL_SECONDS - DISPATCH_LEAD_SECONDS, f"Last provider check {max(0, elapsed) / 60:.1f} minutes ago"
    except (KeyError, TypeError, ValueError, AttributeError):
        return True, "Freshness status is absent or invalid"


def trigger(status, runs, now, dispatch, force=False, versions=None):
    active = [run for run in runs if run.get("head_branch") == "main" and
              run.get("status") in ("queued", "in_progress", "pending", "waiting", "requested")]
    if active:
        return {"dispatched": False, "reason": "A collection or deployment is already active"}
    due, reason = refresh_due(status, now, versions)
    if not due and not force:
        return {"dispatched": False, "reason": reason}
    dispatch()
    return {"dispatched": True, "reason": "Forced recovery check" if force else reason}


def main():
    now = datetime.now(timezone.utc)
    # Public status requests never receive the repository credential.
    url = f"{STATUS_URL}?timer={int(now.timestamp() // 60)}"
    public_headers = {"User-Agent": "KaanAuctionTimer/1.0", "Cache-Control": "no-cache"}
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers=public_headers), timeout=20) as response:
            raw = response.read(16_385)
        status = json.loads(raw) if len(raw) <= 16_384 else None
    except (OSError, ValueError):
        status = None
    try:
        with urllib.request.urlopen(urllib.request.Request("https://auctionhouse.tk.gg/api/markets", headers=public_headers), timeout=20) as response:
            index = json.load(response)
        versions = provider_versions(index, int(now.timestamp() * 1000))
    except (OSError, ValueError):
        versions = None
    repository = os.environ["GITHUB_REPOSITORY"]
    root = f"https://api.github.com/repos/{repository}/actions/workflows/{WORKFLOW}"
    headers = {"User-Agent": "KaanAuctionTimer/1.0", "Authorization": f"Bearer {os.environ['GH_TOKEN']}",
               "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
               "Content-Type": "application/json"}
    with urllib.request.urlopen(urllib.request.Request(root + "/runs?branch=main&per_page=10", headers=headers), timeout=20) as response:
        runs = json.load(response)["workflow_runs"]

    def dispatch():
        request = urllib.request.Request(root + "/dispatches", data=b'{"ref":"main"}', headers=headers, method="POST")
        with urllib.request.urlopen(request, timeout=20) as response:
            if response.status != 204:
                raise RuntimeError("Collection dispatch was not accepted")

    result = trigger(status, runs, now, dispatch, os.environ.get("FORCE_REFRESH", "false").lower() == "true", versions)
    print(json.dumps(result))
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as handle:
            handle.write(f"## Auction timer\n\nDispatched: **{result['dispatched']}**. {result['reason']}.\n")


if __name__ == "__main__":
    main()
