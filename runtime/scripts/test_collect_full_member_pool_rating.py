import unittest
from unittest.mock import patch

from collect_full_member_pool import CollectionDayExpired, assert_collection_day, normalize_member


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


if __name__ == "__main__":
    unittest.main()
