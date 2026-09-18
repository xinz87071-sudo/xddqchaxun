import unittest
from unittest.mock import patch

from collect_full_member_pool import (
    CollectionDayExpired,
    apply_attribute_response,
    assert_collection_day,
    normalize_member,
    rating_probe_candidates,
    rating_probe_pool_size,
    summarize_rate_observation,
)
import collect_full_union_pool as union_pool


class FullMemberPoolRatingTests(unittest.TestCase):
    SOURCE = {
        "region_id": 408,
        "region_label": "金星5-泰威16",
        "union_id": "4081",
        "alliance_name": "无极",
    }

    @staticmethod
    def member_response(rate=None):
        response = {
            "playerData": {
                "playerId": 1001,
                "serverId": 311190,
                "nickName": "甲",
                "fightValue": "100",
                "realmsId": 10,
            },
            "position": 1,
        }
        if rate is not None:
            response["rate"] = rate
        return response

    def test_collection_stops_when_china_day_changes(self):
        with patch('collect_full_member_pool.now_iso', return_value='2026-08-09T00:00:01+08:00'):
            with self.assertRaises(CollectionDayExpired):
                assert_collection_day('2026-08-08')

    def test_union_server_id_preserves_both_union_id_lengths(self):
        self.assertEqual(union_pool.server_id_from_union_id("3118815687"), 311881)
        self.assertEqual(union_pool.server_id_from_union_id("31186752806"), 3118675)

    def test_member_detail_preserves_a_valid_game_rating(self):
        row = normalize_member(self.SOURCE, self.member_response(rate=4))

        self.assertIsNotNone(row)
        self.assertEqual(row["rate"], 4)

    def test_member_detail_keeps_missing_or_out_of_range_rating_empty(self):
        missing = normalize_member(self.SOURCE, self.member_response())
        invalid = normalize_member(self.SOURCE, self.member_response(rate=5))

        self.assertIsNotNone(missing)
        self.assertIsNotNone(invalid)
        self.assertIsNone(missing["rate"])
        self.assertIsNone(invalid["rate"])
        self.assertEqual(missing["rate_source"], "missing")
        self.assertEqual(invalid["rate_source"], "invalid")

    def test_rate_summary_distinguishes_game_values_from_historical_retention(self):
        members = [
            {"region_id": 408, "union_id": "4081", "player_id": "1001", "rate": 4, "rate_source": "game"},
            {"region_id": 408, "union_id": "4081", "player_id": "1002", "rate": None, "rate_source": "missing"},
            {"region_id": 408, "union_id": "4081", "player_id": "1003", "rate": None, "rate_source": "invalid"},
        ]

        summary = summarize_rate_observation(members, {(408, "4081", "1002")})

        self.assertEqual(summary, {
            "memberTotal": 3,
            "gameRateValid": 1,
            "gameRateMissing": 1,
            "gameRateInvalid": 1,
            "historicalRateRetained": 1,
            "rateUnavailable": 1,
        })

    def test_rating_probe_allows_at_most_three_unions(self):
        self.assertEqual(rating_probe_pool_size(1), 1)
        self.assertEqual(rating_probe_pool_size(3), 3)
        with self.assertRaises(ValueError):
            rating_probe_pool_size(0)
        with self.assertRaises(ValueError):
            rating_probe_pool_size(4)

    def test_rating_probe_uses_no_more_candidates_than_targets(self):
        self.assertEqual(rating_probe_candidates(["a", "b", "c", "d"], 1), ["a"])
        self.assertEqual(rating_probe_candidates(["a", "b", "c", "d"], 3), ["a", "b", "c"])

    def test_attribute_response_keeps_optional_world_levels_out_of_attrs_ok(self):
        member = {}
        response = {
            'ret': 0,
            'playerDetailDataMsg': {
                'playerAttributeDataList': [
                    {'type': attr_type, 'value': str(attr_type * 10)}
                    for attr_type in (21, 22, 25, 26, 27, 28)
                ],
                'universe_level': 18,
                'universe_puzzle_level': 0,
                'divine_spinal_level': 7,
            },
        }

        self.assertTrue(apply_attribute_response(member, response))
        self.assertTrue(member['attrs_ok'])
        self.assertEqual(member.get('universe_level'), 18)
        self.assertEqual(member.get('universe_puzzle_level'), 0)
        self.assertEqual(member.get('divine_spinal_level'), 7)

        without_levels = {}
        self.assertTrue(apply_attribute_response(without_levels, {
            'ret': 0,
            'playerDetailDataMsg': {
                'playerAttributeDataList': response['playerDetailDataMsg']['playerAttributeDataList'],
            },
        }))
        self.assertTrue(without_levels['attrs_ok'])
        self.assertIsNone(without_levels.get('universe_level'))
        self.assertIsNone(without_levels.get('universe_puzzle_level'))
        self.assertIsNone(without_levels.get('divine_spinal_level'))


if __name__ == "__main__":
    unittest.main()
