"""Collect EU Normal summaries without storing raw auction feeds or secrets.

Each retained file is one independently compressed snapshot. Previous snapshots
are optional state, never the only durable copy of a rolling database.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import gzip
import hashlib
import json
import math
import os
from pathlib import Path
import time
import urllib.error
import urllib.request

if __package__ in (None, ""):
    from catalog import cache_catalog, icon_url
    from commerce import publish as publish_commerce, refresh as refresh_commerce, enrich_snapshot
    from freshness import provider_versions
    from history import enrich_statistics, publish_history, update_history, validate_history
else:
    from .catalog import cache_catalog, icon_url
    from .commerce import publish as publish_commerce, refresh as refresh_commerce, enrich_snapshot
    from .freshness import provider_versions
    from .history import enrich_statistics, publish_history, update_history, validate_history

BASE = "https://auctionhouse.tk.gg"
ROOT = Path(__file__).resolve().parents[1]
FIELDS = [
    "ask", "ask2", "listed", "listings", "depth5", "median", "vol24",
    "sure24", "flowHours", "lastSoldT", "lastSoldP", "added24", "cancelled24",
    "expired24", "avgListed24", "open24", "open7d", "hi24", "lo24",
    "soldHour", "listedDelta", "unitsDelta",
]


def utc_now():
    return datetime.now(timezone.utc)


def iso(date):
    return date.isoformat(timespec="seconds").replace("+00:00", "Z")


def number(value):
    # bool is an int subclass, but not a valid market number.
    return value if type(value) in (int, float) and math.isfinite(value) and value >= 0 else None


def text(value, fallback=None):
    return value if isinstance(value, str) and 0 < len(value) <= 300 else fallback


def validate_config(config):
    if type(config.get("retention_days")) is not int or not 7 <= config["retention_days"] <= 30:
        raise ValueError("retention_days must be an integer between 7 and 30")
    expected = {"alliance": (111, "eu-2-111"), "horde": (114, "eu-2-114"), "neutral": (117, "eu-2-117")}
    if set(config["markets"]) != set(expected):
        raise ValueError("Configure exactly the three EU Normal markets")
    for name, (house, key) in expected.items():
        market = config["markets"][name]
        if (market["house"], market["key"]) != (house, key) or not 0 <= market["fee"] < 1:
            raise ValueError(f"Invalid market configuration: {name}")
    return config


def fetch_json(path):
    request = urllib.request.Request(BASE + path, headers={
        "User-Agent": "KaanPersonalArbitrage/1.0", "Accept": "application/json",
        "Accept-Encoding": "gzip",
    })
    for attempt in range(3):
        try:
            with urllib.request.urlopen(request, timeout=35) as response:
                body = response.read(20_000_001)
                if len(body) > 20_000_000:
                    raise ValueError("Unexpectedly large API response")
                if response.headers.get("Content-Encoding") == "gzip":
                    body = gzip.decompress(body)
                return json.loads(body)
        except urllib.error.HTTPError as error:
            if error.code not in (429, 500, 502, 503, 504) or attempt == 2:
                raise
            retry = error.headers.get("Retry-After", "")
            delay = min(120, int(retry)) if retry.isdigit() else 2 ** (attempt + 1)
            time.sleep(delay)
        except (urllib.error.URLError, TimeoutError):
            if attempt == 2:
                raise
            time.sleep(2 ** (attempt + 1))


def normalize_market(payload, spec, now_ms):
    house = payload.get("house", {})
    expected_faction = "neutral" if spec["house"] == 117 else ("alliance" if spec["house"] == 111 else "horde")
    if (house.get("key"), house.get("region"), house.get("grp"), house.get("house"), house.get("faction")) != (
        spec["key"], "eu", 2, spec["house"], expected_faction
    ):
        raise ValueError(f"Market identity mismatch for {spec['key']}")
    stamp = payload.get("t")
    if type(stamp) is not int or stamp <= 0 or stamp > now_ms + 300_000 or house.get("snapshot") != stamp:
        raise ValueError(f"Invalid snapshot timestamp for {spec['key']}")
    names = payload.get("f", [])
    if len(set(names)) != len(names) or not {"ask", "listed", "listings"} <= set(names):
        raise ValueError("Missing or ambiguous price/stock fields")
    index = {name: i for i, name in enumerate(names)}
    rows, catalog = {}, {}
    for item in payload.get("items", []):
        item_id = item.get("id")
        values = item.get("o")
        if type(item_id) is not int or item_id <= 0 or not isinstance(values, list):
            continue  # A missing summary is unknown, never a zero-stock record.
        if item_id in rows:
            raise ValueError(f"Duplicate item id {item_id}; variants need explicit handling")
        stats = {name: number(values[position]) if position < len(values) else None for name, position in index.items()}
        hourly = item.get("v")
        stats["soldHour"] = number(hourly[-1]) if isinstance(hourly, list) and hourly else None
        rows[item_id] = [item_id] + [stats.get(name) for name in FIELDS]
        catalog[str(item_id)] = {
            "name": text(item.get("name"), f"Item #{item_id}"),
            "category": text(item.get("cls"), "Other"), "quality": text(item.get("q")),
            "nonCommodity": bool(item.get("nc")), "vendorCopper": number(item.get("sell")),
            "vendorBuyCopper": number(item.get("buy")), "icon": icon_url(item.get("icon")),
            "subcategory": text(item.get("sub")), "itemLevel": number(item.get("lvl")), "lastSeen": stamp,
        }
    if not rows:
        raise ValueError(f"Empty market overview for {spec['key']}")
    market = {
        **spec, "snapshot": stamp, "rows": list(rows.values()),
        "auctionCount": number(house.get("listings")), "unitCount": number(house.get("units")),
        "sourceItemCount": number(house.get("items")), "coverageHours": number(payload.get("hours")),
        "previousSnapshot": None,
    }
    return market, catalog


def detail_row(detail, stamp):
    """Fallback for a known item missing from an overview; preserve coverage."""
    times = detail.get("series", {}).get("t", [])
    if not times or times[-1] != stamp or detail.get("bookT") != stamp:
        return None
    series = detail["series"]
    stats = {}
    for name in ("ask", "ask2", "listed", "listings", "depth5", "median"):
        values = series.get(name, [])
        stats[name] = number(values[-1]) if values else None
    cutoff = stamp - 24 * 3_600_000
    flow_names = {"sold": "vol24", "sure": "sure24", "added": "added24", "cancelled": "cancelled24", "expired": "expired24"}
    for source, dest in flow_names.items():
        valid = [number(value) for t, value in zip(times, series.get(source, [])) if t > cutoff]
        valid = [value for value in valid if value is not None]
        stats[dest] = sum(valid) if valid else None
    stats["flowHours"] = sum(t > cutoff and number(value) is not None for t, value in zip(times, series.get("sold", [])))
    stats["soldHour"] = number(series.get("sold", [None])[-1])
    return [detail["item"]["id"]] + [stats.get(name) for name in FIELDS]


def repair_known_items(markets, catalog, item_ids, fetcher, warnings):
    for item_id in item_ids:
        missing = [name for name, market in markets.items() if not any(row[0] == item_id for row in market["rows"])]
        if not missing:
            continue
        try:
            detail = fetcher(f"/api/m/{markets['alliance']['key']}/item/{item_id}?hours=24")
            if detail.get("item", {}).get("id") != item_id:
                raise ValueError("Detail item identity mismatch")
            catalog.setdefault(str(item_id), {
                "name": text(detail["item"].get("name"), f"Item #{item_id}"),
                "category": text(detail["item"].get("cls"), "Other"), "quality": text(detail["item"].get("q")),
                "nonCommodity": True, "vendorCopper": number(detail["item"].get("sell")),
                "vendorBuyCopper": number(detail["item"].get("buy")),
                "icon": icon_url(detail["item"].get("icon")), "subcategory": text(detail["item"].get("sub")),
                "itemLevel": number(detail["item"].get("lvl")), "lastSeen": detail.get("bookT"),
            })
            for name in missing:
                market = markets[name]
                row = None
                if name == "alliance" and detail.get("house", {}).get("key") == market["key"]:
                    row = detail_row(detail, market["snapshot"])
                else:
                    sibling = next((s for s in detail.get("siblings", []) if s.get("house", {}).get("key") == market["key"]), None)
                    if sibling and sibling.get("o") is not None and sibling["house"].get("snapshot") == market["snapshot"]:
                        stats = dict(zip(detail.get("of", []), sibling["o"]))
                        row = [item_id] + [number(stats.get(field)) for field in FIELDS]
                if row is not None and row[1] is not None:
                    market["rows"].append(row)
                    warnings.append(f"{market['label']}: restored {catalog[str(item_id)]['name']} from matching detail data.")
                else:
                    warnings.append(f"{market['label']}: coverage unknown for {catalog[str(item_id)]['name']}.")
        except Exception as error:
            warnings.append(f"Coverage check for item {item_id} unavailable: {type(error).__name__}.")


def apply_deltas(markets, previous):
    if not previous or previous.get("schemaVersion") != 1 or previous.get("fields") != FIELDS:
        return
    idx = {name: i + 1 for i, name in enumerate(FIELDS)}
    for name, market in markets.items():
        old = previous.get("markets", {}).get(name)
        if not old:
            continue
        gap = market["snapshot"] - old["snapshot"]
        if not 0 < gap <= 2.5 * 3_600_000:
            continue
        market["previousSnapshot"] = old["snapshot"]
        old_rows = {row[0]: row for row in old["rows"]}
        for row in market["rows"]:
            before = old_rows.get(row[0])
            if before is None:
                continue
            for field, delta in (("listings", "listedDelta"), ("listed", "unitsDelta")):
                current, prior = row[idx[field]], before[idx[field]]
                if current is not None and prior is not None:
                    row[idx[delta]] = current - prior  # Observed inventory changes, NOT sales.


def collect(config, previous=None, fetcher=fetch_json, now=None, source_versions=None):
    now = now or utc_now()
    now_ms = int(now.timestamp() * 1000)
    warnings, markets = [], {}
    catalog = {item_id: dict(item) for item_id, item in (previous or {}).get("items", {}).items()}
    usable_previous = previous and previous.get("schemaVersion") == 1 and previous.get("fields") == FIELDS and previous.get("items")
    if usable_previous and source_versions is not None:
        pending = {name for name, stamp in source_versions.items()
                   if stamp > previous.get("markets", {}).get(name, {}).get("snapshot", 0)}
        if not pending:
            return previous, False
        for name, market in previous["markets"].items():
            if name not in pending:
                markets[name] = {**market, "rows": [row[:] for row in market["rows"]]}
    else:
        pending = set(config["markets"])
    if usable_previous and source_versions is None:
        last_fetch = datetime.fromisoformat(previous["fetchedAt"].replace("Z", "+00:00"))
        if 0 <= (now - last_fetch).total_seconds() < config.get("minimum_poll_minutes", 60) * 60:
            return previous, False
    def get_market(pair):
        name, spec = pair
        try:
            version = f"?v={source_versions[name]}" if source_versions else ""
            normalized = normalize_market(fetcher(f"/api/m/{spec['key']}{version}"), spec, now_ms)
            if source_versions and normalized[0]["snapshot"] < source_versions[name]:
                raise ValueError("Overview has not reached the announced provider version")
            return name, normalized, None
        except Exception as error:
            return name, None, error
    with ThreadPoolExecutor(max_workers=3) as pool:
        results = list(pool.map(get_market, ((name, spec) for name, spec in config["markets"].items() if name in pending)))
    for name, normalized, error in results:
        old = previous.get("markets", {}).get(name) if previous else None
        if error:
            if not old or now_ms - old["snapshot"] > config["retention_days"] * 86_400_000:
                raise RuntimeError(f"Cannot collect {name}, with no retained fallback: {error}")
            markets[name] = {**old, "rows": [row[:] for row in old["rows"]]}
            # Start with the retained catalog; failed houses must not overwrite
            # metadata newly read from another house in this same run.
            warnings.append(f"{old['label']}: collection failed; showing retained source data ({type(error).__name__}).")
        else:
            market, items = normalized
            if old and market["snapshot"] < old["snapshot"]:
                raise ValueError(f"Source timestamp went backwards for {name}")
            markets[name] = market
            for item_id, item in items.items():
                old_item = catalog.get(item_id, {})
                if item.get("icon") is None and old_item.get("icon"):
                    item["icon"] = old_item["icon"]
                catalog[item_id] = item
    repair_known_items(markets, catalog, config.get("coverage_check_items", []), fetcher, warnings)
    # Never carry an earlier run's deltas forward when a source hasn't changed.
    for market in markets.values():
        market["previousSnapshot"] = None
        for row in market["rows"]:
            row[-2:] = [None, None]
    apply_deltas(markets, previous)
    for market in markets.values():
        if now_ms - market["snapshot"] > config["stale_after_hours"] * 3_600_000:
            warnings.append(f"{market['label']}: source snapshot is over {config['stale_after_hours']} hours old.")
        market["rows"].sort(key=lambda row: row[0])
    used = {str(row[0]) for market in markets.values() for row in market["rows"]}
    previous_stamp = max((m.get("snapshot", 0) for m in (previous or {}).get("markets", {}).values()), default=0)
    cutoff = now_ms - config["retention_days"] * 86_400_000
    catalog = {key: value for key, value in catalog.items()
               if key in used or (number(value.get("lastSeen")) or previous_stamp) >= cutoff}
    fingerprint = hashlib.sha256(json.dumps({name: market["snapshot"] for name, market in sorted(markets.items())}).encode()).hexdigest()[:16]
    snapshot = {
        "schemaVersion": 1, "region": "EU", "ruleset": "Normal", "fetchedAt": iso(now),
        "fingerprint": fingerprint, "retentionDays": config["retention_days"],
        "staleAfterHours": config["stale_after_hours"], "fields": FIELDS,
        "source": {"name": "AuctionHouse", "url": BASE, "sales": "Provider-inferred units, not confirmed transactions"},
        "capabilities": {"individualAuctions": False, "auctionExpiry": False, "priceLevelBooksOnDemand": True},
        "items": catalog, "markets": markets, "warnings": warnings,
    }
    changed = not previous or fingerprint != previous.get("fingerprint")
    return snapshot, changed


def write_outputs(snapshot, changed, output, now=None, history_state=None, assets=None, max_icons=500, commerce_changed=False):
    output.mkdir(parents=True, exist_ok=True)
    moment = now or utc_now()
    now_ms = int(moment.timestamp() * 1000)
    history_state = update_history(snapshot, history_state, now_ms=now_ms)
    enrich_statistics(snapshot, history_state)
    asset_stats = cache_catalog(snapshot, assets or output.parent / "assets", max_icons=max_icons)
    commerce_stats = publish_commerce(snapshot, assets or output.parent / "assets", output)
    publish_stats = publish_history(snapshot, history_state, output, now_ms=now_ms)
    (output / "history-state.json.gz").write_bytes(gzip.compress(
        json.dumps(history_state, separators=(",", ":"), allow_nan=False).encode(), compresslevel=9, mtime=0))
    raw = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    state = gzip.compress(raw, compresslevel=9, mtime=0)
    (output / "state.json.gz").write_bytes(state)
    history = {key: value for key, value in snapshot.items() if key not in ("items", "storage")}
    history["markets"] = {name: {key: value for key, value in market.items() if key != "historyStats"}
                          for name, market in snapshot["markets"].items()}
    history["distinctItems"] = len(snapshot["items"])
    packed = gzip.compress(json.dumps(history, separators=(",", ":"), allow_nan=False).encode(), compresslevel=9, mtime=0)
    (output / "history.json.gz").write_bytes(packed)
    (output / "latest.json").write_bytes(raw)
    row_count = sum(len(market["rows"]) for market in snapshot["markets"].values())
    metrics = {
        "rowsPerSnapshot": row_count, "distinctItems": len(snapshot["items"]),
        "jsonBytes": len(raw), "gzipBytes": len(packed), "stateGzipBytes": len(state),
        "sevenDayBytes": len(packed) * 24 * 7, "thirtyDayBytes": len(packed) * 24 * 30,
        "historyCheckpointBytes": (output / "history-state.json.gz").stat().st_size,
        "iconBytes": asset_stats["iconBytes"], **publish_stats,
    }
    snapshot["storage"] = metrics
    # Storage metrics refer to the retained snapshot before this small dashboard-only annotation.
    latest = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode("utf-8")
    (output / "latest.json").write_bytes(latest)
    (output / "latest.json.gz").write_bytes(gzip.compress(latest, compresslevel=9, mtime=0))
    status = {"schemaVersion": 1, "checkedAt": snapshot["fetchedAt"], "publishedAt": iso(moment),
              "markets": {name: market["snapshot"] for name, market in snapshot["markets"].items()},
              "warnings": snapshot["warnings"]}
    (output / "status.json").write_text(json.dumps(status, separators=(",", ":")), encoding="utf-8")
    (output / "metrics.json").write_text(json.dumps(metrics, indent=2) + "\n", encoding="utf-8")
    summary = f"""## EU Normal auction collection

Source: {BASE} · collected {snapshot['fetchedAt']}

| Market | Source time (UTC) | Item rows | Auctions |
|---|---|---:|---:|
"""
    for market in snapshot["markets"].values():
        stamp = iso(datetime.fromtimestamp(market["snapshot"] / 1000, timezone.utc))
        summary += f"| {market['label']} | {stamp} | {len(market['rows']):,} | {market['auctionCount']} |\n"
    summary += f"\nCompressed snapshot: **{len(packed):,} bytes**. At 24 new snapshots/day: **{metrics['sevenDayBytes'] / 1_000_000:.1f} MB / 7 days**, **{metrics['thirtyDayBytes'] / 1_000_000:.1f} MB / 30 days** (excluding artifact overhead and Pages builds).\n"
    summary += "\nSales fields are inferred units. Rolling 24-hour totals overlap; never sum them across hourly snapshots. Listing deltas are inventory changes, not sales. Individual auction IDs/expiry buckets are not provided by this feed.\n"
    summary += f"\nCatalog: {asset_stats['items']:,} items, {asset_stats['cachedItems']:,} with cached icons; {asset_stats['downloadedIcons']:,} new unique icons downloaded, {asset_stats['remainingIcons']:,} pending ({asset_stats['deferredIcons']:,} deferred by budget/limit, {asset_stats['failedIcons']:,} failed). Compiled chart history: {publish_stats['historyFiles']:,} item files; checkpoint {(metrics['historyCheckpointBytes'] / 1_000_000):.2f} MB.\n"
    summary += f"\nVendor reference: {commerce_stats['marketVendorDetails']}/{commerce_stats['marketVendorCandidates']} listed candidate items checked. Recipes: {commerce_stats['recipes']}, including {commerce_stats['detailedRecipes']} detailed records.\n"
    for warning in snapshot["warnings"]:
        summary += f"\n- {warning}"
    (output / "summary.md").write_text(summary + "\n", encoding="utf-8")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as handle:
            handle.write(summary + "\n")
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as handle:
            handle.write(f"changed={'true' if changed else 'false'}\nfingerprint={snapshot['fingerprint']}\nretention_days={snapshot['retentionDays']}\n")
            # Rotate two bounded checkpoints, preserving an earlier valid copy
            # if overwrite/upload of the other slot fails.
            slot = int(os.environ.get("GITHUB_RUN_NUMBER", "0")) % 2
            renew_assets = bool(asset_stats["changed"] or commerce_changed or os.environ.get("ASSETS_RENEW") == "true")
            handle.write(f"state_slot={slot}\nassets_changed={'true' if renew_assets else 'false'}\n")
    return metrics


def poll_window_wait(previous, config, now=None):
    """Absorb small Actions scheduling jitter without skipping a whole hour."""
    if not previous or previous.get("schemaVersion") != 1 or previous.get("fields") != FIELDS:
        return 0
    moment = now or utc_now()
    fetched = datetime.fromisoformat(previous["fetchedAt"].replace("Z", "+00:00"))
    elapsed = (moment - fetched).total_seconds()
    remaining = config.get("minimum_poll_minutes", 60) * 60 - elapsed
    return math.ceil(remaining) + 1 if elapsed >= 0 and 0 < remaining <= 90 else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=ROOT / "collector/config.json")
    parser.add_argument("--previous", type=Path, default=ROOT / ".local/previous/snapshot.json.gz")
    parser.add_argument("--output", type=Path, default=ROOT / ".local/output")
    parser.add_argument("--history", type=Path, default=ROOT / ".local/previous/history-state.json.gz")
    parser.add_argument("--assets", type=Path, default=ROOT / ".local/assets")
    parser.add_argument("--max-icons", type=int, default=500, help="Maximum new unique icon files to fetch this run (cached files are reused)")
    args = parser.parse_args()
    config = validate_config(json.loads(args.config.read_text(encoding="utf-8")))
    previous = None
    if args.previous.exists():
        previous = json.loads(gzip.decompress(args.previous.read_bytes()))
    try:
        versions = provider_versions(fetch_json("/api/markets"), int(utc_now().timestamp() * 1000))
    except (OSError, ValueError):
        versions = None
    if versions is None:
        print("Provider index unavailable; using hourly recovery polling.", flush=True)
    if versions is None and os.environ.get("GITHUB_ACTIONS") == "true":
        wait = poll_window_wait(previous, config)
        if wait:
            print(f"Waiting {wait}s for the hourly source polling window.", flush=True)
            # Small chunks also keep runner logs responsive during the wait.
            while wait:
                interval = min(30, wait)
                time.sleep(interval)
                wait -= interval
    history_state = None
    if args.history.exists():
        try:
            history_state = validate_history(json.loads(gzip.decompress(args.history.read_bytes())))
        except (OSError, ValueError, TypeError, KeyError):
            print("History checkpoint is invalid; starting a fresh compiled series rather than inventing history.")
    if history_state is None and previous and previous.get("fields") == FIELDS:
        # Migrate a legacy snapshot into the compiled series before collecting
        # the next hour. This is real retained evidence, not invented backfill.
        history_state = update_history(previous, now_ms=int(utc_now().timestamp() * 1000))
    snapshot, changed = collect(config, previous, source_versions=versions)
    reference, reference_stats = refresh_commerce(snapshot, args.assets)
    enrich_snapshot(snapshot, reference)
    metrics = write_outputs(snapshot, changed, args.output, history_state=history_state,
                            assets=args.assets, max_icons=max(0, args.max_icons), commerce_changed=reference_stats['changed'])
    print(json.dumps({"changed": changed, **metrics}))


if __name__ == "__main__":
    main()
