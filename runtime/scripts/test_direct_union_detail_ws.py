import unittest

from direct_union_detail_ws import decode_rsp_union_detail, union_name_from_members


def encode_varint(value: int) -> bytes:
    output = bytearray()
    while value >= 0x80:
        output.append((value & 0x7F) | 0x80)
        value >>= 7
    output.append(value)
    return bytes(output)


def varint_field(number: int, value: int) -> bytes:
    return encode_varint(number << 3) + encode_varint(value)


def bytes_field(number: int, value: bytes) -> bytes:
    return encode_varint((number << 3) | 2) + encode_varint(len(value)) + value


class DirectUnionDetailTests(unittest.TestCase):
    def test_decodes_alliance_name_from_other_union_base_data(self):
        base_data = b''.join([
            varint_field(1, 31201379940),
            bytes_field(4, '真实妖盟'.encode('utf-8')),
            varint_field(7, 312013),
        ])
        other_union_data = bytes_field(1, base_data)
        payload = b''.join([
            varint_field(1, 0),
            bytes_field(2, other_union_data),
        ])

        decoded = decode_rsp_union_detail(payload)

        self.assertEqual(decoded.get('allianceName'), '真实妖盟')
        self.assertEqual(
            decoded.get('otherUnionData'),
            {
                'baseData': {
                    'unionId': 31201379940,
                    'name': '真实妖盟',
                    'serverId': 312013,
                },
                'gradeList': [],
            },
        )

    def test_does_not_treat_player_belong_as_alliance_name(self):
        self.assertEqual(union_name_from_members([
            {'playerData': {'playerBelong': '四川'}},
        ]), '')


if __name__ == '__main__':
    unittest.main()
