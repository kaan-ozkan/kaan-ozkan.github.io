from copy import deepcopy
from datetime import timedelta
import json
from pathlib import Path
import tempfile
import unittest

from collector.catalog import cache_catalog, icon_filename, icon_url
from collector.collect import FIELDS, collect, normalize_market, poll_window_wait
from collector.history import DAY, HISTORY_FIELDS, enrich_statistics, publish_history, update_history, validate_history
from test_collector import NOW, STAMP, config, fetcher, payload


class HistoryTests(unittest.TestCase):
    def test_old_checkpoint_migrates_without_inventing_historical_depth(self):
        snapshot = self.snapshot()
        prior = update_history(snapshot)
        prior["fields"] = HISTORY_FIELDS[:-1]
        for market in prior["markets"].values():
            for points in market["hours"].values():
                for point in points:
                    point.pop()
        validate_history(prior)
        later = self.snapshot(stamp=STAMP + 3_600_000, now=NOW + timedelta(hours=1))
        updated = update_history(later, prior)
        validate_history(updated)
        points = updated["markets"]["alliance"]["hours"]["2589"]
        self.assertIsNone(points[0][-1])
        self.assertEqual(points[1][-1], later["markets"]["alliance"]["rows"][0][1 + FIELDS.index("depth5")])
        self.assertEqual(len(prior["markets"]["alliance"]["hours"]["2589"][0]), len(HISTORY_FIELDS))

    def test_small_cron_jitter_wait_is_bounded(self):
        snapshot = self.snapshot()
        self.assertEqual(poll_window_wait(snapshot, config(), NOW + timedelta(minutes=59)), 61)
        self.assertEqual(poll_window_wait(snapshot, config(), NOW + timedelta(minutes=58)), 0)
        self.assertEqual(poll_window_wait(snapshot, config(), NOW + timedelta(minutes=60)), 0)
        self.assertEqual(poll_window_wait(snapshot, config(), NOW - timedelta(minutes=1)), 0)

    def snapshot(self, stamp=STAMP, now=NOW, sold=3):
        settings = config()
        value, _ = collect(settings, fetcher=fetcher(settings, stamp), now=now)
        for market in value["markets"].values():
            market["rows"][0][1 + FIELDS.index("soldHour")] = sold
        return value

    def test_duplicate_source_timestamps_never_duplicate_sales(self):
        snapshot = self.snapshot()
        first = update_history(snapshot, now_ms=int(NOW.timestamp() * 1000))
        twice = update_history(snapshot, first, now_ms=int(NOW.timestamp() * 1000))
        points = twice["markets"]["alliance"]["hours"]["2589"]
        daily = twice["markets"]["alliance"]["days"]["2589"]
        self.assertEqual(len(points), 1)
        self.assertEqual(daily[0][5], 3)
        self.assertEqual(daily[0][6], 1)
        self.assertIsNone(daily[0][8])  # sure24 is not incorrectly summed.

    def test_correction_replaces_observation(self):
        snapshot = self.snapshot()
        prior = update_history(snapshot, now_ms=int(NOW.timestamp() * 1000))
        snapshot["markets"]["alliance"]["rows"][0][1 + FIELDS.index("soldHour")] = 7
        after = update_history(snapshot, prior, now_ms=int(NOW.timestamp() * 1000))
        self.assertEqual(after["markets"]["alliance"]["days"]["2589"][0][5], 7)

    def test_missing_sales_are_not_zero_filled_or_summed_from_vol24(self):
        snapshot = self.snapshot(sold=None)
        history = update_history(snapshot, now_ms=int(NOW.timestamp() * 1000))
        enrich_statistics(snapshot, history)
        stats = snapshot["markets"]["alliance"]["historyStats"]["2589"]
        self.assertEqual(stats["salesCoverageHours"], 0)
        self.assertIsNone(stats["salesPerDay"])
        self.assertEqual(stats["priceSamples"], 1)

    def test_daily_aggregation_survives_hourly_compaction_and_retention(self):
        history = None
        for offset in range(10 * 24):
            moment = NOW + timedelta(hours=offset)
            snapshot = self.snapshot(STAMP + offset * 3_600_000, moment)
            history = update_history(snapshot, history, int(moment.timestamp() * 1000))
        saved = history["markets"]["alliance"]
        self.assertLessEqual(len(saved["hours"]["2589"]), 48)
        self.assertLessEqual(len(saved["days"]["2589"]), 7)
        full_days = [point for point in saved["days"]["2589"] if point[6] == 24]
        self.assertTrue(full_days)
        self.assertEqual(full_days[0][5], 72)
        enrich_statistics(snapshot, history)
        self.assertEqual(snapshot["markets"]["alliance"]["historyStats"]["2589"]["salesPerDay"], 72)

    def test_item_files_and_simulation_use_collected_points(self):
        snapshot = self.snapshot()
        history = update_history(snapshot, now_ms=int(NOW.timestamp() * 1000))
        with tempfile.TemporaryDirectory() as folder:
            stats = publish_history(snapshot, history, folder, int(NOW.timestamp() * 1000))
            self.assertEqual(stats["historyFiles"], 1)
            item = json.loads((Path(folder) / "history/2589.json").read_text())
            self.assertEqual(item["source"], "collected")
            self.assertEqual(item["fields"], HISTORY_FIELDS)
            self.assertEqual(item["markets"]["alliance"]["points"][0][0], STAMP)
            self.assertEqual(item["markets"]["alliance"]["daily"][0][0], STAMP)
            self.assertLess(item["markets"]["alliance"]["daily"][0][-1], STAMP)
            simulation = json.loads((Path(folder) / "simulation-history.json").read_text())
            self.assertEqual(set(simulation["byItem"]), {"2589"})
            self.assertIn("not an exhaustive", simulation["selection"]["selectionBias"])

    def test_rejects_other_market_or_corrupt_history(self):
        snapshot = self.snapshot()
        history = update_history(snapshot, now_ms=int(NOW.timestamp() * 1000))
        wrong = deepcopy(history)
        wrong["markets"]["alliance"]["key"] = "us-2-111"
        with self.assertRaises(ValueError):
            validate_history(wrong)
        broken = deepcopy(history)
        broken["markets"]["alliance"]["hours"]["2589"][0][1] = float("nan")
        with self.assertRaises(ValueError):
            validate_history(broken)


class CatalogTests(unittest.TestCase):
    def test_inactive_catalog_items_survive_only_inside_retention(self):
        settings = config()
        prior, _ = collect(settings, fetcher=fetcher(settings), now=NOW)
        prior["items"]["3427"] = {"name": "Stylish Black Shirt", "lastSeen": STAMP}
        next_day = NOW + timedelta(days=1)
        retained, _ = collect(settings, prior, fetcher(settings, STAMP + DAY), next_day)
        self.assertIn("3427", retained["items"])
        later = NOW + timedelta(days=8)
        expired, _ = collect(settings, retained, fetcher(settings, STAMP + 8 * DAY), later)
        self.assertNotIn("3427", expired["items"])

    def test_metadata_includes_separate_vendor_prices_and_icon(self):
        spec = config()["markets"]["alliance"]
        source = payload(spec)
        source["items"][0].update({"sell": 1500, "buy": 6000,
            "icon": "https://render.worldofwarcraft.com/forever-us/icons/56/135022.jpg", "sub": "Miscellaneous", "lvl": 40})
        _, catalog = normalize_market(source, spec, int(NOW.timestamp() * 1000))
        self.assertEqual(catalog["2589"]["vendorCopper"], 1500)
        self.assertEqual(catalog["2589"]["vendorBuyCopper"], 6000)
        self.assertEqual(catalog["2589"]["itemLevel"], 40)

    def test_icons_are_deduplicated_and_downloaded_only_once(self):
        url = "https://render.worldofwarcraft.com/forever-us/icons/56/135022.jpg"
        snapshot = {"items": {"1": {"name": "One", "icon": url}, "2": {"name": "Two", "icon": url}}}
        calls = []
        def download(value):
            calls.append(value)
            return b"\xff\xd8\xffexample jpeg fixture"
        with tempfile.TemporaryDirectory() as folder:
            first = cache_catalog(snapshot, folder, downloader=download)
            second = cache_catalog(snapshot, folder, downloader=download)
            self.assertEqual(calls, [url])
            self.assertEqual(first["cachedItems"], 2)
            self.assertFalse(second["changed"])
            self.assertEqual(snapshot["items"]["1"]["iconPath"], "data/icons/" + icon_filename(url))

    def test_icons_are_bounded_and_failure_keeps_remote_fallback(self):
        url = "https://render.worldofwarcraft.com/forever-us/icons/56/135022.jpg"
        snapshot = {"items": {"1": {"name": "One", "icon": url}}}
        with tempfile.TemporaryDirectory() as folder:
            stats = cache_catalog(snapshot, folder, downloader=lambda value: b"<html>not an icon</html>")
            self.assertEqual(stats["failedIcons"], 1)
            self.assertNotIn("iconPath", snapshot["items"]["1"])
            self.assertEqual(snapshot["items"]["1"]["icon"], url)
        for bad in ("https://evil.test/icon.jpg", "file:///private/icon.png", "https://render.worldofwarcraft.com:bad/icon.jpg"):
            self.assertIsNone(icon_url(bad))

    def test_total_icon_budget_defers_queued_downloads_and_reuses_partial_cache(self):
        snapshot = {"items": {str(i): {"name": f"Item {i}", "icon": f"https://render.worldofwarcraft.com/forever-us/icons/56/image{i}.jpg"} for i in range(4)}}
        timer = {"seconds": 0}
        calls = []
        def download(url):
            calls.append(url)
            timer["seconds"] += 15
            return b"\xff\xd8\xffbounded fixture"
        with tempfile.TemporaryDirectory() as folder:
            first = cache_catalog(snapshot, folder, max_icons=10000, workers=1, downloader=download,
                                  budget_seconds=30, clock=lambda: timer["seconds"])
            self.assertEqual(first["downloadedIcons"], 2)
            self.assertEqual(first["budgetDeferredIcons"], 2)
            self.assertEqual(first["failedIcons"], 0)
            self.assertEqual(first["remainingIcons"], 2)
            self.assertEqual(first["cachedItems"], 2)
            initial_calls = set(calls)
            timer["seconds"] = 0
            second = cache_catalog(snapshot, folder, max_icons=10000, workers=1, downloader=download,
                                   budget_seconds=30, clock=lambda: timer["seconds"])
            self.assertEqual(second["cachedItems"], 4)
            self.assertEqual(second["remainingIcons"], 0)
            self.assertTrue(initial_calls.isdisjoint(calls[2:]))
            self.assertEqual(len(calls), 4)

    def test_zero_icon_budget_makes_no_network_requests(self):
        snapshot = {"items": {"1": {"name": "One", "icon": "https://render.worldofwarcraft.com/forever-us/icons/56/135022.jpg"}}}
        def forbidden(url):
            self.fail("Icon download attempted beyond zero budget")
        with tempfile.TemporaryDirectory() as folder:
            stats = cache_catalog(snapshot, folder, downloader=forbidden, budget_seconds=0, clock=lambda: 0)
            self.assertEqual(stats["budgetDeferredIcons"], 1)
            self.assertEqual(stats["failedIcons"], 0)


if __name__ == "__main__":
    unittest.main()
