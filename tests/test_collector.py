from copy import deepcopy
from datetime import datetime, timedelta, timezone
import gzip
import json
from pathlib import Path
import tempfile
import unittest

from collector.collect import FIELDS, collect, normalize_market, validate_config, write_outputs

ROOT = Path(__file__).resolve().parents[1]
NOW = datetime(2026, 12, 15, 8, tzinfo=timezone.utc)
STAMP = int((NOW - timedelta(minutes=15)).timestamp() * 1000)


def config():
    result = json.loads((ROOT / "collector/config.json").read_text())
    result["coverage_check_items"] = []
    return result


def payload(spec, stamp=STAMP, stock=20, auctions=5):
    faction = "neutral" if spec["house"] == 117 else "alliance" if spec["house"] == 111 else "horde"
    return {
        "house": {"key": spec["key"], "region": "eu", "grp": 2, "house": spec["house"],
                  "faction": faction, "snapshot": stamp, "listings": auctions, "units": stock, "items": 1},
        "t": stamp, "hours": 24,
        "f": ["listings", "vol24", "listed", "ask", "flowHours", "sure24"],
        "items": [{"id": 2589, "name": "Linen Cloth", "cls": "Trade Goods", "o": [auctions, 24, stock, 26, 24, None], "v": [1, None, 3]}],
    }


def fetcher(settings, stamp=STAMP, stock=20, auctions=5):
    sources = {f"/api/m/{spec['key']}": payload(spec, stamp, stock, auctions) for spec in settings["markets"].values()}
    return lambda path: deepcopy(sources[path])


class CollectorTests(unittest.TestCase):
    def test_field_order_and_unknowns(self):
        settings = config()
        result, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        row = result["markets"]["alliance"]["rows"][0]
        stats = dict(zip(FIELDS, row[1:]))
        self.assertEqual(stats["ask"], 26)
        self.assertEqual(stats["listed"], 20)
        self.assertIsNone(stats["sure24"])
        self.assertEqual(stats["soldHour"], 3)
        self.assertEqual(stats["vol24"], 24)  # Distinct hourly and overlapping 24h fields.

    def test_reject_wrong_economy_and_future_timestamp(self):
        settings = config()
        spec = settings["markets"]["alliance"]
        source = payload(spec)
        source["house"]["grp"] = 1
        with self.assertRaises(ValueError):
            normalize_market(source, spec, int(NOW.timestamp() * 1000))
        with self.assertRaises(ValueError):
            normalize_market(payload(spec, int(NOW.timestamp() * 1000) + 600_000), spec, int(NOW.timestamp() * 1000))

    def test_reject_invalid_retention(self):
        for days in (0, 6, 31, True):
            settings = config()
            settings["retention_days"] = days
            with self.assertRaises(ValueError):
                validate_config(settings)

    def test_inventory_decline_is_signed_delta_not_sales(self):
        settings = config()
        before, _ = collect(settings, fetcher=fetcher(settings, STAMP - 3_600_000, 30, 9), now=NOW - timedelta(hours=1))
        after, changed = collect(settings, before, fetcher(settings, stock=20, auctions=5), NOW)
        stats = dict(zip(FIELDS, after["markets"]["alliance"]["rows"][0][1:]))
        self.assertTrue(changed)
        self.assertEqual(stats["unitsDelta"], -10)
        self.assertEqual(stats["listedDelta"], -4)
        self.assertEqual(stats["soldHour"], 3)

    def test_long_gaps_do_not_produce_hourly_deltas(self):
        settings = config()
        before, _ = collect(settings, fetcher=fetcher(settings, STAMP - 4 * 3_600_000), now=NOW - timedelta(hours=4))
        after, _ = collect(settings, before, fetcher(settings, stock=15), NOW)
        self.assertIsNone(after["markets"]["alliance"]["rows"][0][-1])

    def test_no_repoll_inside_an_hour(self):
        settings = config()
        before, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        def forbidden(path):
            self.fail(f"Unexpected network call: {path}")
        _, changed = collect(settings, before, forbidden, NOW + timedelta(minutes=59))
        self.assertFalse(changed)

    def test_new_source_version_bypasses_elapsed_hour_and_only_fetches_changed_house(self):
        settings = config()
        before, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        versions = {name: STAMP for name in settings["markets"]}
        versions["alliance"] += 3_600_000
        calls = []
        def updated(path):
            calls.append(path)
            return payload(settings["markets"]["alliance"], versions["alliance"], stock=15)
        after, changed = collect(settings, before, updated, NOW + timedelta(minutes=50), versions)
        self.assertTrue(changed)
        self.assertEqual(calls, [f"/api/m/eu-2-111?v={versions['alliance']}"])
        self.assertEqual(after["markets"]["horde"]["snapshot"], STAMP)
        self.assertEqual(after["markets"]["alliance"]["snapshot"], versions["alliance"])
        self.assertEqual(before["markets"]["alliance"]["rows"][0][-1], None)
        # The next minute sees the same announced versions and makes no request.
        unchanged, changed = collect(settings, after, updated, NOW + timedelta(minutes=51), versions)
        self.assertIs(unchanged, after)
        self.assertFalse(changed)
        self.assertEqual(len(calls), 1)

    def test_identical_provider_versions_do_not_redownload_even_after_an_hour(self):
        settings = config()
        before, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        versions = {name: STAMP for name in settings["markets"]}
        def forbidden(path):
            self.fail(f"Unchanged feed was fetched again: {path}")
        after, changed = collect(settings, before, forbidden, NOW + timedelta(hours=2), versions)
        self.assertIs(after, before)
        self.assertFalse(changed)

    def test_unchanged_source_not_new_snapshot(self):
        settings = config()
        before, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        after, changed = collect(settings, before, fetcher(settings), NOW + timedelta(hours=1))
        self.assertFalse(changed)
        self.assertIsNone(after["markets"]["alliance"]["rows"][0][-1])

    def test_failed_market_retains_timestamp_and_warns(self):
        settings = config()
        before, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        working = fetcher(settings, STAMP + 3_600_000)
        def partial(path):
            if "111" in path:
                raise TimeoutError("test timeout")
            return working(path)
        after, _ = collect(settings, before, partial, NOW + timedelta(hours=1))
        self.assertEqual(after["markets"]["alliance"]["snapshot"], STAMP)
        self.assertEqual(after["markets"]["horde"]["snapshot"], STAMP + 3_600_000)
        self.assertTrue(any("collection failed" in warning for warning in after["warnings"]))

    def test_first_run_failure_is_loud(self):
        with self.assertRaises(RuntimeError):
            collect(config(), fetcher=lambda path: (_ for _ in ()).throw(TimeoutError()), now=NOW)

    def test_stylish_shirt_detail_repairs_missing_overview(self):
        settings = config()
        settings["coverage_check_items"] = [3427]
        normal = fetcher(settings)
        def checked(path):
            if "/item/" not in path:
                return normal(path)
            return {
                "house": {"key": "eu-2-111"}, "item": {"id": 3427, "name": "Stylish Black Shirt"},
                "series": {"t": [STAMP], "ask": [6658], "listed": [38], "listings": [38], "sold": [2]},
                "bookT": STAMP,
                "of": ["ask", "listed", "listings"],
                "siblings": [{"house": {"key": spec["key"], "snapshot": STAMP}, "o": [11500, 28, 28]}
                             for name, spec in settings["markets"].items() if name != "alliance"],
            }
        result, _ = collect(settings, fetcher=checked, now=NOW)
        row = next(row for row in result["markets"]["alliance"]["rows"] if row[0] == 3427)
        self.assertEqual(row[1], 6658)
        self.assertEqual(row[1 + FIELDS.index("listed")], 38)
        self.assertTrue(result["warnings"])

    def test_history_and_state_storage_are_separate(self):
        settings = config()
        result, changed = collect(settings, fetcher=fetcher(settings), now=NOW)
        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory)
            metrics = write_outputs(result, changed, output)
            history = json.loads(gzip.decompress((output / "history.json.gz").read_bytes()))
            state = json.loads(gzip.decompress((output / "state.json.gz").read_bytes()))
            self.assertNotIn("items", history)
            self.assertIn("2589", state["items"])
            self.assertEqual(metrics["thirtyDayBytes"], metrics["gzipBytes"] * 720)
            self.assertEqual(json.loads((output / "latest.json").read_text())["storage"], metrics)
            status = json.loads((output / "status.json").read_text())
            self.assertEqual(status["checkedAt"], state["fetchedAt"])
            self.assertEqual(status["markets"], {name: market["snapshot"] for name, market in state["markets"].items()})


if __name__ == "__main__":
    unittest.main()
