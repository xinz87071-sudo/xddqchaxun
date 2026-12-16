"""Offline regression tests for the Jiuyou prediction CLI; no exported captures required."""
import io
import json
import sqlite3
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory

import predict_jiuyou_groups as jy


def capture(week=1, half="lower"):
    groups = []
    for tier, prefix, count in (("divine", "神威", week + 1), ("elite", "精锐", 11 - week - 1)):
        for group in range(count):
            alliances = []
            for pos in range(12):
                i = 12 * group + pos
                alliances.append({
                    "unionId": f"{tier}-{i}", "name": f"妖盟{i}", "score": 200 - i,
                    "power": str(10000 - i), "overallRank": i + 1,
                })
            groups.append({"groupLabel": prefix + jy.LETTERS[group], "tier": tier, "alliances": alliances})
    return {
        "eventMonth": "2026-12", "weekIndex": week, "resultWeekIndex": week, "half": half,
        "zone": 1, "status": "confirmed", "hasSettledScores": True, "groups": groups,
        "createdAt": "2026-12-01T00:00:00Z",
    }


def predict(data):
    return jy.predict_next_grouping(jy._normalize_capture(data))


class PredictionTest(unittest.TestCase):
    def test_week_four_offset_only_moves_original_divine(self):
        data = capture(3)
        result = predict(data)
        self.assertEqual(result["meta"]["divineOffset"], 1)
        self.assertEqual(result["groups"]["神威B"][0]["unionId"], "divine-0")
        self.assertEqual([a["targetGroup"] for a in result["promoted"][:6]],
                         ["神威A", "神威B", "神威C", "神威D", "神威E", "神威A"])
        ids = []
        for group in result["groups"].values():
            ids.extend(m["unionId"] for m in group)
            self.assertEqual([m["seed"] for m in group], list(range(1, len(group) + 1)))
            self.assertEqual([m["power"] for m in group], sorted((m["power"] for m in group), reverse=True))
        self.assertEqual(len(set(ids)), len(ids))
        self.assertEqual(len(ids), 132)

    def test_only_complete_overlapping_ranks_are_placeholders(self):
        data = capture()
        tail = data["groups"][-1]["alliances"]
        for a in tail:
            a["score"] = 0
        self.assertEqual(predict(data)["promoted"][0]["unionId"], "elite-0")
        tail[0]["overallRank"] = 25
        with self.assertRaisesRegex(ValueError, "占位"):
            predict(data)
        for i, a in enumerate(tail):
            a["overallRank"] = 36 - i
        result = predict(data)
        self.assertEqual(result["meta"]["promotionMode"], "preslotted")
        self.assertEqual(result["promoted"][0]["unionId"], tail[-1]["unionId"])
        tail[0]["score"] = None
        with self.assertRaisesRegex(ValueError, "积分不完整"):
            predict(data)

    def test_malformed_or_unconfirmed_data_rejected(self):
        for bad in ({"half": "final"}, {"status": "pending_review"}, {"hasSettledScores": False}):
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                predict({**capture(), **bad})
        for bad in ({"power": None}, {"unionId": "divine-0"}, {"overallRank": None}):
            data = capture()
            data["groups"][-1]["alliances"][0].update(bad)
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                predict(data)

    def test_backtest_counts_every_bucket_and_explains_skipped_samples(self):
        invalid = capture(1, "upper")
        invalid["groups"][-1]["alliances"][0]["score"] = None
        rows = [capture(), capture(2), invalid, capture(2, "upper")]
        report = jy.backtest(jy.index_snapshots([jy._normalize_capture(c) for c in rows]))
        self.assertEqual(len(report["rows"]), 1)
        self.assertEqual(len(report["skipped"]), 1)
        self.assertIn("积分", report["skipped"][0]["reason"])
        for name in ("oldDivine", "promoted", "elite", "overall"):
            self.assertEqual(report["totals"][name + ":board"], report["totals"][name])

    def test_cli_filters_without_month_and_never_falls_back_from_week_four(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "captures.json"
            path.write_text(json.dumps([capture(3), capture(4), capture(1, "upper")]), encoding="utf-8")
            with redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()) as stdout:
                self.assertEqual(jy.main(["--data", str(path), "--half", "lower"]), 2)
                self.assertEqual(jy.main(["--data", str(path), "--half", "upper", "--json"]), 0)
                self.assertEqual(json.loads(stdout.getvalue())["meta"]["half"], "upper")
            with redirect_stdout(io.StringIO()) as stdout:
                self.assertEqual(jy.main(["--data", str(path), "--from-week", "3", "--json"]), 0)
                self.assertEqual(json.loads(stdout.getvalue())["meta"]["targetWeek"], 4)

    def test_sqlite_input_chooses_latest_confirmed_capture_for_same_week(self):
        with TemporaryDirectory() as tmp:
            path = Path(tmp) / "本地 #1.sqlite3"
            older = capture()
            latest = {**older, "createdAt": "2026-12-02T00:00:00Z"}
            con = sqlite3.connect(path)
            try:
                con.execute("CREATE TABLE jiuyou_captures(payload TEXT)")
                for row in (older, latest, {**latest, "status": "pending_review"}):
                    con.execute("INSERT INTO jiuyou_captures VALUES (?)", [json.dumps(row)])
                con.commit()
            finally:
                con.close()
            loaded = jy.load_captures(path)
            self.assertEqual(len(loaded), 2)
            self.assertEqual(next(iter(jy.index_snapshots(loaded).values()))["createdAt"], latest["createdAt"])


if __name__ == "__main__":
    unittest.main()
