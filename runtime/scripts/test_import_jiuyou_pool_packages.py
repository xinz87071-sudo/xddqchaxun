import json
import os
from pathlib import Path
import tempfile
import unittest

import import_jiuyou_pool_packages as bridge


def make_package(*, group_id=100001, event_month="2026-09", union_start=1):
    alliances = [{
        "seedRank": index + 1,
        "unionId": str(3100000000 + union_start + index),
        "name": f"测试妖盟{index + 1}",
        "leaderName": f"盟主{index + 1}",
        "power": str(1000 - index),
        "score": index + 1,
        "overallRank": index + 1,
    } for index in range(12)]
    return {
        "format": "wendingtai-jiuyou-import",
        "version": 1,
        "exportedAt": "2026-09-16T10:00:00+08:00",
        "capture": {
            "eventMonth": event_month,
            "weekIndex": 2,
            "resultWeekIndex": 2,
            "createdAt": "2026-09-16T09:59:00+08:00",
            "zone": 1,
            "half": "upper",
            "detectedZone": 1,
            "detectedHalf": "upper",
            "primaryGameType": 1,
            "primaryGroupId": group_id,
            "hasSettledScores": True,
            "groups": [{
                "gameType": 1,
                "groupId": group_id,
                "groupLabel": "精锐A",
                "tier": "elite",
                "alliances": alliances,
            }],
        },
    }


class FakeResponse:
    status = 201

    def __init__(self, payload=None):
        self.payload = payload or {
            "ok": True,
            "status": "created",
            "scoreUpdateCount": 12,
            "settledGroupCount": 1,
        }

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, _limit=-1):
        return json.dumps(self.payload).encode("utf-8")


class ImportJiuyouPoolPackagesTests(unittest.TestCase):
    def write_package(self, directory, name="package.json", package=None):
        path = Path(directory) / name
        path.write_text(json.dumps(package or make_package(), ensure_ascii=False), encoding="utf-8")
        return path

    def test_validate_accepts_server_import_contract_and_returns_only_scope_summary(self):
        summary = bridge.validate_package(make_package(), {"eventMonth": "2026-09", "weekIndex": 2})
        self.assertEqual(summary["eventMonth"], "2026-09")
        self.assertEqual(summary["zone"], 1)
        self.assertEqual(summary["half"], "upper")
        self.assertEqual(summary["groupCount"], 1)
        self.assertEqual(summary["allianceCount"], 12)
        self.assertNotIn("alliances", summary)

    def test_validate_accepts_newer_group_rank_and_city_score_fields(self):
        package = make_package()
        for index, row in enumerate(package["capture"]["groups"][0]["alliances"]):
            row["groupRank"] = 12 - index
            row["cityScore"] = index * 10
        summary = bridge.validate_package(package)
        self.assertEqual(summary["allianceCount"], 12)

        invalid = make_package()
        invalid["capture"]["groups"][0]["alliances"][0].update(groupRank=13, cityScore=0)
        with self.assertRaises(bridge.ImportBridgeError) as error:
            bridge.validate_package(invalid)
        self.assertEqual(error.exception.code, "invalid_integer")

        negative = make_package()
        negative["capture"]["groups"][0]["alliances"][0].update(groupRank=1, cityScore=-1)
        with self.assertRaises(bridge.ImportBridgeError) as error:
            bridge.validate_package(negative)
        self.assertEqual(error.exception.code, "invalid_integer")

        partial_fields = make_package()
        partial_fields["capture"]["groups"][0]["alliances"][0]["groupRank"] = 1
        with self.assertRaises(bridge.ImportBridgeError) as error:
            bridge.validate_package(partial_fields)
        self.assertEqual(error.exception.code, "invalid_fields")

    def test_validate_uses_weekly_and_final_twenty_zone_ranges(self):
        weekly = make_package(group_id=4000001)
        weekly["capture"].update(zone=20, detectedZone=20, half="lower", detectedHalf="lower")
        self.assertEqual(bridge.validate_package(weekly)["zone"], 20)

        final = make_package(group_id=1600001)
        final["capture"].update(
            zone=1,
            half="final",
            detectedZone=1,
            detectedHalf="lower",
            primaryGameType=3,
        )
        final["capture"]["groups"][0].update(
            gameType=3,
            groupLabel="群英对决A",
            tier="elite",
        )
        self.assertEqual(bridge.validate_package(final)["zone"], 1)

        overridden = make_package(group_id=1100001)
        overridden["capture"].update(
            zone=13,
            half="final",
            detectedZone=6,
            detectedHalf="upper",
            primaryGameType=3,
        )
        overridden["capture"]["groups"][0].update(
            gameType=3,
            groupLabel="群英对决A",
            tier="elite",
        )
        self.assertEqual(bridge.validate_package(overridden)["zone"], 13)

        with self.assertRaises(bridge.ImportBridgeError) as error:
            invalid = make_package(group_id=3600001)
            invalid["capture"].update(zone=1, detectedZone=1)
            invalid["capture"]["groups"][0]["gameType"] = 3
            invalid["capture"]["primaryGameType"] = 3
            bridge.validate_package(invalid)
        self.assertEqual(error.exception.code, "group_id_out_of_range")

    def test_validate_rejects_extra_fields_and_scope_mismatch(self):
        package = make_package()
        package["capture"]["accountId"] = "private-account"
        with self.assertRaises(bridge.ImportBridgeError) as error:
            bridge.validate_package(package)
        self.assertEqual(error.exception.code, "invalid_fields")

        package = make_package()
        package["capture"]["groups"][0]["groupId"] = 200001
        with self.assertRaises(bridge.ImportBridgeError) as error:
            bridge.validate_package(package)
        self.assertEqual(error.exception.code, "scope_mismatch")

    def test_validate_rejects_duplicate_union_and_missing_primary_group(self):
        package = make_package()
        package["capture"]["groups"][0]["alliances"][1]["unionId"] = package["capture"]["groups"][0]["alliances"][0]["unionId"]
        with self.assertRaises(bridge.ImportBridgeError) as error:
            bridge.validate_package(package)
        self.assertEqual(error.exception.code, "duplicate_alliance")

        package = make_package(group_id=100002)
        package["capture"]["primaryGroupId"] = 100001
        with self.assertRaises(bridge.ImportBridgeError) as error:
            bridge.validate_package(package)
        self.assertEqual(error.exception.code, "primary_group_missing")

    def test_dry_run_scans_run_directory_skips_metadata_and_does_not_open_network(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_package(directory)
            (directory / "job.json").write_text('{"mode":"collect"}', encoding="utf-8")
            (directory / "discovery.json").write_text('{"zone":1,"half":"upper"}', encoding="utf-8")
            original = bridge.urlopen
            bridge.urlopen = lambda *_args, **_kwargs: self.fail("dry-run opened network")
            try:
                result = bridge.run([directory], expected={"eventMonth": "2026-09"}, dry_run=True)
            finally:
                bridge.urlopen = original
            self.assertTrue(result["ok"])
            self.assertEqual(result["validPackageCount"], 1)
            self.assertEqual(result["skippedCount"], 2)
            self.assertEqual(result["invalidPackageCount"], 0)

    def test_invalid_package_aborts_batch_before_any_http_request(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            self.write_package(directory, "valid.json")
            invalid = make_package()
            invalid["capture"]["zone"] = 2
            self.write_package(directory, "invalid.json", invalid)
            calls = []
            original = bridge.urlopen
            bridge.urlopen = lambda *_args, **_kwargs: calls.append(True)
            try:
                result = bridge.run(
                    [directory], expected={"eventMonth": "2026-09"}, base_url="https://example.test",
                    cookie_env="TEST_IMPORT_COOKIE", lock_file=directory / "lock",
                )
            finally:
                bridge.urlopen = original
            self.assertFalse(result["ok"])
            self.assertEqual(result["invalidPackageCount"], 1)
            self.assertEqual(calls, [])

    def test_import_uses_admin_endpoint_and_receipt_prevents_repeat(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            package = self.write_package(directory)
            receipt = directory / "receipts.json"
            calls = []
            original = bridge.urlopen

            def fake_open(request, timeout):
                calls.append((request.full_url, request.method, request.headers.get("Cookie"), timeout))
                return FakeResponse()

            bridge.urlopen = fake_open
            previous = os.environ.get("TEST_IMPORT_COOKIE")
            os.environ["TEST_IMPORT_COOKIE"] = "raw-session-value"
            try:
                first = bridge.run(
                    [package], expected={"eventMonth": "2026-09"}, base_url="https://example.test",
                    cookie_env="TEST_IMPORT_COOKIE", receipt_file=receipt, lock_file=directory / "lock",
                )
                second = bridge.run(
                    [package], expected={"eventMonth": "2026-09"}, base_url="https://example.test",
                    cookie_env="TEST_IMPORT_COOKIE", receipt_file=receipt, lock_file=directory / "lock",
                )
            finally:
                bridge.urlopen = original
                if previous is None:
                    os.environ.pop("TEST_IMPORT_COOKIE", None)
                else:
                    os.environ["TEST_IMPORT_COOKIE"] = previous
            self.assertTrue(first["ok"])
            self.assertEqual(first["createdCount"], 1)
            self.assertEqual(first["scoreUpdateCount"], 12)
            self.assertTrue(second["ok"])
            self.assertEqual(second["importedCount"], 0)
            self.assertEqual(second["skippedCount"], 1)
            self.assertEqual(len(calls), 1)
            self.assertEqual(calls[0][0], "https://example.test/local-admin/jiuyou/imports")
            self.assertEqual(calls[0][1], "POST")
            self.assertEqual(calls[0][2], "wendingtai_session=raw-session-value")
            self.assertEqual(json.loads(receipt.read_text(encoding="utf-8"))["version"], 1)

    def test_request_limit_defers_remaining_packages_without_sending_them(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            first = self.write_package(directory, "first.json", make_package(group_id=100001))
            second = self.write_package(directory, "second.json", make_package(group_id=100002))
            calls = []
            original = bridge.urlopen
            bridge.urlopen = lambda *_args, **_kwargs: (calls.append(True) or FakeResponse())
            previous = os.environ.get("TEST_IMPORT_COOKIE")
            os.environ["TEST_IMPORT_COOKIE"] = "session"
            try:
                result = bridge.run(
                    [first, second], expected={"eventMonth": "2026-09"}, base_url="https://example.test",
                    cookie_env="TEST_IMPORT_COOKIE", lock_file=directory / "lock", request_limit=1,
                )
            finally:
                bridge.urlopen = original
                if previous is None:
                    os.environ.pop("TEST_IMPORT_COOKIE", None)
                else:
                    os.environ["TEST_IMPORT_COOKIE"] = previous
            self.assertFalse(result["ok"])
            self.assertEqual(result["importedCount"], 1)
            self.assertEqual(result["deferredCount"], 1)
            self.assertEqual(len(calls), 1)

    def test_existing_lock_is_not_removed_or_overwritten(self):
        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            package = self.write_package(directory)
            lock = directory / "lock"
            lock.write_text("existing", encoding="utf-8")
            os.environ["TEST_IMPORT_COOKIE"] = "session"
            try:
                with self.assertRaises(bridge.ImportLockBusy):
                    bridge.run(
                        [package], expected={"eventMonth": "2026-09"}, base_url="https://example.test",
                        cookie_env="TEST_IMPORT_COOKIE", lock_file=lock,
                    )
            finally:
                os.environ.pop("TEST_IMPORT_COOKIE", None)
            self.assertEqual(lock.read_text(encoding="utf-8"), "existing")


if __name__ == "__main__":
    unittest.main()
