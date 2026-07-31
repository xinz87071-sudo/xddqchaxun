import json
import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import closing

from history_db import (
    import_all_snapshots,
    import_snapshot_file,
    init_db,
    query_member_power_history,
    query_union_power_history,
)


def write_snapshot(path: pathlib.Path, *, created_at: str = '2026-07-26 12:00:00') -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    artifact = {
        'createdAt': created_at,
        'crossServers': [311185, 311186],
        'topN': 2,
        'unionCount': 2,
        'memberCount': 2,
        'okCount': 2,
        'topUnions': [
            {
                'union_rank': 1,
                'union_name': '无极',
                'unionId': 4081,
                'serverId': 311190,
                'union_fight_raw': '245730000000000000',
                'amount': 65,
                'leaderName': '盟主甲',
            },
            {
                'union_rank': 2,
                'union_name': '不周',
                'unionId': 4082,
                'serverId': 311186,
                'union_fight_raw': '219100000000000000',
                'amount': 64,
                'leaderName': '盟主乙',
            },
        ],
        'unions': [
            {
                'union': {
                    'union_rank': 1,
                    'union_name': '无极',
                    'unionId': 4081,
                    'serverId': 311190,
                    'union_fight_raw': '245730000000000000',
                    'amount': 65,
                },
                'memberCount': 2,
                'okCount': 2,
                'memberResults': [
                    {
                        'ok': True,
                        'member': {
                            'playerId': 1001,
                            'name': '酒剑仙',
                            'serverId': 311190,
                            'fight_raw': '25000000000000000',
                            'realmsId': 123,
                            'position': 1,
                            'rate': 4,
                        },
                        'selectedRaw': {
                            '增伤': '19679',
                            '减伤': '19926',
                            '强疗': '15512',
                            '弱疗': '10548',
                            '强灵': '18001',
                            '弱灵': '17002',
                        },
                    },
                    {
                        'ok': True,
                        'member': {
                            'playerId': 1002,
                            'name': '云游',
                            'serverId': 311191,
                            'fight_raw': '15000000000000000',
                            'realmsId': 99,
                            'position': 2,
                            'rate': 3,
                        },
                        'selectedRaw': {'增伤': '10000', '减伤': '9000'},
                    },
                ],
            },
        ],
    }
    path.write_text(json.dumps(artifact, ensure_ascii=False), encoding='utf-8')


def write_partial_snapshot(path: pathlib.Path) -> None:
    write_snapshot(path)
    data = json.loads(path.read_text(encoding='utf-8'))
    data['memberCount'] = 2
    data['okCount'] = 1
    data['unions'][0]['okCount'] = 1
    data['unions'][0]['memberResults'][1]['ok'] = False
    data['unions'][0]['memberResults'][1]['error'] = 'ConnectionClosedError'
    path.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')


class HistoryDbTests(unittest.TestCase):
    def test_import_snapshot_persists_union_and_member_history_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'data' / 'xddq_history.sqlite3'
            snapshot_path = root / 'outputs' / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260726_120000.json'
            write_snapshot(snapshot_path)

            imported = import_snapshot_file(snapshot_path, region_id=408, db_path=db_path)
            imported_again = import_snapshot_file(snapshot_path, region_id=408, db_path=db_path)

            self.assertEqual(imported['unionRows'], 2)
            self.assertEqual(imported['memberRows'], 2)
            self.assertEqual(imported_again['unionRows'], 2)
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 1)
                self.assertEqual(conn.execute('select count(*) from union_power_history').fetchone()[0], 2)
                self.assertEqual(conn.execute('select count(*) from member_attr_history').fetchone()[0], 2)

    def test_query_union_power_history_returns_sorted_power_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'xddq_history.sqlite3'
            first = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260725_120000.json'
            second = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260726_120000.json'
            write_snapshot(second, created_at='2026-07-26 12:00:00')
            write_snapshot(first, created_at='2026-07-25 12:00:00')
            import_snapshot_file(second, region_id=408, db_path=db_path)
            import_snapshot_file(first, region_id=408, db_path=db_path)

            rows = query_union_power_history(408, 4081, db_path=db_path)

            self.assertEqual([row['recorded_at'] for row in rows], [
                '2026-07-25 12:00:00',
                '2026-07-26 12:00:00',
            ])
            self.assertEqual(rows[0]['total_power'], '245730000000000000')
            self.assertEqual(rows[0]['member_count'], 65)

    def test_query_member_power_history_returns_sorted_member_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'xddq_history.sqlite3'
            first = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260725_120000.json'
            second = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260726_120000.json'
            write_snapshot(first, created_at='2026-07-25 12:00:00')
            write_snapshot(second, created_at='2026-07-26 12:00:00')
            first_data = json.loads(first.read_text(encoding='utf-8'))
            first_data['unions'][0]['memberResults'][0]['member']['fight_raw'] = '24000000000000000'
            first.write_text(json.dumps(first_data, ensure_ascii=False), encoding='utf-8')
            import_snapshot_file(second, region_id=408, db_path=db_path)
            import_snapshot_file(first, region_id=408, db_path=db_path)

            rows = query_member_power_history(408, 4081, 1001, db_path=db_path)

            self.assertEqual(rows, [
                {
                    'recorded_at': '2026-07-25 12:00:00',
                    'power': '24000000000000000',
                    'role_level': 123,
                },
                {
                    'recorded_at': '2026-07-26 12:00:00',
                    'power': '25000000000000000',
                    'role_level': 123,
                },
            ])

    def test_import_all_snapshots_skips_latest_alias(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            region_dir = root / 'outputs' / 'cross_regions' / '408'
            write_snapshot(region_dir / 'cross_top3_union_member_attrs_20260726_120000.json')
            write_snapshot(region_dir / 'cross_top3_union_member_attrs_latest.json')

            summary = import_all_snapshots(root / 'outputs' / 'cross_regions', db_path=db_path)

            self.assertEqual(summary['importedFiles'], 1)
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 1)

    def test_import_all_snapshots_skips_partial_member_attrs_without_failing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            region_dir = root / 'outputs' / 'cross_regions' / '407'
            write_partial_snapshot(region_dir / 'cross_top3_union_member_attrs_20260726_120000.json')

            summary = import_all_snapshots(root / 'outputs' / 'cross_regions', db_path=db_path)

            self.assertTrue(summary['ok'])
            self.assertEqual(summary['importedFiles'], 0)
            self.assertEqual(summary['skippedPartial'], 1)
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 0)

    def test_init_db_creates_expected_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'

            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                tables = {
                    row[0]
                    for row in conn.execute(
                        "select name from sqlite_master where type='table'"
                    ).fetchall()
                }

            self.assertIn('collection_runs', tables)
            self.assertIn('union_power_history', tables)
            self.assertIn('member_attr_history', tables)


if __name__ == '__main__':
    unittest.main()
