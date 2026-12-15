from datetime import datetime, timedelta, timezone
import unittest
from collector.trigger import refresh_due, trigger
from collector.freshness import MARKET_KEYS, provider_versions

NOW = datetime(2026, 12, 15, 15, 0, tzinfo=timezone.utc)


def status(age):
    return {"schemaVersion": 1, "checkedAt": (NOW - timedelta(seconds=age)).isoformat(),
            "publishedAt": NOW.isoformat()}


class TimerTests(unittest.TestCase):
    def test_new_provider_version_dispatches_without_waiting_for_elapsed_hour(self):
        published = status(600)
        published["markets"] = {name: int(NOW.timestamp() * 1000) - 3_600_000 for name in MARKET_KEYS}
        versions = dict(published["markets"])
        versions["neutral"] += 3_600_000
        calls = []
        result = trigger(published, [], NOW, lambda: calls.append(True), versions=versions)
        self.assertTrue(result["dispatched"])
        self.assertEqual(calls, [True])
        # A stale/missing clock cannot force repeat downloads of equal versions.
        self.assertFalse(refresh_due(published, NOW + timedelta(hours=2), published["markets"])[0])

    def test_provider_index_rejects_partial_duplicate_future_or_wrong_house_metadata(self):
        stamp = int(NOW.timestamp() * 1000)
        valid = {"houses": [{"key": key, "snapshot": stamp} for key in MARKET_KEYS.values()]}
        self.assertEqual(provider_versions(valid, stamp), {name: stamp for name in MARKET_KEYS})
        for invalid in (None, {}, {"houses": valid["houses"][:-1]},
                        {"houses": valid["houses"] + [valid["houses"][0]]},
                        {"houses": [{"key": key, "snapshot": stamp + 600_000} for key in MARKET_KEYS.values()]},
                        {"houses": [{"key": key.replace("eu", "us"), "snapshot": stamp} for key in MARKET_KEYS.values()]}):
            self.assertIsNone(provider_versions(invalid, stamp))

    def test_hourly_boundary_and_delayed_ticks(self):
        for age, expected in ((0, False), (3539, False), (3540, True), (3599, True), (3600, True), (4200, True), (8000, True)):
            with self.subTest(age=age):
                self.assertEqual(refresh_due(status(age), NOW)[0], expected)

    def test_ui_redeploy_cannot_hide_stale_provider_check(self):
        self.assertTrue(refresh_due(status(7200), NOW)[0])

    def test_missing_invalid_and_future_status_recovers(self):
        for value in (None, {}, {"schemaVersion": 2}, {"schemaVersion": 1, "checkedAt": "invalid"},
                      {"schemaVersion": 1, "checkedAt": "2026-12-15T15:00:00"}, status(-3600)):
            self.assertTrue(refresh_due(value, NOW)[0])

    def test_small_clock_skew_does_not_create_repeated_dispatches(self):
        self.assertFalse(refresh_due(status(-60), NOW)[0])

    def test_fresh_data_does_not_dispatch(self):
        calls = []
        result = trigger(status(1800), [], NOW, lambda: calls.append(True))
        self.assertFalse(result["dispatched"])
        self.assertEqual(calls, [])

    def test_due_dispatches_once_and_recovery_can_be_forced(self):
        for age, force in ((7200, False), (10, True)):
            calls = []
            self.assertTrue(trigger(status(age), [], NOW, lambda: calls.append(True), force)["dispatched"])
            self.assertEqual(calls, [True])

    def test_active_collection_or_deploy_prevents_duplicate_even_when_forced(self):
        for state in ("queued", "in_progress", "pending", "waiting", "requested"):
            calls = []
            run = {"head_branch": "main", "status": state}
            self.assertFalse(trigger(status(7200), [run], NOW, lambda: calls.append(True), True)["dispatched"])
            self.assertEqual(calls, [])

    def test_finished_runs_do_not_block_recovery(self):
        for conclusion in ("success", "failure", "cancelled"):
            calls = []
            run = {"head_branch": "main", "status": "completed", "conclusion": conclusion}
            self.assertTrue(trigger(status(7200), [run], NOW, lambda: calls.append(True))["dispatched"])

    def test_failed_dispatch_is_not_reported_as_success(self):
        def fail():
            raise RuntimeError("unavailable")
        with self.assertRaises(RuntimeError):
            trigger(status(7200), [], NOW, fail)


if __name__ == "__main__":
    unittest.main()
