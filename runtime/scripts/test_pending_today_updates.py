import json
import gzip
import asyncio
import pathlib
import tempfile
import unittest
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import collect_full_member_pool as member_pool
import collect_full_union_pool as union_pool


class PendingTodayUpdateTests(unittest.TestCase):
    def test_refresh_coordinator_enforces_budget_and_terminal_failures(self):
        coordinator = union_pool.RefreshCoordinator(True, 20, max_attempts=1)
        candidate = SimpleNamespace(account_id='cross-test')

        self.assertEqual(coordinator.can_refresh(candidate), (True, ''))
        coordinator.attempts['cross-test'] = 1
        self.assertEqual(
            coordinator.can_refresh(candidate),
            (False, 'refresh attempt budget exhausted'),
        )
        coordinator.terminal['cross-blocked'] = '渠道登录触发防刷封禁'
        blocked = SimpleNamespace(account_id='cross-blocked')
        allowed, reason = coordinator.can_refresh(blocked)
        self.assertFalse(allowed)
        self.assertIn('防刷', reason)

    def test_refresh_coordinator_classifies_terminal_login_errors(self):
        self.assertTrue(union_pool.RefreshCoordinator._is_terminal_error('渠道登录触发防刷封禁'))
        self.assertTrue(union_pool.RefreshCoordinator._is_terminal_error('账号或密码错误'))
        self.assertFalse(union_pool.RefreshCoordinator._is_terminal_error('temporary timeout'))

    def test_history_writer_reuses_connection_and_commits_each_union(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'history.sqlite3'
            writer = member_pool.HistoryWriter(db_path)
            try:
                def member(union_id: str, player_id: str) -> dict:
                    return {
                        'region_id': 1,
                        'union_id': union_id,
                        'player_id': player_id,
                        'server_id': 310001,
                        'player_name': player_id,
                        'union_name': union_id,
                        'fight_power': '100',
                        'realm_id': 1,
                        'position': '0',
                        'attrs_ok': False,
                        'attr_error': 'test',
                    }

                writer.persist([member('100001', '11')], recorded_at='2026-08-30T10:00:00+08:00', update_membership=True)
                first_connection = writer.connection
                writer.persist([member('100002', '12')], recorded_at='2026-08-30T10:01:00+08:00', update_membership=True)
                self.assertIs(writer.connection, first_connection)
            finally:
                writer.close()

            with closing(member_pool.history_db.connect_db(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from member_daily_history').fetchone()[0], 2)

    def test_member_artifact_spool_round_trips_members_without_duplicates(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            root = pathlib.Path(temp_dir)
            spool = member_pool.MemberArtifactSpool(root / 'members.jsonl')
            member = {
                'region_id': 1,
                'union_id': '100001',
                'player_id': '11',
                'server_id': 310001,
                'player_name': '成员',
            }
            spool.extend([member, dict(member)])
            output = root / 'members.json.gz'
            spool.finalize({'status': 'complete', 'memberTotal': len(spool)}, output)

            with gzip.open(output, 'rt', encoding='utf-8') as stream:
                artifact = json.load(stream)
            self.assertEqual(artifact['memberTotal'], 1)
            self.assertEqual(artifact['members'], [member])
            self.assertFalse((root / 'members.jsonl').exists())

    def test_attribute_window_is_clamped_to_protocol_safe_range(self):
        self.assertEqual(member_pool.normalized_attribute_window(-1), 1)
        self.assertEqual(member_pool.normalized_attribute_window(3), 3)
        self.assertEqual(member_pool.normalized_attribute_window(99), 4)
        self.assertEqual(member_pool.normalized_attribute_window('invalid'), 3)

    def test_pending_plan_uses_day_range_and_preserves_same_day_results(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'history.sqlite3'
            with closing(member_pool.history_db.connect_db(db_path)) as conn:
                conn.execute(
                    "insert into member_union_collection_runs(region_id, union_id, recorded_at, member_count) values (1, '100001', '2026-08-30 23:59:59', 1)"
                )
                conn.execute(
                    "insert into member_union_collection_runs(region_id, union_id, recorded_at, member_count) values (1, '100002', '2026-08-31 00:00:00', 1)"
                )
                conn.commit()

            sources = [
                {'region_id': 1, 'union_id': '100001'},
                {'region_id': 1, 'union_id': '100002'},
            ]
            pending_unions, _ = member_pool.load_pending_today_plan(
                sources, db_path, '2026-08-30'
            )

            self.assertEqual([row['union_id'] for row in pending_unions], ['100002'])

    def test_history_schema_has_pending_lookup_indexes(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'history.sqlite3'
            with closing(member_pool.history_db.connect_db(db_path)) as conn:
                names = {
                    row[0]
                    for row in conn.execute(
                        "select name from sqlite_master where type='index'"
                    ).fetchall()
                }
            self.assertIn('idx_member_collection_recorded_at', names)
            self.assertIn('idx_member_latest_updated_at', names)

    def test_explicit_pool_size_overrides_persisted_pool_size(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            config_path = pathlib.Path(temp_dir) / 'full_union_account_pool.json'
            config_path.write_text(json.dumps({
                'poolSize': 12,
                'accounts': [
                    {'account_id': 'cross-a', 'region_id': 1},
                    {'account_id': 'cross-b', 'region_id': 2},
                ],
            }), encoding='utf-8')
            candidates = [
                SimpleNamespace(account_id='cross-a', modified_at=2),
                SimpleNamespace(account_id='cross-b', modified_at=1),
            ]

            _, selected_size = union_pool.apply_pool_order(
                candidates,
                config_path,
                requested_pool_size=6,
            )

            self.assertEqual(selected_size, 6)

    def test_union_rows_fall_back_to_existing_full_union_artifact_when_index_is_empty(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            runtime_root = pathlib.Path(temp_dir) / 'runtime'
            index_path = runtime_root / 'outputs' / 'reference_union_index' / 'reference_union_index_latest.json'
            full_path = runtime_root / 'outputs' / 'full_union_pool' / 'full_union_data_latest.json'
            index_path.parent.mkdir(parents=True)
            full_path.parent.mkdir(parents=True)
            index_path.write_text(json.dumps({'unionCount': 0, 'unions': []}), encoding='utf-8')
            full_path.write_text(json.dumps({
                'results': [
                    {
                        'status': 'success',
                        'union_id': '3100010002',
                        'server_id': 310001,
                        'alliance_name': '已有妖盟',
                        'total_power': 123,
                        'member_count': 65,
                        'source_alliance_id': 22,
                        'source_region_id': 7,
                        'source_region_label': '蓬莱山1',
                    },
                    {
                        'status': 'unavailable',
                        'union_id': '3100010003',
                        'source_alliance_name': '待重试妖盟',
                        'source_total_power': '456',
                        'source_region_id': 8,
                        'source_region_label': '方丈山2',
                    },
                ],
            }), encoding='utf-8')

            rows = union_pool.load_union_rows(index_path, management_db=None)

            self.assertEqual([row['union_id'] for row in rows], ['3100010002', '3100010003'])
            self.assertEqual(rows[0]['alliance_name'], '已有妖盟')
            self.assertEqual(rows[0]['alliance_id'], 22)
            self.assertEqual(rows[0]['region_label'], '蓬莱山1')
            self.assertEqual(rows[1]['alliance_name'], '待重试妖盟')
            self.assertEqual(rows[1]['total_power'], '456')
            self.assertEqual(rows[1]['region_id'], 8)

    def test_non_empty_union_index_remains_the_authoritative_source(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            runtime_root = pathlib.Path(temp_dir) / 'runtime'
            index_path = runtime_root / 'outputs' / 'reference_union_index' / 'reference_union_index_latest.json'
            full_path = runtime_root / 'outputs' / 'full_union_pool' / 'full_union_data_latest.json'
            index_path.parent.mkdir(parents=True)
            full_path.parent.mkdir(parents=True)
            index_path.write_text(json.dumps({
                'unions': [{'union_id': '1', 'alliance_name': '目录妖盟', 'region_id': 1}],
            }), encoding='utf-8')
            full_path.write_text(json.dumps({
                'results': [{'status': 'success', 'union_id': '2', 'alliance_name': '产物妖盟'}],
            }), encoding='utf-8')

            rows = union_pool.load_union_rows(index_path, management_db=None)

            self.assertEqual([row['union_id'] for row in rows], ['1'])

    def test_union_rows_include_successfully_discovered_registration_unions(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            runtime_root = pathlib.Path(temp_dir) / 'runtime'
            index_path = runtime_root / 'outputs' / 'reference_union_index' / 'reference_union_index_latest.json'
            discovered_path = runtime_root / 'outputs' / 'registration_discovery' / 'discovered_unions.json'
            index_path.parent.mkdir(parents=True)
            discovered_path.parent.mkdir(parents=True)
            index_path.write_text(json.dumps({
                'unions': [{'union_id': '3100010001', 'alliance_name': '目录妖盟', 'region_id': 1}],
            }), encoding='utf-8')
            discovered_path.write_text(json.dumps({
                'unions': [{
                    'union_id': '3100010099',
                    'alliance_name': '注册添加妖盟',
                    'region_id': 9,
                    'region_label': '新山头9',
                }],
            }), encoding='utf-8')

            rows = union_pool.load_union_rows(index_path, management_db=None)

            self.assertEqual(
                [row['union_id'] for row in rows],
                ['3100010001', '3100010099'],
            )
            self.assertEqual(rows[1]['alliance_name'], '注册添加妖盟')
            self.assertEqual(rows[1]['region_label'], '新山头9')

    def test_completed_union_is_persisted_before_later_unions_and_missing_levels_stay_pending(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'history.sqlite3'
            completed_member = {
                'region_id': 1,
                'union_id': '100001',
                'player_id': '11',
                'server_id': 310001,
                'player_name': '已完成成员',
                'union_name': '已完成妖盟',
                'fight_power': '100',
                'realm_id': 1,
                'position': '0',
                'attrs_ok': True,
                'damage_buff': '101',
                'damage_reduction': '102',
                'strong_heal': '103',
                'weak_heal': '104',
                'strong_spirit': '105',
                'weak_spirit': '106',
            }

            persist = getattr(member_pool, 'persist_completed_union', None)
            self.assertIsNotNone(persist)
            result = persist(
                [completed_member],
                recorded_at='2026-08-30T10:00:00+08:00',
                db_path=db_path,
            )

            self.assertEqual(result['persistedUnionCount'], 1)
            self.assertEqual(result['persistedMemberCount'], 1)
            pending_unions, pending_members = member_pool.load_pending_today_plan(
                [
                    {'region_id': 1, 'union_id': '100001', 'alliance_name': '已完成妖盟'},
                    {'region_id': 2, 'union_id': '200001', 'alliance_name': '后续妖盟'},
                ],
                db_path,
                '2026-08-30',
            )

            self.assertEqual([row['union_id'] for row in pending_unions], ['200001'])
            self.assertEqual([row['player_id'] for row in pending_members], ['11'])

    def test_collection_progress_exposes_only_safe_participating_account_state(self):
        progress = member_pool.CollectionProgress(
            '', '2026-08-30T10:00:00+08:00', 2, 1, 1,
        )
        sessions = [
            SimpleNamespace(candidate=SimpleNamespace(
                account_id='cross-371', region_id=371,
            ), session_source='existing'),
            SimpleNamespace(candidate=SimpleNamespace(
                account_id='cross-372', region_id=372,
            ), session_source='refreshed'),
        ]
        configure_accounts = getattr(progress, 'configure_accounts', None)
        self.assertIsNotNone(configure_accounts)
        configure_accounts(
            sessions,
            [
                [{'union_id': '100001'}],
                [{'union_id': '200001'}],
            ],
        )

        payload = progress.payload('members', '正在采集')

        self.assertEqual(payload['participatingAccountCount'], 2)
        self.assertEqual(payload['persistedUnionCount'], 0)
        self.assertEqual(payload['persistedMemberCount'], 0)
        # Even fixture sessions keep the existing empty safe diagnostic envelope.
        self.assertEqual(payload['participatingAccounts'], [
            {
                'slot': 1,
                'accountId': 'cross-371',
                'regionId': 371,
                'sessionSource': 'existing',
                'assignedUnionCount': 1,
                'completedUnionCount': 0,
                'successfulUnionCount': 0,
                'failedUnionCount': 0,
                'persistedUnionCount': 0,
                'persistedMemberCount': 0,
                'loginDiagnostics': {'version': 1, 'stages': {}},
            },
            {
                'slot': 2,
                'accountId': 'cross-372',
                'regionId': 372,
                'sessionSource': 'refreshed',
                'assignedUnionCount': 1,
                'completedUnionCount': 0,
                'successfulUnionCount': 0,
                'failedUnionCount': 0,
                'persistedUnionCount': 0,
                'persistedMemberCount': 0,
                'loginDiagnostics': {'version': 1, 'stages': {}},
            },
        ])
        self.assertNotIn('loginMaterialPath', json.dumps(payload, ensure_ascii=False))

    def test_pending_member_total_is_fixed_before_incremental_processing(self):
        groups = [
            [{'player_id': '11'}, {'player_id': '12'}],
            [{'player_id': '21'}],
        ]
        progress = member_pool.CollectionProgress(
            '', '2026-09-19T20:34:33+08:00', 1, 1, 1000,
            mode='only-pending-today',
        )

        initialize = getattr(progress, 'initialize_pending_members', None)
        self.assertTrue(callable(initialize), '补采任务应在开始处理前固定成员总数')
        initialize(groups)

        self.assertEqual(progress.payload('attributes', '准备补采')['memberTotal'], 3)

    def test_pending_groups_are_shared_across_workers_instead_of_static_shards(self):
        collect_queue = getattr(member_pool, 'collect_and_persist_pending_attribute_queue', None)
        self.assertTrue(callable(collect_queue), '补采妖盟需要由空闲账号继续领取')

        sessions = [
            SimpleNamespace(candidate=SimpleNamespace(account_id=f'cross-{slot}', region_id=slot))
            for slot in range(1, 4)
        ]
        groups = [
            [{
                'region_id': 1,
                'union_id': str(index),
                'player_id': str(index),
                'server_id': 310001,
            }]
            for index in range(1, 10)
        ]
        progress = member_pool.CollectionProgress(
            '', '2026-09-19T20:34:33+08:00', 0, 1, 1000,
            mode='only-pending-today',
        )
        progress.initialize_pending_members(groups)
        progress.configure_accounts(sessions, [[], [], []])

        async def collect_attributes(worker_index, *_args, **_kwargs):
            if worker_index == 0:
                await asyncio.sleep(0.05)

        with (
            patch('collect_full_member_pool.collect_attribute_shard', new=collect_attributes),
            patch('collect_full_member_pool.now_iso', return_value='2026-09-19T20:34:33+08:00'),
            patch('collect_full_member_pool.persist_members', new=AsyncMock(return_value={
                'persistedUnionCount': 1,
                'persistedMemberCount': 1,
            })),
        ):
            asyncio.run(collect_queue(
                sessions,
                groups,
                progress,
                attribute_timeout=1,
                batch_size=1,
                batch_sleep=0,
                retry_sleep=0,
                coordinator=SimpleNamespace(),
                db_path=pathlib.Path('unused.sqlite3'),
                db_write_lock=asyncio.Lock(),
                history_writer=SimpleNamespace(),
                members_out=[],
                collection_day='2026-09-19',
            ))

        payload = progress.payload('complete', '完成')
        self.assertEqual(sum(row['assignedUnionCount'] for row in payload['participatingAccounts']), 9)
        self.assertEqual(sum(row['completedUnionCount'] for row in payload['participatingAccounts']), 9)
        self.assertGreater(
            payload['participatingAccounts'][1]['completedUnionCount'],
            payload['participatingAccounts'][0]['completedUnionCount'],
        )

    def test_attribute_only_persistence_counts_the_union_without_replacing_membership(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'history.sqlite3'
            member = {
                'region_id': 1,
                'union_id': '100001',
                'player_id': '11',
                'server_id': 310001,
                'player_name': '补采成员',
                'union_name': '补采妖盟',
                'fight_power': '100',
                'realm_id': 1,
                'position': '0',
                'attrs_ok': True,
                'damage_buff': '101',
                'damage_reduction': '102',
                'strong_heal': '103',
                'weak_heal': '104',
                'strong_spirit': '105',
                'weak_spirit': '106',
            }

            result = member_pool.persist_completed_union(
                [member],
                recorded_at='2026-08-30T10:00:00+08:00',
                db_path=db_path,
                update_membership=False,
            )

            self.assertEqual(result['persistedUnionCount'], 1)
            with closing(member_pool.history_db.connect_db(db_path)) as conn:
                membership_runs = conn.execute(
                    'select count(*) from member_union_collection_runs'
                ).fetchone()[0]
            self.assertEqual(membership_runs, 0)

    def test_member_json_records_the_safe_query_account_identifier(self):
        members = [{
            'region_id': 1,
            'union_id': '100001',
            'player_id': '11',
        }]
        session = SimpleNamespace(candidate=SimpleNamespace(
            account_id='cross-371',
            login_path='must-not-be-copied',
            token='must-not-be-copied',
        ))

        annotate = getattr(member_pool, 'annotate_query_account', None)
        self.assertIsNotNone(annotate)
        annotate(members, session)

        self.assertEqual(members[0]['queryAccountId'], 'cross-371')
        serialized = json.dumps(members, ensure_ascii=False)
        self.assertNotIn('login_path', serialized)
        self.assertNotIn('must-not-be-copied', serialized)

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

    def test_pending_union_plan_reloads_latest_successes_each_round(self):
        """Each pending pass must observe the artifact written by the prior pass."""
        today = '2026-08-01'
        sources = [
            {'union_id': '1'},
            {'union_id': '2'},
            {'union_id': '3'},
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            latest_path = pathlib.Path(temp_dir) / 'full_union_data_latest.json'
            pending_rounds = []
            for results in (
                [
                    {'status': 'success', 'union_id': '1', 'queried_at': f'{today}T08:00:00+08:00'},
                    {'status': 'failed', 'union_id': '2', 'queried_at': f'{today}T08:00:01+08:00'},
                    {'status': 'unavailable', 'union_id': '3', 'queried_at': f'{today}T08:00:02+08:00'},
                ],
                [
                    {'status': 'success', 'union_id': '1', 'queried_at': f'{today}T08:00:00+08:00'},
                    {'status': 'success', 'union_id': '2', 'queried_at': f'{today}T09:00:00+08:00'},
                    {'status': 'failed', 'union_id': '3', 'queried_at': f'{today}T09:00:01+08:00'},
                ],
                [
                    {'status': 'success', 'union_id': '1', 'queried_at': f'{today}T10:00:00+08:00'},
                    {'status': 'success', 'union_id': '2', 'queried_at': f'{today}T10:00:01+08:00'},
                    {'status': 'success', 'union_id': '3', 'queried_at': f'{today}T10:00:02+08:00'},
                ],
            ):
                latest_path.write_text(
                    json.dumps({'results': results}),
                    encoding='utf-8',
                )
                successful = union_pool.load_successful_today(latest_path, today)
                pending_rounds.append([
                    row['union_id']
                    for row in sources
                    if row['union_id'] not in successful
                ])

            self.assertEqual(pending_rounds, [['2', '3'], ['3'], []])

    def test_pending_member_plan_reloads_daily_successes_until_empty(self):
        """New same-day runs, attributes, and levels remove prior pending work."""
        today = '2026-08-01'
        first_recorded_at = f'{today} 10:00:00'
        completed_recorded_at = f'{today} 12:00:00'
        sources = [
            {'region_id': 1, 'union_id': '100001', 'alliance_name': '已成功清单'},
            {'region_id': 2, 'union_id': '200001', 'alliance_name': '待补清单'},
        ]

        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'history.sqlite3'
            with closing(member_pool.history_db.connect_db(db_path)) as conn:
                conn.execute(
                    '''insert into member_union_collection_runs
                       (region_id, union_id, recorded_at, member_count)
                       values (1, '100001', ?, 1)''',
                    (first_recorded_at,),
                )
                conn.execute(
                    '''insert into member_union_status (
                         region_id, union_id, player_id, server_id, player_name,
                         union_name, last_power, realm_id, position, rate,
                         first_seen_at, last_seen_at, departed_at
                       ) values (1, '100001', '11', 310001, '成员11',
                                 '已成功清单', '100', 1, '0', '0', ?, ?, null)''',
                    (first_recorded_at, first_recorded_at),
                )
                conn.execute(
                    '''insert into member_daily_history (
                         player_id, recorded_day, recorded_at, region_id, union_id,
                         server_id, player_name, union_name, fight_power, realm_id,
                         position, rate, universe_level, universe_puzzle_level,
                         divine_spinal_level
                       ) values ('11', ?, ?, 1, '100001', 310001, '成员11',
                                 '已成功清单', '100', 1, '0', '0', null, null, null)''',
                    (today, first_recorded_at),
                )
                conn.commit()

            pending_unions, pending_members = member_pool.load_pending_today_plan(
                sources, db_path, today
            )
            self.assertEqual([row['union_id'] for row in pending_unions], ['200001'])
            self.assertEqual([row['player_id'] for row in pending_members], ['11'])

            with closing(member_pool.history_db.connect_db(db_path)) as conn:
                conn.execute(
                    '''insert into member_union_collection_runs
                       (region_id, union_id, recorded_at, member_count)
                       values (2, '200001', ?, 0)''',
                    (completed_recorded_at,),
                )
                conn.execute(
                    '''insert into member_latest_attributes (
                         player_id, server_id, region_id, union_id, player_name,
                         union_name, damage_buff, damage_reduction, strong_heal,
                         weak_heal, strong_spirit, weak_spirit, universe_level,
                         universe_puzzle_level, divine_spinal_level, updated_at,
                         last_error
                       ) values ('11', 310001, 1, '100001', '成员11',
                                 '已成功清单', '1', '2', '3', '4', '5', '6',
                                 1, 2, 3, ?, '')''',
                    (completed_recorded_at,),
                )
                conn.execute(
                    '''update member_daily_history
                       set recorded_at = ?, universe_level = 1,
                           universe_puzzle_level = 2, divine_spinal_level = 3
                       where player_id = '11' and recorded_day = ?''',
                    (completed_recorded_at, today),
                )
                conn.commit()

            for _ in range(2):
                pending_unions, pending_members = member_pool.load_pending_today_plan(
                    sources, db_path, today
                )
                self.assertEqual(pending_unions, [])
                self.assertEqual(pending_members, [])

    def test_full_member_plan_retries_failed_unions_stale_attributes_and_missing_levels_once(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            db_path = pathlib.Path(temp_dir) / 'history.sqlite3'
            with closing(member_pool.history_db.connect_db(db_path)) as conn:
                conn.execute(
                    '''insert into member_union_collection_runs
                       (region_id, union_id, recorded_at, member_count)
                       values (1, '100001', '2026-08-01 10:00:00', 2)'''
                )
                for player_id in ('11', '12', '13'):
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
                    ('13', '2026-07-31 10:00:00'),
                ):
                    conn.execute(
                        '''insert into member_latest_attributes (
                             player_id, server_id, region_id, union_id, player_name,
                             union_name, updated_at, last_error
                           ) values (?, 310001, 1, '100001', ?, '测试盟', ?, '')''',
                        (player_id, f'成员{player_id}', updated_at),
                    )
                conn.executemany(
                    '''insert into member_daily_history (
                         player_id, recorded_day, recorded_at, region_id, union_id,
                         server_id, player_name, union_name, fight_power, realm_id,
                         position, rate, universe_level, divine_spinal_level
                       ) values (?, '2026-08-01', '2026-08-01 10:00:00', 1,
                                 '100001', 310001, ?, '测试盟', '100', 1,
                                 '0', '0', ?, ?)''',
                    [
                        ('11', '成员11', None, 7),
                        ('12', '成员12', 0, 0),
                        ('13', '成员13', 8, None),
                    ],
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
            self.assertEqual(
                [row['player_id'] for row in pending_members],
                ['11', '12', '13'],
            )
            self.assertEqual(len({row['player_id'] for row in pending_members}), 3)
            self.assertEqual(pending_members[0]['fight_power'], '100')


if __name__ == '__main__':
    unittest.main()
