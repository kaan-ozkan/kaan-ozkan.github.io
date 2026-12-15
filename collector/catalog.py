"""Persist item metadata and URL-deduplicated Blizzard icon files."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
import time
import urllib.parse
import urllib.request

ICON_LIMIT = 256_000


def icon_url(value):
    if not isinstance(value, str):
        return None
    try:
        parsed = urllib.parse.urlparse(value)
        if parsed.scheme != "https" or parsed.hostname != "render.worldofwarcraft.com" or parsed.username or parsed.password or parsed.port not in (None, 443):
            return None
    except ValueError:
        return None
    if parsed.query or parsed.fragment or not re.fullmatch(r"/[A-Za-z0-9_./-]+\.(?:jpg|jpeg|png|webp)", parsed.path, re.I):
        return None
    return value


def icon_filename(url):
    safe = icon_url(url)
    if safe is None:
        raise ValueError("Unapproved icon source")
    extension = Path(urllib.parse.urlparse(safe).path).suffix.lower()
    return hashlib.sha256(safe.encode()).hexdigest()[:24] + extension


def image_bytes(data):
    return isinstance(data, bytes) and 0 < len(data) <= ICON_LIMIT and (
        data.startswith(b"\xff\xd8\xff") or data.startswith(b"\x89PNG\r\n\x1a\n") or
        (data.startswith(b"RIFF") and data[8:12] == b"WEBP"))


def download_icon(url):
    request = urllib.request.Request(url, headers={"User-Agent": "KaanPersonalArbitrage/2.0", "Accept": "image/*"})
    with urllib.request.urlopen(request, timeout=15) as response:
        data = response.read(ICON_LIMIT + 1)
    if not image_bytes(data):
        raise ValueError("Icon response is not a bounded JPEG/PNG/WebP image")
    return data


def _write_if_changed(path, data):
    raw = json.dumps(data, ensure_ascii=False, separators=(",", ":"), sort_keys=True, allow_nan=False).encode("utf-8")
    if path.exists() and path.read_bytes() == raw:
        return False
    path.write_bytes(raw)
    return True


def cache_catalog(snapshot, directory, max_icons=500, workers=8, downloader=download_icon,
                  budget_seconds=120, clock=time.monotonic):
    directory = Path(directory)
    icons = directory / "icons"
    icons.mkdir(parents=True, exist_ok=True)
    sources = {}
    for item in snapshot["items"].values():
        url = icon_url(item.get("icon"))
        if url:
            sources[url] = icon_filename(url)
    missing = []
    for url, filename in sorted(sources.items()):
        path = icons / filename
        if not path.exists() or not image_bytes(path.read_bytes()):
            missing.append((url, filename))
    candidates = missing[:max(0, int(max_icons))]
    deadline = clock() + max(0, budget_seconds)
    def store(pair):
        url, filename = pair
        # Tasks already queued by the executor re-check the shared deadline
        # before network I/O. At most the currently active eight requests can
        # continue beyond the budget; partial successful files stay cached.
        if clock() >= deadline:
            return "deferred"
        try:
            data = downloader(url)
            if not image_bytes(data):
                raise ValueError("Invalid icon data")
            (icons / filename).write_bytes(data)
            return "downloaded"
        except Exception:
            return "failed"  # An unavailable icon never discards market data.
    with ThreadPoolExecutor(max_workers=max(1, min(int(workers), 8))) as pool:
        outcomes = list(pool.map(store, candidates))
    downloaded = outcomes.count("downloaded")
    budget_deferred = outcomes.count("deferred")
    limit_deferred = max(0, len(missing) - len(candidates))
    cached = 0
    for item in snapshot["items"].values():
        item.pop("iconPath", None)
        url = icon_url(item.get("icon"))
        if url and (icons / sources[url]).exists() and image_bytes((icons / sources[url]).read_bytes()):
            item["iconPath"] = "data/icons/" + sources[url]
            cached += 1
    # A catalog is metadata, not a new historical market observation. Excluding
    # ephemeral seen-at timestamps avoids re-uploading every icon each hour.
    catalog = {"schemaVersion": 1, "items": {
        item_id: {key: value for key, value in item.items() if key not in ("lastSeen",)}
        for item_id, item in snapshot["items"].items()
    }}
    catalog_changed = _write_if_changed(directory / "catalog.json", catalog)
    existing_files = [path for path in icons.iterdir() if path.is_file() and re.fullmatch(r"[0-9a-f]{24}\.(jpg|jpeg|png|webp)", path.name)]
    referenced = set(sources.values())
    removed = 0
    for path in existing_files:
        if path.name not in referenced:
            path.unlink()
            removed += 1
    stats = {
        "items": len(snapshot["items"]), "uniqueIcons": len(sources), "cachedItems": cached,
        "downloadedIcons": downloaded, "remainingIcons": max(0, len(missing) - downloaded),
        "failedIcons": outcomes.count("failed"),
        "deferredIcons": budget_deferred + limit_deferred,
        "budgetDeferredIcons": budget_deferred, "limitDeferredIcons": limit_deferred,
        "iconBytes": sum(path.stat().st_size for path in icons.iterdir() if path.is_file()),
        "changed": bool(downloaded or removed or catalog_changed),
    }
    snapshot["catalog"] = {"url": "data/catalog.json", "iconBaseUrl": "data/icons/",
                           "items": stats["items"], "cachedItems": cached, "uniqueIcons": len(sources),
                           "pendingIcons": stats["remainingIcons"], "deferredIcons": stats["deferredIcons"]}
    return stats
