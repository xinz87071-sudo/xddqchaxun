import json
import pathlib
import tempfile
import unittest
from contextlib import closing

import collect_full_member_pool as member_pool
import collect_full_union_pool as union_pool


class PendingTodayUpdateTests(unittest.TestCase):
    def test_full_union_today_success_requires_fresh_non_stale_result(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            path = pathlib.Path(temp_dir) / 'latest.json'
            path.write_text(json.dumps({
                'results': [
                    {'status': 'success', 'union_id': '1', 'queried_at': '2026-08-01T08:00:00+08:00'},
                    {'status': 'success', 'union_id': '2', 'queried_at': '2026-07-31T23:59:59+08:00'},
                    {'status': 'success', 'union_id': '3', 'queried_at': '2026-08-01T09:00:00+08:00', 'stale': True},
                    {'status': 'failed', 'union_id': '4', 'queried_at': '2026-08-01T09:00:00+08:00'},
                ],
            }), encoding='utf-8')

            rows = union_pool.load_successful_today(path, '2026-08-01')

            self.assertEqual(set(rows), {'1'})

    def test_full_member_plan_retries_failed_unions_and_only_stale_attributes(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'history.sqlite3'
            with closing(member_pool.history_db.connect_db(db_path)) as conn:
                conn.execute(
                    '''insert into member_union_collection_runs
                       (region_id, union_id, recorded_at, member_count)
                       values (1, '100001', '2026-08-01 10:00:00', 2)'''
                )
                for player_id in ('11', '12'):
                    conn.execute(
                        '''insert into member_union_status (
                             region_id, union_id, player_id, server_id, player_name,
                             union_name, last_power, realm_id, position, rate,
                             first_seen_at, last_seen_at, departed_at
                           ) values (1, '100001', ?, 310001, ?, '测试盟', '100', 1,
                                     '0', '0', '2026-08-01 10:00:00',
                                     '2026-08-01 10:00:00', null)''',
                        (player_id, f'成员{player_id}'),
                    )
                for player_id, updated_at in (
                    ('11', '2026-08-01 10:00:00'),
                    ('12', '2026-07-31 10:00:00'),
                ):
                    conn.execute(
                        '''insert into member_latest_attributes (
                             player_id, server_id, region_id, union_id, player_name,
                             union_name, updated_at, last_error
                           ) values (?, 310001, 1, '100001', ?, '测试盟', ?, '')''',
                        (player_id, f'成员{player_id}', updated_at),
                    )
                conn.commit()

            sources = [
                {'region_id': 1, 'union_id': '100001', 'alliance_name': '测试盟'},
                {'region_id': 2, 'union_id': '200001', 'alliance_name': '待补盟'},
            ]
            pending_unions, pending_members = member_pool.load_pending_today_plan(
                sources, db_path, '2026-08-01'
            )

            self.assertEqual([row['union_id'] for row in pending_unions], ['200001'])
            self.assertEqual([row['player_id'] for row in pending_members], ['12'])
            self.assertEqual(pending_members[0]['fight_power'], '100')


if __name__ == '__main__':
    unittest.main()
