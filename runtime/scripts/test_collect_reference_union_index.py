#!/usr/bin/env python3

import gzip
import json
import unittest

import collect_reference_union_index as mod


class ReferenceUnionIndexResponseTests(unittest.TestCase):
    def test_uses_the_current_public_distribution_api(self):
        self.assertEqual(
            mod.DEFAULT_API,
            "https://xddq.com.cn/api/alliance-distribution",
        )

    def test_decodes_plain_json(self):
        payload = {"regions": [], "hasMore": False}
        body = json.dumps(payload).encode("utf-8")
        self.assertEqual(mod.decode_json_response(body), payload)

    def test_decodes_gzip_by_header_or_magic_bytes(self):
        payload = {"regions": [{"id": 1}], "hasMore": False}
        body = gzip.compress(json.dumps(payload).encode("utf-8"))
        self.assertEqual(mod.decode_json_response(body, "gzip"), payload)
        self.assertEqual(mod.decode_json_response(body), payload)

    def test_normalizes_the_public_mountain_catalog(self):
        mountains, max_sid = mod.normalize_mountain_catalog(
            {
                "mountains": [
                    {"sid": 1019, "name": "陈伯山"},
                    {"sid": 1, "name": "蓬莱山"},
                    {"sid": 0, "name": "忽略"},
                ],
                "maxSid": 1035,
            }
        )
        self.assertEqual(
            mountains,
            [
                {"sid": 1, "name": "蓬莱山"},
                {"sid": 1019, "name": "陈伯山"},
            ],
        )
        self.assertEqual(max_sid, 1035)


if __name__ == "__main__":
    unittest.main()
