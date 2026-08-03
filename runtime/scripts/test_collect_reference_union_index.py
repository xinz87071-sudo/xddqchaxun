#!/usr/bin/env python3

import gzip
import json
import unittest

import collect_reference_union_index as mod


class ReferenceUnionIndexResponseTests(unittest.TestCase):
    def test_decodes_plain_json(self):
        payload = {"regions": [], "hasMore": False}
        body = json.dumps(payload).encode("utf-8")
        self.assertEqual(mod.decode_json_response(body), payload)

    def test_decodes_gzip_by_header_or_magic_bytes(self):
        payload = {"regions": [{"id": 1}], "hasMore": False}
        body = gzip.compress(json.dumps(payload).encode("utf-8"))
        self.assertEqual(mod.decode_json_response(body, "gzip"), payload)
        self.assertEqual(mod.decode_json_response(body), payload)


if __name__ == "__main__":
    unittest.main()
