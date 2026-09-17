import contextlib
import io
import json
import os
import pathlib
import sqlite3
import tempfile
import unittest
from unittest import mock

import reconcile_jiuyou_settlements as reconcile


class ReconcileJiuyouSettlementsTests(unittest.TestCase):
    @staticmethod
    def _rows(scores, *, union_start=3100010001, include_result=False, count=12):
        rows = []
        for index, score in enumerate(list(scores)[:count]):
            row = {
                "seedRank": index + 1,
                "unionId": str(union_start + index),
                "name": f"测试盟{index + 1}",
                "leaderName": f"盟主{index + 1}",
                "power": str(1000 + index),
                "score": score,
                "overallRank": None,
            }
            if include_result:
                row["weeklyPoints"] = None
                row["finalRank"] = None
            rows.append(row)
        return rows

    @classmethod
    def _capture(
        cls,
        capture_id,
        *,
        week,
        result_week,
        scores,
        count=12,
        half="upper",
        union_start=3100010001,
    ):
        return {
            "id": capture_id,
            "eventMonth": "2026-08",
            "weekIndex": week,
            "resultWeekIndex": result_week,
            "createdAt": f"2026-08-{week:02d}T12:00:00Z",
            "reviewedAt": None,
            "publishedAt": None,
            "status": "pending_review",
            "zone": 1,
            "half": half,
            "detectedZone": 1,
            "detectedHalf": half,
            "primaryGameType": 2,
            "primaryGroupId": 100001,
            "hasSettledScores": True,
            "groups": [{
                "gameType": 2,
                "groupId": 100001,
                "groupLabel": "神威A",
                "tier": "divine",
                "alliances": cls._rows(
                    scores,
                    union_start=union_start,
                    count=count,
                ),
            }],
        }

    @staticmethod
    def _create_db(path, captures):
        conn = sqlite3.connect(path)
        try:
            conn.execute("""
                CREATE TABLE jiuyou_captures (
                  id TEXT PRIMARY KEY,
                  event_month TEXT NOT NULL,
                  week_index INTEGER NOT NULL,
                  zone INTEGER NOT NULL,
                  half TEXT NOT NULL,
                  status TEXT NOT NULL,
                  published_at TEXT,
                  created_at TEXT NOT NULL,
                  payload TEXT NOT NULL
                )
            """)
            for capture in captures:
                conn.execute(
                    """
                    INSERT INTO jiuyou_captures (
                      id, event_month, week_index, zone, half, status,
                      published_at, created_at, payload
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        capture["id"],
                        capture["eventMonth"],
                        capture["weekIndex"],
                        capture["zone"],
                        capture["half"],
                        capture["status"],
                        capture.get("publishedAt"),
                        capture["createdAt"],
                        json.dumps(capture, ensure_ascii=False, separators=(",", ":")),
                    ),
                )
            conn.commit()
        finally:
            conn.close()

    @staticmethod
    def _payload(path, capture_id):
        conn = sqlite3.connect(path)
        try:
            raw = conn.execute(
                "SELECT payload FROM jiuyou_captures WHERE id = ?",
                (capture_id,),
            ).fetchone()[0]
            return json.loads(raw)
        finally:
            conn.close()

    @staticmethod
    def _run(path, *, apply=False, event_month="2026-08"):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.dict(os.environ, {"XDDQ_JIUYOU_DB": str(path)}, clear=False):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = reconcile.main(
                    ["--event-month", event_month] + (["--apply"] if apply else [])
                )
        result = json.loads(stdout.getvalue()) if stdout.getvalue().strip() else None
        return code, result, stderr.getvalue()

    def test_missing_database_environment_is_rejected(self):
        stdout = io.StringIO()
        stderr = io.StringIO()
        with mock.patch.dict(os.environ, {}, clear=True):
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = reconcile.main(["--event-month", "2026-08"])
        self.assertEqual(code, 1)
        self.assertEqual(stdout.getvalue(), "")
        self.assertIn("XDDQ_JIUYOU_DB is required", stderr.getvalue())

    def test_dry_run_does_not_write_complete_settlement(self):
        baseline = self._capture(
            "baseline-w1",
            week=1,
            result_week=1,
            scores=[100] * 12,
        )
        target = self._capture(
            "target-w2",
            week=2,
            result_week=2,
            scores=[100 + index for index in range(1, 13)],
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "jiuyou.sqlite3"
            self._create_db(path, [baseline, target])
            before = self._payload(path, "target-w2")
            code, result, error = self._run(path)
            after = self._payload(path, "target-w2")

        self.assertEqual(code, 0, error)
        self.assertEqual(
            result,
            {
                "examinedCaptureCount": 1,
                "changedCaptureCount": 1,
                "settledGroupCount": 1,
                "scoreUpdateCount": 0,
                "dryRun": True,
            },
        )
        self.assertEqual(after, before)
        self.assertTrue(all("weeklyPoints" not in row for row in after["groups"][0]["alliances"]))

    def test_apply_backfills_complete_w1_w2_delta_and_keeps_metadata(self):
        baseline = self._capture(
            "baseline-w1",
            week=1,
            result_week=1,
            scores=[100] * 12,
        )
        target = self._capture(
            "target-w2",
            week=2,
            result_week=2,
            scores=[100 + index for index in range(1, 13)],
        )
        target["status"] = "confirmed"
        target["reviewedAt"] = "2026-08-03T12:00:00Z"
        target["publishedAt"] = "2026-08-03T12:30:00Z"
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "jiuyou.sqlite3"
            self._create_db(path, [baseline, target])
            code, result, error = self._run(path, apply=True)
            updated = self._payload(path, "target-w2")

        self.assertEqual(code, 0, error)
        self.assertEqual(result["examinedCaptureCount"], 1)
        self.assertEqual(result["changedCaptureCount"], 1)
        self.assertEqual(result["settledGroupCount"], 1)
        self.assertEqual(result["scoreUpdateCount"], 0)
        self.assertFalse(result["dryRun"])
        rows = updated["groups"][0]["alliances"]
        self.assertEqual([row["weeklyPoints"] for row in rows], list(range(1, 13)))
        self.assertEqual([row["finalRank"] for row in rows], list(range(12, 0, -1)))
        self.assertEqual(updated["status"], "confirmed")
        self.assertEqual(updated["reviewedAt"], "2026-08-03T12:00:00Z")
        self.assertEqual(updated["publishedAt"], "2026-08-03T12:30:00Z")

    def test_apply_backfills_partial_unique_delta_subset(self):
        baseline = self._capture(
            "baseline-w1",
            week=1,
            result_week=1,
            scores=[100] * 12,
        )
        target = self._capture(
            "target-w2",
            week=2,
            result_week=2,
            scores=[100 + index for index in range(1, 12)],
            count=11,
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "jiuyou.sqlite3"
            self._create_db(path, [baseline, target])
            code, result, error = self._run(path, apply=True)
            after = self._payload(path, "target-w2")

        self.assertEqual(code, 0, error)
        self.assertEqual(result["examinedCaptureCount"], 1)
        self.assertEqual(result["changedCaptureCount"], 1)
        self.assertEqual(result["settledGroupCount"], 1)
        self.assertEqual(result["scoreUpdateCount"], 0)
        rows = after["groups"][0]["alliances"]
        self.assertEqual([row["weeklyPoints"] for row in rows], list(range(1, 12)))
        self.assertEqual([row["finalRank"] for row in rows], list(range(12, 1, -1)))

    def test_ordinary_overall_rank_permutation_does_not_settle_zero_deltas(self):
        baseline = self._capture(
            "baseline-w1",
            week=1,
            result_week=1,
            scores=[100] * 12,
        )
        target = self._capture(
            "target-w2",
            week=2,
            result_week=2,
            scores=[100] * 12,
        )
        for index, row in enumerate(target["groups"][0]["alliances"], 1):
            row["overallRank"] = index
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "jiuyou.sqlite3"
            self._create_db(path, [baseline, target])
            before = self._payload(path, "target-w2")
            code, result, error = self._run(path, apply=True)
            after = self._payload(path, "target-w2")

        self.assertEqual(code, 0, error)
        self.assertEqual(result["examinedCaptureCount"], 1)
        self.assertEqual(result["changedCaptureCount"], 0)
        self.assertEqual(result["settledGroupCount"], 0)
        self.assertEqual(after, before)

    def test_apply_removes_stale_ordinary_settlement_without_valid_delta(self):
        baseline = self._capture(
            "baseline-w1",
            week=1,
            result_week=1,
            scores=[100] * 12,
        )
        target = self._capture(
            "target-w2",
            week=2,
            result_week=2,
            scores=[100] * 12,
        )
        for index, row in enumerate(target["groups"][0]["alliances"], 1):
            row["overallRank"] = index
            row["finalRank"] = index
            row["weeklyPoints"] = 13 - index
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "jiuyou.sqlite3"
            self._create_db(path, [baseline, target])
            code, result, error = self._run(path, apply=True)
            after = self._payload(path, "target-w2")

        self.assertEqual(code, 0, error)
        self.assertEqual(result["examinedCaptureCount"], 1)
        self.assertEqual(result["changedCaptureCount"], 1)
        self.assertEqual(result["settledGroupCount"], 0)
        self.assertTrue(all(
            "finalRank" not in row and "weeklyPoints" not in row
            for row in after["groups"][0]["alliances"]
        ))

    def test_apply_keeps_valid_members_when_one_delta_is_invalid(self):
        baseline = self._capture(
            "baseline-w1",
            week=1,
            result_week=1,
            scores=[100] * 12,
        )
        target = self._capture(
            "target-w2",
            week=2,
            result_week=2,
            scores=[90] + list(range(102, 113)),
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "jiuyou.sqlite3"
            self._create_db(path, [baseline, target])
            code, result, error = self._run(path, apply=True)
            after = self._payload(path, "target-w2")

        self.assertEqual(code, 0, error)
        self.assertEqual(result["changedCaptureCount"], 1)
        self.assertEqual(result["settledGroupCount"], 1)
        rows = after["groups"][0]["alliances"]
        self.assertNotIn("weeklyPoints", rows[0])
        self.assertNotIn("finalRank", rows[0])
        self.assertEqual([row["weeklyPoints"] for row in rows[1:]], list(range(2, 13)))
        self.assertEqual([row["finalRank"] for row in rows[1:]], list(range(11, 0, -1)))

    def test_invalid_delta_permutation_is_not_written(self):
        baseline = self._capture(
            "baseline-w1",
            week=1,
            result_week=1,
            scores=[100] * 12,
        )
        target = self._capture(
            "target-w2",
            week=2,
            result_week=2,
            # Every row has the same delta, so no member is uniquely supported.
            scores=[101] * 12,
        )
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "jiuyou.sqlite3"
            self._create_db(path, [baseline, target])
            before = self._payload(path, "target-w2")
            code, result, error = self._run(path, apply=True)
            after = self._payload(path, "target-w2")

        self.assertEqual(code, 0, error)
        self.assertEqual(result["examinedCaptureCount"], 1)
        self.assertEqual(result["changedCaptureCount"], 0)
        self.assertEqual(result["settledGroupCount"], 0)
        self.assertEqual(result["scoreUpdateCount"], 0)
        self.assertEqual(after, before)


if __name__ == "__main__":
    unittest.main()
