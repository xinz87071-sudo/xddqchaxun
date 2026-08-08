import unittest
from unittest.mock import patch

from collect_full_member_pool import CollectionDayExpired, assert_collection_day, normalize_member


class FullMemberPoolRatingTests(unittest.TestCase):
    def test_collection_stops_when_china_day_changes(self):
        with patch('collect_full_member_pool.now_iso', return_value='2026-08-09T00:00:01+08:00'):
            with self.assertRaises(CollectionDayExpired):
                assert_collection_day('2026-08-08')

    def test_untrusted_pool_member_detail_does_not_emit_rating(self):
        row = normalize_member(
            {
                "region_id": 408,
                "region_label": "金星5-泰威16",
                "union_id": "4081",
                "alliance_name": "无极",
            },
            {
                "playerData": {
                    "playerId": 1001,
                    "serverId": 311190,
                    "nickName": "甲",
                    "fightValue": "100",
                    "realmsId": 10,
                },
                "position": 1,
                "rate": 4,
            },
        )

        self.assertIsNotNone(row)
        self.assertIsNone(row["rate"])


if __name__ == "__main__":
    unittest.main()
