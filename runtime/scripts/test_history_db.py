import json
import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import closing

from history_db import (
    import_all_snapshots,
    import_full_union_pool_file,
    import_full_member_rows,
    import_snapshot_file,
    init_db,
    query_member_power_history,
    query_current_union_members,
    query_departed_union_members,
    query_union_member_changes,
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
    def test_full_member_rows_track_departures_only_after_successful_union_refresh(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            union = {'region_id': 371, 'union_id': '3100040043'}

            def member(player_id: str, name: str, power: str) -> dict:
                return {
                    **union,
                    'union_name': '劳资蜀道山',
                    'player_id': player_id,
                    'server_id': 310004,
                    'player_name': name,
                    'fight_power': power,
                    'realm_id': 10,
                    'position': 2,
                    'rate': 3,
                    'attrs_ok': True,
                    'damage_buff': '101',
                    'damage_reduction': '102',
                    'strong_heal': '103',
                    'weak_heal': '104',
                    'strong_spirit': '105',
                    'weak_spirit': '106',
                }

            first = [member('1001', '甲', '100'), member('1002', '乙', '90')]
            import_full_member_rows(
                first,
                recorded_at='2026-08-01 10:00:00',
                successful_unions=[union],
                db_path=db_path,
            )
            self.assertEqual(query_departed_union_members(371, union['union_id'], db_path=db_path), [])

            second = [member('1001', '甲', '110'), member('1003', '丙', '95')]
            import_full_member_rows(
                second,
                recorded_at='2026-08-01 20:00:00',
                successful_unions=[union],
                db_path=db_path,
            )
            self.assertEqual(
                [row['player_id'] for row in query_current_union_members(371, union['union_id'], db_path=db_path)],
                ['1001', '1003'],
            )
            departed = query_departed_union_members(371, union['union_id'], db_path=db_path)
            self.assertEqual([(row['player_id'], row['departed_at']) for row in departed], [
                ('1002', '2026-08-01 20:00:00'),
            ])

            # A failed union refresh must not turn an incomplete list into departures.
            import_full_member_rows(
                [member('1001', '甲', '120')],
                recorded_at='2026-08-01 21:00:00',
                successful_unions=[],
                db_path=db_path,
            )
            self.assertEqual(
                [row['player_id'] for row in query_current_union_members(371, union['union_id'], db_path=db_path)],
                ['1001', '1003'],
            )

            # Rejoining clears the current departed list but keeps the event history.
            third = [member('1001', '甲', '130'), member('1002', '乙', '105'), member('1003', '丙', '100')]
            import_full_member_rows(
                third,
                recorded_at='2026-08-02 10:00:00',
                successful_unions=[union],
                db_path=db_path,
            )
            self.assertEqual(query_departed_union_members(371, union['union_id'], db_path=db_path), [])
            self.assertEqual(
                query_union_member_changes(
                    371,
                    union['union_id'],
                    days=30,
                    as_of='2026-08-02 12:00:00',
                    db_path=db_path,
                ),
                {'days': 30, 'joined': 2, 'left': 1},
            )

    def test_full_member_rows_keep_daily_latest_and_latest_only_attributes(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            base_row = {
                'region_id': 371,
                'union_id': '3100040043',
                'union_name': '劳资蜀道山',
                'player_id': '31000465060',
                'server_id': 310004,
                'player_name': '甲',
                'fight_power': '100',
                'realm_id': 10,
                'position': 1,
                'rate': 4,
                'attrs_ok': True,
                'damage_buff': '101',
                'damage_reduction': '102',
                'strong_heal': '103',
                'weak_heal': '104',
                'strong_spirit': '105',
                'weak_spirit': '106',
            }
            import_full_member_rows([base_row], recorded_at='2026-08-01 10:00:00', db_path=db_path)
            import_full_member_rows([
                {**base_row, 'fight_power': '200', 'realm_id': 11, 'damage_buff': '201'}
            ], recorded_at='2026-08-01 20:00:00', db_path=db_path)
            import_full_member_rows([
                {**base_row, 'fight_power': '50', 'realm_id': 9, 'damage_buff': '50'}
            ], recorded_at='2026-08-01 08:00:00', db_path=db_path)
            import_full_member_rows([
                {**base_row, 'fight_power': '300', 'realm_id': 12, 'attrs_ok': False, 'attr_error': 'ret=30'}
            ], recorded_at='2026-08-02 20:00:00', db_path=db_path)

            history = query_member_power_history(371, '3100040043', '31000465060', db_path=db_path)
            current = query_current_union_members(371, '3100040043', db_path=db_path)

            self.assertEqual([row['power'] for row in history], ['200', '300'])
            self.assertEqual([row['role_level'] for row in history], [11, 12])
            self.assertEqual(current[0]['fight_power'], '300')
            self.assertEqual(current[0]['damage_buff'], '201')
            self.assertEqual(current[0]['attrs_updated_at'], '2026-08-01 20:00:00')
            self.assertEqual(current[0]['attr_error'], 'ret=30')

    def test_full_member_pool_does_not_overwrite_rating_collected_by_local_account(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            union = {'region_id': 408, 'union_id': '4081'}
            rated = {
                **union,
                'union_name': '无极',
                'player_id': '1001',
                'server_id': 311190,
                'player_name': '甲',
                'fight_power': '100',
                'realm_id': 10,
                'position': 1,
                'rate': 4,
                'attrs_ok': False,
            }
            import_full_member_rows(
                [rated],
                recorded_at='2026-08-01 10:00:00',
                successful_unions=[union],
                db_path=db_path,
            )
            import_full_member_rows(
                [{**rated, 'fight_power': '120', 'rate': None}],
                recorded_at='2026-08-01 20:00:00',
                successful_unions=[union],
                db_path=db_path,
            )

            current = query_current_union_members(408, '4081', db_path=db_path)
            self.assertEqual(current[0]['rate'], '4')
            with closing(sqlite3.connect(db_path)) as conn:
                daily_rate = conn.execute(
                    'select rate from member_daily_history where player_id = ? and recorded_day = ?',
                    ('1001', '2026-08-01'),
                ).fetchone()[0]
            self.assertEqual(daily_rate, '4')

    def test_import_full_union_pool_updates_unions_without_deleting_members(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            snapshot = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260801_120000.json'
            write_snapshot(snapshot, created_at='2026-08-01 12:00:00')
            import_snapshot_file(snapshot, region_id=408, db_path=db_path)

            artifact = root / 'full_union_data_latest.json'
            artifact.write_text(json.dumps({
                'status': 'complete',
                'completedAt': '2026-08-01T13:00:00+08:00',
                'results': [
                    {
                        'status': 'success',
                        'source_region_id': 408,
                        'union_id': '4081',
                        'server_id': 311190,
                        'alliance_name': '无极',
                        'total_power_raw': '300000000000000000',
                        'member_count': 65,
                        'leader_name': '盟主甲',
                    },
                    {
                        'status': 'success',
                        'source_region_id': 408,
                        'union_id': '4083',
                        'server_id': 311191,
                        'alliance_name': '新盟',
                        'total_power_raw': '100000000000000000',
                        'member_count': 50,
                    },
                    {
                        'status': 'success',
                        'stale': True,
                        'source_region_id': 408,
                        'union_id': '4084',
                        'total_power_raw': '999999999999999999',
                    },
                ],
            }, ensure_ascii=False), encoding='utf-8')

            summary = import_full_union_pool_file(artifact, db_path=db_path)

            self.assertEqual(summary['importedRegions'], 1)
            self.assertEqual(summary['unionRows'], 2)
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 1)
                self.assertEqual(conn.execute('select count(*) from union_power_history').fetchone()[0], 2)
                self.assertEqual(conn.execute('select count(*) from member_attr_history').fetchone()[0], 2)
            rows = query_union_power_history(408, 4081, db_path=db_path)
            self.assertEqual(rows[-1]['total_power'], '300000000000000000')
            member_rows = query_member_power_history(408, 4081, 1001, db_path=db_path)
            self.assertEqual(len(member_rows), 1)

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
            self.assertEqual(imported['membershipRows'], 1)
            self.assertEqual(imported_again['unionRows'], 2)
            current = query_current_union_members(408, '4081', db_path=db_path)
            self.assertEqual([row['rate'] for row in current], ['4', '3'])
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

    def test_query_member_power_history_uses_backfill_day_for_chart_date(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_daily_history (
                       player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                       player_name, union_name, fight_power, realm_id, position, rate
                     ) values ('1001', '2026-08-08', '2026-08-07 15:48:08', 408, '4081',
                               311190, '甲', '测试盟', '100', 10, '1', null)'''
                )
                conn.execute(
                    '''create table member_daily_backfill_provenance (
                       player_id text not null, recorded_day text not null,
                       source_kind text not null, source_day text not null,
                       source_recorded_at text not null, imported_at text not null,
                       primary key (player_id, recorded_day)
                     )'''
                )
                conn.execute(
                    "insert into member_daily_backfill_provenance values ('1001', '2026-08-08', 'prior-day', '2026-08-07', '2026-08-07 15:48:08', '2026-08-09 01:00:00')"
                )
                conn.commit()

            rows = query_member_power_history(408, 4081, 1001, db_path=db_path)

            self.assertEqual(rows, [{
                'recorded_at': '2026-08-08T00:00:00+08:00',
                'power': '100',
                'role_level': 10,
                'source_kind': 'prior-day',
                'source_recorded_at': '2026-08-07 15:48:08',
            }])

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
            self.assertIn('member_union_status', tables)
            self.assertIn('member_union_events', tables)
            self.assertIn('member_union_collection_runs', tables)


if __name__ == '__main__':
    unittest.main()
