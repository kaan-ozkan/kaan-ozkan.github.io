"""Restore a validated checkpoint and independently cached item assets."""
import gzip
import io
import json
import math
import os
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
import re
import urllib.parse
import urllib.request
import zipfile

if __package__ in (None, ""):
    from collect import FIELDS
    from history import validate_history
else:
    from .collect import FIELDS
    from .history import validate_history

MAX_ARCHIVE = 100_000_000
MAX_JSON = 120_000_000


class ScopedRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, message, headers, new_url):
        redirected = super().redirect_request(request, fp, code, message, headers, new_url)
        if redirected and urllib.parse.urlparse(new_url).hostname != "api.github.com":
            redirected.remove_header("Authorization")
        return redirected


def unpack_json(data):
    with gzip.GzipFile(fileobj=io.BytesIO(data)) as handle:
        raw = handle.read(MAX_JSON + 1)
    if len(raw) > MAX_JSON:
        raise ValueError("Checkpoint JSON exceeds the decompressed size limit")
    return json.loads(raw)


def validate_snapshot(snapshot):
    if not isinstance(snapshot, dict) or snapshot.get("schemaVersion") != 1 or snapshot.get("fields") != FIELDS:
        raise ValueError("Unsupported snapshot checkpoint")
    if snapshot.get("region") != "EU" or snapshot.get("ruleset") != "Normal":
        raise ValueError("Checkpoint belongs to a different economy")
    if not isinstance(snapshot.get("fetchedAt"), str):
        raise ValueError("Invalid checkpoint fetch time")
    stamp = datetime.fromisoformat(snapshot["fetchedAt"].replace("Z", "+00:00"))
    if stamp.tzinfo is None:
        raise ValueError("Checkpoint fetch time has no timezone")
    markets = snapshot.get("markets", {})
    expected = {"alliance": "eu-2-111", "horde": "eu-2-114", "neutral": "eu-2-117"}
    if set(markets) != set(expected):
        raise ValueError("Incomplete checkpoint markets")
    for name, key in expected.items():
        market = markets[name]
        if market.get("key") != key or type(market.get("snapshot")) is not int or not isinstance(market.get("rows"), list):
            raise ValueError("Invalid checkpoint market identity")
        if market["snapshot"] <= 0 or market["snapshot"] > int(stamp.timestamp() * 1000) + 300_000:
            raise ValueError("Checkpoint source time is invalid")
        for row in market["rows"]:
            if not isinstance(row, list) or len(row) != len(FIELDS) + 1 or type(row[0]) is not int or row[0] <= 0:
                raise ValueError("Invalid checkpoint row")
            if any(value is not None and (type(value) not in (int, float) or not math.isfinite(value)) for value in row[1:]):
                raise ValueError("Nonnumeric checkpoint market field")
    if "items" in snapshot and (not isinstance(snapshot["items"], dict) or any(not isinstance(item, dict) for item in snapshot["items"].values())):
        raise ValueError("Invalid checkpoint item catalog")
    return snapshot


def restore_checkpoint(archive_bytes, artifact_name, directory):
    directory = Path(directory)
    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
        member = "state.json.gz" if artifact_name.startswith("ah-state-") else "history.json.gz"
        info = archive.getinfo(member)
        if info.file_size > MAX_ARCHIVE:
            raise ValueError("Unexpectedly large checkpoint member")
        compressed = archive.read(info)
        state = validate_snapshot(unpack_json(compressed))
        history_bytes = None
        if "history-state.json.gz" in archive.namelist():
            history_info = archive.getinfo("history-state.json.gz")
            if history_info.file_size > MAX_ARCHIVE:
                raise ValueError("Unexpectedly large history member")
            history_bytes = archive.read(history_info)
            history = validate_history(unpack_json(history_bytes))
            for name, saved in history["markets"].items():
                if name not in state["markets"] or saved.get("key") != state["markets"][name]["key"]:
                    raise ValueError("History/checkpoint economy mismatch")
        elif artifact_name.startswith("ah-state-slot-"):
            raise ValueError("Incomplete checkpoint slot")
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "snapshot.json.gz").write_bytes(compressed)
    if history_bytes is not None:
        (directory / "history-state.json.gz").write_bytes(history_bytes)
    return state


def restore_assets(archive_bytes, directory):
    directory = Path(directory)
    with zipfile.ZipFile(io.BytesIO(archive_bytes)) as archive:
        entries = [entry for entry in archive.infolist() if not entry.is_dir()]
        if len(entries) > 15_000 or sum(e.file_size for e in entries) > 200_000_000:
            raise ValueError("Asset archive exceeds size limits")
        for entry in entries:
            name = PurePosixPath(entry.filename)
            if name.is_absolute() or ".." in name.parts or not (
                entry.filename in ("catalog.json", "commerce-cache.json.gz") or re.fullmatch(r"icons/[0-9a-f]{24}\.(?:jpg|jpeg|png|webp)", entry.filename)
            ):
                raise ValueError("Unexpected asset archive path")
            if entry.file_size > (10_000_000 if entry.filename in ("catalog.json", "commerce-cache.json.gz") else 256_000):
                raise ValueError("Asset member exceeds size limit")
        if "catalog.json" not in archive.namelist():
            raise ValueError("Missing cached item catalog")
        catalog = json.loads(archive.read("catalog.json"))
        if catalog.get("schemaVersion") != 1 or not isinstance(catalog.get("items"), dict):
            raise ValueError("Invalid cached item catalog")
        if "commerce-cache.json.gz" in archive.namelist():
            with gzip.GzipFile(fileobj=io.BytesIO(archive.read("commerce-cache.json.gz"))) as stream:
                raw = stream.read(32_000_001)
            if len(raw) > 32_000_000:
                raise ValueError("Commerce cache exceeds expanded limit")
            reference = json.loads(raw)
            if reference.get("schemaVersion") != 1 or reference.get("game") != "Forever" or not all(isinstance(reference.get(key), dict) for key in ("items", "vendors", "vendorIndex", "recipes")):
                raise ValueError("Invalid cached commerce reference")
        for entry in entries:
            target = directory.joinpath(*PurePosixPath(entry.filename).parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.read(entry))


def main():
    repository = os.environ["GITHUB_REPOSITORY"]
    token = os.environ["GH_TOKEN"]
    opener = urllib.request.build_opener(ScopedRedirect())

    def get(url):
        if urllib.parse.urlparse(url).hostname != "api.github.com":
            raise ValueError("Unexpected GitHub API endpoint")
        request = urllib.request.Request(url, headers={
            "Authorization": f"Bearer {token}", "User-Agent": "KaanPersonalArbitrage/2.0",
            "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28",
        })
        with opener.open(request, timeout=45) as response:
            body = response.read(MAX_ARCHIVE + 1)
            if len(body) > MAX_ARCHIVE:
                raise ValueError("Artifact exceeds the restore size limit")
            return body

    artifacts = []
    for page in range(1, 11):
        result = json.loads(get(f"https://api.github.com/repos/{repository}/actions/artifacts?per_page=100&page={page}"))
        batch = result["artifacts"]
        artifacts += [a for a in batch if not a["expired"]]
        if len(batch) < 100:
            break
    states = sorted((a for a in artifacts if a["name"].startswith("ah-state-")), key=lambda a: a["created_at"], reverse=True)
    snapshots = sorted((a for a in artifacts if a["name"].startswith("ah-snapshot-")), key=lambda a: a["created_at"], reverse=True)
    restored = False
    for artifact in states + snapshots:
        try:
            restore_checkpoint(get(artifact["archive_download_url"]), artifact["name"], ".local/previous")
            print(f"Restored {artifact['name']} ({artifact['size_in_bytes']:,} bytes).")
            restored = True
            break
        except (OSError, ValueError, TypeError, KeyError, RuntimeError, zipfile.BadZipFile) as error:
            print(f"Skipping invalid checkpoint {artifact['name']}: {type(error).__name__}.")
    if not restored:
        print("No valid previous checkpoint; collection will start with fresh source data.")
    asset_artifacts = sorted((a for a in artifacts if a["name"] == "ah-assets-current"), key=lambda a: a["created_at"], reverse=True)
    renew = True
    for artifact in asset_artifacts:
        try:
            restore_assets(get(artifact["archive_download_url"]), ".local/assets")
            age = datetime.now(timezone.utc) - datetime.fromisoformat(artifact["created_at"].replace("Z", "+00:00"))
            renew = age.days >= 25
            print(f"Restored cached item assets ({artifact['size_in_bytes']:,} bytes).")
            break
        except (OSError, ValueError, KeyError, RuntimeError, zipfile.BadZipFile) as error:
            print(f"Cached assets unavailable: {type(error).__name__}; remote icon URLs remain usable.")
    if os.environ.get("GITHUB_ENV"):
        with open(os.environ["GITHUB_ENV"], "a", encoding="utf-8") as handle:
            handle.write(f"ASSETS_RENEW={'true' if renew else 'false'}\n")


if __name__ == "__main__":
    main()
