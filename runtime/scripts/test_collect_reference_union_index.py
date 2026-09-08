#!/usr/bin/env python3

import gzip
import json
import pathlib
import tempfile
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

    def test_derives_server_id_from_both_union_id_lengths(self):
        self.assertEqual(mod.server_id_from_union_id("3118815687"), 311881)
        self.assertEqual(mod.server_id_from_union_id("31186752806"), 3118675)

    def test_missing_union_id_does_not_replace_last_publishable_index(self):
        complete_regions = [
            {
                "id": 1,
                "size": 16,
                "label": "蓬莱山1-方丈山8",
                "alliances": [{"id": 11, "union_id": "31100000001", "name": "旧盟"}],
            },
        ]
        broken_regions = [
            {
                "id": 1,
                "size": 32,
                "label": "蓬莱山1-昆仑山12",
                "alliances": [{"id": 3705, "name": "新盟", "total_power": "123"}],
            },
        ]
        with tempfile.TemporaryDirectory() as temp_dir:
            output_dir = pathlib.Path(temp_dir)
            mod.write_outputs(
                output_dir,
                "https://reference.test/alliance-distribution",
                "https://reference.test/mountains",
                complete_regions,
                mod.flatten(complete_regions, "2026-09-07T00:00:00+08:00"),
                [],
                1,
                "2026-09-07T00:00:00+08:00",
            )
            broken_quality = mod.assess_catalog(
                broken_regions,
                mod.flatten(broken_regions, "2026-09-07T00:01:00+08:00"),
                "2026-09-07T00:01:00+08:00",
            )[0]
            self.assertEqual(broken_quality["status"], "schema_missing_union_id")
            self.assertFalse(broken_quality["publishable"])
            mod.write_outputs(
                output_dir,
                "https://reference.test/alliance-distribution",
                "https://reference.test/mountains",
                broken_regions,
                mod.flatten(broken_regions, "2026-09-07T00:01:00+08:00"),
                [],
                1,
                "2026-09-07T00:01:00+08:00",
            )
            latest = json.loads((output_dir / "reference_union_index_latest.json").read_text(encoding="utf-8"))
            status = json.loads((output_dir / "reference_union_index_status_latest.json").read_text(encoding="utf-8"))
            candidates = json.loads((output_dir / "reference_union_candidates_latest.json").read_text(encoding="utf-8"))
            self.assertEqual(latest["unions"][0]["union_id"], "31100000001")
            self.assertEqual(status["status"], "schema_missing_union_id")
            self.assertFalse(status["publishedLatest"])
            self.assertEqual(candidates["candidates"][0]["alliance_id"], 3705)


if __name__ == "__main__":
    unittest.main()
