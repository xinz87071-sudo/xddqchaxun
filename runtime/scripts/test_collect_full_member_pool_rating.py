import unittest

from collect_full_member_pool import normalize_member


class FullMemberPoolRatingTests(unittest.TestCase):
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
