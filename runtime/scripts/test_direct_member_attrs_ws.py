import json
import pathlib
import unittest

import direct_member_attrs_ws as attrs


MAPPING_PATH = pathlib.Path(__file__).resolve().parent / 'data' / 'divine_insight_build_types.v3.9.00.json'


def divine_build(build_id: int, build_level: int) -> bytes:
    return attrs.base.enc_int(1, build_id) + attrs.base.enc_int(2, build_level)


def encoded_attribute(attr_type: int, value: str | None) -> bytes:
    payload = attrs.base.enc_int(1, attr_type)
    if value is not None:
        payload += attrs.base.enc_str(2, value)
    return attrs.base.enc_msg(2, payload)


class DirectMemberAttrsWorldSpineTests(unittest.TestCase):
    def test_player_base_union_bytes_are_json_safe_in_member_detail_artifacts(self):
        player_base = b''.join([
            attrs.base.enc_int(1, 12345),
            attrs.base.enc_str(3, '测试玩家'),
            attrs.base.enc_msg(6, b'\x08\x01\x12\x02ok'),
        ])
        detail_payload = attrs.base.enc_msg(1, player_base)
        response = attrs.decode_get_player_detail_resp(
            attrs.base.enc_int(1, 0) + attrs.base.enc_msg(2, detail_payload),
        )
        detail_base = response['playerDetailDataMsg']['playerBaseDataMsg']

        serialized = json.dumps({'base': detail_base}, ensure_ascii=False)

        self.assertEqual(detail_base.get('unionData_raw_len'), 6)
        self.assertNotIn('unionData_raw', detail_base)
        self.assertEqual(json.loads(serialized)['base']['playerId'], 12345)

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


class DirectMemberAttrsRawValueTests(unittest.TestCase):
    def test_synthetic_109_keeps_new_attributes_raw_and_distinguishes_missing_from_zero(self):
        detail_payload = b''.join([
            encoded_attribute(21, '123'),
            encoded_attribute(35, '0'),
            encoded_attribute(36, None),
            encoded_attribute(37, '0.375'),
            encoded_attribute(38, '987654321098765432109876543210'),
        ])
        response_payload = (
            attrs.base.enc_int(1, 0)
            + attrs.base.enc_msg(2, detail_payload)
        )

        response = attrs.decode_get_player_detail_resp(response_payload)
        attribute_list = response['playerDetailDataMsg']['playerAttributeDataList']
        selected, selected_raw = attrs.select_attribute_values(
            attribute_list,
            attrs.DEFAULT_SELECTED_TYPES,
        )

        self.assertEqual(response['ret'], 0)
        self.assertEqual(selected['增伤'], '12.3%')
        self.assertEqual(selected['格挡'], '0')
        self.assertIsNone(selected['抗格挡'])
        self.assertEqual(selected['破甲'], '0.375')
        self.assertEqual(selected['抗破甲'], '987654321098765432109876543210')
        self.assertEqual(selected_raw['格挡'], '0')
        self.assertIsNone(selected_raw['抗格挡'])
        self.assertEqual(selected_raw['破甲'], '0.375')
        self.assertEqual(selected_raw['抗破甲'], '987654321098765432109876543210')
        self.assertEqual(
            attrs.DEFAULT_SELECTED_TYPES,
            {
                '增伤': 21, '减伤': 22, '强疗': 25, '弱疗': 26, '强灵': 27, '弱灵': 28,
                '格挡': 35, '抗格挡': 36, '破甲': 37, '抗破甲': 38,
                '强化暴伤': 23, '弱化暴伤': 24,
                '攻击': 1, '生命': 2, '防御': 3, '敏捷': 4,
                '击晕': 5, '暴击': 6, '连击': 7, '反击': 8, '闪避': 9, '吸血': 10,
                '抗击晕': 11, '抗连击': 12, '抗暴击': 13, '抗闪避': 14, '抗反击': 15, '抗吸血': 16,
                '无视战斗属性': 32, '无视战斗抗性': 33,
                '强化道法伤害': 31, '弱化道法伤害': 34, '道法连击': 41, '抗道法连击': 42,
                '护盾': 39, '弱化护盾': 40,
                '灵兽压制': 43, '抗灵兽压制': 44, '灵兽鼓舞': 45, '抗灵兽鼓舞': 46,
                '强化玄诀': 48, '弱化玄诀': 49, '强化法相': 52, '弱化法相': 53,
                '强化本命物': 58, '弱化本命物': 59, '无双击破': 54, '无双守护': 55,
                '神躯威压': 56, '神躯抗性': 57, '至宝威压': 60, '至宝抗性': 61,
                '本源威压': 62, '本源抗性': 63, '丹道威压': 64, '丹道抗性': 65,
                '灵压': 50, '道力抗性': 51,
            },
        )
        self.assertEqual(len(set(attrs.DEFAULT_SELECTED_TYPES.values())), 58)
        serialized = json.loads(json.dumps({'selected': selected}, ensure_ascii=False))
        self.assertIsNone(serialized['selected']['抗格挡'])


class DirectMemberAttrsExtendedFormattingTests(unittest.TestCase):
    def test_extended_attributes_split_percent_integer_and_bigint(self):
        attribute_list = [
            {'type': 1, 'value': '58416263291927'},
            {'type': 4, 'value': '231783226'},
            {'type': 9, 'value': '19050'},
            {'type': 13, 'value': '23161'},
            {'type': 31, 'value': '495'},
            {'type': 39, 'value': '23'},
            {'type': 43, 'value': '4843'},
            {'type': 52, 'value': '655'},
            {'type': 54, 'value': '0'},
            {'type': 64, 'value': '4788'},
            {'type': 50, 'value': '19000'},
        ]
        selected, selected_raw = attrs.select_attribute_values(attribute_list, attrs.DEFAULT_SELECTED_TYPES)
        self.assertEqual(selected['攻击'], '58416263291927')
        self.assertEqual(selected['敏捷'], '231783226')
        self.assertEqual(selected['闪避'], '1905.0%')
        self.assertEqual(selected['抗暴击'], '2316.1%')
        self.assertEqual(selected['强化道法伤害'], '49.5%')
        self.assertEqual(selected['护盾'], '2.3%')
        self.assertEqual(selected['灵兽压制'], '4843')
        self.assertEqual(selected['强化法相'], '65.5%')
        self.assertEqual(selected['无双击破'], '0.0%')
        self.assertEqual(selected['丹道威压'], '4788')
        self.assertEqual(selected['灵压'], '19000')
        self.assertEqual(selected_raw['攻击'], '58416263291927')
        self.assertEqual(selected['暴击'], '')
        self.assertEqual(selected_raw['暴击'], '')


if __name__ == '__main__':
    unittest.main()
