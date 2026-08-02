from __future__ import annotations

import io
import json
import subprocess
import sys
import unittest
from pathlib import Path

from openpyxl import load_workbook

SCRIPT = Path(__file__).with_name('export_cross_members.py')


class ExportCrossMembersTest(unittest.TestCase):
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
        ])
        self.assertEqual([cell.value for cell in guild[1]], [
            '排名', '角色名', '评级', '战力', '等级', '增伤', '减伤', '强疗', '弱疗', '强灵', '弱灵',
        ])
        self.assertEqual(guild['C2'].value, '至尊')
        self.assertEqual(guild['D2'].value, '10.14万亿')
        self.assertEqual(guild['F2'].value, '1053.1%')
        self.assertEqual(guild['F2'].number_format, 'General')
        self.assertEqual(summary['A2'].value, '蓬莱1-方丈12')


if __name__ == '__main__':
    unittest.main()

