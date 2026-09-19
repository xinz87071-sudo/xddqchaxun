import json
import pathlib
import unittest

import direct_member_attrs_ws as attrs


MAPPING_PATH = pathlib.Path(__file__).resolve().parent / 'data' / 'divine_insight_build_types.v3.9.00.json'


def divine_build(build_id: int, build_level: int) -> bytes:
    return attrs.base.enc_int(1, build_id) + attrs.base.enc_int(2, build_level)


class DirectMemberAttrsWorldSpineTests(unittest.TestCase):
    def test_versioned_divine_insight_mapping_is_complete_and_traceable(self):
        self.assertTrue(MAPPING_PATH.exists())
        payload = json.loads(MAPPING_PATH.read_text(encoding='utf-8'))

        self.assertEqual(payload['clientMainVersion'], '3.9.00')
        self.assertEqual(
            payload['sourceSha256'],
            'b480a127b9bbb53149b71b9ec910c3f08c7205bec045323e1b36c9b9aae1d066',
        )
        self.assertEqual(len(payload['buildTypes']), 32)
        self.assertEqual(
            [build_id for build_id, build_type in payload['buildTypes'].items() if build_type == 2],
            ['710001'],
        )

    def test_decodes_world_levels_and_spinal_build_by_mapped_type(self):
        payload = b''.join([
            attrs.base.enc_int(20, 18),
            attrs.base.enc_msg(24, divine_build(100001, 99)),
            attrs.base.enc_msg(24, divine_build(710001, 7)),
            attrs.base.enc_int(29, 4),
        ])

        detail = attrs.decode_player_detail_data(payload)

        self.assertEqual(detail.get('universe_level'), 18)
        self.assertEqual(detail.get('universe_puzzle_level'), 4)
        self.assertEqual(detail.get('divine_spinal_level'), 7)
        self.assertNotIn('20', detail['rawFieldLens'])
        self.assertNotIn('24', detail['rawFieldLens'])
        self.assertNotIn('29', detail['rawFieldLens'])

    def test_preserves_explicit_zero_levels(self):
        payload = b''.join([
            attrs.base.enc_int(20, 0),
            attrs.base.enc_msg(24, divine_build(710001, 0)),
            attrs.base.enc_int(29, 0),
        ])

        detail = attrs.decode_player_detail_data(payload)

        self.assertEqual(detail.get('universe_level'), 0)
        self.assertEqual(detail.get('universe_puzzle_level'), 0)
        self.assertEqual(detail.get('divine_spinal_level'), 0)

    def test_missing_or_unknown_builds_stay_null(self):
        detail = attrs.decode_player_detail_data(
            attrs.base.enc_msg(24, divine_build(999999, 55)),
        )

        self.assertIsNone(detail.get('universe_level'))
        self.assertIsNone(detail.get('universe_puzzle_level'))
        self.assertIsNone(detail.get('divine_spinal_level'))
        self.assertEqual(detail.get('levelDiagnostics'), {
            'field20Present': False,
            'field24ListPresent': True,
            'spinalMappingHit': False,
        })

    def test_level_diagnostics_contains_only_safe_parser_presence_flags(self):
        detail = attrs.decode_player_detail_data(b''.join([
            attrs.base.enc_int(20, 0),
            attrs.base.enc_msg(24, divine_build(710001, 0)),
        ]))

        self.assertEqual(detail.get('levelDiagnostics'), {
            'field20Present': True,
            'field24ListPresent': True,
            'spinalMappingHit': True,
        })
        serialized = json.dumps(detail['levelDiagnostics']).lower()
        self.assertNotIn('player', serialized)
        self.assertNotIn('token', serialized)
        self.assertNotIn('cookie', serialized)


if __name__ == '__main__':
    unittest.main()
