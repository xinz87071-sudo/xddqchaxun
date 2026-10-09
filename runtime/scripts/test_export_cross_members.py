from __future__ import annotations

import io
import json
import subprocess
import sys
import unittest
from pathlib import Path

from openpyxl import load_workbook
from export_cross_members import build_workbook, rate_label

SCRIPT = Path(__file__).with_name('export_cross_members.py')


class ExportCrossMembersTest(unittest.TestCase):
    def test_missing_post_merge_ratings_are_blank_but_explicit_zero_is_preserved(self) -> None:
        for value in (None, '', False, True, 'invalid', 2.5, -1, 5):
            self.assertEqual(rate_label(value), '', repr(value))
        self.assertEqual(rate_label(0), '云游')
        self.assertEqual(rate_label('0'), '云游')
        workbook = build_workbook({'regions': [{
            'regionName': '合区后', 'guilds': [{'name': '待补采', 'members': [
                {'name': '缺失', 'rate': None, 'power': '20'},
                {'name': '新零值', 'rate': 0, 'power': '10'},
            ]}],
        }]})
        output = io.BytesIO()
        workbook.save(output)
        exported = load_workbook(io.BytesIO(output.getvalue()))
        self.assertIsNone(exported['待补采']['C2'].value)
        self.assertEqual(exported['待补采']['C3'].value, '云游')
        self.assertIsNone(exported['成员汇总']['E2'].value)
        self.assertEqual(exported['成员汇总']['E3'].value, '云游')

    def test_generates_summary_and_guild_sheet_with_member_format(self) -> None:
        manifest = {
            'scope': 'region32',
            'generatedAt': '2026-07-31T16:00:00+08:00',
            'regions': [
                {
                    'regionId': 371,
                    'regionName': '蓬莱1-方丈12',
                    'guilds': [
                        {
                            'unionId': '3100040043',
                            'name': '测试盟',
                            'members': [
                                {
                                    'rank': 1,
                                    'name': '甲',
                                    'rate': 4,
                                    'power': '10140000000000',
                                    'level': 100,
                                    'damageBuff': 10531,
                                    'damageReduction': 3278,
                                    'strongHeal': 4336,
                                    'weakHeal': 3953,
                                    'strongSpirit': 3724,
                                    'weakSpirit': 2248,
                                    'parry': '0',
                                    'reduceParry': '0.125',
                                    'breakingArmor': '900719925474099312345678901234567890',
                                    'reduceBreakingArmor': '12345678901234567890.000005',
                                },
                                {
                                    'rank': 2,
                                    'name': '乙',
                                    'rate': 0,
                                    'power': '98765432',
                                    'level': 99,
                                    'damageBuff': 0,
                                    'damageReduction': 0,
                                    'strongHeal': 0,
                                    'weakHeal': 0,
                                    'strongSpirit': 0,
                                    'weakSpirit': 0,
                                },
                            ],
                        },
                    ],
                },
            ],
        }
        result = subprocess.run(
            [sys.executable, str(SCRIPT)],
            input=json.dumps(manifest, ensure_ascii=False).encode('utf-8'),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        )
        workbook = load_workbook(io.BytesIO(result.stdout), data_only=False)

        self.assertEqual(workbook.sheetnames, ['成员汇总', '测试盟'])
        summary = workbook['成员汇总']
        guild = workbook['测试盟']
        self.assertEqual([cell.value for cell in summary[1]], [
            '跨区', '妖盟', '排名', '角色名', '评级', '战力', '等级', '增伤', '减伤', '强疗', '弱疗', '强灵', '弱灵',
            '格挡', '抗格挡', '破甲', '抗破甲',
        ])
        self.assertEqual([cell.value for cell in guild[1]], [
            '排名', '角色名', '评级', '战力', '等级', '增伤', '减伤', '强疗', '弱疗', '强灵', '弱灵',
            '格挡', '抗格挡', '破甲', '抗破甲',
        ])
        self.assertEqual(guild['C2'].value, '至尊')
        self.assertEqual(guild['D2'].value, '10.14万亿')
        self.assertEqual(guild['F2'].value, '1053.1%')
        self.assertEqual(guild['F2'].number_format, 'General')
        self.assertEqual([guild.cell(2, column).value for column in range(12, 16)], [
            '0', '0.125', '900719925474099312345678901234567890', '12345678901234567890.000005',
        ])
        self.assertTrue(all(guild.cell(3, column).value in (None, '') for column in range(12, 16)))
        self.assertEqual([summary.cell(2, column).value for column in range(14, 18)], [
            '0', '0.125', '900719925474099312345678901234567890', '12345678901234567890.000005',
        ])
        self.assertEqual(summary['A2'].value, '蓬莱1-方丈12')

    def test_sorts_mixed_unit_power_values_descending_in_summary_and_guild_sheet(self) -> None:
        manifest = {
            'regions': [{
                'regionId': 371,
                'regionName': '蓬莱1-方丈12',
                'guilds': [{
                    'unionId': '3100040043',
                    'name': '测试盟',
                    'members': [
                        {'name': '几千亿', 'power': '7992.93亿'},
                        {'name': '万亿', 'power': '1.02万亿'},
                    ],
                }],
            }],
        }
        result = subprocess.run(
            [sys.executable, str(SCRIPT)],
            input=json.dumps(manifest, ensure_ascii=False).encode('utf-8'),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        )
        workbook = load_workbook(io.BytesIO(result.stdout), data_only=False)

        self.assertEqual(workbook['测试盟']['B2'].value, '万亿')
        self.assertEqual(workbook['测试盟']['D2'].value, '1.02万亿')
        self.assertEqual(workbook['测试盟']['B3'].value, '几千亿')
        self.assertEqual(workbook['测试盟']['D3'].value, '7992.93亿')
        self.assertEqual(workbook['成员汇总']['D2'].value, '万亿')
        self.assertEqual(workbook['成员汇总']['F2'].value, '1.02万亿')

    def test_sorts_summary_rows_across_guilds_by_real_power(self) -> None:
        manifest = {
            'regions': [{
                'regionId': 371,
                'regionName': '蓬莱1-方丈12',
                'guilds': [
                    {
                        'unionId': '1',
                        'name': '低战力盟',
                        'members': [{'name': '几千亿', 'power': '7992.93亿'}],
                    },
                    {
                        'unionId': '2',
                        'name': '高战力盟',
                        'members': [{'name': '万亿', 'power': '1.02万亿'}],
                    },
                ],
            }],
        }
        result = subprocess.run(
            [sys.executable, str(SCRIPT)],
            input=json.dumps(manifest, ensure_ascii=False).encode('utf-8'),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=True,
        )
        summary = load_workbook(io.BytesIO(result.stdout), data_only=False)['成员汇总']

        self.assertEqual(summary['B2'].value, '高战力盟')
        self.assertEqual(summary['C2'].value, 1)
        self.assertEqual(summary['F2'].value, '1.02万亿')
        self.assertEqual(summary['B3'].value, '低战力盟')
        self.assertEqual(summary['C3'].value, 2)
        self.assertEqual(summary['F3'].value, '7992.93亿')


if __name__ == '__main__':
    unittest.main()

