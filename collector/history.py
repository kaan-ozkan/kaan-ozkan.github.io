"""Bounded history compiled from our own distinct hourly market observations.

The durable hourly snapshot artifacts remain the full-resolution source. The
checkpoint keeps two UTC days of hourly points and daily summaries for older
days so publishing the website does not multiply a large history every hour.
"""
from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path
import statistics

HOUR = 3_600_000
DAY = 24 * HOUR
HISTORY_FIELDS = ["ask", "median", "listed", "listings", "soldHour", "vol24", "sure24", "flowHours", "depth5"]
DAILY_FIELDS = ["open", "high", "low", "close", "soldUnits", "salesCoverageHours", "priceSamples", "sureUnits", "periodStart"]
INTERNAL_DAILY_FIELDS = DAILY_FIELDS[:-1] + ["lastObservedAt"]


def _numeric(value):
    return value if type(value) in (int, float) and value >= 0 and value < float("inf") else None


def _timestamp(value):
    return type(value) is int and value > 0


def validate_history(data):
    if not isinstance(data, dict) or data.get("schemaVersion") != 1 or data.get("fields") not in (HISTORY_FIELDS, HISTORY_FIELDS[:-1]):
        raise ValueError("Unsupported history checkpoint")
    if not isinstance(data.get("markets"), dict):
        raise ValueError("Missing history markets")
    expected = {"alliance": "eu-2-111", "horde": "eu-2-114", "neutral": "eu-2-117"}
    if set(data["markets"]) != set(expected):
        raise ValueError("Incomplete history markets")
    for name, market in data["markets"].items():
        if not isinstance(market, dict) or not isinstance(market.get("hours", {}), dict) or not isinstance(market.get("days", {}), dict):
            raise ValueError("Invalid history market")
        if market.get("key") != expected[name]:
            raise ValueError("History belongs to another economy")
        for item_id, points in market.get("hours", {}).items():
            if not isinstance(item_id, str) or not item_id.isdecimal() or int(item_id) <= 0:
                raise ValueError("Invalid history item id")
            if not isinstance(points, list) or any(not isinstance(p, list) or len(p) != len(data["fields"]) + 1 or not _timestamp(p[0]) for p in points):
                raise ValueError("Invalid hourly history point")
            if [p[0] for p in points] != sorted({p[0] for p in points}) or any(value is not None and _numeric(value) is None for p in points for value in p[1:]):
                raise ValueError("Unordered, duplicate or nonnumeric hourly history")
        for item_id, points in market.get("days", {}).items():
            if not isinstance(item_id, str) or not item_id.isdecimal() or int(item_id) <= 0:
                raise ValueError("Invalid history item id")
            if not isinstance(points, list) or any(not isinstance(p, list) or len(p) != len(DAILY_FIELDS) + 1 or not _timestamp(p[0]) for p in points):
                raise ValueError("Invalid daily history point")
            if [p[0] for p in points] != sorted({p[0] for p in points}) or any(p[0] % DAY or any(value is not None and _numeric(value) is None for value in p[1:]) for p in points):
                raise ValueError("Invalid daily history values")
    return data


def _daily(points):
    """Aggregate only observed points, never fill missing hours with zeros."""
    by_day = {}
    for point in points:
        by_day.setdefault(point[0] // DAY * DAY, []).append(point)
    result = []
    for day, rows in sorted(by_day.items()):
        rows.sort(key=lambda row: row[0])
        prices = [row[1] for row in rows if _numeric(row[1]) is not None and row[1] > 0]
        # One observation per UTC hour contributes to volume coverage. This also
        # prevents provider corrections within an hour becoming extra sales.
        hour_rows = {row[0] // HOUR: row for row in rows}
        sold = [row[5] for row in hour_rows.values() if _numeric(row[5]) is not None]
        # sure24 is a rolling total, so it must not be summed as hourly trades.
        sure = None
        result.append([day,
            prices[0] if prices else None, max(prices) if prices else None,
            min(prices) if prices else None, prices[-1] if prices else None,
            sum(sold) if sold else None, len(sold), len(prices), sure, rows[-1][0]])
    return result


def update_history(snapshot, previous=None, now_ms=None):
    if now_ms is None:
        now_ms = int(datetime.fromisoformat(snapshot["fetchedAt"].replace("Z", "+00:00")).timestamp() * 1000)
    if previous is not None:
        validate_history(previous)
    retention = snapshot["retentionDays"]
    cutoff = now_ms - retention * DAY
    hourly_cutoff = now_ms // DAY * DAY - DAY
    index = {field: n + 1 for n, field in enumerate(snapshot["fields"])}
    output = {"schemaVersion": 1, "fields": HISTORY_FIELDS, "dailyFields": INTERNAL_DAILY_FIELDS,
              "retentionDays": retention, "updatedAt": snapshot["fetchedAt"], "markets": {}}
    for name, market in snapshot["markets"].items():
        old = (previous or {}).get("markets", {}).get(name, {})
        if old and old.get("key") != market["key"]:
            raise ValueError(f"History market identity mismatch: {name}")
        hours = {str(item_id): [p[:] + [None] * (len(HISTORY_FIELDS) - len(previous["fields"])) for p in points if cutoff <= p[0] <= now_ms + 300_000]
                 for item_id, points in old.get("hours", {}).items()}
        days = {str(item_id): [p[:] for p in points if cutoff <= p[0] <= now_ms]
                for item_id, points in old.get("days", {}).items()}
        stamp = market["snapshot"]
        if cutoff <= stamp <= now_ms + 300_000:
            for row in market["rows"]:
                values = [number if (number := _numeric(row[index[field]] if field in index else None)) is not None else None
                          for field in HISTORY_FIELDS]
                point = [stamp, *values]
                current = {p[0]: p for p in hours.get(str(row[0]), [])}
                current[stamp] = point
                hours[str(row[0])] = [current[t] for t in sorted(current)]
        for item_id, points in hours.items():
            # Recompute days still represented completely by the raw checkpoint.
            # Older finalized daily summaries survive after hourly points expire.
            aggregates = {p[0]: p for p in days.get(item_id, [])}
            for daily in _daily(points):
                aggregates[daily[0]] = daily
            days[item_id] = [aggregates[t] for t in sorted(aggregates) if t >= cutoff]
        hours = {item_id: [p for p in points if p[0] >= hourly_cutoff] for item_id, points in hours.items()}
        output["markets"][name] = {"key": market["key"],
            "hours": {item_id: p for item_id, p in hours.items() if p},
            "days": {item_id: p for item_id, p in days.items() if p}}
    return output


def _percentile(values, fraction):
    ordered = sorted(values)
    position = (len(ordered) - 1) * fraction
    left = int(position)
    right = min(left + 1, len(ordered) - 1)
    return ordered[left] + (ordered[right] - ordered[left]) * (position - left)


def enrich_statistics(snapshot, history):
    """Attach small reference metrics; the main feed never embeds full history."""
    for name, market in snapshot["markets"].items():
        saved = history["markets"][name]
        stats = {}
        for item_id in set(saved["hours"]) | set(saved["days"]):
            hours = saved["hours"].get(item_id, [])
            first_hour_day = min((p[0] // DAY * DAY for p in hours), default=float("inf"))
            prices = [p[1] for p in hours if _numeric(p[1]) is not None and p[1] > 0]
            prices += [p[4] for p in saved["days"].get(item_id, []) if p[0] < first_hour_day and _numeric(p[4]) is not None and p[4] > 0]
            daily = saved["days"].get(item_id, [])
            covered = sum(p[6] for p in daily)
            sold = sum(p[5] for p in daily if p[5] is not None)
            stats[item_id] = {
                "historyMedian": statistics.median(prices) if prices else None,
                "historyP25": _percentile(prices, .25) if prices else None,
                "priceSamples": len(prices),
                "salesPerDay": sold * 24 / covered if covered else None,
                "salesDays": sum(p[6] >= 18 for p in daily), "salesCoverageHours": covered,
            }
        market["historyStats"] = stats
    counts = [p[0] for market in history["markets"].values() for points in market["hours"].values() for p in points]
    first_times = counts + [p[9] for market in history["markets"].values() for points in market["days"].values() for p in points]
    snapshot["history"] = {"baseUrl": "data/history/", "simulationUrl": "data/simulation-history.json",
        "retentionDays": history["retentionDays"], "hourlyHours": 24,
        "firstObservation": min(first_times) if first_times else None, "pointCount": len(counts),
        "source": "Locally collected snapshots; older observations are daily summaries"}


def item_payload(item_id, history, now_ms):
    output = {"schemaVersion": 1, "itemId": int(item_id), "fields": HISTORY_FIELDS,
        "dailyFields": DAILY_FIELDS, "source": "collected", "markets": {}}
    for name, saved in history["markets"].items():
        hours = saved["hours"].get(str(item_id), [])
        points = [p for p in hours if p[0] >= now_ms - DAY]
        output["markets"][name] = {"key": saved["key"], "points": points,
            "daily": [[p[9], *p[1:9], p[0]] for p in saved["days"].get(str(item_id), [])]}
    return output


def publish_history(snapshot, history, output, now_ms=None, simulation_limit=200):
    if now_ms is None:
        now_ms = int(datetime.fromisoformat(snapshot["fetchedAt"].replace("Z", "+00:00")).timestamp() * 1000)
    directory = Path(output) / "history"
    directory.mkdir(parents=True, exist_ok=True)
    item_ids = set().union(*(set(m["hours"]) | set(m["days"]) for m in history["markets"].values()))
    payloads, total_bytes = {}, 0
    for item_id in sorted(item_ids, key=int):
        payload = item_payload(item_id, history, now_ms)
        raw = json.dumps(payload, separators=(",", ":"), allow_nan=False).encode()
        (directory / f"{item_id}.json").write_bytes(raw)
        payloads[item_id] = payload
        total_bytes += len(raw)
    for path in directory.glob("*.json"):
        if path.stem not in item_ids:
            path.unlink()
    volume_index = snapshot["fields"].index("vol24") + 1
    demand = {}
    for market in snapshot["markets"].values():
        for row in market["rows"]:
            if _numeric(row[volume_index]) is not None:
                demand[str(row[0])] = demand.get(str(row[0]), 0) + row[volume_index]
    selected = [item_id for item_id in sorted(demand, key=lambda key: (-demand[key], int(key)))
                if demand[item_id] > 0 and item_id in payloads][:simulation_limit]
    simulation = {"schemaVersion": 1, "source": "collected", "generatedAt": snapshot["fetchedAt"],
        "selection": {"method": "Currently most liquid items by combined provider-inferred 24h units",
                      "limit": simulation_limit, "eligibleItems": len([v for v in demand.values() if v > 0]),
                      "totalItems": len(item_ids), "selectionBias": "Current liquidity selection; not an exhaustive historical universe"},
        "byItem": {item_id: payloads[item_id] for item_id in selected}}
    (Path(output) / "simulation-history.json").write_text(json.dumps(simulation, separators=(",", ":")), encoding="utf-8")
    return {"historyFiles": len(item_ids), "historyJsonBytes": total_bytes, "simulationItems": len(selected)}
