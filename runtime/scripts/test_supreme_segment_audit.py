from __future__ import annotations

import copy
import unittest

from supreme_segment_audit import audit_segments


def estimate_record(
    *,
    bid: int,
    center: int = 1_000,
    next_center: int = 1_100,
    today_status: str = "estimated",
    next_status: str = "estimated",
    today_power: int | str | None = None,
    today_range: dict[str, int | str] | None = None,
    next_power: int | str | None = None,
    next_range: dict[str, int | str] | None = None,
    sequence: str = "sequence-a",
    merge_size: int = 4,
    scope_count: int = 1,
    peer_eligible: bool | None = None,
) -> dict[str, object]:
    def line(target: str, status: str, power: object, range_value: object) -> dict[str, object]:
        return {
            "targetDate": target,
            "power": power,
            "range": range_value,
            "status": status,
            "message": "fixture",
        }

    row: dict[str, object] = {
        "sequenceKey": sequence,
        "bid": bid,
        "eid": bid + merge_size * scope_count - 1,
        "mergeSize": merge_size,
        "estimate": {
            "asOfDay": "2026-11-12",
            "latestPowerAt": "2026-11-12 12:00:00",
            "sampleCount": 20,
            "supremeCount": 10,
            "growthSampleCount": 8,
            "today": line(
                "2026-11-12",
                today_status,
                str(center) if today_power is None else today_power,
                {"lower": str(center - 1), "upper": str(center + 1)}
                if today_range is None
                else today_range,
            ),
            "nextMonth": line(
                "2026-12-01",
                next_status,
                str(next_center) if next_power is None else next_power,
                {"lower": str(next_center - 1), "upper": str(next_center + 1)}
                if next_range is None
                else next_range,
            ),
        },
    }
    if scope_count != 1:
        row["scopeCount"] = scope_count
    if peer_eligible is not None:
        row["peerEligible"] = peer_eligible
    return row


class SupremeSegmentAuditTests(unittest.TestCase):
    def test_single_segment_abstains_from_peer_comparison_without_false_alarm(self) -> None:
        result = audit_segments([estimate_record(bid=101)])[0]

        self.assertEqual(result["auditStatus"], "ok")
        self.assertEqual(result["auditFlags"], [])
        self.assertEqual(
            result["auditComparison"],
            {
                "status": "not_compared",
                "peerCount": 0,
                "eligiblePeerCount": 0,
                "reason": "fewer_than_two_comparable_nonoverlap_peers",
            },
        )

    def test_estimator_insufficient_and_stale_statuses_are_not_reported_as_ok(self) -> None:
        insufficient = estimate_record(bid=101, today_status="insufficient", next_status="insufficient")
        insufficient["estimate"]["today"]["power"] = None  # type: ignore[index]
        insufficient["estimate"]["today"]["range"] = None  # type: ignore[index]
        insufficient["estimate"]["nextMonth"]["power"] = None  # type: ignore[index]
        insufficient["estimate"]["nextMonth"]["range"] = None  # type: ignore[index]

        stale = estimate_record(bid=201, today_status="stale", next_status="stale")
        stale["estimate"]["today"]["power"] = None  # type: ignore[index]
        stale["estimate"]["today"]["range"] = None  # type: ignore[index]
        stale["estimate"]["nextMonth"]["power"] = None  # type: ignore[index]
        stale["estimate"]["nextMonth"]["range"] = None  # type: ignore[index]

        results = audit_segments([insufficient, stale])

        self.assertEqual(results[0]["auditStatus"], "insufficient")
        self.assertIn("today_insufficient", {flag["code"] for flag in results[0]["auditFlags"]})
        self.assertEqual(results[1]["auditStatus"], "review")
        self.assertIn("today_stale", {flag["code"] for flag in results[1]["auditFlags"]})

    def test_missing_status_or_malformed_amount_range_fails_closed(self) -> None:
        missing_status = estimate_record(bid=101)
        del missing_status["estimate"]["today"]["status"]  # type: ignore[index]
        bad_range = estimate_record(
            bid=201,
            today_power="1000",
            today_range={"lower": "1001", "upper": "999"},
        )

        results = audit_segments([missing_status, bad_range])

        self.assertEqual(results[0]["auditStatus"], "insufficient")
        self.assertIn("today_status_missing", {flag["code"] for flag in results[0]["auditFlags"]})
        self.assertEqual(results[1]["auditStatus"], "insufficient")
        self.assertIn("today_range_reversed", {flag["code"] for flag in results[1]["auditFlags"]})

    def test_target_date_mismatch_and_unusual_next_month_movement_are_reviewed(self) -> None:
        mismatch = estimate_record(bid=101)
        mismatch["estimate"]["today"]["targetDate"] = "2026-11-11"  # type: ignore[index]
        movement = estimate_record(bid=201, center=1_000, next_center=1_600)

        results = audit_segments([mismatch, movement])

        self.assertEqual(results[0]["auditStatus"], "review")
        self.assertIn("today_target_date_mismatch", {flag["code"] for flag in results[0]["auditFlags"]})
        self.assertEqual(results[1]["auditStatus"], "review")
        self.assertIn(
            "next_month_movement_unusually_high",
            {flag["code"] for flag in results[1]["auditFlags"]},
        )

    def test_local_deviation_requires_two_same_tier_same_sequence_nonoverlapping_peers(self) -> None:
        rows = [
            estimate_record(bid=101, center=3_000),
            estimate_record(bid=201, center=1_000),
            estimate_record(bid=301, center=1_100),
            # Wrong sequence and wrong tier cannot inflate the peer count.
            estimate_record(bid=401, center=900, sequence="sequence-b"),
            estimate_record(bid=501, center=900, merge_size=8),
            # Overlaps the first segment; cannot be used as its peer.
            estimate_record(bid=103, center=900),
        ]

        result = audit_segments(rows)[0]

        self.assertEqual(result["auditStatus"], "review")
        self.assertEqual(result["auditComparison"]["status"], "compared")
        self.assertEqual(result["auditComparison"]["peerCount"], 2)
        self.assertTrue(result["auditComparison"]["deviationExceeded"])
        self.assertIn("local_peer_deviation", {flag["code"] for flag in result["auditFlags"]})

    def test_next_month_is_compared_when_both_peers_have_valid_forecasts(self) -> None:
        rows = [
            estimate_record(bid=101, center=1490, next_center=1600),
            estimate_record(bid=201, center=1000, next_center=1000),
            estimate_record(bid=301, center=1000, next_center=1000),
        ]
        result = audit_segments(rows)[0]
        self.assertFalse(result["auditComparison"]["deviationExceeded"])
        self.assertTrue(result["auditComparison"]["nextMonthDeviationExceeded"])
        self.assertIn("local_next_month_peer_deviation", {f["code"] for f in result["auditFlags"]})
        self.assertEqual(result["auditStatus"], "review")

    def test_contiguous_pooled_rows_validate_hull_width_and_allow_shorter_edge_scope_counts(self) -> None:
        rows = [
            estimate_record(bid=101, center=3_000, next_center=3_300, scope_count=3),
            estimate_record(bid=113, center=1_000, scope_count=2),
            estimate_record(bid=121, center=1_100, scope_count=1),
        ]

        result = audit_segments(rows)[0]

        self.assertEqual(result["auditComparison"]["status"], "compared")
        self.assertEqual(result["auditComparison"]["peerCount"], 2)
        self.assertEqual(
            result["auditComparison"]["peerSegments"],
            [
                {"bid": 113, "eid": 120, "scopeCount": 2},
                {"bid": 121, "eid": 124, "scopeCount": 1},
            ],
        )
        self.assertTrue(result["auditComparison"]["deviationExceeded"])

        malformed = copy.deepcopy(rows)
        malformed[1]["eid"] = 116  # width 4 does not equal mergeSize * scopeCount (8)
        malformed[2]["eid"] = 122  # width 2 does not equal mergeSize * scopeCount (4)
        result_with_bad_peers = audit_segments(malformed)[0]
        self.assertEqual(result_with_bad_peers["auditComparison"]["status"], "not_compared")
        self.assertEqual(result_with_bad_peers["auditComparison"]["peerCount"], 0)

    def test_nearest_two_selected_peers_are_mutually_nonoverlapping(self) -> None:
        rows = [
            estimate_record(bid=101, center=3_000, next_center=3_300),
            estimate_record(bid=201, center=1_000),
            estimate_record(bid=203, center=1_050),  # overlaps the nearer peer above
            estimate_record(bid=301, center=1_100),
        ]

        result = audit_segments(rows)[0]

        self.assertEqual(result["auditComparison"]["eligiblePeerCount"], 3)
        self.assertEqual(result["auditComparison"]["peerCount"], 2)
        self.assertEqual(
            result["auditComparison"]["peerSegments"],
            [{"bid": 201, "eid": 204, "scopeCount": 1}, {"bid": 301, "eid": 304, "scopeCount": 1}],
        )

    def test_one_peer_is_not_a_comparison_and_explicitly_ineligible_rows_are_excluded(self) -> None:
        one_peer = audit_segments(
            [
                estimate_record(bid=101, center=2_000, next_center=2_200),
                estimate_record(bid=201, center=1_000),
            ]
        )[0]
        excluded = audit_segments(
            [
                estimate_record(bid=101, center=2_000, next_center=2_200, peer_eligible=False),
                estimate_record(bid=201, center=1_000),
                estimate_record(bid=301, center=1_000),
            ]
        )[0]

        self.assertEqual(one_peer["auditStatus"], "ok")
        self.assertEqual(one_peer["auditComparison"]["status"], "not_compared")
        self.assertEqual(one_peer["auditComparison"]["peerCount"], 1)
        self.assertEqual(excluded["auditStatus"], "ok")
        self.assertEqual(excluded["auditComparison"]["status"], "not_compared")
        self.assertEqual(excluded["auditComparison"]["reason"], "peer_comparison_disabled")

    def test_output_is_deterministic_and_does_not_mutate_inputs(self) -> None:
        rows = [
            estimate_record(bid=101, center=3_000),
            estimate_record(bid=201, center=1_000),
            estimate_record(bid=301, center=1_100),
        ]
        before = copy.deepcopy(rows)

        first = audit_segments(rows)
        second = audit_segments(rows)

        self.assertEqual(rows, before)
        self.assertEqual(first, second)
        self.assertEqual([row["bid"] for row in first], [101, 201, 301])

    def test_bad_sample_diagnostics_are_flagged_but_valid_individual_lines_remain_auditable(self) -> None:
        row = estimate_record(bid=101)
        row["sampleDiagnostics"] = {"sampleCount": 5, "supremeCount": 8, "growthSampleCount": 4}

        result = audit_segments([row])[0]

        self.assertEqual(result["auditStatus"], "review")
        self.assertIn("sample_counts_inconsistent", {flag["code"] for flag in result["auditFlags"]})


if __name__ == "__main__":
    unittest.main()
