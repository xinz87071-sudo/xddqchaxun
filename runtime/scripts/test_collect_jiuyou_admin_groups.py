import asyncio
import copy
import datetime as dt
import json
import os
import pathlib
import sqlite3
import tempfile
import unittest
from types import SimpleNamespace
from unittest import mock

import collect_jiuyou_admin_groups as collector


class RuntimeOutputPathTests(unittest.TestCase):
    def test_collector_output_paths_follow_runtime_environment(self):
        runtime_root, outputs_root = collector.resolve_output_roots(
            pathlib.Path('D:/project/runtime'),
            'D:/persistent/runtime',
            'D:/persistent/outputs',
        )
        self.assertEqual(runtime_root, pathlib.Path('D:/persistent/runtime'))
        self.assertEqual(outputs_root, pathlib.Path('D:/persistent/outputs'))
        self.assertEqual(collector.JOBS_DIR, collector.OUTPUTS_ROOT / 'jiuyou_jobs')
        self.assertEqual(collector.CAPTURES_FILE, collector.OUTPUTS_ROOT / 'jiuyou_admin' / 'captures.json')


class CollectJiuyouAdminGroupsTests(unittest.TestCase):
    def test_final_settlement_remains_ready_after_fourth_sunday_until_month_end(self):
        before_cutoff = {'eventMonth': '2026-10', 'createdAt': '2026-10-25T12:59:00Z'}
        at_cutoff = {'eventMonth': '2026-10', 'createdAt': '2026-10-25T13:00:00Z'}
        after_cutoff = {'eventMonth': '2026-10', 'createdAt': '2026-10-26T01:00:00Z'}
        month_end = {'eventMonth': '2026-10', 'createdAt': '2026-10-31T15:59:00Z'}
        next_month = {'eventMonth': '2026-10', 'createdAt': '2026-10-31T16:00:00Z'}

        self.assertFalse(collector.final_settlement_ready(before_cutoff))
        self.assertTrue(collector.final_settlement_ready(at_cutoff))
        self.assertTrue(collector.final_settlement_ready(after_cutoff))
        self.assertTrue(collector.final_settlement_ready(month_end))
        self.assertFalse(collector.final_settlement_ready(next_month))
        self.assertEqual(
            collector.capture_schedule_week({
                'eventMonth': month_end['eventMonth'],
                'weekIndex': 4,
                'createdAt': month_end['createdAt'],
            }),
            4,
        )

    def test_event_schedule_never_creates_a_fifth_week(self):
        fifth_saturday = dt.datetime(2026, 10, 31, 21, 0, tzinfo=collector.CHINA_TZ)

        self.assertEqual(collector.event_schedule(fifth_saturday), ('2026-10', 4))
        self.assertEqual(collector.completed_week_index(fifth_saturday), 4)

    def test_login_source_requires_exactly_one_account_or_login_json(self):
        with self.assertRaisesRegex(SystemExit, '2'):
            collector.parse_cli_args(['--job-id', 'job-only'])

        login_args = collector.parse_cli_args([
            '--login-json', 'secrets/login_materials/current.secrets.json',
            '--job-id', 'mumu-job',
        ])
        self.assertEqual(login_args.login_json, 'secrets/login_materials/current.secrets.json')
        self.assertEqual(login_args.account_id, '')

        with self.assertRaises(SystemExit):
            collector.parse_cli_args([
                '--account-id', 'account-a',
                '--login-json', 'secrets/login_materials/current.secrets.json',
                '--job-id', 'ambiguous-job',
            ])

    def test_mumu_job_summary_never_contains_login_material_path(self):
        payload = collector.sanitize_job_payload({
            'id': 'mumu-job',
            'type': 'jiuyou-mumu-export',
            'status': 'success',
            'message': '本机 MuMu 采集完成',
            'loginMaterialPath': 'D:/private/secrets/login_materials/current.secrets.json',
            'progress': 100,
        })
        serialized = json.dumps(payload, ensure_ascii=False)
        self.assertNotIn('loginMaterialPath', serialized)
        self.assertNotIn('secrets/login_materials', serialized)
        self.assertEqual(payload['status'], 'success')

    @staticmethod
    def _group(*, scores=None, game_type=2, group_id=100001, tier='divine', union_start=3100010001, label=None):
        values = list(scores if scores is not None else [0] * 12)
        alliances = []
        for index in range(12):
            union_id = str(union_start + index)
            row = {
                'seedRank': index + 1,
                'unionId': union_id,
                'name': f'测试盟{index + 1}',
                'leaderName': f'盟主{index + 1}',
                'power': str(1000 + index),
                'score': values[index],
                # Score-delta fixtures must not accidentally exercise the
                # separate direct-rank settlement path.  Tests that cover
                # authoritative ranks set this field explicitly.
                'overallRank': None,
            }
            alliances.append(row)
        return {
            'gameType': game_type,
            'groupId': group_id,
            'groupLabel': label or ('神威A' if tier == 'divine' else '精锐A'),
            'tier': tier,
            'alliances': alliances,
        }

    @classmethod
    def _capture(
        cls,
        *,
        week,
        result_week,
        scores=None,
        tier='divine',
        status='pending_review',
        groups=None,
    ):
        capture_day = 1 + 7 * (week - 1)
        return {
            'id': f'capture-{week}-{result_week}-{tier}',
            'eventMonth': '2026-08',
            'weekIndex': week,
            'resultWeekIndex': result_week,
            'createdAt': f'2026-08-{capture_day:02d}T12:00:00Z',
            'reviewedAt': '2026-08-01T12:00:00Z' if status == 'confirmed' else None,
            'publishedAt': '2026-08-01T12:30:00Z' if status == 'confirmed' else None,
            'status': status,
            'zone': 1,
            'half': 'upper',
            'detectedZone': 1,
            'detectedHalf': 'upper',
            'primaryGameType': 2,
            'primaryGroupId': 100001,
            'hasSettledScores': result_week > 0,
            'groups': groups if groups is not None else [cls._group(scores=scores, tier=tier)],
        }

    @staticmethod
    def _live_group_response(row_count, *, union_start=3100010001):
        return {
            'ret': 0,
            'groupInfo': [
                {
                    'unionId': union_start + index,
                    'unionName': f'采集测试盟{index + 1}',
                    'masterName': f'采集测试盟主{index + 1}',
                    'rank': index + 1,
                }
                for index in range(row_count)
            ],
        }

    def _collect_live_with_group_responses(
        self,
        responses,
        *,
        game_type=2,
        group_id=100001,
        retry_sleep=0,
        groups_only=False,
        request_calls=None,
        member_responses=None,
        progress_updates=None,
    ):
        class FakeWs:
            async def close(self):
                return None

        original_reconnect = collector.reconnect
        original_base_info = collector.holy.request_base_info
        original_group = collector.holy.request_group
        original_rank_list = collector.holy.request_rank_list
        original_member_list = collector.holy.request_member_list
        original_group_point_info = collector.holy.request_group_point_info
        group_calls = []
        rank_calls = []
        member_calls = []

        async def fake_reconnect(_args):
            return FakeWs(), 99, []

        async def fake_base_info(_ws, _player_id, _timeout, _raw_frames):
            return {
                'ret': 0,
                'gameType': game_type,
                'group': group_id,
                'gameTypeGroupDataArray': [
                    {'gameType': game_type, 'groupIdArray': [group_id]},
                ],
            }

        async def fake_group(_ws, _player_id, requested_game_type, requested_group_id, _timeout, _raw_frames):
            group_calls.append((requested_game_type, requested_group_id))
            response = responses[min(len(group_calls) - 1, len(responses) - 1)]
            return {
                **response,
                'groupInfo': list(response.get('groupInfo') or []),
            }

        async def fake_rank_list(*_args):
            rank_calls.append(True)
            if groups_only:
                raise AssertionError('groups-only collection called 209517 ranking')
            return {'ret': 0, 'unionRankDataArray': []}

        async def fake_member_list(*_args):
            member_calls.append(True)
            if groups_only:
                raise AssertionError('groups-only collection called 209503 members')
            if member_responses is not None:
                return member_responses[min(len(member_calls) - 1, len(member_responses) - 1)]
            # An explicit zero is valid evidence and keeps group-retry tests
            # isolated from the separate empty-roster integrity condition.
            return {'ret': 0, 'joinMemberList': [{'fightValue': '0'}]}

        async def fake_group_point_info(*_args):
            if groups_only:
                raise AssertionError('groups-only collection called 209507 group point history')
            return {'ret': 0, 'unionName': '', 'info': [], 'groupId': 0}

        collector.reconnect = fake_reconnect
        collector.holy.request_base_info = fake_base_info
        collector.holy.request_group = fake_group
        collector.holy.request_rank_list = fake_rank_list
        collector.holy.request_member_list = fake_member_list
        collector.holy.request_group_point_info = fake_group_point_info
        try:
            capture = asyncio.run(collector.collect_live(
                SimpleNamespace(
                    account_id='fixture-account-id',
                    timeout=0.1,
                    sleep=0,
                    retry_sleep=retry_sleep,
                    groups_only=groups_only,
                    skip_group_retry=groups_only,
                    stop_on_request_error=groups_only,
                ),
                lambda progress, message: (
                    progress_updates.append((progress, message))
                    if progress_updates is not None else None
                ),
            ))
        finally:
            collector.reconnect = original_reconnect
            collector.holy.request_base_info = original_base_info
            collector.holy.request_group = original_group
            collector.holy.request_rank_list = original_rank_list
            collector.holy.request_member_list = original_member_list
            collector.holy.request_group_point_info = original_group_point_info
        if request_calls is not None:
            request_calls.update(rank=rank_calls, members=member_calls)
        return capture, group_calls

    @staticmethod
    def _seed_sqlite_capture(path, capture):
        """Seed the same minimal row shape written by server/jiuyouDatabase.ts."""
        conn = sqlite3.connect(path)
        try:
            conn.execute('''
                CREATE TABLE jiuyou_captures (
                  id TEXT PRIMARY KEY,
                  event_month TEXT NOT NULL,
                  week_index INTEGER NOT NULL,
                  zone INTEGER NOT NULL,
                  half TEXT NOT NULL,
                  status TEXT NOT NULL,
                  published_at TEXT,
                  created_at TEXT NOT NULL,
                  payload TEXT NOT NULL
                )
            ''')
            conn.execute('''
                INSERT INTO jiuyou_captures (
                  id, event_month, week_index, zone, half, status, published_at,
                  created_at, payload
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            ''', (
                capture['id'],
                capture['eventMonth'],
                capture['weekIndex'],
                capture['zone'],
                capture['half'],
                capture['status'],
                capture.get('publishedAt'),
                capture['createdAt'],
                json.dumps(capture, ensure_ascii=False),
            ))
            conn.commit()
        finally:
            conn.close()

    @staticmethod
    def _seed_json_captures(path, *captures):
        path.write_text(
            json.dumps({'version': 1, 'captures': list(captures)}, ensure_ascii=False),
            encoding='utf-8',
        )

    def test_game_type_only_identifies_the_activity_group_type(self):
        self.assertEqual(collector.classify_game_type(1), {'tier': 'elite', 'label': '精锐'})
        self.assertEqual(collector.classify_game_type(2), {'tier': 'divine', 'label': '神威'})
        self.assertEqual(collector.classify_game_type(3), {'tier': 'elite', 'label': '群英对决'})
        self.assertEqual(collector.classify_game_type(4), {'tier': 'divine', 'label': '巅峰对决'})
        with self.assertRaisesRegex(RuntimeError, 'gameType 无效'):
            collector.classify_game_type(5)

    def test_group_id_identifies_zone_and_half(self):
        self.assertEqual(collector.classify_group_id(100001), {'zone': 1, 'half': 'upper'})
        self.assertEqual(collector.classify_group_id(200099), {'zone': 1, 'half': 'lower'})
        self.assertEqual(collector.classify_group_id(300001), {'zone': 2, 'half': 'upper'})
        self.assertEqual(collector.classify_group_id(400001), {'zone': 2, 'half': 'lower'})
        self.assertEqual(collector.classify_group_id(1100001), {'zone': 6, 'half': 'upper'})
        with self.assertRaisesRegex(RuntimeError, 'groupId 无效'):
            collector.classify_group_id(99999)

    def test_weekly_and_final_group_ranges_cover_twenty_zones(self):
        self.assertEqual(
            collector.classify_group_id(3900001, 1),
            {'zone': 20, 'half': 'upper'},
        )
        self.assertEqual(
            collector.classify_group_id(4000001, 2),
            {'zone': 20, 'half': 'lower'},
        )
        self.assertEqual(
            collector.classify_group_id(1600001, 3),
            {'zone': 1, 'half': 'lower'},
        )
        self.assertEqual(
            collector.classify_group_id(1700001, 4),
            {'zone': 2, 'half': 'upper'},
        )
        self.assertEqual(
            collector.classify_group_id(2400001, 3),
            {'zone': 9, 'half': 'lower'},
        )
        self.assertEqual(
            collector.classify_group_id(3500001, 4),
            {'zone': 20, 'half': 'upper'},
        )
        with self.assertRaisesRegex(RuntimeError, 'groupId 超出九幽战区范围'):
            collector.classify_group_id(3600001, 3)

    def test_local_import_package_strips_account_and_review_fields(self):
        capture = self._capture(week=1, result_week=0)
        capture['accountId'] = 'private-account-id'
        package = collector.build_local_import_package(capture, exported_at='2026-08-01T12:00:00Z')

        self.assertEqual(package['format'], 'wendingtai-jiuyou-import')
        self.assertEqual(package['version'], 1)
        self.assertEqual(package['exportedAt'], '2026-08-01T12:00:00Z')
        self.assertEqual(package['capture']['eventMonth'], '2026-08')
        self.assertEqual(package['capture']['groups'][0]['alliances'][0]['unionId'], '3100010001')
        serialized = json.dumps(package, ensure_ascii=False)
        self.assertNotIn('private-account-id', serialized)
        self.assertNotIn('accountId', serialized)
        self.assertNotIn('reviewedAt', serialized)
        self.assertNotIn('publishedAt', serialized)

    def test_local_export_filename_uses_month_week_zone_and_half(self):
        upper = self._capture(week=2, result_week=0)
        lower = self._capture(week=3, result_week=0)
        lower['zone'] = 2
        lower['half'] = 'lower'

        self.assertEqual(
            collector.local_export_filename(upper),
            '问鼎台-九幽分组-2026-08-第2周-第1战区上半区.json',
        )
        self.assertEqual(
            collector.local_export_filename(lower),
            '问鼎台-九幽分组-2026-08-第3周-第2战区下半区.json',
        )

    def test_local_export_filename_rejects_missing_public_scope(self):
        capture = self._capture(week=1, result_week=0)
        capture['half'] = ''

        with self.assertRaises(collector.LocalExportWriteError):
            collector.local_export_filename(capture)

    def test_cli_exports_a_local_package_without_requiring_a_job_id(self):
        async def fake_collect_live(_args, _update):
            return self._capture(week=1, result_week=0)

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        collector.collect_live = fake_collect_live
        collector.write_job = lambda *_args, **_kwargs: None
        try:
            with tempfile.TemporaryDirectory() as tmp:
                output = pathlib.Path(tmp) / 'local-import.json'
                exit_code = collector.main([
                    '--account-id', 'local-only-account-id',
                    '--export-file', str(output),
                ])
                self.assertEqual(exit_code, 0)
                package = json.loads(output.read_text(encoding='utf-8'))
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job

        self.assertEqual(package['format'], 'wendingtai-jiuyou-import')
        self.assertNotIn('accountId', json.dumps(package))

    def test_cli_renames_uuid_export_path_to_public_scope_filename(self):
        jobs = []

        async def fake_collect_live(_args, _update):
            return self._capture(week=2, result_week=0)

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        collector.collect_live = fake_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        try:
            with tempfile.TemporaryDirectory() as tmp:
                output = pathlib.Path(tmp) / '9f3d1f4e-2c9d-4a9e-93d5-f3d1b8c1c2aa.json'
                exit_code = collector.main([
                    '--account-id', 'local-only-account-id',
                    '--job-id', 'uuid-export-job',
                    '--export-file', str(output),
                ])
                named_output = output.parent / '2026-08' / 'week2' / (
                    '问鼎台-九幽分组-2026-08-第2周-第1战区上半区-'
                    '9f3d1f4e-2c9d-4a9e-93d5-f3d1b8c1c2aa.json'
                )
                self.assertEqual(exit_code, 0)
                self.assertTrue(named_output.is_file())
                self.assertFalse(output.exists())
                package = json.loads(named_output.read_text(encoding='utf-8'))
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job

        self.assertEqual(package['format'], 'wendingtai-jiuyou-import')
        self.assertEqual(jobs[-1]['exportFileName'], '问鼎台-九幽分组-2026-08-第2周-第1战区上半区.json')
        self.assertEqual(jobs[-1]['storedExportFileName'], named_output.name)
        self.assertEqual(jobs[-1]['exportRelativePath'], f'2026-08/week2/{named_output.name}')

    def test_archive_package_uses_capture_period_and_unique_safe_filenames(self):
        capture = self._capture(week=4, result_week=3)
        capture['eventMonth'] = '2026-10'
        capture['half'] = 'final'
        capture['token'] = 'must-not-export'
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            self.assertTrue(callable(getattr(collector, 'write_local_capture_package', None)))
            first = collector.write_local_capture_package(capture, root)
            second = collector.write_local_capture_package(capture, root)
            self.assertNotEqual(first['exportRelativePath'], second['exportRelativePath'])
            self.assertEqual(pathlib.Path(first['exportRelativePath']).parent, pathlib.Path('2026-10/week4'))
            package = json.loads((root / first['exportRelativePath']).read_text(encoding='utf-8'))
            self.assertEqual(package['format'], 'wendingtai-jiuyou-import')
            self.assertEqual(package['version'], 1)
            self.assertEqual(package['capture']['groups'], collector.build_local_import_package(capture)['capture']['groups'])
            self.assertNotIn('must-not-export', json.dumps(package))

    def test_archive_rejects_invalid_month_or_week_before_writing(self):
        capture = self._capture(week=4, result_week=3)
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            for month, week in [('2026-13', 4), ('../escape', 4), ('2026-10', 5)]:
                with self.subTest(month=month, week=week):
                    with self.assertRaises(collector.LocalExportWriteError):
                        collector.local_export_path(root / '9f3d1f4e-2c9d-4a9e-93d5-f3d1b8c1c2aa.json',
                                                    {**capture, 'eventMonth': month, 'weekIndex': week})
            self.assertEqual(list(root.iterdir()), [])

    def test_archive_never_overwrites_an_existing_package(self):
        capture = self._capture(week=4, result_week=3)
        identifier = '9f3d1f4e-2c9d-4a9e-93d5-f3d1b8c1c2aa'
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            metadata = collector.write_local_capture_package(capture, root, identifier)
            output = root / metadata['exportRelativePath']
            before = output.read_bytes()
            with self.assertRaises(collector.LocalExportWriteError):
                collector.write_local_capture_package(capture, root, identifier)
            self.assertEqual(output.read_bytes(), before)

    def test_cli_mocked_settlement_branch_reports_partial_state_without_overclaiming(self):
        jobs = []
        capture = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
        summary = {
            'updated': True,
            'scoreUpdateCount': 12,
            'settledGroupCount': 0,
            'settlementState': 'partial',
            'fullySettledGroupCount': 0,
            'partialSettlementGroupCount': 1,
            'pendingSettlementGroupCount': 0,
            'settlementWarnings': [{
                'gameType': 2, 'groupId': 100001, 'code': 'partial_final_rank',
            }],
        }

        async def fake_collect_live(_args, _update):
            return capture

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        original_settle_capture = collector.settle_capture
        collector.collect_live = fake_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        collector.settle_capture = lambda _capture_id, _capture: summary
        try:
            exit_code = collector.main([
                '--account-id', 'settlement-source',
                '--job-id', 'partial-settlement-job',
                '--settlement-capture-id', 'existing-capture',
            ])
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job
            collector.settle_capture = original_settle_capture

        self.assertEqual(exit_code, 0)
        self.assertEqual(jobs[-1]['status'], 'success')
        self.assertEqual(jobs[-1]['settlementState'], 'partial')
        self.assertEqual(jobs[-1]['fullySettledGroupCount'], 0)
        self.assertEqual(jobs[-1]['partialSettlementGroupCount'], 1)
        self.assertEqual(jobs[-1]['pendingSettlementGroupCount'], 0)
        self.assertEqual(jobs[-1]['settlementWarnings'][0]['code'], 'partial_final_rank')
        self.assertIn('已读取赛后积分', jobs[-1]['message'])
        self.assertIn('部分结果', jobs[-1]['message'])
        self.assertNotIn('已结算1个分组', jobs[-1]['message'])

    def test_cli_targeted_settlement_validation_failures_are_safe_and_keep_capture_id(self):
        cases = [
            (
                '缺少要结算的九幽分组记录',
                'settlement_target_required',
                '缺少要结算的九幽分组记录，请刷新页面后重试',
            ),
            (
                '九幽分组记录格式无效',
                'settlement_record_invalid',
                '目标九幽分组记录暂不可用，本次未修改记录，请联系管理员检查',
            ),
            (
                '未找到要结算的九幽分组记录',
                'settlement_target_not_found',
                '要结算的九幽分组记录不存在或不可用，请刷新页面后重试',
            ),
            (
                '采集账号未返回有效的九幽结算结果',
                'settlement_result_invalid',
                '采集账号未返回可用于结算的九幽结果，本次未修改记录',
            ),
            (
                '采集账号返回的战区或半区与要结算的记录不一致',
                'settlement_scope_mismatch',
                '采集结果的战区或半区与目标记录不一致，本次未修改记录',
            ),
            (
                '采集结果周与要结算记录的赛程周不一致',
                'settlement_week_mismatch',
                '采集结果赛程周与目标记录不一致，本次未修改记录',
            ),
            (
                '决赛结果尚未达到可结算时间或赛程周不一致',
                'settlement_final_not_ready',
                '决赛结果尚未到可结算时间或赛程周不匹配，本次未修改记录',
            ),
            (
                '采集结果与要结算记录没有可靠的分组身份匹配',
                'settlement_group_mismatch',
                '采集结果与目标记录没有可靠的妖盟身份匹配，本次未修改记录',
            ),
        ]
        for raw_message, expected_code, expected_message in cases:
            with self.subTest(code=expected_code):
                jobs = []
                capture_id = 'target-capture-fixture'
                capture = self._capture(week=1, result_week=1)

                async def fake_collect_live(_args, update):
                    update(95, '读取九幽结果完成')
                    return capture

                original_collect_live = collector.collect_live
                original_write_job = collector.write_job
                original_settle_capture = collector.settle_capture
                collector.collect_live = fake_collect_live
                collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
                collector.settle_capture = lambda _capture_id, _capture: (_ for _ in ()).throw(
                    ValueError(raw_message)
                )
                try:
                    exit_code = collector.main([
                        '--account-id', 'fixture-account-id',
                        '--job-id', 'targeted-settlement-failure-job',
                        '--settlement-capture-id', capture_id,
                    ])
                finally:
                    collector.collect_live = original_collect_live
                    collector.write_job = original_write_job
                    collector.settle_capture = original_settle_capture

                self.assertEqual(exit_code, 1)
                self.assertGreaterEqual(len(jobs), 3)
                self.assertTrue(all(job.get('captureId') == capture_id for job in jobs))
                self.assertTrue(all(job['status'] == 'running' for job in jobs[:-1]))
                failed = jobs[-1]
                self.assertEqual(failed['status'], 'failed')
                self.assertEqual(failed['captureId'], capture_id)
                self.assertEqual(failed['failureCode'], expected_code)
                self.assertEqual(failed['failureStage'], 'settlement')
                self.assertEqual(failed['failureType'], 'ValueError')
                self.assertEqual(failed['message'], expected_message)

    def test_cli_unknown_targeted_settlement_errors_remain_generic_and_safe(self):
        cases = [
            (ValueError, 'private parser detail; account=secret-fixture', 'settlement_runtime_error',
             '九幽结算遇到运行异常，记录未修改，请由管理员检查后重试'),
            (RuntimeError, 'private runtime detail; account=secret-fixture', 'settlement_runtime_error',
             '九幽结算遇到运行异常，记录未修改，请由管理员检查后重试'),
        ]
        for error_type, raw_message, expected_code, expected_message in cases:
            with self.subTest(error_type=error_type.__name__):
                jobs = []
                capture_id = 'target-capture-fixture'
                capture = self._capture(week=1, result_week=1)

                async def fake_collect_live(_args, update):
                    update(95, '读取九幽结果完成')
                    return capture

                original_collect_live = collector.collect_live
                original_write_job = collector.write_job
                original_settle_capture = collector.settle_capture
                collector.collect_live = fake_collect_live
                collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
                collector.settle_capture = lambda _capture_id, _capture: (_ for _ in ()).throw(
                    error_type(raw_message)
                )
                try:
                    exit_code = collector.main([
                        '--account-id', 'fixture-account-id',
                        '--job-id', 'targeted-settlement-generic-failure-job',
                        '--settlement-capture-id', capture_id,
                    ])
                finally:
                    collector.collect_live = original_collect_live
                    collector.write_job = original_write_job
                    collector.settle_capture = original_settle_capture

                self.assertEqual(exit_code, 1)
                self.assertTrue(all(job.get('captureId') == capture_id for job in jobs))
                self.assertEqual(jobs[-1]['failureStage'], 'settlement')
                self.assertEqual(jobs[-1]['failureCode'], expected_code)
                self.assertEqual(jobs[-1]['message'], expected_message)
                self.assertNotIn(raw_message, json.dumps(jobs[-1], ensure_ascii=False))

    def test_cli_saves_a_normal_group_capture_after_collection(self):
        jobs = []

        async def fake_collect_live(_args, _update):
            return self._capture(week=1, result_week=0)

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        original_save_capture = collector.save_capture
        collector.collect_live = fake_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        collector.save_capture = lambda _capture, detailed=False: (True, None, {
            'scoreUpdateCount': 0,
            'settledGroupCount': 0,
            'updated': True,
        })
        try:
            exit_code = collector.main([
                '--account-id', 'normal-account',
                '--job-id', 'normal-group-job',
            ])
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job
            collector.save_capture = original_save_capture

        self.assertEqual(exit_code, 0)
        self.assertEqual(jobs[-1]['status'], 'success')
        self.assertEqual(jobs[-1]['type'], 'jiuyou-group-capture')
        self.assertEqual(jobs[-1]['groupCount'], 1)
        self.assertEqual(jobs[-1]['addedGroupCount'], 1)

    def test_cli_duplicate_without_changes_explains_dedicated_settlement_action(self):
        jobs = []

        async def fake_collect_live(_args, _update):
            return self._capture(week=1, result_week=0)

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        original_save_capture = collector.save_capture
        collector.collect_live = fake_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        collector.save_capture = lambda _capture, detailed=False: (False, 'existing-capture', {
            'scoreUpdateCount': 0,
            'settledGroupCount': 0,
            'updated': False,
        })
        try:
            exit_code = collector.main([
                '--account-id', 'normal-account',
                '--job-id', 'duplicate-group-job',
            ])
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job
            collector.save_capture = original_save_capture

        self.assertEqual(exit_code, 0)
        self.assertEqual(jobs[-1]['status'], 'duplicate')
        self.assertEqual(jobs[-1]['groupCount'], 1)
        self.assertEqual(jobs[-1]['addedGroupCount'], 0)
        self.assertEqual(jobs[-1]['powerCollectedCount'], 12)
        self.assertEqual(jobs[-1]['powerMissingCount'], 0)
        self.assertEqual(jobs[-1]['missingPowerCount'], 0)
        self.assertEqual(jobs[-1]['missingRankCount'], 12)
        self.assertEqual(jobs[-1]['collectionWarnings'], [])
        self.assertTrue(jobs[-1]['partial'])
        self.assertTrue(jobs[-1]['requiresAdminAttention'])
        self.assertIn('已有分组，本次部分积分或排名未获取', jobs[-1]['message'])
        self.assertIn('普通九幽分组采集重复', jobs[-1]['message'])
        self.assertIn('原记录未改动', jobs[-1]['message'])
        self.assertIn('专用结算动作', jobs[-1]['message'])
        self.assertNotIn('已自动结算', jobs[-1]['message'])

    def test_cli_saves_partial_capture_with_power_counts_and_safe_warning_fields(self):
        jobs = []
        capture = self._capture(week=2, result_week=0)
        capture['collectionWarnings'] = [{'phase': 'member_power', 'code': 'game_session_error'}]
        for row in capture['groups'][0]['alliances']:
            row['power'] = None

        async def fake_collect_live(_args, _update):
            return capture

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        original_save_capture = collector.save_capture
        collector.collect_live = fake_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            os.environ.pop('XDDQ_JIUYOU_DB', None)
            captures_file = pathlib.Path(tmp) / 'captures.json'
            collector.save_capture = lambda value, detailed=False: original_save_capture(
                value,
                captures_file,
                detailed=detailed,
            )
            try:
                exit_code = collector.main([
                    '--account-id', 'fixture-account-id',
                    '--job-id', 'partial-group-job',
                ])
                saved = json.loads(captures_file.read_text(encoding='utf-8'))
            finally:
                collector.collect_live = original_collect_live
                collector.write_job = original_write_job
                collector.save_capture = original_save_capture

        job = jobs[-1]
        self.assertEqual(exit_code, 0)
        self.assertEqual(job['status'], 'success')
        self.assertTrue(job['partial'])
        self.assertTrue(job['requiresAdminAttention'])
        self.assertEqual(job['warningCount'], 1)
        self.assertEqual(job['powerCollectedCount'], 0)
        self.assertEqual(job['powerMissingCount'], 12)
        self.assertEqual(job['missingPowerCount'], 12)
        self.assertEqual(job['missingRankCount'], 12)
        self.assertEqual(job['collectionWarnings'], [{'phase': 'member_power', 'code': 'game_session_error'}])
        self.assertEqual(job['groupCount'], 1)
        self.assertEqual(job['addedGroupCount'], 1)
        self.assertEqual(job['captureIDs'], [capture['id']])
        self.assertIn('分组已保存，但12个妖盟战力未获取', job['message'])
        self.assertEqual(len(saved['captures']), 1)
        self.assertEqual(len(saved['captures'][0]['groups'][0]['alliances']), 12)
        self.assertTrue(all(row['power'] is None for row in saved['captures'][0]['groups'][0]['alliances']))
        self.assertNotIn('private-error-detail', json.dumps(job, ensure_ascii=False))

    def test_cli_partial_duplicate_names_missing_power_without_claiming_a_new_save(self):
        jobs = []
        capture = self._capture(week=2, result_week=0)
        capture['id'] = 'incoming-no-power'
        for row in capture['groups'][0]['alliances']:
            row['power'] = None

        async def fake_collect_live(_args, _update):
            return capture

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        original_save_capture = collector.save_capture
        collector.collect_live = fake_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        existing = self._capture(week=2, result_week=0, status='confirmed')
        existing['id'] = 'reviewed-existing'
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            os.environ.pop('XDDQ_JIUYOU_DB', None)
            captures_file = pathlib.Path(tmp) / 'captures.json'
            self._seed_json_captures(captures_file, existing)
            collector.save_capture = lambda value, detailed=False: original_save_capture(
                value,
                captures_file,
                detailed=detailed,
            )
            try:
                exit_code = collector.main([
                    '--account-id', 'fixture-account-id',
                    '--job-id', 'partial-duplicate-job',
                ])
                saved = json.loads(captures_file.read_text(encoding='utf-8'))['captures'][0]
            finally:
                collector.collect_live = original_collect_live
                collector.write_job = original_write_job
                collector.save_capture = original_save_capture

        job = jobs[-1]
        self.assertEqual(exit_code, 0)
        self.assertEqual(job['status'], 'duplicate')
        self.assertEqual(job['groupCount'], 1)
        self.assertEqual(job['addedGroupCount'], 0)
        self.assertEqual(job['missingPowerCount'], 12)
        self.assertEqual(job['missingRankCount'], 12)
        self.assertEqual(job['captureIDs'], [])
        self.assertTrue(job['partial'])
        self.assertTrue(job['requiresAdminAttention'])
        self.assertIn('已有分组，本次12个妖盟战力未获取', job['message'])
        self.assertIn('部分积分或排名也暂未获取', job['message'])
        self.assertNotIn('分组已保存', job['message'])
        self.assertEqual(saved['status'], 'confirmed')
        self.assertEqual(saved['reviewedAt'], existing['reviewedAt'])
        self.assertEqual(saved['publishedAt'], existing['publishedAt'])
        self.assertEqual(
            [row['power'] for row in saved['groups'][0]['alliances']],
            [row['power'] for row in existing['groups'][0]['alliances']],
        )

    def test_cli_empty_group_result_fails_job_without_writing_capture_rows(self):
        jobs = []

        async def fake_collect_live(_args, _update):
            raise collector.GroupDataEmptyError('九幽分组响应未包含有效妖盟')

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        collector.collect_live = fake_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            database = pathlib.Path(tmp) / 'empty-result.sqlite3'
            os.environ['XDDQ_JIUYOU_DB'] = str(database)
            try:
                exit_code = collector.main([
                    '--account-id', 'fixture-account-id',
                    '--job-id', 'empty-group-job',
                ])
            finally:
                collector.collect_live = original_collect_live
                collector.write_job = original_write_job

            job = jobs[-1]
            self.assertEqual(exit_code, 1)
            self.assertEqual(job['status'], 'failed')
            self.assertEqual(job['failureCode'], 'group_data_error')
            self.assertIn('未包含有效妖盟', job['message'])
            self.assertNotIn('fixture-account-id', job['message'])
            if database.exists():
                conn = sqlite3.connect(database)
                try:
                    tables = {
                        row[0] for row in conn.execute(
                            "SELECT name FROM sqlite_master WHERE type='table'"
                        )
                    }
                    self.assertNotIn('jiuyou_captures', tables)
                finally:
                    conn.close()

    def test_partial_local_export_remains_downloadable_without_runtime_diagnostics(self):
        jobs = []
        capture = self._capture(week=2, result_week=0)
        capture['accountId'] = 'private-account-id'
        capture['collectionWarnings'] = [
            {'phase': 'rank_snapshot', 'code': 'network_error'},
            {'phase': 'member_power', 'code': 'game_session_error'},
        ]
        for row in capture['groups'][0]['alliances']:
            row['power'] = None
            row['score'] = None
            row['overallRank'] = None

        async def fake_collect_live(_args, _update):
            return capture

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        collector.collect_live = fake_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        try:
            with tempfile.TemporaryDirectory() as tmp:
                output = pathlib.Path(tmp) / 'partial-local-import.json'
                exit_code = collector.main([
                    '--account-id', 'private-account-id',
                    '--job-id', 'partial-local-export-job',
                    '--export-file', str(output),
                ])
                package = json.loads(output.read_text(encoding='utf-8'))
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job

        self.assertEqual(exit_code, 0)
        self.assertEqual(jobs[-1]['status'], 'success')
        self.assertTrue(jobs[-1]['partial'])
        self.assertEqual(jobs[-1]['missingPowerCount'], 12)
        self.assertEqual(jobs[-1]['missingRankCount'], 12)
        self.assertIn('分组已采集并导出', jobs[-1]['message'])
        self.assertIn('积分或排名', jobs[-1]['message'])
        self.assertIn('妖盟战力', jobs[-1]['message'])
        serialized = json.dumps(package, ensure_ascii=False)
        self.assertNotIn('private-account-id', serialized)
        self.assertNotIn('collectionWarnings', serialized)
        self.assertIsNone(package['capture']['groups'][0]['alliances'][0]['power'])
        self.assertIsNone(package['capture']['groups'][0]['alliances'][0]['score'])

    def test_complete_short_groups_keep_diagnostics_without_marking_export_partial(self):
        capture = self._capture(week=2, result_week=2)
        capture['groups'][0]['alliances'].pop()
        for index, row in enumerate(capture['groups'][0]['alliances']):
            row['overallRank'] = index + 1
        capture['collectionWarnings'] = [
            {
                'phase': 'group_info',
                'code': 'group_incomplete',
                'rowCount': 11,
                'retryAttempted': True,
            },
        ]

        summary = collector.capture_collection_summary(capture)

        self.assertFalse(summary['partial'])
        self.assertEqual(summary['missingRankCount'], 0)
        self.assertEqual(summary['missingPowerCount'], 0)
        self.assertEqual(summary['collectionWarnings'], capture['collectionWarnings'])
        self.assertEqual(
            collector.partial_export_message(summary),
            '本地九幽采集包已导出，可在管理页导入审核',
        )

    def test_local_export_job_keeps_account_id_for_internal_usage_history_only(self):
        jobs = []

        async def fake_collect_live(_args, _update):
            return self._capture(week=2, result_week=0)

        original_collect_live = collector.collect_live
        original_write_job = collector.write_job
        collector.collect_live = fake_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        try:
            with tempfile.TemporaryDirectory() as tmp:
                output = pathlib.Path(tmp) / 'local-import.json'
                exit_code = collector.main([
                    '--account-id', 'cross-407-jiuyou-a',
                    '--job-id', 'local-export-usage-job',
                    '--export-file', str(output),
                ])
                package = json.loads(output.read_text(encoding='utf-8'))
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job

        self.assertEqual(exit_code, 0)
        self.assertEqual(jobs[-1]['accountId'], 'cross-407-jiuyou-a')
        self.assertNotIn('cross-407-jiuyou-a', json.dumps(package, ensure_ascii=False))

    def test_collect_live_exports_groups_when_rank_and_member_reconnect_fail(self):
        class FakeWs:
            async def close(self):
                return None

        original_reconnect = collector.reconnect
        original_base_info = collector.holy.request_base_info
        original_group = collector.holy.request_group
        original_rank_list = collector.holy.request_rank_list
        original_member_list = collector.holy.request_member_list
        original_fight_to_int = collector.holy.base.fight_to_int
        reconnect_calls = 0

        async def fake_reconnect(_args):
            nonlocal reconnect_calls
            reconnect_calls += 1
            if reconnect_calls == 1:
                return FakeWs(), 99, []
            raise TimeoutError()

        async def fake_base_info(_ws, _player_id, _timeout, _raw_frames):
            return {
                'ret': 0,
                'gameType': 2,
                'group': 100001,
                'gameTypeGroupDataArray': [
                    {'gameType': 2, 'groupIdArray': [100001]},
                ],
            }

        async def fake_group(_ws, _player_id, _game_type, _group_id, _timeout, _raw_frames):
            return {
                'ret': 0,
                'groupInfo': [{
                    'unionId': 3100010001,
                    'unionName': '测试盟',
                    'masterName': '测试盟主',
                    'rank': 1,
                }],
            }

        async def failing_rank_list(*_args):
            raise TimeoutError()

        async def unavailable_member_list(*_args):
            return {'ret': 30, 'joinMemberList': []}

        collector.reconnect = fake_reconnect
        collector.holy.request_base_info = fake_base_info
        collector.holy.request_group = fake_group
        collector.holy.request_rank_list = failing_rank_list
        collector.holy.request_member_list = unavailable_member_list
        collector.holy.base.fight_to_int = lambda value: int(value)
        try:
            capture = asyncio.run(collector.collect_live(
                SimpleNamespace(account_id='private-account-id', timeout=0.1, sleep=0, retry_sleep=0),
                lambda _progress, _message: None,
            ))
        finally:
            collector.reconnect = original_reconnect
            collector.holy.request_base_info = original_base_info
            collector.holy.request_group = original_group
            collector.holy.request_rank_list = original_rank_list
            collector.holy.request_member_list = original_member_list
            collector.holy.base.fight_to_int = original_fight_to_int

        self.assertEqual(capture['groups'][0]['alliances'][0]['name'], '测试盟')
        self.assertIsNone(capture['groups'][0]['alliances'][0]['power'])
        self.assertIsNone(capture['groups'][0]['alliances'][0]['score'])
        self.assertEqual(
            {warning['phase'] for warning in capture['collectionWarnings']},
            {'rank_snapshot', 'member_power', 'group_point_history'},
        )
        self.assertEqual(collector.capture_collection_summary(capture)['missingPowerCount'], 1)

    def test_collect_live_does_not_retry_or_flag_a_nonempty_short_group(self):
        capture, group_calls = self._collect_live_with_group_responses([
            self._live_group_response(10),
            self._live_group_response(12),
        ])

        self.assertEqual(len(group_calls), 1)
        self.assertEqual(len(capture['groups'][0]['alliances']), 10)
        self.assertNotIn('collectionWarnings', capture)

    def test_collect_live_does_not_warn_when_a_nonempty_group_stays_short(self):
        capture, group_calls = self._collect_live_with_group_responses([
            self._live_group_response(10),
            self._live_group_response(9),
        ])

        self.assertEqual(len(group_calls), 1)
        self.assertEqual(len(capture['groups'][0]['alliances']), 10)
        self.assertNotIn('collectionWarnings', capture)

    def test_collect_live_does_not_retry_a_complete_expected_group(self):
        capture, group_calls = self._collect_live_with_group_responses([
            self._live_group_response(12),
        ])

        self.assertEqual(len(group_calls), 1)
        self.assertEqual(len(capture['groups'][0]['alliances']), 12)
        self.assertNotIn('collectionWarnings', capture)

    def test_groups_only_reads_each_group_once_and_never_calls_rank_or_member_handlers(self):
        request_calls = {}
        capture, group_calls = self._collect_live_with_group_responses([
            self._live_group_response(8),
            self._live_group_response(12),
        ], groups_only=True, request_calls=request_calls)

        self.assertEqual(len(group_calls), 1)
        self.assertEqual(request_calls, {'rank': [], 'members': []})
        self.assertEqual(capture['accountId'], 'fixture-account-id')
        self.assertEqual(len(capture['groups'][0]['alliances']), 8)
        self.assertNotIn('collectionWarnings', capture)
        self.assertTrue(all(row['score'] is None and row['power'] is None
                            for row in capture['groups'][0]['alliances']))

    def test_collect_live_does_not_retry_a_non_expected_activity_group(self):
        capture, group_calls = self._collect_live_with_group_responses([
            self._live_group_response(10),
            self._live_group_response(12),
        ], game_type=3)

        self.assertEqual(len(group_calls), 1)
        self.assertEqual(len(capture['groups'][0]['alliances']), 10)
        self.assertNotIn('collectionWarnings', capture)

    def test_retry_delay_defaults_for_the_real_holy_parser_and_keeps_explicit_zero(self):
        holy_args = collector.build_holy_args(account_id='fixture-account-id')

        self.assertFalse(hasattr(holy_args, 'retry_sleep'))
        self.assertEqual(collector.retry_delay_seconds(holy_args), 0.25)
        self.assertEqual(
            collector.retry_delay_seconds(SimpleNamespace(retry_sleep=0)),
            0,
        )
        self.assertEqual(
            collector.retry_delay_seconds(SimpleNamespace(retry_sleep='invalid')),
            0.25,
        )

    def test_empty_group_retry_uses_the_shared_retry_delay(self):
        sleep_calls = []

        async def fake_sleep(delay):
            sleep_calls.append(delay)

        with mock.patch.object(collector.asyncio, 'sleep', side_effect=fake_sleep):
            capture, group_calls = self._collect_live_with_group_responses([
                self._live_group_response(0),
                self._live_group_response(12),
            ], retry_sleep=0.25)

        self.assertEqual(len(group_calls), 2)
        self.assertEqual(len(capture['groups'][0]['alliances']), 12)
        self.assertIn(0.25, sleep_calls)

    def test_member_power_requires_valid_roster_values_but_accepts_explicit_zero(self):
        empty_capture, _ = self._collect_live_with_group_responses(
            [self._live_group_response(1)],
            member_responses=[{'ret': 0, 'joinMemberList': []}],
        )
        empty_row = empty_capture['groups'][0]['alliances'][0]
        empty_summary = collector.capture_collection_summary(empty_capture)
        self.assertIsNone(empty_row['power'])
        self.assertEqual(empty_summary['powerCollectedCount'], 0)
        self.assertEqual(empty_summary['powerMissingCount'], 1)
        self.assertIn('member_power', {item['phase'] for item in empty_capture['collectionWarnings']})

        missing_value_capture, _ = self._collect_live_with_group_responses(
            [self._live_group_response(1)],
            member_responses=[{'ret': 0, 'joinMemberList': [{'name': '无战力字段'}]}],
        )
        self.assertIsNone(missing_value_capture['groups'][0]['alliances'][0]['power'])
        self.assertIn(
            'member_power',
            {item['phase'] for item in missing_value_capture['collectionWarnings']},
        )

        zero_capture, _ = self._collect_live_with_group_responses(
            [self._live_group_response(1)],
            member_responses=[{'ret': 0, 'joinMemberList': [{'fightValue': '0'}]}],
        )
        zero_summary = collector.capture_collection_summary(zero_capture)
        self.assertEqual(zero_capture['groups'][0]['alliances'][0]['power'], '0')
        self.assertEqual(zero_summary['powerCollectedCount'], 1)
        self.assertEqual(zero_summary['powerMissingCount'], 0)
        self.assertNotIn('member_power', {item['phase'] for item in zero_capture.get('collectionWarnings', [])})

        partial_capture, _ = self._collect_live_with_group_responses(
            [self._live_group_response(1)],
            member_responses=[{
                'ret': 0,
                'joinMemberList': [
                    {'fightValue': '123'},
                    {'fightValue': ''},
                ],
            }],
        )
        self.assertIsNone(partial_capture['groups'][0]['alliances'][0]['power'])
        self.assertEqual(collector.capture_collection_summary(partial_capture)['powerMissingCount'], 1)
        self.assertIn('member_power', {item['phase'] for item in partial_capture['collectionWarnings']})

        progress_updates = []
        progress_capture, _ = self._collect_live_with_group_responses(
            [self._live_group_response(1)],
            member_responses=[{'ret': 30, 'joinMemberList': []}],
            progress_updates=progress_updates,
        )
        self.assertIsNone(progress_capture['groups'][0]['alliances'][0]['power'])
        self.assertTrue(any('已处理妖盟战力请求 1/1，已获取 0/1' in message
                            for _progress, message in progress_updates))
        self.assertFalse(any('已读取妖盟战力' in message for _progress, message in progress_updates))

    def test_collect_live_still_fails_when_group_request_fails(self):
        class FakeWs:
            async def close(self):
                return None

        original_reconnect = collector.reconnect
        original_base_info = collector.holy.request_base_info
        original_group = collector.holy.request_group

        async def fake_reconnect(_args):
            return FakeWs(), 99, []

        async def fake_base_info(_ws, _player_id, _timeout, _raw_frames):
            return {
                'ret': 0,
                'gameType': 2,
                'group': 100001,
                'gameTypeGroupDataArray': [
                    {'gameType': 2, 'groupIdArray': [100001]},
                ],
            }

        async def failed_group(*_args):
            return {'ret': 9, 'groupInfo': []}

        collector.reconnect = fake_reconnect
        collector.holy.request_base_info = fake_base_info
        collector.holy.request_group = failed_group
        try:
            with self.assertRaisesRegex(RuntimeError, '分组查询返回'):
                asyncio.run(collector.collect_live(
                    SimpleNamespace(account_id='private-account-id', timeout=0.1, sleep=0, retry_sleep=0),
                    lambda _progress, _message: None,
                ))
        finally:
            collector.reconnect = original_reconnect
            collector.holy.request_base_info = original_base_info
            collector.holy.request_group = original_group

    def test_ret_zero_empty_group_fails_after_retry_and_empty_persistence_inputs_are_rejected(self):
        class FakeWs:
            async def close(self):
                return None

        original_reconnect = collector.reconnect
        original_base_info = collector.holy.request_base_info
        original_group = collector.holy.request_group
        group_calls = []

        async def fake_reconnect(_args):
            return FakeWs(), 99, []

        async def fake_base_info(_ws, _player_id, _timeout, _raw_frames):
            return {
                'ret': 0,
                'gameType': 2,
                'group': 100001,
                'gameTypeGroupDataArray': [
                    {'gameType': 2, 'groupIdArray': [100001]},
                ],
            }

        async def empty_group(*_args):
            group_calls.append(True)
            return {'ret': 0, 'groupInfo': []}

        collector.reconnect = fake_reconnect
        collector.holy.request_base_info = fake_base_info
        collector.holy.request_group = empty_group
        try:
            with self.assertRaises(collector.GroupDataEmptyError) as error:
                asyncio.run(collector.collect_live(
                    SimpleNamespace(
                        account_id='private-fixture-account',
                        timeout=0.1,
                        sleep=0,
                        retry_sleep=0,
                    ),
                    lambda _progress, _message: None,
                ))
        finally:
            collector.reconnect = original_reconnect
            collector.holy.request_base_info = original_base_info
            collector.holy.request_group = original_group

        self.assertEqual(len(group_calls), 2)
        details = collector.safe_failure_details(error.exception)
        self.assertEqual(details['code'], 'group_data_error')
        self.assertEqual(collector.safe_failure_type(error.exception), 'GroupDataEmptyError')
        self.assertNotIn('private-fixture-account', json.dumps(details))

        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            database = pathlib.Path(tmp) / 'jiuyou.sqlite3'
            conn = sqlite3.connect(database)
            try:
                conn.execute('CREATE TABLE sentinel (value TEXT)')
                conn.execute("INSERT INTO sentinel VALUES ('unchanged')")
                conn.commit()
            finally:
                conn.close()
            database_before = database.read_bytes()
            captures_file = pathlib.Path(tmp) / 'captures.json'
            os.environ['XDDQ_JIUYOU_DB'] = str(database)

            invalid_captures = [
                {
                    'id': 'empty-group',
                    'eventMonth': '2026-08',
                    'weekIndex': 2,
                    'groups': [{'gameType': 2, 'groupId': 100001, 'alliances': []}],
                },
                {
                    'id': 'no-valid-union-id',
                    'eventMonth': '2026-08',
                    'weekIndex': 2,
                    'groups': [{
                        'gameType': 2,
                        'groupId': 100001,
                        'alliances': [{'seedRank': 1, 'unionId': 'invalid-id'}],
                    }],
                },
            ]
            for invalid in invalid_captures:
                with self.subTest(capture_id=invalid['id']):
                    with self.assertRaises(collector.CaptureBuildError):
                        collector.save_capture(invalid, captures_file)

            group_only = {
                'id': 'group-only-empty',
                'accountId': 'fixture-account',
                'eventMonth': '2026-08',
                'weekIndex': 2,
                'createdAt': '2026-08-08T12:00:00Z',
                'groups': [{'gameType': 2, 'groupId': 100001, 'alliances': []}],
            }
            with self.assertRaisesRegex(ValueError, 'alliance list'):
                collector.append_group_only_captures(group_only, captures_file)
            group_only['groups'][0]['alliances'] = [{'seedRank': 1, 'unionId': '0'}]
            with self.assertRaisesRegex(ValueError, 'alliance identity'):
                collector.append_group_only_captures(group_only, captures_file)

            self.assertEqual(database.read_bytes(), database_before)
            conn = sqlite3.connect(database)
            try:
                self.assertEqual(conn.execute('SELECT COUNT(*) FROM sentinel').fetchone()[0], 1)
            finally:
                conn.close()

    def test_failure_details_use_safe_actionable_categories(self):
        cases = [
            ('验证码', 'risk_control_or_captcha', None),
            ('所有候选区服 player/login 均失败：s310558 没有现有角色（createPlayer=true）', 'account_role_not_found', None),
            ('所有候选区服 player/login 均失败', 'server_verification', 'player/login'),
            ('渠道登录网络错误：connection refused', 'network_error', 'connection refused'),
            ('远程主机强迫关闭了一个现有的连接。', 'network_error', None),
            ('当前账号未返回可查询的九幽分组', 'jiuyou_data_unavailable', None),
            ('分组查询返回 ret=9', 'group_data_error', 'ret=9'),
            ('未找到跨区账号', 'account_configuration', None),
            ('未预期的运行时异常', 'collection_runtime_error', '未预期的运行时异常'),
        ]
        for raw_message, expected_code, redacted_fragment in cases:
            with self.subTest(raw_message=raw_message):
                details = collector.safe_failure_details(RuntimeError(raw_message))
                self.assertEqual(details['code'], expected_code)
                if redacted_fragment:
                    self.assertNotIn(redacted_fragment, details['message'])

    def test_typed_websocket_login_errors_keep_session_and_login_failures_distinct(self):
        cases = [
            ('session_expired', 30, 'game_session_expired'),
            ('login_no_response', None, 'game_session_error'),
            ('login_rejected', 9999, 'game_session_error'),
        ]
        for reason, numeric_ret, expected_code in cases:
            with self.subTest(reason=reason):
                error = collector.holy.WebSocketLoginError(reason, numeric_ret=numeric_ret)
                details = collector.safe_failure_details(error)
                self.assertEqual(details['code'], expected_code)
                self.assertEqual(collector.safe_failure_type(error), 'WebSocketLoginError')
                self.assertNotIn(str(numeric_ret), details['message'])

    def test_blank_connection_timeout_is_not_reported_as_an_unknown_error(self):
        details = collector.safe_failure_details(TimeoutError())

        self.assertEqual(details['code'], 'network_error')
        self.assertEqual(details['message'], '连接游戏服务失败，采集已停止，请检查本机网络后由管理员重试')

    def test_business_ret30_text_and_unconfirmed_expiry_are_not_login_expiry(self):
        for error in (RuntimeError('分组查询返回 ret=30'), RuntimeError('business ret=300'),
                      collector.holy.WebSocketLoginError('session_expired'),
                      collector.holy.LoginStageError('business', 'rejected', 30)):
            self.assertNotEqual(collector.safe_failure_details(error)['code'], 'game_session_expired')

    def test_account_library_sync_failures_have_a_distinct_safe_category(self):
        expected_message = '登录材料或账号库同步失败，采集已停止，请检查账号库文件是否被占用后再试'
        cases = [
            '账号库 XLSX 同步失败：PermissionError: workbook is in use',
            '账号库同步失败：账号登录材料刷新失败',
            '登录材料持久化失败：账号登录材料刷新失败',
            '登录 JSON 保存失败：private runtime detail',
        ]
        for raw_message in cases:
            with self.subTest(raw_message=raw_message):
                details = collector.safe_failure_details(
                    RuntimeError(raw_message),
                    before_group_read=True,
                )
                self.assertEqual(details['code'], 'account_library_sync_error')
                self.assertEqual(details['message'], expected_message)
                self.assertNotIn('PermissionError', details['message'])
                self.assertNotIn('private runtime detail', details['message'])

    def test_failed_local_export_keeps_export_job_type_and_safe_failure_code(self):
        jobs = []
        original_collect_live = collector.collect_live
        original_write_job = collector.write_job

        async def failing_collect_live(_args, _update):
            raise RuntimeError('无法确定目标区服 serverId；请给该账号设置 serverId 或服段')

        collector.collect_live = failing_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        try:
            exit_code = collector.main([
                '--account-id', 'fixture-account-id',
                '--job-id', 'fixture-local-export-job',
                '--export-file', 'local-import.json',
            ])
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job

        self.assertEqual(exit_code, 1)
        self.assertEqual(jobs[-1]['type'], 'jiuyou-local-export')
        self.assertEqual(jobs[-1]['failureCode'], 'server_verification')
        self.assertNotIn('serverId', jobs[-1]['message'])

    def test_failed_local_export_before_group_read_reports_account_session_failure(self):
        jobs = []
        original_collect_live = collector.collect_live
        original_write_job = collector.write_job

        async def failing_collect_live(_args, _update):
            raise RuntimeError('未预期的运行时异常')

        collector.collect_live = failing_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        try:
            exit_code = collector.main([
                '--account-id', 'fixture-account-id',
                '--job-id', 'fixture-account-session-job',
                '--export-file', 'local-import.json',
            ])
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job

        self.assertEqual(exit_code, 1)
        self.assertEqual(jobs[-1]['failureCode'], 'game_session_error')
        self.assertEqual(
            jobs[-1]['message'],
            '账号库登录材料或游戏 WSS 会话未完成，采集已停止，请检查该账号和本机网络后稍后重试',
        )

    def test_failed_local_export_records_a_safe_last_stage_and_exception_type(self):
        jobs = []
        original_collect_live = collector.collect_live
        original_write_job = collector.write_job

        async def failing_collect_live(_args, update):
            update(54, '已读取妖盟战力 1/1')
            raise RuntimeError('private runtime detail')

        collector.collect_live = failing_collect_live
        collector.write_job = lambda _job_id, payload, **_kwargs: jobs.append(payload)
        try:
            exit_code = collector.main([
                '--account-id', 'private-account-id',
                '--job-id', 'safe-stage-job',
                '--export-file', 'local-import.json',
            ])
        finally:
            collector.collect_live = original_collect_live
            collector.write_job = original_write_job

        self.assertEqual(exit_code, 1)
        self.assertEqual(jobs[-1]['failureCode'], 'collection_runtime_error')
        self.assertEqual(jobs[-1]['failureStage'], 'member_power')
        self.assertEqual(jobs[-1]['failureType'], 'RuntimeError')
        self.assertEqual(jobs[-1]['progress'], 54)
        serialized = json.dumps(jobs[-1], ensure_ascii=False)
        self.assertNotIn('private runtime detail', serialized)

    def test_group_labels_are_scoped_to_each_game_type(self):
        labels = collector.build_group_labels([
            (2, 100002), (1, 100004), (2, 100001), (1, 100003),
        ])
        self.assertEqual(labels[(2, 100001)], '神威A')
        self.assertEqual(labels[(2, 100002)], '神威B')
        self.assertEqual(labels[(1, 100003)], '精锐A')
        self.assertEqual(labels[(1, 100004)], '精锐B')

    def test_final_group_labels_use_their_own_activity_names(self):
        labels = collector.build_group_labels([
            (3, 100101), (3, 100102), (4, 100201),
        ])
        self.assertEqual(labels[(3, 100101)], '群英对决A')
        self.assertEqual(labels[(3, 100102)], '群英对决B')
        self.assertEqual(labels[(4, 100201)], '巅峰对决')

    def test_capture_uses_primary_group_id_for_detected_zone_and_half(self):
        capture = collector.build_capture(
            {'gameType': 2, 'group': 400001},
            [{'gameType': 2, 'groupId': 400001, 'groupInfo': []}],
            {},
            {},
            captured_at=dt.datetime(2026, 8, 5, 12, tzinfo=collector.CHINA_TZ),
        )
        self.assertEqual(capture['zone'], 2)
        self.assertEqual(capture['half'], 'lower')
        self.assertEqual(capture['detectedZone'], 2)
        self.assertEqual(capture['detectedHalf'], 'lower')

    def test_capture_falls_back_to_a_successfully_read_group_when_base_group_is_missing(self):
        capture = collector.build_capture(
            {'gameType': 2, 'group': 0},
            [{'gameType': 2, 'groupId': 400001, 'groupInfo': []}],
            {},
            {},
            captured_at=dt.datetime(2026, 8, 5, 12, tzinfo=collector.CHINA_TZ),
        )

        self.assertEqual(capture['primaryGameType'], 2)
        self.assertEqual(capture['primaryGroupId'], 400001)
        self.assertEqual(capture['zone'], 2)
        self.assertEqual(capture['half'], 'lower')

    def test_capture_build_error_is_reported_without_raw_response_details(self):
        details = collector.safe_failure_details(collector.CaptureBuildError('private raw response'))

        self.assertEqual(details['code'], 'capture_build_error')
        self.assertNotIn('private raw response', details['message'])

    def test_local_export_write_error_is_reported_without_path_details(self):
        details = collector.safe_failure_details(collector.LocalExportWriteError('D:/private/export.json'))

        self.assertEqual(details['code'], 'local_export_write_error')
        self.assertNotIn('D:/private/export.json', details['message'])

    def test_event_schedule_stays_in_first_week_until_second_saturday(self):
        cases = [
            (dt.datetime(2026, 8, 1, 12, tzinfo=collector.CHINA_TZ), 1),
            (dt.datetime(2026, 8, 5, 12, tzinfo=collector.CHINA_TZ), 1),
            (dt.datetime(2026, 8, 7, 23, 59, tzinfo=collector.CHINA_TZ), 1),
            (dt.datetime(2026, 8, 8, 0, 0, tzinfo=collector.CHINA_TZ), 2),
            (dt.datetime(2026, 8, 29, 12, tzinfo=collector.CHINA_TZ), 4),
            (dt.datetime(2026, 8, 31, 12, tzinfo=collector.CHINA_TZ), 4),
            (dt.datetime(2026, 9, 10, 12, tzinfo=collector.CHINA_TZ), 1),
        ]
        for captured_at, expected_week in cases:
            with self.subTest(captured_at=captured_at):
                month, week = collector.event_schedule(captured_at)
                self.assertEqual(month, '2026-08' if captured_at.month == 8 else '2026-09')
                self.assertEqual(week, expected_week)

    def test_completed_week_cutoff_uses_china_time(self):
        saturday = dt.date(2026, 8, 1)
        before = dt.datetime.combine(saturday, dt.time(20, 59), tzinfo=collector.CHINA_TZ)
        at_cutoff = dt.datetime.combine(saturday, dt.time(21, 0), tzinfo=collector.CHINA_TZ)
        sunday = dt.datetime(2026, 8, 2, 10, 0, tzinfo=collector.CHINA_TZ)
        self.assertEqual(collector.completed_week_index(before), 0)
        self.assertEqual(collector.completed_week_index(at_cutoff), 1)
        self.assertEqual(collector.completed_week_index(sunday), 1)

    def test_capture_contains_strings_for_power_and_first_week_score_signal(self):
        capture = collector.build_capture(
            {
                'gameType': 2,
                'group': 100001,
                'gameTypeGroupDataArray': [
                    {'gameType': 2, 'groupIdArray': [100001]},
                ],
            },
            [{
                'gameType': 2,
                'groupId': 100001,
                'groupInfo': [{
                    'unionId': 3100010001,
                    'unionName': '测试盟',
                    'masterName': '测试盟主',
                    'rank': 1,
                }],
            }],
            {3100010001: {'unionRank': 1, 'unionScore': 12}},
            {3100010001: '123456789012345'},
            captured_at=dt.datetime(2026, 8, 5, 12, tzinfo=collector.CHINA_TZ),
            account_id='jiuyou-account-1',
        )
        self.assertEqual(capture['weekIndex'], 1)
        self.assertEqual(capture['accountId'], 'jiuyou-account-1')
        self.assertEqual(capture['resultWeekIndex'], 1)
        self.assertTrue(capture['hasSettledScores'])
        self.assertEqual(capture['groups'][0]['groupLabel'], '神威A')
        row = capture['groups'][0]['alliances'][0]
        self.assertEqual(row['power'], '123456789012345')
        self.assertEqual(row['score'], 12)

    def test_rank_snapshot_reads_beyond_top_100_and_stops_on_repeated_page(self):
        original = collector.holy.request_rank_list
        targets = [(1, 100001 + index) for index in range(9)]
        for repeated in (False, True):
            calls = []

            async def fake_request(ws, player, game_type, group_id, start, end, timeout, frames):
                calls.append((group_id, start, end))
                numbers = range(1, 101) if start == 1 or repeated else range(101, 109)
                return {'ret': 0, 'unionRankDataArray': [
                    {'unionId': rank, 'unionRank': rank, 'unionScore': 1} for rank in numbers
                ]}

            collector.holy.request_rank_list = fake_request
            try:
                ranks = asyncio.run(collector.collect_rank_snapshots(object(), 99, targets, 1, [], 0))
            finally:
                collector.holy.request_rank_list = original
            self.assertEqual(len(ranks), 100 if repeated else 108)
            self.assertIn((100001, 101, 108), calls)
            self.assertEqual(len(calls), 18)

    def test_rank_snapshot_requests_each_group_and_feeds_both_scores(self):
        calls = []
        original = collector.holy.request_rank_list

        async def fake_request_rank_list(ws, player_id, game_type, group_id, page, page_size, timeout, raw_frames):
            calls.append((game_type, group_id))
            start = 3100010001 if group_id == 100001 else 3100010101
            score = 11 if group_id == 100001 else 22
            return {
                'ret': 0,
                'unionRankDataArray': [
                    {'unionId': start + index, 'unionRank': index + 1, 'unionScore': score + index}
                    for index in range(12)
                ],
            }

        collector.holy.request_rank_list = fake_request_rank_list
        try:
            ranks = asyncio.run(collector.collect_rank_snapshots(
                object(),
                99,
                [(2, 100001), (2, 100002)],
                1.0,
                [],
                0,
            ))
        finally:
            collector.holy.request_rank_list = original

        self.assertEqual(calls, [(2, 100001), (2, 100002)])
        self.assertEqual(ranks[3100010001]['unionScore'], 11)
        self.assertEqual(ranks[3100010101]['unionScore'], 22)
        groups = []
        for group_id, start in ((100001, 3100010001), (100002, 3100010101)):
            groups.append({
                'gameType': 2,
                'groupId': group_id,
                'groupInfo': [
                    {
                        'unionId': start + index,
                        'unionName': f'测试盟{index + 1}',
                        'masterName': f'盟主{index + 1}',
                        'rank': index + 1,
                    }
                    for index in range(12)
                ],
            })
        capture = collector.build_capture(
            {'gameType': 2, 'group': 100001},
            groups,
            ranks,
            {},
            captured_at=dt.datetime(2026, 8, 5, 12, tzinfo=collector.CHINA_TZ),
        )
        self.assertEqual(capture['groups'][0]['alliances'][0]['score'], 11)
        self.assertEqual(capture['groups'][1]['alliances'][0]['score'], 22)
        rank_map = collector._build_rank_map(capture)
        self.assertEqual(rank_map['3100010001']['score'], 11)
        self.assertEqual(rank_map['3100010101']['score'], 22)

    def test_rank_map_keeps_every_returned_row_from_a_nonempty_short_group(self):
        capture = self._capture(week=2, result_week=1, scores=list(range(1, 13)))
        capture['groups'][0]['alliances'] = capture['groups'][0]['alliances'][:3]

        rank_map = collector._build_rank_map(capture)

        self.assertEqual(
            set(rank_map),
            {row['unionId'] for row in capture['groups'][0]['alliances']},
        )

    def test_first_week_score_delta_settles_to_12_through_1(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            baseline = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            current_scores = list(range(1, 13))
            incoming = self._capture(week=2, result_week=1, scores=current_scores)
            self._seed_json_captures(path, baseline)
            created, duplicate_id, summary = collector.save_capture(incoming, path, detailed=True)
            self.assertTrue(created)
            self.assertIsNone(duplicate_id)
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            target = saved['captures'][0]
            rows = target['groups'][0]['alliances']
            self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 13)))
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 0, -1)))
            self.assertEqual([row['score'] for row in rows], current_scores)
            self.assertEqual(target['status'], 'confirmed')
            self.assertEqual(target['publishedAt'], '2026-08-01T12:30:00Z')

    def test_first_week_post_match_capture_settles_without_saved_zero_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            incoming = self._capture(week=1, result_week=1, groups=[
                self._group(scores=list(range(1, 13))),
                self._group(
                    game_type=1, group_id=100003, tier='elite',
                    union_start=3100010101, scores=list(range(1, 13)),
                ),
            ])
            created, duplicate_id, summary = collector.save_capture(incoming, path, detailed=True)
            self.assertTrue(created)
            self.assertIsNone(duplicate_id)
            self.assertEqual(summary['settledGroupCount'], 2)
            saved = json.loads(path.read_text(encoding='utf-8'))
            for group in saved['captures'][0]['groups']:
                self.assertEqual(
                    [row['finalRank'] for row in group['alliances']],
                    list(range(12, 0, -1)),
                )

    def test_next_week_uses_cumulative_score_difference(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            previous = self._capture(week=1, result_week=0, scores=[0] * 12)
            next_baseline = self._capture(week=2, result_week=1, scores=list(range(1, 13)))
            next_baseline['id'] = 'week-2-baseline'
            next_baseline['createdAt'] = '2026-08-08T12:00:00Z'
            next_result = self._capture(week=3, result_week=2, scores=[(index + 1) * 2 for index in range(12)])
            self.assertEqual(collector.save_capture(previous, path), (True, None))
            self.assertEqual(collector.save_capture(next_baseline, path), (True, None))
            created, _, summary = collector.save_capture(next_result, path, detailed=True)
            self.assertTrue(created)
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            target = next(item for item in saved['captures'] if item['id'] == 'week-2-baseline')
            self.assertEqual([row['weeklyPoints'] for row in target['groups'][0]['alliances']], list(range(1, 13)))
            self.assertEqual([row['score'] for row in target['groups'][0]['alliances']], [(index + 1) * 2 for index in range(12)])

    def test_second_week_post_match_uses_previous_week_baseline_without_same_week_capture(self):
        """A first W2 result must settle its own capture from W1 totals."""
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            previous_scores = [100 + index for index in range(12)]
            weekly_points = list(range(1, 13))
            previous = self._capture(
                week=1,
                result_week=1,
                scores=previous_scores,
                status='confirmed',
            )
            post_match_scores = [
                previous_score + points
                for previous_score, points in zip(previous_scores, weekly_points)
            ]
            incoming = self._capture(
                week=2,
                result_week=2,
                scores=post_match_scores,
            )

            self.assertEqual(collector.save_capture(previous, path), (True, None))
            created, duplicate_id, summary = collector.save_capture(
                incoming,
                path,
                detailed=True,
            )

            self.assertTrue(created)
            self.assertIsNone(duplicate_id)
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            target = next(item for item in saved['captures'] if item['id'] == incoming['id'])
            rows = target['groups'][0]['alliances']
            self.assertEqual([row['weeklyPoints'] for row in rows], weekly_points)
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 0, -1)))
            self.assertEqual([row['score'] for row in rows], post_match_scores)
            self.assertNotIn('finalRank', saved['captures'][0]['groups'][0]['alliances'][0])

    def test_second_week_partial_unique_delta_subset_settles_returned_members(self):
        """A short game response can settle only the members it actually returned."""
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            previous_scores = [100] * 12
            previous = self._capture(
                week=1,
                result_week=1,
                scores=previous_scores,
                status='confirmed',
            )
            incoming = self._capture(
                week=2,
                result_week=2,
                scores=[100 + index for index in range(1, 13)],
            )
            incoming['groups'][0]['alliances'].pop()

            self.assertEqual(collector.save_capture(previous, path), (True, None))
            created, duplicate_id, summary = collector.save_capture(
                incoming,
                path,
                detailed=True,
            )

            self.assertTrue(created)
            self.assertIsNone(duplicate_id)
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            target = next(item for item in saved['captures'] if item['id'] == incoming['id'])
            rows = target['groups'][0]['alliances']
            self.assertEqual(len(rows), 11)
            self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 12)))
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 1, -1)))

    def test_second_week_settles_valid_members_when_one_delta_is_invalid(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            previous = self._capture(
                week=1,
                result_week=1,
                scores=[100] * 12,
                status='confirmed',
            )
            incoming_scores = [90] + list(range(102, 113))
            incoming = self._capture(
                week=2,
                result_week=2,
                scores=incoming_scores,
            )

            self.assertEqual(collector.save_capture(previous, path), (True, None))
            _, _, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            target = next(item for item in saved['captures'] if item['id'] == incoming['id'])
            rows = target['groups'][0]['alliances']
            self.assertNotIn('weeklyPoints', rows[0])
            self.assertNotIn('finalRank', rows[0])
            self.assertEqual([row['weeklyPoints'] for row in rows[1:]], list(range(2, 13)))
            self.assertEqual([row['finalRank'] for row in rows[1:]], list(range(11, 0, -1)))

    def test_second_week_missing_score_settles_only_other_unique_members(self):
        previous_scores = [100 + index for index in range(12)]
        missing_scores = [
            previous_score + index + 1
            for index, previous_score in enumerate(previous_scores)
        ]
        missing_scores[5] = None
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            previous = self._capture(
                week=1,
                result_week=1,
                scores=previous_scores,
                status='confirmed',
            )
            incoming = self._capture(
                week=2,
                result_week=2,
                scores=missing_scores,
            )
            collector.save_capture(previous, path)
            _, _, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            target = next(item for item in saved['captures'] if item['id'] == incoming['id'])
            rows = target['groups'][0]['alliances']
            self.assertNotIn('finalRank', rows[5])
            self.assertEqual(
                [row.get('weeklyPoints') for row in rows],
                [1, 2, 3, 4, 5, None, 7, 8, 9, 10, 11, 12],
            )

    def test_second_week_duplicate_deltas_do_not_settle(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            previous_scores = [100 + index for index in range(12)]
            previous = self._capture(
                week=1,
                result_week=1,
                scores=previous_scores,
                status='confirmed',
            )
            incoming = self._capture(
                week=2,
                result_week=2,
                scores=[previous_score + 1 for previous_score in previous_scores],
            )
            collector.save_capture(previous, path)
            _, _, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertEqual(summary['settledGroupCount'], 0)
            saved = json.loads(path.read_text(encoding='utf-8'))
            target = next(item for item in saved['captures'] if item['id'] == incoming['id'])
            self.assertTrue(all('finalRank' not in row for row in target['groups'][0]['alliances']))

    def test_second_week_prefers_a_valid_same_week_pre_match_baseline(self):
        """A precise W2 pre-match capture wins over the older W1 snapshot."""
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            previous_scores = [100 + index for index in range(12)]
            pre_match_scores = [previous_score + 5 for previous_score in previous_scores]
            weekly_points = list(range(1, 13))
            pre_match = self._capture(
                week=2,
                result_week=1,
                scores=pre_match_scores,
                status='confirmed',
            )
            incoming = self._capture(
                week=3,
                result_week=2,
                scores=[
                    baseline + points
                    for baseline, points in zip(pre_match_scores, weekly_points)
                ],
            )

            collector.save_capture(
                self._capture(
                    week=1,
                    result_week=1,
                    scores=previous_scores,
                    status='confirmed',
                ),
                path,
            )
            collector.save_capture(pre_match, path)
            _, _, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            target = next(item for item in saved['captures'] if item['id'] == pre_match['id'])
            self.assertEqual(
                [row['weeklyPoints'] for row in target['groups'][0]['alliances']],
                weekly_points,
            )

    def test_duplicate_pre_match_capture_keeps_file_byte_for_byte(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            first = self._capture(week=1, result_week=0, scores=[0] * 12)
            duplicate = self._capture(week=1, result_week=0, scores=[0] * 12)
            duplicate['id'] = 'different-id'
            duplicate['createdAt'] = '2026-08-01T12:01:00Z'
            self.assertEqual(collector.save_capture(first, path), (True, None))
            before = path.read_bytes()
            self.assertEqual(collector.save_capture(duplicate, path), (False, first['id']))
            self.assertEqual(path.read_bytes(), before)

    def test_sqlite_duplicate_merges_scores_but_preserves_review_publish_and_factions(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            os.environ['XDDQ_JIUYOU_DB'] = str(pathlib.Path(tmp) / 'jiuyou.sqlite3')
            path = pathlib.Path(tmp) / 'legacy-captures.json'
            existing = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            existing['groups'][0]['factions'] = [{
                'label': '保留阵营',
                'unionIds': [existing['groups'][0]['alliances'][0]['unionId']],
                'neutral': False,
            }]
            incoming = self._capture(week=1, result_week=0, scores=list(range(1, 13)))
            incoming['id'] = 'incoming-not-stored'
            incoming['status'] = 'pending_review'
            incoming['reviewedAt'] = None
            incoming['publishedAt'] = None
            incoming['groups'][0]['factions'] = [{
                'label': '不得覆盖阵营',
                'unionIds': [incoming['groups'][0]['alliances'][1]['unionId']],
                'neutral': True,
            }]
            self._seed_sqlite_capture(pathlib.Path(os.environ['XDDQ_JIUYOU_DB']), existing)

            created, duplicate_id, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertFalse(created)
            self.assertEqual(duplicate_id, existing['id'])
            self.assertEqual(summary['scoreUpdateCount'], 12)
            self.assertEqual(summary['settledGroupCount'], 0)
            self.assertFalse(path.exists())
            conn = sqlite3.connect(os.environ['XDDQ_JIUYOU_DB'])
            try:
                row_count = conn.execute('SELECT COUNT(*) FROM jiuyou_captures').fetchone()[0]
                payload = json.loads(conn.execute(
                    'SELECT payload FROM jiuyou_captures WHERE id = ?',
                    (existing['id'],),
                ).fetchone()[0])
                metadata = conn.execute('''
                    SELECT status, published_at FROM jiuyou_captures WHERE id = ?
                ''', (existing['id'],)).fetchone()
            finally:
                conn.close()
            self.assertEqual(row_count, 1)
            self.assertEqual(metadata, ('confirmed', existing['publishedAt']))
            self.assertEqual(payload['status'], 'confirmed')
            self.assertEqual(payload['reviewedAt'], existing['reviewedAt'])
            self.assertEqual(payload['publishedAt'], existing['publishedAt'])
            self.assertEqual(payload['groups'][0]['factions'], existing['groups'][0]['factions'])
            self.assertEqual(
                [row['score'] for row in payload['groups'][0]['alliances']],
                list(range(1, 13)),
            )

    def test_sqlite_targeted_settlement_persists_final_rank_and_weekly_points(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            os.environ['XDDQ_JIUYOU_DB'] = str(pathlib.Path(tmp) / 'jiuyou.sqlite3')
            path = pathlib.Path(tmp) / 'legacy-captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            self._seed_sqlite_capture(pathlib.Path(os.environ['XDDQ_JIUYOU_DB']), target)
            incoming = self._capture(week=2, result_week=1, scores=list(range(1, 13)))

            summary = collector.settle_capture(target['id'], incoming, path)

            self.assertTrue(summary['updated'])
            self.assertEqual(summary['settledGroupCount'], 1)
            self.assertFalse(path.exists())
            conn = sqlite3.connect(os.environ['XDDQ_JIUYOU_DB'])
            try:
                payload = json.loads(conn.execute(
                    'SELECT payload FROM jiuyou_captures WHERE id = ?',
                    (target['id'],),
                ).fetchone()[0])
            finally:
                conn.close()
            rows = payload['groups'][0]['alliances']
            self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 13)))
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 0, -1)))

    def test_missing_or_blank_sqlite_env_keeps_legacy_json_store(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            os.environ['XDDQ_JIUYOU_DB'] = ''
            path = pathlib.Path(tmp) / 'captures.json'
            capture = self._capture(week=1, result_week=0)

            self.assertEqual(collector.save_capture(capture, path), (True, None))

            self.assertTrue(path.is_file())
            saved = json.loads(path.read_text(encoding='utf-8'))
            self.assertEqual(saved['captures'][0]['id'], capture['id'])
            self.assertFalse((path.parent / 'jiuyou.sqlite3').exists())

    def test_legacy_second_week_label_is_deduplicated_as_first_week(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            legacy = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            legacy['weekIndex'] = 2
            legacy['createdAt'] = '2026-08-05T12:00:00Z'
            incoming = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
            incoming['id'] = 'incoming-correct-week'
            incoming['createdAt'] = '2026-08-06T12:00:00Z'
            self._seed_json_captures(path, legacy)
            created, duplicate_id, _summary = collector.save_capture(incoming, path, detailed=True)
            self.assertFalse(created)
            self.assertEqual(duplicate_id, legacy['id'])
            saved = json.loads(path.read_text(encoding='utf-8'))
            self.assertEqual(len(saved['captures']), 1)
            self.assertEqual(saved['captures'][0]['weekIndex'], 1)
            self.assertEqual(saved['captures'][0]['status'], 'confirmed')

    def test_duplicate_score_delta_does_not_settle(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            baseline = self._capture(week=1, result_week=0, scores=[0] * 12)
            incoming = self._capture(week=2, result_week=1, scores=[1] * 12)
            collector.save_capture(baseline, path)
            _, _, summary = collector.save_capture(incoming, path, detailed=True)
            self.assertEqual(summary['settledGroupCount'], 0)
            saved = json.loads(path.read_text(encoding='utf-8'))
            self.assertNotIn('finalRank', saved['captures'][0]['groups'][0]['alliances'][0])

    def test_divine_and_elite_groups_are_both_settled(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            baseline = self._capture(week=1, result_week=0, groups=[
                self._group(scores=[0] * 12),
                self._group(
                    game_type=1, group_id=100003, tier='elite',
                    union_start=3100010101, scores=[0] * 12,
                ),
            ])
            incoming = self._capture(week=2, result_week=1, groups=[
                self._group(scores=list(range(1, 13))),
                self._group(
                    game_type=1, group_id=100003, tier='elite',
                    union_start=3100010101, scores=list(range(1, 13)),
                ),
            ])
            collector.save_capture(baseline, path)
            _, _, summary = collector.save_capture(incoming, path, detailed=True)
            self.assertEqual(summary['settledGroupCount'], 2)
            saved = json.loads(path.read_text(encoding='utf-8'))
            for group in saved['captures'][0]['groups']:
                self.assertTrue(all('finalRank' in row for row in group['alliances']))
                self.assertEqual(
                    [row['finalRank'] for row in group['alliances']],
                    list(range(12, 0, -1)),
                )

    def test_new_week_append_settles_previous_week_without_replacing_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            baseline = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            incoming = self._capture(week=2, result_week=1, scores=list(range(1, 13)))
            collector.save_capture(baseline, path)
            created, _, summary = collector.save_capture(incoming, path, detailed=True)
            self.assertTrue(created)
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            self.assertEqual(len(saved['captures']), 2)
            self.assertEqual(saved['captures'][0]['id'], baseline['id'])
            self.assertEqual(saved['captures'][1]['id'], incoming['id'])

    def test_multiple_divine_groups_settle_from_one_union_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            baseline = self._capture(
                week=1,
                result_week=0,
                groups=[
                    self._group(group_id=100001, union_start=3100010001, label='神威A'),
                    self._group(group_id=100002, union_start=3100010101, label='神威B'),
                ],
            )
            incoming = self._capture(
                week=2,
                result_week=1,
                groups=[
                    # The game has re-assigned group ids; only union ids are
                    # stable enough to connect the score snapshot.
                    self._group(group_id=100101, union_start=3100010101, scores=list(range(1, 13)), label='神威A'),
                    self._group(group_id=100102, union_start=3100010001, scores=list(range(1, 13)), label='神威B'),
                ],
            )
            collector.save_capture(baseline, path)
            _, _, summary = collector.save_capture(incoming, path, detailed=True)
            self.assertEqual(summary['settledGroupCount'], 2)
            saved = json.loads(path.read_text(encoding='utf-8'))
            for group in saved['captures'][0]['groups']:
                self.assertEqual([row['weeklyPoints'] for row in group['alliances']], list(range(1, 13)))

    def test_cross_week_reassigned_members_use_union_id_mapping(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            baseline = self._capture(
                week=2,
                result_week=1,
                scores=list(range(1, 13)),
            )
            current_group = self._group(
                game_type=2,
                group_id=100999,
                scores=list(range(1, 13)),
                union_start=3100010001,
            )
            # Re-order the current group, while keeping each union's score
            # attached to its own row.  Group identity and row order are both
            # intentionally different from the saved target.
            current_group['alliances'].reverse()
            for row in current_group['alliances']:
                row['score'] = 2 * (int(row['unionId']) - 3100010000)
            incoming = self._capture(week=3, result_week=2, groups=[current_group])
            collector.save_capture(baseline, path)
            _, _, summary = collector.save_capture(incoming, path, detailed=True)
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            rows = saved['captures'][0]['groups'][0]['alliances']
            self.assertEqual({row['weeklyPoints'] for row in rows}, set(range(1, 13)))

    def test_same_week_post_match_duplicate_settles_existing_capture(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            pre_match = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            post_match = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
            self._seed_json_captures(path, pre_match)
            created, duplicate_id, summary = collector.save_capture(post_match, path, detailed=True)
            self.assertFalse(created)
            self.assertEqual(duplicate_id, pre_match['id'])
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            self.assertEqual(len(saved['captures']), 1)
            self.assertEqual(saved['captures'][0]['status'], 'confirmed')
            self.assertTrue(all(row.get('finalRank') for row in saved['captures'][0]['groups'][0]['alliances']))

    def test_duplicate_partial_group_appends_safe_row_and_settles_first_week(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            target_group = target['groups'][0]
            target_group['alliances'] = target_group['alliances'][:11]
            target_group['alliances'][0]['name'] = '审核时的旧名称'
            target_group['alliances'][0]['leaderName'] = '审核时的旧盟主'
            target_group['alliances'][0]['power'] = None
            target_group['factions'] = [{
                'label': '已审核阵营',
                'unionIds': [target_group['alliances'][0]['unionId']],
                'neutral': False,
            }]
            incoming = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
            incoming['groups'][0]['alliances'][0]['name'] = '采集时的新名称'
            incoming['groups'][0]['alliances'][0]['leaderName'] = '采集时的新盟主'
            incoming['groups'][0]['alliances'][0]['power'] = '补充战力'

            self._seed_json_captures(path, target)
            created, duplicate_id, summary = collector.save_capture(
                incoming, path, detailed=True,
            )

            self.assertFalse(created)
            self.assertEqual(duplicate_id, target['id'])
            self.assertEqual(summary['scoreUpdateCount'], 12)
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            saved_capture = saved['captures'][0]
            saved_group = saved_capture['groups'][0]
            self.assertEqual(len(saved_group['alliances']), 12)
            self.assertEqual(
                [row['score'] for row in saved_group['alliances']],
                list(range(1, 13)),
            )
            self.assertEqual(
                [row['weeklyPoints'] for row in saved_group['alliances']],
                list(range(1, 13)),
            )
            self.assertEqual(
                [row['finalRank'] for row in saved_group['alliances']],
                list(range(12, 0, -1)),
            )
            self.assertEqual(saved_group['alliances'][0]['name'], '审核时的旧名称')
            self.assertEqual(saved_group['alliances'][0]['leaderName'], '审核时的旧盟主')
            self.assertEqual(saved_group['alliances'][0]['power'], '补充战力')
            self.assertEqual(saved_group['factions'], target_group['factions'])
            self.assertEqual(saved_capture['status'], 'confirmed')
            self.assertEqual(saved_capture['publishedAt'], target['publishedAt'])

    def test_conflicting_seed_keeps_old_row_and_blocks_settlement(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            incoming = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
            # The same union is now claiming another seat, which also creates
            # an ambiguous incoming seed.  Neither row may be rewritten or
            # used to turn the otherwise complete group into a settlement.
            incoming['groups'][0]['alliances'][0]['seedRank'] = 2

            self.assertEqual(collector.save_capture(target, path), (True, None))
            _, duplicate_id, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertEqual(duplicate_id, target['id'])
            self.assertEqual(summary['settledGroupCount'], 0)
            saved = json.loads(path.read_text(encoding='utf-8'))
            rows = saved['captures'][0]['groups'][0]['alliances']
            self.assertEqual(len(rows), 12)
            self.assertEqual(rows[0]['seedRank'], 1)
            self.assertEqual(rows[0]['score'], 0)
            self.assertEqual(rows[1]['seedRank'], 2)
            self.assertEqual(rows[1]['score'], 0)
            self.assertTrue(all('finalRank' not in row for row in rows))

    def test_duplicate_same_member_set_with_reordered_seed_registers_source_without_touching_public_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            target['accountId'] = 'original-owner'
            target['groups'][0]['alliances'][0]['name'] = '审核保留名称'
            target['groups'][0]['alliances'][0]['power'] = 'reviewed-power'
            target['groups'][0]['factions'] = [{
                'label': '保留阵营',
                'unionIds': [target['groups'][0]['alliances'][0]['unionId']],
                'neutral': False,
            }]
            incoming = self._capture(week=1, result_week=0, scores=[0] * 12)
            incoming['id'] = 'reordered-duplicate'
            incoming['accountId'] = 'reordered-source'
            for row in incoming['groups'][0]['alliances']:
                row['seedRank'] = 13 - row['seedRank']
            self._seed_json_captures(path, target)

            created, duplicate_id, summary = collector.save_capture(
                incoming, path, detailed=True,
            )

            self.assertFalse(created)
            self.assertEqual(duplicate_id, target['id'])
            self.assertEqual(summary['settlementSourceRegistrationCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))['captures'][0]
            self.assertEqual(saved['accountId'], 'original-owner')
            self.assertEqual(saved['settlementAccountIds'], ['reordered-source'])
            self.assertEqual(saved['status'], 'confirmed')
            self.assertEqual(saved['reviewedAt'], target['reviewedAt'])
            self.assertEqual(saved['publishedAt'], target['publishedAt'])
            self.assertEqual(saved['groups'][0]['factions'], target['groups'][0]['factions'])
            self.assertEqual(saved['groups'][0]['alliances'][0]['seedRank'], 1)
            self.assertEqual(saved['groups'][0]['alliances'][0]['name'], '审核保留名称')
            self.assertEqual(saved['groups'][0]['alliances'][0]['power'], 'reviewed-power')

    def test_reordered_seed_targeted_settlement_aligns_only_a_copy_and_keeps_target_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            target['accountId'] = 'original-owner'
            target['groups'][0]['alliances'][0]['name'] = '审核保留名称'
            target['groups'][0]['alliances'][0]['power'] = 'reviewed-power'
            target['groups'][0]['factions'] = [{
                'label': '保留阵营',
                'unionIds': [target['groups'][0]['alliances'][0]['unionId']],
                'neutral': False,
            }]
            target_seed_by_union = {
                row['unionId']: row['seedRank']
                for row in target['groups'][0]['alliances']
            }
            target_public_snapshot = copy.deepcopy(target)
            incoming = self._capture(week=2, result_week=1, scores=list(range(1, 13)))
            incoming['accountId'] = 'reordered-settlement-source'
            for row in incoming['groups'][0]['alliances']:
                row['seedRank'] = 13 - row['seedRank']
            incoming_before = copy.deepcopy(incoming)
            self._seed_json_captures(path, target)

            summary = collector.settle_capture(target['id'], incoming, path)

            self.assertEqual(summary['settlementState'], 'settled')
            self.assertEqual(summary['fullySettledGroupCount'], 1)
            self.assertEqual(summary['settledGroupCount'], 1)
            self.assertEqual(incoming, incoming_before)
            saved = json.loads(path.read_text(encoding='utf-8'))['captures'][0]
            self.assertEqual(saved['accountId'], 'original-owner')
            self.assertEqual(saved['settlementAccountIds'], ['reordered-settlement-source'])
            self.assertEqual(saved['status'], target_public_snapshot['status'])
            self.assertEqual(saved['reviewedAt'], target_public_snapshot['reviewedAt'])
            self.assertEqual(saved['publishedAt'], target_public_snapshot['publishedAt'])
            self.assertEqual(saved['groups'][0]['factions'], target_public_snapshot['groups'][0]['factions'])
            rows = saved['groups'][0]['alliances']
            self.assertEqual(
                {row['unionId']: row['seedRank'] for row in rows},
                target_seed_by_union,
            )
            self.assertEqual(rows[0]['name'], '审核保留名称')
            self.assertEqual(rows[0]['power'], 'reviewed-power')
            self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 13)))
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 0, -1)))

    def test_reordered_seed_same_eleven_members_settles_without_twelve_member_threshold(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            target['groups'][0]['alliances'] = target['groups'][0]['alliances'][:11]
            incoming = self._capture(week=2, result_week=1, scores=list(range(1, 13)))
            incoming['groups'][0]['alliances'] = incoming['groups'][0]['alliances'][:11]
            for row in incoming['groups'][0]['alliances']:
                row['seedRank'] = 12 - row['seedRank']
            self._seed_json_captures(path, target)

            summary = collector.settle_capture(target['id'], incoming, path)

            self.assertEqual(summary['settlementState'], 'settled')
            self.assertEqual(summary['fullySettledGroupCount'], 1)
            self.assertEqual(summary['partialSettlementGroupCount'], 0)
            saved = json.loads(path.read_text(encoding='utf-8'))['captures'][0]
            rows = saved['groups'][0]['alliances']
            self.assertEqual(len(rows), 11)
            self.assertEqual(sum('finalRank' in row for row in rows), 11)
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 1, -1)))

    def test_cross_group_duplicate_union_is_not_accepted_by_reordered_seed_match(self):
        target = self._capture(week=1, result_week=0)
        source = self._capture(week=1, result_week=0)
        source_group = source['groups'][0]
        for row in source_group['alliances']:
            row['seedRank'] = 13 - row['seedRank']
        duplicate_group = copy.deepcopy(source_group)
        duplicate_group['groupId'] = 100002
        duplicate_group['alliances'] = [copy.deepcopy(duplicate_group['alliances'][0])]
        source['groups'].append(duplicate_group)

        self.assertTrue(collector._reliable_group_identity_match(
            target['groups'][0], source_group,
        ))
        self.assertFalse(collector._reliable_capture_group_match(
            target, target['groups'][0], source, source_group,
        ))

    def test_targeted_settlement_updates_only_the_requested_capture(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            incoming = self._capture(week=2, result_week=1, scores=list(range(1, 13)))
            self.assertEqual(collector.save_capture(target, path), (True, None))

            summary = collector.settle_capture(target['id'], incoming, path)

            self.assertTrue(summary['updated'])
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            self.assertEqual(len(saved['captures']), 1)
            rows = saved['captures'][0]['groups'][0]['alliances']
            self.assertEqual([row['score'] for row in rows], list(range(1, 13)))
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 0, -1)))

    def test_targeted_first_week_settlement_uses_zero_for_group_only_null_scores_and_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(
                week=1, result_week=0, scores=[None] * 12, status='confirmed',
            )
            target['accountId'] = 'original-import-owner'
            target['hasSettledScores'] = False
            incoming = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
            incoming['accountId'] = 'settlement-source-1'
            self._seed_json_captures(path, target)

            first = collector.settle_capture(target['id'], incoming, path)
            saved = json.loads(path.read_text(encoding='utf-8'))['captures'][0]
            rows = saved['groups'][0]['alliances']
            self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 13)))
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 0, -1)))
            self.assertEqual(saved['accountId'], 'original-import-owner')
            self.assertEqual(saved['settlementAccountIds'], ['settlement-source-1'])
            self.assertEqual(first['settlementState'], 'settled')
            self.assertEqual(first['fullySettledGroupCount'], 1)

            before_retry = path.read_bytes()
            second = collector.settle_capture(target['id'], incoming, path)
            self.assertEqual(second['settlementState'], 'settled')
            self.assertEqual(second['settledGroupCount'], 0)
            self.assertFalse(second['updated'])
            self.assertEqual(path.read_bytes(), before_retry)

    def test_duplicate_capture_registers_new_source_without_overwriting_reviewed_fields(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(
                week=1, result_week=0, scores=[None] * 12, status='confirmed',
            )
            target['accountId'] = 'original-owner'
            target['groups'][0]['factions'] = [{
                'label': 'reviewed-faction',
                'unionIds': [target['groups'][0]['alliances'][0]['unionId']],
                'neutral': False,
            }]
            target['groups'][0]['alliances'][0]['power'] = 'reviewed-power'
            incoming = self._capture(week=1, result_week=0, scores=[None] * 12)
            incoming['id'] = 'duplicate-import'
            incoming['accountId'] = 'new-settlement-source'
            self._seed_json_captures(path, target)

            created, duplicate_id, summary = collector.save_capture(
                incoming, path, detailed=True,
            )
            self.assertFalse(created)
            self.assertEqual(duplicate_id, target['id'])
            self.assertEqual(summary['settlementSourceRegistrationCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))['captures'][0]
            self.assertEqual(saved['accountId'], 'original-owner')
            self.assertEqual(saved['settlementAccountIds'], ['new-settlement-source'])
            self.assertEqual(saved['status'], 'confirmed')
            self.assertEqual(saved['reviewedAt'], target['reviewedAt'])
            self.assertEqual(saved['publishedAt'], target['publishedAt'])
            self.assertEqual(saved['groups'][0]['factions'], target['groups'][0]['factions'])
            self.assertEqual(saved['groups'][0]['alliances'][0]['power'], 'reviewed-power')

            before_retry = path.read_bytes()
            _created, _duplicate_id, repeated = collector.save_capture(
                incoming, path, detailed=True,
            )
            self.assertFalse(repeated['updated'])
            self.assertEqual(repeated['settlementSourceRegistrationCount'], 0)
            self.assertEqual(path.read_bytes(), before_retry)

    def test_targeted_settlement_rejects_wrong_month_week_group_and_identity_conflict_without_mutation(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[None] * 12)
            self._seed_json_captures(path, target)
            cases = []
            wrong_month = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
            wrong_month['eventMonth'] = '2026-09'
            cases.append(('month', wrong_month))
            wrong_week = self._capture(week=2, result_week=2, scores=list(range(1, 13)))
            cases.append(('week', wrong_week))
            wrong_group = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
            wrong_group['groups'][0]['groupId'] = 100002
            cases.append(('group', wrong_group))
            conflict = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
            conflict['groups'][0]['alliances'].pop()
            conflict['groups'][0]['alliances'][0]['seedRank'] = 12
            cases.append(('identity', conflict))

            for _name, incoming in cases:
                before = path.read_bytes()
                with self.assertRaises(ValueError):
                    collector.settle_capture(target['id'], incoming, path)
                self.assertEqual(path.read_bytes(), before)

    def test_targeted_settlement_warnings_explain_baseline_data_delta_and_identity_gaps(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)

            no_baseline_path = root / 'no-baseline.json'
            no_baseline = self._capture(week=2, result_week=0, scores=[None] * 12)
            no_baseline_input = self._capture(week=2, result_week=2, scores=list(range(1, 13)))
            self._seed_json_captures(no_baseline_path, no_baseline)
            no_baseline_summary = collector.settle_capture(
                no_baseline['id'], no_baseline_input, no_baseline_path,
            )
            self.assertEqual(no_baseline_summary['settlementState'], 'unsettled')
            self.assertEqual(no_baseline_summary['settlementWarnings'][0]['code'], 'missing_baseline')

            no_delta_path = root / 'no-delta.json'
            no_delta = self._capture(week=1, result_week=0, scores=[0] * 12)
            no_delta_input = self._capture(week=1, result_week=1, scores=[0] * 12)
            self._seed_json_captures(no_delta_path, no_delta)
            no_delta_summary = collector.settle_capture(
                no_delta['id'], no_delta_input, no_delta_path,
            )
            self.assertEqual(no_delta_summary['settlementState'], 'unsettled')
            self.assertEqual(no_delta_summary['settlementWarnings'][0]['code'], 'no_valid_score_delta')
            no_delta_before_retry = no_delta_path.read_bytes()
            no_delta_retry = collector.settle_capture(
                no_delta['id'], no_delta_input, no_delta_path,
            )
            self.assertEqual(no_delta_retry['settlementState'], 'unsettled')
            self.assertFalse(no_delta_retry['updated'])
            self.assertEqual(no_delta_path.read_bytes(), no_delta_before_retry)

            incomplete_path = root / 'incomplete.json'
            incomplete = self._capture(week=1, result_week=0, scores=[0] * 12)
            incomplete_input = self._capture(week=1, result_week=1, scores=list(range(1, 13)))
            incomplete_input['groups'][0]['alliances'].pop()
            self._seed_json_captures(incomplete_path, incomplete)
            incomplete_summary = collector.settle_capture(
                incomplete['id'], incomplete_input, incomplete_path,
            )
            self.assertEqual(incomplete_summary['settlementState'], 'partial')
            self.assertEqual(incomplete_summary['settlementWarnings'][0]['code'], 'incomplete_result_data')
            incomplete_before_retry = incomplete_path.read_bytes()
            incomplete_retry = collector.settle_capture(
                incomplete['id'], incomplete_input, incomplete_path,
            )
            self.assertEqual(incomplete_retry['settlementState'], 'partial')
            self.assertFalse(incomplete_retry['updated'])
            self.assertEqual(incomplete_path.read_bytes(), incomplete_before_retry)

            identity_path = root / 'identity-conflict.json'
            first_group = self._group(group_id=100001, scores=[0] * 12)
            second_group = self._group(
                game_type=1, group_id=100002, tier='elite',
                union_start=3100020001, scores=[0] * 12,
            )
            identity_target = self._capture(
                week=1, result_week=0, scores=None, groups=[first_group, second_group],
            )
            identity_input = self._capture(
                week=1, result_week=1, scores=None,
                groups=[
                    self._group(group_id=100001, scores=list(range(1, 13))),
                    self._group(
                        game_type=1, group_id=100002, tier='elite',
                        union_start=3100020001, scores=list(range(1, 13)),
                    ),
                ],
            )
            identity_input['groups'][1]['alliances'].pop()
            identity_input['groups'][1]['alliances'][0]['seedRank'] = 12
            self._seed_json_captures(identity_path, identity_target)
            identity_summary = collector.settle_capture(
                identity_target['id'], identity_input, identity_path,
            )
            saved = json.loads(identity_path.read_text(encoding='utf-8'))['captures'][0]
            self.assertEqual(identity_summary['settlementState'], 'partial')
            self.assertEqual(
                next(row['code'] for row in identity_summary['settlementWarnings']
                     if row['groupId'] == 100002),
                'identity_conflict',
            )
            self.assertTrue(all(
                'finalRank' not in row for row in saved['groups'][1]['alliances']
            ))

    def test_settlement_summary_distinguishes_whole_partial_unsettled_and_caps_warnings(self):
        full = self._group()
        for index, row in enumerate(full['alliances'], 1):
            row['finalRank'] = index
        partial = self._group(group_id=100002)
        for index, row in enumerate(partial['alliances'][:3], 1):
            row['finalRank'] = index
        pending = self._group(group_id=100003)
        whole = collector.settlement_summary([{'groups': [copy.deepcopy(full)]}])
        self.assertEqual(whole['settlementState'], 'settled')
        self.assertEqual(whole['fullySettledGroupCount'], 1)
        self.assertEqual(whole['settlementWarnings'], [])

        mixed = collector.settlement_summary([{'groups': [full, partial, pending]}])
        self.assertEqual(mixed['settlementState'], 'partial')
        self.assertEqual(mixed['fullySettledGroupCount'], 1)
        self.assertEqual(mixed['partialSettlementGroupCount'], 1)
        self.assertEqual(mixed['pendingSettlementGroupCount'], 1)
        self.assertEqual(
            [warning['code'] for warning in mixed['settlementWarnings']],
            ['partial_final_rank', 'final_rank_missing'],
        )
        unsettled = collector.settlement_summary([{'groups': [pending]}])
        self.assertEqual(unsettled['settlementState'], 'unsettled')

        malformed = copy.deepcopy(full)
        malformed['alliances'][0] = None
        malformed_summary = collector.settlement_summary([{'groups': [malformed]}])
        self.assertEqual(malformed_summary['settlementState'], 'partial')
        self.assertEqual(malformed_summary['fullySettledGroupCount'], 0)

        many = [self._group(group_id=200001 + index) for index in range(30)]
        bounded = collector.settlement_summary([{'groups': many}])
        self.assertEqual(len(bounded['settlementWarnings']), 24)
        self.assertTrue(all(set(row) == {'gameType', 'groupId', 'code'} for row in bounded['settlementWarnings']))

    def test_settlement_accepts_any_nonempty_roster_with_unique_valid_ranks(self):
        cases = [
            (1, [1.0]),
            (1, [12]),
            (8, [1, 3, 4, 6, 7, 9, 10, 12]),
            (11, list(range(1, 12))),
            (12, list(range(12, 0, -1))),
        ]
        for row_count, final_ranks in cases:
            with self.subTest(row_count=row_count, final_ranks=final_ranks):
                group = self._group()
                group['alliances'] = group['alliances'][:row_count]
                for row, final_rank in zip(group['alliances'], final_ranks):
                    row['finalRank'] = final_rank

                summary = collector.settlement_summary([{'groups': [group]}])

                self.assertEqual(summary['settlementState'], 'settled')
                self.assertEqual(summary['fullySettledGroupCount'], 1)
                self.assertEqual(summary['partialSettlementGroupCount'], 0)
                self.assertEqual(summary['pendingSettlementGroupCount'], 0)
                self.assertEqual(summary['settlementWarnings'], [])
                job_fields = collector.settlement_job_fields(summary)
                self.assertEqual(job_fields['settlementState'], 'settled')
                self.assertEqual(
                    collector.settlement_status_message(summary), '完整结算1个分组'
                )

    def test_settlement_rejects_fractional_nonfinite_and_boolean_final_ranks(self):
        invalid_ranks = [1.5, float('nan'), float('inf'), True]
        for final_rank in invalid_ranks:
            with self.subTest(final_rank=final_rank):
                group = self._group()
                group['alliances'] = group['alliances'][:1]
                group['alliances'][0]['finalRank'] = final_rank

                summary = collector.settlement_summary([{'groups': [group]}])

                self.assertNotEqual(summary['settlementState'], 'settled')
                self.assertEqual(summary['fullySettledGroupCount'], 0)

    def test_short_roster_still_needs_unique_union_ids_and_valid_unique_final_ranks(self):
        def one_group(rows):
            return {'groups': [{'gameType': 2, 'groupId': 100001, 'alliances': rows}]}

        valid_row = {'unionId': '3100010001', 'finalRank': 1}
        cases = [
            ([], 'unsettled', 0, 'final_rank_missing'),
            ([{'unionId': '3100010001'}], 'unsettled', 0, 'final_rank_missing'),
            ([{'unionId': '3100010001', 'finalRank': 13}], 'unsettled', 0, 'invalid_final_rank'),
            ([valid_row, {'unionId': '3100010002', 'finalRank': 1}], 'partial', 1, 'partial_final_rank'),
            ([valid_row, {'unionId': '', 'finalRank': 2}], 'partial', 1, 'partial_final_rank'),
            ([valid_row, {'unionId': '   ', 'finalRank': 2}], 'partial', 1, 'partial_final_rank'),
            ([valid_row, {'unionId': '3100010001', 'finalRank': 2}], 'partial', 1, 'partial_final_rank'),
            ([valid_row, {'unionId': ' 3100010001 ', 'finalRank': 2}], 'partial', 1, 'partial_final_rank'),
            ([valid_row, None], 'partial', 1, 'partial_final_rank'),
        ]
        for rows, expected_state, expected_partial_count, expected_code in cases:
            with self.subTest(rows=rows):
                summary = collector.settlement_summary([one_group(rows)])
                self.assertEqual(summary['settlementState'], expected_state)
                self.assertEqual(summary['fullySettledGroupCount'], 0)
                self.assertEqual(summary['partialSettlementGroupCount'], expected_partial_count)
                self.assertEqual(summary['settlementWarnings'][0]['code'], expected_code)

    def test_settlement_account_ids_are_safe_bounded_and_excluded_from_local_import(self):
        target = {'accountId': 'original-owner'}
        values = [f'account-{index}' for index in range(35)]
        target['settlementAccountIds'] = values
        self.assertTrue(collector._register_settlement_source(target, ' fresh-account '))
        self.assertEqual(target['accountId'], 'original-owner')
        self.assertEqual(len(target['settlementAccountIds']), 32)
        self.assertEqual(target['settlementAccountIds'][-1], 'fresh-account')
        self.assertEqual(target['settlementAccountIds'][:2], ['account-4', 'account-5'])
        self.assertFalse(collector._register_settlement_source(target, 'fresh-account'))
        self.assertFalse(collector._register_settlement_source(target, 7))
        self.assertFalse(collector._register_settlement_source(target, 'bad\x00account'))
        self.assertFalse(collector._register_settlement_source(target, 'bad\n'))
        self.assertFalse(collector._register_settlement_source(target, 'x' * 129))

        capture = self._capture(week=1, result_week=0)
        capture['accountId'] = 'internal-owner'
        capture['settlementAccountIds'] = ['settlement-source']
        package = collector.build_local_import_package(capture)
        serialized = json.dumps(package, ensure_ascii=False)
        self.assertNotIn('accountId', package['capture'])
        self.assertNotIn('settlementAccountIds', serialized)

    def test_targeted_settlement_appends_missing_row_before_delta_settlement(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            target['groups'][0]['alliances'] = target['groups'][0]['alliances'][:11]
            incoming = self._capture(week=2, result_week=1, scores=list(range(1, 13)))
            self.assertEqual(collector.save_capture(target, path), (True, None))

            summary = collector.settle_capture(target['id'], incoming, path)

            self.assertTrue(summary['updated'])
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            rows = saved['captures'][0]['groups'][0]['alliances']
            self.assertEqual(len(rows), 12)
            self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 13)))
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 0, -1)))

    def test_ordinary_week_does_not_treat_overall_ranks_as_group_placement(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12, status='confirmed')
            incoming = self._capture(week=2, result_week=1, scores=[0] * 12)
            incoming['hasSettledScores'] = False
            # This is the tier-wide leaderboard, not the group's end order.
            direct_ranks = [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]
            for row, rank in zip(incoming['groups'][0]['alliances'], direct_ranks):
                row['overallRank'] = rank

            self.assertEqual(collector.save_capture(target, path), (True, None))
            _, _, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertEqual(summary['settledGroupCount'], 0)
            saved = json.loads(path.read_text(encoding='utf-8'))
            incoming_rows = next(
                item for item in saved['captures'] if item['id'] == incoming['id']
            )['groups'][0]['alliances']
            self.assertEqual([row['score'] for row in incoming_rows], [0] * 12)
            self.assertEqual([row['overallRank'] for row in incoming_rows], direct_ranks)
            self.assertTrue(all(
                'finalRank' not in row and 'weeklyPoints' not in row
                for item in saved['captures']
                for row in item['groups'][0]['alliances']
            ))

    def test_final_direct_ranks_leave_weekly_points_empty(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=4, result_week=0, scores=[0] * 12, status='confirmed')
            target['half'] = 'final'
            target['createdAt'] = '2026-08-23T13:00:00Z'
            incoming = self._capture(week=4, result_week=0, scores=[0] * 12)
            incoming['half'] = 'final'
            incoming['createdAt'] = '2026-08-23T13:00:00Z'
            incoming['hasSettledScores'] = False
            for index, row in enumerate(incoming['groups'][0]['alliances'], 1):
                row['overallRank'] = index

            self._seed_json_captures(path, target)
            _, _, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            target_rows = saved['captures'][0]['groups'][0]['alliances']
            self.assertEqual([row['finalRank'] for row in target_rows], list(range(1, 13)))
            self.assertTrue(all(row['weeklyPoints'] is None for row in target_rows))

    def test_new_final_capture_settles_from_a_complete_direct_rank_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            incoming = self._capture(week=4, result_week=0, scores=[0] * 12)
            incoming['half'] = 'final'
            incoming['createdAt'] = '2026-08-23T13:00:00Z'
            incoming['hasSettledScores'] = False
            for index, row in enumerate(incoming['groups'][0]['alliances'], 1):
                row['overallRank'] = index

            created, _duplicate_id, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertTrue(created)
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))
            rows = saved['captures'][0]['groups'][0]['alliances']
            self.assertEqual([row['finalRank'] for row in rows], list(range(1, 13)))
            self.assertTrue(all(row['weeklyPoints'] is None for row in rows))

    def test_new_final_capture_settles_a_nonempty_short_group(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            incoming = self._capture(week=4, result_week=0, scores=[0] * 12)
            incoming.update({
                'half': 'final',
                'createdAt': '2026-08-23T13:00:00Z',
                'hasSettledScores': False,
            })
            incoming['groups'][0]['gameType'] = 3
            incoming['groups'][0]['groupId'] = 1600001
            incoming['groups'][0]['alliances'] = incoming['groups'][0]['alliances'][:4]
            expected_ranks = [2, 5, 9, 12]
            for row, rank in zip(incoming['groups'][0]['alliances'], expected_ranks):
                row['overallRank'] = rank

            created, _duplicate_id, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertTrue(created)
            self.assertEqual(summary['settledGroupCount'], 1)
            saved = json.loads(path.read_text(encoding='utf-8'))['captures'][0]
            rows = saved['groups'][0]['alliances']
            self.assertEqual([row['finalRank'] for row in rows], expected_ranks)
            self.assertTrue(all(row['weeklyPoints'] is None for row in rows))

    def test_new_final_capture_persists_available_ranks_when_some_members_are_unranked(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            incoming = self._capture(week=4, result_week=0, scores=[0] * 12)
            incoming.update({
                'half': 'final',
                'createdAt': '2026-08-23T13:00:00Z',
                'hasSettledScores': False,
            })
            incoming['groups'][0]['gameType'] = 3
            incoming['groups'][0]['groupId'] = 1600001
            incoming['groups'][0]['alliances'] = incoming['groups'][0]['alliances'][:4]
            ranks = [2, None, 9, 12]
            for row, rank in zip(incoming['groups'][0]['alliances'], ranks):
                row['overallRank'] = rank

            collector.save_capture(incoming, path, detailed=True)

            saved = json.loads(path.read_text(encoding='utf-8'))['captures'][0]
            rows = saved['groups'][0]['alliances']
            self.assertEqual([row.get('finalRank') for row in rows], ranks)
            self.assertTrue(all(row.get('weeklyPoints') is None for row in rows))

    def test_targeted_settlement_rejects_a_different_battlefield_scope(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target = self._capture(week=1, result_week=0, scores=[0] * 12)
            incoming = self._capture(week=2, result_week=1, scores=list(range(1, 13)))
            incoming['half'] = 'lower'
            incoming['zone'] = 2
            self.assertEqual(collector.save_capture(target, path), (True, None))

            with self.assertRaisesRegex(ValueError, '战区或半区'):
                collector.settle_capture(target['id'], incoming, path)

    def test_final_settlement_completes_manually_classified_group_after_cutoff(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            target_group = self._group(
                scores=[None] * 12,
                game_type=3,
                group_id=1600001,
                tier='elite',
                union_start=3200010001,
            )
            target_group['alliances'] = target_group['alliances'][:11]
            for index, row in enumerate(target_group['alliances'], 1):
                row['finalRank'] = 13 - index
            target = self._capture(
                week=4,
                result_week=0,
                scores=[None] * 12,
                status='confirmed',
                groups=[target_group],
            )
            target.update({
                'eventMonth': '2026-10',
                'createdAt': '2026-10-25T13:00:00Z',
                'zone': 13,
                'half': 'final',
                'detectedZone': 1,
                'detectedHalf': 'lower',
                'primaryGameType': 3,
                'primaryGroupId': 1600001,
            })
            incoming = copy.deepcopy(target)
            incoming['id'] = 'auto-detected-final-capture'
            incoming['createdAt'] = '2026-10-26T01:00:00Z'
            incoming['zone'] = 1
            incoming['status'] = 'pending_review'
            incoming['reviewedAt'] = None
            incoming['publishedAt'] = None
            incoming['groups'][0]['alliances'] = self._group(
                scores=[None] * 12,
                game_type=3,
                group_id=1600001,
                tier='elite',
                union_start=3200010001,
            )['alliances']
            for index, row in enumerate(incoming['groups'][0]['alliances'], 1):
                row['overallRank'] = index
            self._seed_json_captures(path, target)

            summary = collector.settle_capture(target['id'], incoming, path)

            saved = json.loads(path.read_text(encoding='utf-8'))['captures'][0]
            self.assertTrue(summary['updated'])
            self.assertEqual(summary['settledGroupCount'], 1)
            self.assertEqual(saved['zone'], 13)
            self.assertEqual(saved['half'], 'final')
            self.assertEqual(saved['status'], 'confirmed')
            self.assertEqual(saved['reviewedAt'], target['reviewedAt'])
            self.assertEqual(saved['publishedAt'], target['publishedAt'])
            self.assertEqual(len(saved['groups'][0]['alliances']), 12)
            self.assertEqual(
                [row['finalRank'] for row in saved['groups'][0]['alliances']],
                list(range(1, 13)),
            )

    def test_targeted_final_settlement_records_verification_when_ranks_are_unchanged(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            database = pathlib.Path(tmp) / 'jiuyou.sqlite3'
            os.environ['XDDQ_JIUYOU_DB'] = str(database)
            path = pathlib.Path(tmp) / 'captures.json'
            group = self._group(
                scores=[None] * 12,
                game_type=3,
                group_id=1600001,
                tier='elite',
                union_start=3200010001,
            )
            for index, row in enumerate(group['alliances'], 1):
                row['overallRank'] = index
                row['finalRank'] = index
            target = self._capture(week=4, result_week=4, scores=[None] * 12, groups=[group])
            target.update({
                'eventMonth': '2026-10',
                'createdAt': '2026-10-24T16:12:26Z',
                'zone': 1,
                'half': 'final',
                'detectedZone': 1,
                'detectedHalf': 'lower',
                'primaryGameType': 3,
                'primaryGroupId': 1600001,
                'hasSettledScores': True,
            })
            incoming = copy.deepcopy(target)
            incoming['id'] = 'after-cutoff-final-settlement'
            incoming['createdAt'] = '2026-10-26T01:00:00Z'
            self._seed_sqlite_capture(database, target)

            summary = collector.settle_capture(target['id'], incoming, path)

            conn = sqlite3.connect(database)
            try:
                saved = json.loads(conn.execute(
                    'SELECT payload FROM jiuyou_captures WHERE id = ?',
                    (target['id'],),
                ).fetchone()[0])
            finally:
                conn.close()
            self.assertTrue(summary['updated'])
            self.assertEqual(saved['finalSettlementVerifiedAt'], incoming['createdAt'])

    def test_targeted_final_settlement_rejects_a_different_schedule_week(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            group = self._group(
                scores=[None] * 12,
                game_type=3,
                group_id=1600001,
                tier='elite',
                union_start=3200010001,
            )
            target = self._capture(week=4, result_week=0, groups=[group])
            target.update({
                'eventMonth': '2026-10',
                'createdAt': '2026-10-25T13:00:00Z',
                'zone': 13,
                'half': 'final',
                'detectedZone': 1,
                'detectedHalf': 'lower',
            })
            incoming = copy.deepcopy(target)
            incoming.update({
                'id': 'different-final-week',
                'weekIndex': 3,
                'createdAt': '2026-10-17T13:00:00Z',
                'zone': 1,
            })
            self._seed_json_captures(path, target)
            before = path.read_bytes()

            with self.assertRaisesRegex(ValueError, '战区或半区'):
                collector.settle_capture(target['id'], incoming, path)

            self.assertEqual(path.read_bytes(), before)

    def test_missing_baseline_keeps_group_unsettled(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            baseline = self._capture(week=1, result_week=0, scores=[None] * 12)
            incoming = self._capture(week=2, result_week=1, scores=list(range(1, 13)))
            collector.save_capture(baseline, path)
            _, _, summary = collector.save_capture(incoming, path, detailed=True)
            self.assertEqual(summary['settledGroupCount'], 0)
            saved = json.loads(path.read_text(encoding='utf-8'))
            self.assertTrue(all('finalRank' not in row for row in saved['captures'][0]['groups'][0]['alliances']))

    def test_duplicate_group_does_not_overwrite_capture_store(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            first = {
                'id': 'first', 'eventMonth': '2026-08', 'weekIndex': 2,
                'groups': [{'gameType': 2, 'groupId': 100001, 'alliances': [
                    {'seedRank': 1, 'unionId': '3100010001'},
                ]}],
            }
            duplicate = {
                'id': 'second', 'eventMonth': '2026-08', 'weekIndex': 2,
                'groups': [{'gameType': 2, 'groupId': 100001, 'alliances': [
                    {'seedRank': 1, 'unionId': '3100010001'},
                ]}],
            }
            self.assertEqual(collector.save_capture(first, path), (True, None))
            before = path.read_bytes()
            self.assertEqual(collector.save_capture(duplicate, path), (False, 'first'))
            self.assertEqual(path.read_bytes(), before)
            saved = json.loads(path.read_text(encoding='utf-8'))
            self.assertEqual(len(saved['captures']), 1)
            self.assertNotIn('password', json.dumps(saved).lower())

    def test_append_group_only_duplicate_registers_source_and_preserves_capture_in_sqlite(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            db_path = pathlib.Path(tmp) / 'jiuyou.sqlite3'
            os.environ['XDDQ_JIUYOU_DB'] = str(db_path)
            captures_file = pathlib.Path(tmp) / 'legacy-captures.json'
            target = self._capture(
                week=1, result_week=0, scores=[None] * 12, status='confirmed',
            )
            target['accountId'] = 'original-import-owner'
            target['groups'][0]['alliances'][0]['power'] = 'reviewed-power'
            target['groups'][0]['factions'] = [{
                'label': 'reviewed-faction',
                'unionIds': [target['groups'][0]['alliances'][0]['unionId']],
                'neutral': False,
            }]
            self._seed_sqlite_capture(db_path, target)
            incoming = {
                'accountId': 'pool-source-1',
                'eventMonth': '2026-08',
                'weekIndex': 1,
                'createdAt': '2026-08-01T12:00:00Z',
                'zone': 1,
                'half': 'upper',
                'groups': [copy.deepcopy(target['groups'][0])],
            }

            summary = collector.append_group_only_captures(incoming, captures_file)
            self.assertEqual(summary['addedGroupCount'], 0)
            self.assertEqual(summary['duplicateGroupCount'], 1)
            self.assertEqual(summary['settlementSourceRegistrationCount'], 1)
            self.assertFalse(captures_file.exists())
            conn = sqlite3.connect(db_path)
            try:
                payload = json.loads(conn.execute(
                    'SELECT payload FROM jiuyou_captures WHERE id = ?',
                    (target['id'],),
                ).fetchone()[0])
            finally:
                conn.close()
            self.assertEqual(payload['accountId'], 'original-import-owner')
            self.assertEqual(payload['settlementAccountIds'], ['pool-source-1'])
            self.assertEqual(payload['status'], 'confirmed')
            self.assertEqual(payload['reviewedAt'], target['reviewedAt'])
            self.assertEqual(payload['publishedAt'], target['publishedAt'])
            self.assertEqual(payload['groups'][0]['factions'], target['groups'][0]['factions'])
            self.assertEqual(payload['groups'][0]['alliances'][0]['power'], 'reviewed-power')

    def test_partial_overlap_preserves_two_reviewed_captures_and_persists_new_group(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            os.environ.pop('XDDQ_JIUYOU_DB', None)
            path = pathlib.Path(tmp) / 'captures.json'
            first_group = self._group(group_id=100001, union_start=3100010001)
            second_group = self._group(group_id=100002, union_start=3100020001)
            new_group = self._group(group_id=100003, union_start=3100030001)
            first_group['alliances'] = self._group(
                group_id=100001,
                union_start=3100010001,
                scores=[None] * 12,
            )['alliances']
            second_group['alliances'] = self._group(
                group_id=100002,
                union_start=3100020001,
                scores=[None] * 12,
            )['alliances']
            first_group['alliances'][0]['name'] = '已审核名称一'
            first_group['alliances'][0]['leaderName'] = '已审核盟主一'
            first_group['alliances'][0]['power'] = 'approved-power-one'
            first_group['factions'] = [{
                'label': '已审核阵营一',
                'unionIds': [first_group['alliances'][0]['unionId']],
                'neutral': False,
            }]
            second_group['alliances'][0]['name'] = '已审核名称二'
            second_group['alliances'][0]['leaderName'] = '已审核盟主二'
            second_group['alliances'][0]['power'] = 'approved-power-two'
            second_group['factions'] = [{
                'label': '已审核阵营二',
                'unionIds': [second_group['alliances'][0]['unionId']],
                'neutral': False,
            }]

            first = self._capture(week=2, result_week=0, status='confirmed', groups=[first_group])
            first['id'] = 'reviewed-first'
            second = self._capture(week=2, result_week=0, status='confirmed', groups=[second_group])
            second['id'] = 'reviewed-second'
            self._seed_json_captures(path, first, second)
            before_first, before_second = copy.deepcopy(first), copy.deepcopy(second)

            incoming_first = copy.deepcopy(first_group)
            incoming_second = copy.deepcopy(second_group)
            for group in (incoming_first, incoming_second):
                for index, row in enumerate(group['alliances'], 1):
                    row['score'] = index
                    row['name'] = '不可覆盖的采集名称'
                    row['leaderName'] = '不可覆盖的采集盟主'
                    row['power'] = 'untrusted-incoming-power'
                group['factions'] = [{'label': '不可覆盖的采集阵营', 'unionIds': [], 'neutral': True}]
            incoming = self._capture(
                week=2,
                result_week=0,
                groups=[incoming_first, incoming_second, new_group],
            )
            incoming['id'] = 'incoming-new-group'

            created, duplicate_id, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertTrue(created)
            self.assertIsNone(duplicate_id)
            self.assertEqual(summary['addedGroupCount'], 1)
            self.assertEqual(summary['captureIDs'], ['incoming-new-group'])
            self.assertEqual(summary['updatedCount'], 2)
            saved = json.loads(path.read_text(encoding='utf-8'))['captures']
            self.assertEqual(len(saved), 3)
            saved_by_id = {capture['id']: capture for capture in saved}
            for capture_id, original, expected_faction, expected_power in (
                ('reviewed-first', before_first, '已审核阵营一', 'approved-power-one'),
                ('reviewed-second', before_second, '已审核阵营二', 'approved-power-two'),
            ):
                actual = saved_by_id[capture_id]
                self.assertEqual(actual['status'], 'confirmed')
                self.assertEqual(actual['reviewedAt'], original['reviewedAt'])
                self.assertEqual(actual['publishedAt'], original['publishedAt'])
                self.assertEqual(actual['zone'], original['zone'])
                self.assertEqual(actual['half'], original['half'])
                self.assertEqual(actual['groups'][0]['factions'][0]['label'], expected_faction)
                self.assertEqual(actual['groups'][0]['alliances'][0]['name'], original['groups'][0]['alliances'][0]['name'])
                self.assertEqual(actual['groups'][0]['alliances'][0]['leaderName'], original['groups'][0]['alliances'][0]['leaderName'])
                self.assertEqual(actual['groups'][0]['alliances'][0]['power'], expected_power)
                self.assertEqual(
                    [row['score'] for row in actual['groups'][0]['alliances']],
                    list(range(1, 13)),
                )

            new_capture = saved_by_id['incoming-new-group']
            self.assertEqual(new_capture['status'], 'pending_review')
            self.assertIsNone(new_capture['reviewedAt'])
            self.assertIsNone(new_capture['publishedAt'])
            self.assertEqual([group['groupId'] for group in new_capture['groups']], [100003])
            self.assertEqual(new_capture['primaryGroupId'], 100003)

    def test_multiple_existing_captures_covering_all_input_groups_are_duplicate_without_append(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            os.environ.pop('XDDQ_JIUYOU_DB', None)
            path = pathlib.Path(tmp) / 'captures.json'
            first = self._capture(
                week=2,
                result_week=0,
                status='confirmed',
                groups=[self._group(group_id=100001, union_start=3100010001)],
            )
            first['id'] = 'reviewed-first'
            second = self._capture(
                week=2,
                result_week=0,
                status='confirmed',
                groups=[self._group(group_id=100002, union_start=3100020001)],
            )
            second['id'] = 'reviewed-second'
            self._seed_json_captures(path, first, second)
            before = path.read_bytes()

            incoming = self._capture(
                week=2,
                result_week=0,
                groups=[copy.deepcopy(first['groups'][0]), copy.deepcopy(second['groups'][0])],
            )
            incoming['id'] = 'incoming-covered-by-two'
            created, duplicate_id, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertFalse(created)
            self.assertIn(duplicate_id, {'reviewed-first', 'reviewed-second'})
            self.assertEqual(summary['addedGroupCount'], 0)
            self.assertEqual(summary['captureIDs'], [])
            self.assertEqual(summary['updatedCount'], 0)
            self.assertFalse(summary['updated'])
            self.assertEqual(path.read_bytes(), before)
            self.assertEqual(len(json.loads(before)['captures']), 2)

    def test_ambiguous_group_key_in_multiple_existing_captures_is_neither_merged_nor_recreated(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.dict(os.environ):
            os.environ.pop('XDDQ_JIUYOU_DB', None)
            path = pathlib.Path(tmp) / 'captures.json'
            group = self._group(group_id=100001, union_start=3100010001)
            first = self._capture(week=2, result_week=0, status='confirmed', groups=[copy.deepcopy(group)])
            first['id'] = 'reviewed-first'
            second = self._capture(week=2, result_week=0, status='confirmed', groups=[copy.deepcopy(group)])
            second['id'] = 'reviewed-second'
            self._seed_json_captures(path, first, second)
            before = path.read_bytes()

            incoming_group = copy.deepcopy(group)
            for index, row in enumerate(incoming_group['alliances'], 1):
                row['score'] = index
            incoming = self._capture(week=2, result_week=0, groups=[incoming_group])
            incoming['id'] = 'ambiguous-incoming'
            created, duplicate_id, summary = collector.save_capture(incoming, path, detailed=True)

            self.assertFalse(created)
            self.assertEqual(duplicate_id, 'reviewed-first')
            self.assertEqual(summary['addedGroupCount'], 0)
            self.assertEqual(summary['updatedCount'], 0)
            self.assertEqual(summary['captureIDs'], [])
            self.assertFalse(summary['updated'])
            self.assertEqual(path.read_bytes(), before)

    def test_append_group_only_captures_preserves_existing_and_appends_partial_overlaps(self):
        def make_capture(month, week, account_id, groups):
            year, month_number = (int(part) for part in month.split('-'))
            saturday = collector.month_competition_saturdays(year, month_number)[week - 1]
            captured_at = dt.datetime.combine(saturday, dt.time(12), tzinfo=dt.timezone.utc)
            return {
                'id': f'incoming-{account_id}-{month}-{week}',
                'accountId': account_id,
                'eventMonth': month,
                'weekIndex': week,
                'resultWeekIndex': 0,
                'createdAt': captured_at.isoformat().replace('+00:00', 'Z'),
                'groups': groups,
            }

        with tempfile.TemporaryDirectory() as tmp:
            database = pathlib.Path(tmp) / 'jiuyou.sqlite'
            captures_file = pathlib.Path(tmp) / 'unused-captures.json'
            existing = self._capture(week=2, result_week=0, status='confirmed')
            existing['accountId'] = 'original-account-id'
            self._seed_sqlite_capture(database, existing)
            with mock.patch.dict(os.environ, {'XDDQ_JIUYOU_DB': str(database)}):
                conn = sqlite3.connect(database)
                try:
                    original_payload = conn.execute(
                        'SELECT payload FROM jiuyou_captures WHERE id = ?',
                        (existing['id'],),
                    ).fetchone()[0]
                finally:
                    conn.close()

                first = make_capture('2026-08', 2, 'account-a', [
                    existing['groups'][0],
                    self._group(group_id=100002, union_start=3100020001),
                ])
                first_summary = collector.append_group_only_captures(first, captures_file)
                self.assertEqual(first_summary['addedGroupCount'], 1)
                self.assertEqual(first_summary['duplicateGroupCount'], 1)
                self.assertEqual(first_summary['uniqueInputGroupCount'], 2)

                second = make_capture('2026-08', 2, 'account-b', [
                    self._group(group_id=100002, union_start=3100020001),
                    self._group(group_id=100003, union_start=3100030001),
                ])
                second_summary = collector.append_group_only_captures(second, captures_file)
                self.assertEqual(second_summary['addedGroupCount'], 1)
                self.assertEqual(second_summary['duplicateGroupCount'], 1)

                # Same activity group identity in another scheduled week and
                # month is distinct from the current period's row.
                other_week = make_capture('2026-08', 3, 'account-c', [
                    self._group(group_id=100002, union_start=3100020001),
                ])
                other_week_summary = collector.append_group_only_captures(other_week, captures_file)
                self.assertEqual(other_week_summary['addedGroupCount'], 1)
                other_month = make_capture('2026-09', 1, 'account-d', [
                    self._group(group_id=100002, union_start=3100020001),
                ])
                other_month_summary = collector.append_group_only_captures(other_month, captures_file)
                self.assertEqual(other_month_summary['addedGroupCount'], 1)

                conn = sqlite3.connect(database)
                try:
                    rows = conn.execute(
                        'SELECT id, payload FROM jiuyou_captures ORDER BY created_at, id'
                    ).fetchall()
                finally:
                    conn.close()

            stored = [json.loads(payload) for _capture_id, payload in rows]
            by_id = {capture['id']: capture for capture in stored}
            self.assertEqual(by_id[existing['id']]['accountId'], 'original-account-id')
            self.assertEqual(by_id[existing['id']]['status'], 'confirmed')
            self.assertEqual(by_id[existing['id']]['publishedAt'], existing['publishedAt'])
            self.assertEqual(by_id[existing['id']]['hasSettledScores'], existing['hasSettledScores'])
            self.assertEqual(next(payload for capture_id, payload in rows if capture_id == existing['id']), original_payload)

            inserted = [capture for capture in stored if capture['id'] != existing['id']]
            self.assertTrue(all(capture['status'] == 'pending_review' for capture in inserted))
            self.assertTrue(all(capture['accountId'] in {
                'account-a', 'account-b', 'account-c', 'account-d'
            } for capture in inserted))
            self.assertTrue(all(capture['resultWeekIndex'] == 0 for capture in inserted))
            self.assertTrue(all(capture['hasSettledScores'] is False for capture in inserted))
            self.assertTrue(all(
                row['power'] is None and row['score'] is None and row['overallRank'] is None
                for capture in inserted
                for group in capture['groups']
                for row in group['alliances']
            ))
            self.assertEqual({group['groupId'] for capture in inserted for group in capture['groups']},
                             {100002, 100003})


class FinalZoneInferenceTests(unittest.TestCase):
    def _capture(self, zone_ids):
        return {
            'half': 'final',
            'eventMonth': '2026-12',
            'zone': 6,
            'detectedZone': 6,
            'groups': [{
                'gameType': 3,
                'groupId': 1100001,
                'alliances': [{'unionId': str(uid)} for uid in zone_ids],
            }],
        }

    def test_final_zone_uses_current_month_weekly_alliance_consensus(self):
        with tempfile.TemporaryDirectory() as tmp:
            database = pathlib.Path(tmp) / 'jiuyou.sqlite3'
            conn = sqlite3.connect(database)
            try:
                collector._prepare_jiuyou_database(conn)
                weekly = {
                    'id': 'weekly-1',
                    'eventMonth': '2026-12',
                    'weekIndex': 4,
                    'zone': 13,
                    'half': 'upper',
                    'groups': [{
                        'gameType': 1,
                        'groupId': 130001,
                        'alliances': [{'unionId': '101'}, {'unionId': '102'}, {'unionId': '103'}],
                    }],
                }
                conn.execute(
                    'insert into jiuyou_captures '
                    '(id,event_month,week_index,zone,half,status,published_at,created_at,payload) '
                    'values (?,?,?,?,?,?,?,?,?)',
                    collector._sqlite_capture_row(weekly),
                )
                conn.commit()
            finally:
                conn.close()
            with mock.patch.dict(os.environ, {'XDDQ_JIUYOU_DB': str(database)}):
                capture = collector.resolve_final_capture_zone(
                    self._capture([101, 102, 103, 999]),
                )
        self.assertEqual(capture['zone'], 13)
        self.assertEqual(capture['detectedZone'], 6)

    def test_final_zone_requires_clear_consensus_and_keeps_fallback_otherwise(self):
        known = {str(uid): zone for uid, zone in [(1, 13), (2, 13), (3, 14), (4, 14)]}
        self.assertIsNone(collector.infer_final_zone_from_alliances(self._capture([1, 2, 3, 4]), known))
        self.assertIsNone(collector.infer_final_zone_from_alliances(self._capture([999]), known))
        self.assertEqual(
            collector.infer_final_zone_from_alliances(self._capture([1, 2, 3]), known),
            13,
        )

    def test_final_block_save_resolves_each_range_zone(self):
        def unions(range_index):
            return [range_index * 1_000_000 + offset * 100 + row
                    for offset in (1, 2) for row in (1, 2)]

        with tempfile.TemporaryDirectory() as tmp:
            database = pathlib.Path(tmp) / 'jiuyou.sqlite3'
            conn = sqlite3.connect(database)
            try:
                collector._prepare_jiuyou_database(conn)
                for zone, range_index in ((9, 18), (10, 19)):
                    weekly = {
                        'id': f'weekly-{zone}',
                        'eventMonth': '2026-12',
                        'weekIndex': 4,
                        'zone': zone,
                        'half': 'upper',
                        'status': 'confirmed',
                        'groups': [{
                            'gameType': 1,
                            'groupId': range_index * 100000 + 1,
                            'alliances': [{'unionId': str(uid)} for uid in unions(range_index)],
                        }],
                    }
                    conn.execute(
                        'insert into jiuyou_captures '
                        '(id,event_month,week_index,zone,half,status,published_at,created_at,payload) '
                        'values (?,?,?,?,?,?,?,?,?)',
                        collector._sqlite_capture_row(weekly),
                    )
                conn.commit()
            finally:
                conn.close()
            groups = []
            for range_index in (18, 19):
                for offset in (1, 2):
                    group_id = range_index * 100000 + offset
                    groups.append({
                        'gameType': 3 if offset == 1 else 4,
                        'groupId': group_id,
                        'alliances': [{'unionId': str(uid)} for uid in unions(range_index)],
                    })
            capture = {
                'id': 'final-block-1',
                'accountId': 'fixture',
                'eventMonth': '2026-12',
                'weekIndex': 4,
                'resultWeekIndex': 4,
                'createdAt': '2026-12-26T12:00:00Z',
                'reviewedAt': None,
                'status': 'pending_review',
                'zone': 3,
                'half': 'final',
                'detectedZone': 3,
                'detectedHalf': 'upper',
                'primaryGameType': 3,
                'primaryGroupId': 1800001,
                'hasSettledScores': False,
                'groups': groups,
            }
            with mock.patch.dict(os.environ, {'XDDQ_JIUYOU_DB': str(database)}):
                collector.save_capture(capture, captures_file=pathlib.Path(tmp) / 'unused.json')
            conn = sqlite3.connect(database)
            try:
                rows = conn.execute(
                    "select payload from jiuyou_captures where half='final' order by zone"
                ).fetchall()
            finally:
                conn.close()
        saved = [json.loads(row[0]) for row in rows]
        self.assertEqual([(item['zone'], item['detectedZone']) for item in saved],
                         [(9, 3), (10, 4)])
        self.assertEqual([{group['groupId'] // 100000 for group in item['groups']} for item in saved],
                         [{18}, {19}])


class JiuyouBusinessSessionRecoveryTests(unittest.TestCase):
    def _run(self, *, member_failures=None, rank_failures=None, reconnect_error=None,
             cancel_on_failure=False, stop_on_request_error=True, block_collect=False):
        import threading

        class Socket:
            def __init__(self, index):
                self.index, self.closed = index, False

            async def close(self):
                self.closed = True

        sockets, calls, reconnect_modes = [], [], []
        members = dict(member_failures or {})
        ranks = list(rank_failures or [])
        args = SimpleNamespace(
            account_id='fixture', timeout=1, sleep=0, retry_sleep=0,
            existing_login_json_only=True, skip_group_retry=True,
            stop_on_request_error=stop_on_request_error, login_cancel_event=threading.Event(),
            block_collect=block_collect,
        )

        async def reconnect(owner, *, reuse_authenticated_material=False):
            reconnect_modes.append(reuse_authenticated_material)
            if reuse_authenticated_material and reconnect_error:
                raise reconnect_error
            ws = Socket(len(sockets))
            sockets.append(ws)
            collector.holy.record_runtime_stage(owner, 'wss_connect', 'checking')
            collector.holy.record_runtime_stage(owner, 'wss_login', 'passed', code=0)
            return ws, 99, []

        async def base(*_):
            return {'ret': 0, 'gameType': 2, 'group': 100001}

        async def group(*_):
            return {'ret': 0, 'groupInfo': [
                {'unionId': 3100010000 + i, 'rank': i, 'name': f'fixture-{i}'}
                for i in range(1, 13)
            ]}

        async def rank(ws, player, game, group, start, end, timeout, frames):
            calls.append(('rank', ws.index, group, start, end))
            ret = ranks.pop(0) if ranks else 0
            return {'ret': ret, 'unionRankDataArray': [
                {'unionId': 3100010000 + i, 'unionScore': i, 'unionRank': i}
                for i in range(1, 13)
            ] if ret == 0 else []}

        async def member(ws, player, union, timeout, frames):
            calls.append(('member', ws.index, union))
            values = members.get(union, [])
            ret = values.pop(0) if values else 0
            if ret and cancel_on_failure:
                args.login_cancel_event.set()
            if isinstance(ret, Exception):
                raise ret
            return {'ret': ret, 'joinMemberList': [{'fightValue': str(union)}] if ret == 0 else []}

        self.args, self.calls, self.sockets, self.reconnect_modes = args, calls, sockets, reconnect_modes
        with mock.patch.object(collector, 'reconnect', side_effect=reconnect), mock.patch.object(
            collector.holy, 'request_base_info', side_effect=base,
        ), mock.patch.object(collector.holy, 'request_group', side_effect=group), mock.patch.object(
            collector.holy, 'request_rank_list', side_effect=rank,
        ), mock.patch.object(collector.holy, 'request_member_list', side_effect=member), mock.patch.object(
            collector.holy, 'persist_login_evidence',
        ), mock.patch.object(
            collector.holy, 'request_group_point_info',
            new=mock.AsyncMock(return_value={'ret': 0, 'groupPointInfo': []}),
        ), mock.patch.object(collector.asyncio, 'sleep', new=mock.AsyncMock()):
            return asyncio.run(collector.collect_live(args, lambda *_: None))

    def test_member_ret30_retries_only_failed_union_on_new_socket_and_finishes_all_power(self):
        capture = self._run(member_failures={3100010004: [30, 0]})
        self.assertEqual(self.reconnect_modes, [False, True])
        self.assertEqual([c for c in self.calls if c[0] == 'member' and c[2] == 3100010004], [
            ('member', 0, 3100010004), ('member', 1, 3100010004),
        ])
        self.assertEqual(len([c for c in self.calls if c[0] == 'member']), 13)
        self.assertEqual(len(capture['groups']), 1)
        summary = collector.capture_collection_summary(capture)
        self.assertEqual(summary['powerCollectedCount'], 12)
        self.assertEqual(summary['powerMissingCount'], 0)
        self.assertFalse(summary['partial'])
        self.assertEqual(capture['loginDiagnostics']['stages']['business']['status'], 'passed')
        self.assertTrue(all(s.closed for s in self.sockets))

    def test_rank_ret30_retries_same_page_and_following_members_use_new_socket(self):
        capture = self._run(rank_failures=[30, 0])
        self.assertEqual(self.reconnect_modes, [False, True])
        self.assertEqual([c for c in self.calls if c[0] == 'rank'], [
            ('rank', 0, 100001, 1, 100), ('rank', 1, 100001, 1, 100),
        ])
        self.assertTrue(all(c[1] == 1 for c in self.calls if c[0] == 'member'))
        self.assertEqual(collector.capture_collection_summary(capture)['missingRankCount'], 0)

    def test_persistent_member_ret30_stops_after_one_retry_and_keeps_business_code(self):
        with self.assertRaises(collector.JiuyouBusinessRequestError):
            self._run(member_failures={3100010001: [30, 30]})
        self.assertEqual(self.reconnect_modes, [False, True])
        self.assertEqual(len([c for c in self.calls if c[0] == 'member']), 2)
        failure = self.args._login_diagnostics['lastFailure']
        self.assertEqual((failure['phase'], failure['status'], failure['code']), ('business', 'failed', 30))
        self.assertEqual(self.args._login_diagnostics['stages']['wss_login']['status'], 'passed')

    def test_persistent_rank_ret30_is_not_swallowed_or_followed_by_members(self):
        with self.assertRaises(collector.JiuyouBusinessRequestError):
            self._run(rank_failures=[30, 30])
        self.assertFalse(any(c[0] == 'member' for c in self.calls))

    def test_total_business_recoveries_are_bounded_across_different_unions(self):
        with self.assertRaises(collector.JiuyouBusinessRequestError):
            self._run(member_failures={3100010000 + i: [30, 0] for i in range(1, 5)})
        self.assertEqual(self.reconnect_modes, [False, True, True, True])
        self.assertFalse(any(c[0] == 'member' and c[2] == 3100010005 for c in self.calls))

    def test_other_return_codes_and_network_failures_do_not_gain_retries(self):
        for failure in (7, TimeoutError('fixture timeout')):
            with self.subTest(failure=failure):
                with self.assertRaises(RuntimeError):
                    self._run(member_failures={3100010001: [failure]})
                self.assertEqual(self.reconnect_modes, [False])
                self.assertEqual(len([c for c in self.calls if c[0] == 'member']), 1)

    def test_retry_handshake_expiry_cannot_trigger_coordinator_sdk_fallback(self):
        with self.assertRaises(collector.holy.LoginStageError) as caught:
            self._run(member_failures={3100010001: [30]}, reconnect_error=
                      collector.holy.WebSocketLoginError('session_expired', numeric_ret=30))
        self.assertNotIsInstance(caught.exception, collector.holy.WebSocketLoginError)
        self.assertEqual(caught.exception.phase, 'wss_login')
        self.assertEqual(self.reconnect_modes, [False, True])
        self.assertTrue(all(s.closed for s in self.sockets))

    def test_cancellation_during_business_backoff_prevents_new_connection(self):
        with self.assertRaises(asyncio.CancelledError):
            self._run(member_failures={3100010001: [30]}, cancel_on_failure=True)
        self.assertEqual(self.reconnect_modes, [False])
        self.assertTrue(all(s.closed for s in self.sockets))

    def test_legacy_partial_export_ret30_keeps_its_existing_retry_policy(self):
        capture = self._run(member_failures={3100010001: [30, 30]}, stop_on_request_error=False)
        self.assertEqual(self.reconnect_modes, [False, False])
        self.assertIn('powerMissingCount', collector.capture_collection_summary(capture))
        self.assertEqual(collector.capture_collection_summary(capture)['powerMissingCount'], 1)
        self.assertTrue(collector.capture_collection_summary(capture)['partial'])

    def test_block_member_timeout_rebuilds_session_and_retries_once(self):
        capture = self._run(
            member_failures={3100010001: [TimeoutError('fixture timeout'), 0]},
            block_collect=True,
        )
        self.assertEqual(self.reconnect_modes, [False, True])
        failed_union_calls = [c for c in self.calls if c[0] == 'member' and c[2] == 3100010001]
        self.assertEqual(len(failed_union_calls), 2)
        summary = collector.capture_collection_summary(capture)
        self.assertEqual(summary['powerCollectedCount'], 768)
        self.assertEqual(summary['powerMissingCount'], 0)
        self.assertFalse(summary['partial'])
        self.assertEqual(capture['loginDiagnostics']['stages']['business']['status'], 'passed')

    def test_block_member_connection_drop_rebuilds_session_and_finishes(self):
        capture = self._run(
            member_failures={3100010001: [ConnectionError('fixture closed'), 0]},
            block_collect=True,
        )
        self.assertEqual(self.reconnect_modes, [False, True])
        self.assertEqual(len([c for c in self.calls if c[0] == 'member' and c[2] == 3100010001]), 2)
        summary = collector.capture_collection_summary(capture)
        self.assertEqual(summary['powerCollectedCount'], 768)
        self.assertEqual(summary['powerMissingCount'], 0)
        self.assertFalse(summary['partial'])

    def test_block_member_persistent_single_failure_skips_one_union_and_continues(self):
        capture = self._run(
            member_failures={3100010001: [7, 7]},
            block_collect=True,
        )
        self.assertEqual(self.reconnect_modes, [False])
        failed_union_calls = [c for c in self.calls if c[0] == 'member' and c[2] == 3100010001]
        self.assertEqual(len(failed_union_calls), 2)
        self.assertEqual(len([c for c in self.calls if c[0] == 'member']), 13)
        summary = collector.capture_collection_summary(capture)
        self.assertEqual(summary['powerCollectedCount'], 704)
        self.assertEqual(summary['powerMissingCount'], 64)
        self.assertTrue(summary['partial'])
        self.assertIn('member_power', [w['phase'] for w in capture.get('collectionWarnings', [])])

    def test_block_member_consecutive_failures_abort_with_clear_reason(self):
        with self.assertRaises(RuntimeError) as caught:
            self._run(
                member_failures={
                    3100010001: [7, 7],
                    3100010002: [7, 7],
                    3100010003: [7, 7],
                },
                block_collect=True,
            )
        self.assertIn('妖盟战力请求连续失败', str(caught.exception))
        self.assertEqual(
            collector.safe_failure_details(caught.exception)['message'],
            '妖盟战力请求连续失败，已停止本账号采集，请稍后重试',
        )
        self.assertFalse(any(c[0] == 'member' and c[2] == 3100010004 for c in self.calls))

    def test_block_member_success_resets_consecutive_failure_count(self):
        capture = self._run(
            member_failures={
                3100010001: [7, 7],
                3100010002: [7, 7],
                3100010004: [7, 7],
                3100010005: [7, 7],
            },
            block_collect=True,
        )
        summary = collector.capture_collection_summary(capture)
        self.assertEqual(summary['powerCollectedCount'], 512)
        self.assertEqual(summary['powerMissingCount'], 256)
        self.assertEqual(self.reconnect_modes, [False])

    def test_block_rank_timeout_keeps_grouping_and_continues_members(self):
        capture = self._run(rank_failures=[TimeoutError('fixture timeout')], block_collect=True)
        self.assertEqual(self.reconnect_modes, [False])
        self.assertEqual(len([c for c in self.calls if c[0] == 'member']), 12)
        self.assertEqual(collector.capture_collection_summary(capture)['powerCollectedCount'], 768)
        self.assertIn('rank_snapshot', [w['phase'] for w in capture.get('collectionWarnings', [])])


class JiuyouBlockCollectionTests(unittest.TestCase):
    """One weekly role reads its whole two-war-zone block (four half zones)."""

    @staticmethod
    def _collect_block(base_info, responses, *, expected=None, block_collect=True):
        class FakeWs:
            async def close(self):
                return None

        calls = []

        async def fake_reconnect(_args):
            return FakeWs(), 99, []

        async def fake_base_info(_ws, _player_id, _timeout, _raw_frames):
            return base_info

        async def fake_group(_ws, _player_id, game_type, group_id, _timeout, _raw_frames):
            calls.append((game_type, group_id))
            response = responses.get(group_id, {'ret': 9501, 'groupInfo': []})
            return {**response, 'groupInfo': list(response.get('groupInfo') or [])}

        original_reconnect = collector.reconnect
        original_base_info = collector.holy.request_base_info
        original_group = collector.holy.request_group
        collector.reconnect = fake_reconnect
        collector.holy.request_base_info = fake_base_info
        collector.holy.request_group = fake_group
        try:
            args = SimpleNamespace(
                account_id='fixture-block',
                timeout=0.1,
                sleep=0,
                retry_sleep=0,
                groups_only=True,
                skip_group_retry=True,
                stop_on_request_error=True,
                block_collect=block_collect,
                expected_jiuyou_scope=expected,
            )
            capture = asyncio.run(collector.collect_live(args, lambda *_: None))
        finally:
            collector.reconnect = original_reconnect
            collector.holy.request_base_info = original_base_info
            collector.holy.request_group = original_group
        return capture, calls

    @staticmethod
    def _block_responses():
        """Block 1: range 1 has 2 elite + 4 divine groups; ranges 2-4 fewer."""
        responses = {}
        totals = {1: 6, 2: 3, 3: 4, 4: 5}
        for range_index, total in totals.items():
            for offset in range(1, total + 1):
                group_id = range_index * 100000 + offset
                responses[group_id] = {
                    'ret': 0,
                    'groupInfo': [
                        {
                            'unionId': group_id * 100 + row,
                            'unionName': f'区块联盟{group_id}-{row}',
                            'masterName': f'盟主{row}',
                            'rank': row,
                        }
                        for row in range(1, 4)
                    ],
                }
            responses[range_index * 100000 + total + 1] = {'ret': 9501, 'groupInfo': []}
        return responses

    def test_block_collection_reads_four_half_zones_of_two_zones(self):
        base_info = {
            'ret': 0,
            'gameType': 1,
            'group': 100001,
            'gameTypeGroupDataArray': [
                {'gameType': 1, 'groupIdArray': [100001, 100002]},
                {'gameType': 2, 'groupIdArray': [100003, 100004, 100005, 100006]},
            ],
        }
        month, _week = collector.event_schedule()
        # The role's own target is zone 1 upper; the requested slot is its
        # sibling half zone 2 lower, which belongs to the same block.
        capture, calls = self._collect_block(
            base_info,
            self._block_responses(),
            expected=(month, 2, 'lower'),
        )
        scopes = set()
        game_types = {}
        for group in capture['groups']:
            location = collector.classify_group_id(group['groupId'], group['gameType'])
            scopes.add((location['zone'], location['half']))
            game_types[group['groupId']] = group['gameType']
        self.assertEqual(scopes, {(1, 'upper'), (1, 'lower'), (2, 'upper'), (2, 'lower')})
        self.assertEqual(len(capture['groups']), 6 + 3 + 4 + 5)
        expected_types = {
            100001: 1, 100002: 1, 100003: 2, 100004: 2, 100005: 2, 100006: 2,
            # range 2 (3 groups) and range 3 (4 groups) have no elite groups
            200001: 2, 200002: 2, 200003: 2,
            300001: 2, 300002: 2, 300003: 2, 300004: 2,
            # range 4 (5 groups) has one elite group then four divine groups
            400001: 1, 400002: 2, 400003: 2, 400004: 2, 400005: 2,
        }
        self.assertEqual(game_types, expected_types)
        requested_ids = [group_id for _game_type, group_id in calls]
        self.assertTrue(all(100000 <= group_id < 500000 for group_id in requested_ids))
        first_offset_per_range = {}
        for group_id in requested_ids:
            range_index = group_id // 100000
            first_offset_per_range.setdefault(range_index, []).append(group_id % 100000)
        # Each range stops immediately after the first ret=9501 offset.
        self.assertEqual(first_offset_per_range, {
            1: list(range(1, 8)),
            2: list(range(1, 5)),
            3: list(range(1, 6)),
            4: list(range(1, 7)),
        })

    def test_block_collection_rejects_scope_from_another_block(self):
        base_info = {
            'ret': 0,
            'gameType': 1,
            'group': 100001,
            'gameTypeGroupDataArray': [{'gameType': 1, 'groupIdArray': [100001]}],
        }
        month, _week = collector.event_schedule()
        with self.assertRaisesRegex(RuntimeError, 'scope changed'):
            self._collect_block(
                base_info,
                {100001: {'ret': 0, 'groupInfo': []}},
                expected=(month, 3, 'upper'),
            )

    def test_block_helpers_map_ranges_zones_and_inferred_game_types(self):
        self.assertEqual(collector.block_index_for_range(1), 1)
        self.assertEqual(collector.block_index_for_range(17), 5)
        self.assertEqual(collector.block_ranges(5), [17, 18, 19, 20])
        self.assertEqual(collector.block_index_for_zone(2), 1)
        self.assertEqual(collector.block_index_for_zone(3), 2)
        self.assertTrue(collector.same_weekly_block(1, 2))
        self.assertFalse(collector.same_weekly_block(2, 3))
        self.assertEqual(
            collector.weekly_block_ranges([(1, 1700001), (2, 1700003), (3, 1600001)]),
            [17, 18, 19, 20],
        )
        # Observed structures: last four offsets are 神威 (gameType 2).
        self.assertEqual(collector.infer_weekly_game_type(100001, 11), 1)
        self.assertEqual(collector.infer_weekly_game_type(100007, 11), 1)
        self.assertEqual(collector.infer_weekly_game_type(100008, 11), 2)
        self.assertEqual(collector.infer_weekly_game_type(1600008, 12), 1)
        self.assertEqual(collector.infer_weekly_game_type(1600009, 12), 2)
        self.assertEqual(collector.infer_weekly_game_type(1700001, 6), 1)
        self.assertEqual(collector.infer_weekly_game_type(1700002, 6), 1)
        self.assertEqual(collector.infer_weekly_game_type(1700003, 6), 2)
        self.assertEqual(collector.infer_weekly_game_type(2200001, 3), 2)
        self.assertEqual(collector.infer_weekly_game_type(2500001, 4), 2)
        self.assertEqual(collector.infer_weekly_game_type(2900001, 5), 1)
        self.assertEqual(collector.infer_weekly_game_type(2900002, 5), 2)
        # A role's own range keeps the exact 209501 type for every target.
        self.assertEqual(collector.infer_weekly_game_type(100002, 6, {100002: 1}), 1)
        self.assertEqual(collector.infer_weekly_game_type(100006, 6, {100006: 2}), 2)
        # Week 1 (2026-12 & 2027-01): only 神威A/B exist, at the first two offsets.
        self.assertEqual(collector.infer_weekly_game_type(100001, 11, week_index=1), 2)
        self.assertEqual(collector.infer_weekly_game_type(100002, 11, week_index=1), 2)
        self.assertEqual(collector.infer_weekly_game_type(100003, 11, week_index=1), 1)
        self.assertEqual(collector.infer_weekly_game_type(100011, 11, week_index=1), 1)
        self.assertEqual(collector.infer_weekly_game_type(2100003, 3, week_index=1), 1)
        # Week 2 (2026-12): the last three offsets are 神威A-C.
        self.assertEqual(collector.infer_weekly_game_type(100008, 11, week_index=2), 1)
        self.assertEqual(collector.infer_weekly_game_type(100009, 11, week_index=2), 2)
        self.assertEqual(collector.infer_weekly_game_type(100011, 11, week_index=2), 2)
        # Explicit week 1 still never overrides a role's own authoritative type.
        self.assertEqual(collector.infer_weekly_game_type(100001, 11, {100001: 1}, week_index=1), 1)


class JiuyouGroupPointHistoryTests(unittest.TestCase):
    """209502 rank/cityScore + 209507 weekly records feed direct settlement."""

    _group = staticmethod(CollectJiuyouAdminGroupsTests._group)
    _capture = classmethod(CollectJiuyouAdminGroupsTests._capture.__func__)

    def test_group_point_history_summarizes_latest_rank_city_score_and_points(self):
        response = {
            'ret': 0,
            'unionName': '测试盟',
            'groupId': 200001,
            'info': [
                {'rank': 1, 'point': 300, 'gameType': 1, 'time': 1796475605},
                {'rank': 7, 'point': 30, 'gameType': 2, 'time': 1797685209},
                {'rank': 1, 'point': 999, 'gameType': 1, 'time': 1797080407},
                {'rank': 1, 'point': 888, 'gameType': 2, 'time': 1794834000},
            ],
        }
        summary = collector.summarize_group_point_history(
            response, game_type=2, event_month='2026-12',
        )
        self.assertEqual(summary, {'rank': 7, 'point': 30, 'score': 6})
        self.assertIsNone(collector.summarize_group_point_history(
            {'ret': 30, 'info': []}, game_type=2, event_month='2026-12',
        ))
        self.assertIsNone(collector.summarize_group_point_history(
            {'ret': 0, 'info': [{'rank': 13, 'point': 0, 'gameType': 2, 'time': 1797685209}]},
            game_type=2, event_month='2026-12',
        ))

    def test_build_capture_keeps_group_rank_city_score_and_history_points(self):
        capture = collector.build_capture(
            {'gameType': 2, 'group': 100001},
            [{
                'gameType': 2,
                'groupId': 100001,
                'groupInfo': [{
                    'unionId': 3100010001,
                    'unionName': '测试盟',
                    'masterName': '盟主',
                    'rank': 2,
                    'cityScore': 260,
                }],
            }],
            {},
            {},
            captured_at=dt.datetime(2026, 12, 19, 13, 30, tzinfo=dt.timezone.utc),
            history_points={
                3100010001: {'rank': 2, 'point': 260, 'score': 33},
            },
        )
        self.assertTrue(capture['hasSettledScores'])
        row = capture['groups'][0]['alliances'][0]
        self.assertEqual(row['seedRank'], 2)
        self.assertEqual(row['groupRank'], 2)
        self.assertEqual(row['cityScore'], 260)
        self.assertEqual(row['score'], 33)

        package = collector.build_local_import_package(capture)
        exported = package['capture']['groups'][0]['alliances'][0]
        self.assertEqual(exported['groupRank'], 2)
        self.assertEqual(exported['cityScore'], 260)

    def test_ordinary_week_settles_directly_from_group_rank_without_score_baseline(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'captures.json'
            capture = self._capture(week=2, result_week=2, scores=[None] * 12)
            for index, row in enumerate(capture['groups'][0]['alliances']):
                row['groupRank'] = 12 - index
                row['cityScore'] = index * 10
            created, duplicate_id, summary = collector.save_capture(capture, path, detailed=True)

            self.assertTrue(created)
            self.assertIsNone(duplicate_id)
            self.assertEqual(summary['settledGroupCount'], 1)
            self.assertEqual(summary['settlementState'], 'settled')
            saved = json.loads(path.read_text(encoding='utf-8'))
            rows = saved['captures'][0]['groups'][0]['alliances']
            self.assertEqual([row['finalRank'] for row in rows], list(range(12, 0, -1)))
            self.assertEqual([row['weeklyPoints'] for row in rows], list(range(1, 13)))
            self.assertEqual([row['cityScore'] for row in rows], [index * 10 for index in range(12)])
            # Direct placement needs no cumulative-score baseline metadata.
            self.assertTrue(all('settlementBaselineScore' not in row for row in rows))

    def test_build_capture_derives_overall_rank_for_sibling_halves_from_score_and_power(self):
        groups = [
            {
                'gameType': 2,
                'groupId': 100001,
                'groupInfo': [{
                    'unionId': 3100010001, 'unionName': '本半区盟', 'masterName': '盟主',
                    'rank': 1, 'cityScore': 10,
                }],
            },
            {
                'gameType': 2,
                'groupId': 200001,
                'groupInfo': [
                    {'unionId': 3100020001, 'unionName': '半区2甲', 'masterName': '甲', 'rank': 1, 'cityScore': 50},
                    {'unionId': 3100020002, 'unionName': '半区2乙', 'masterName': '乙', 'rank': 2, 'cityScore': 40},
                ],
            },
            {
                'gameType': 2,
                'groupId': 200002,
                'groupInfo': [
                    {'unionId': 3100020003, 'unionName': '半区2丙', 'masterName': '丙', 'rank': 1, 'cityScore': 30},
                    {'unionId': 3100020004, 'unionName': '半区2丁', 'masterName': '丁', 'rank': 2, 'cityScore': 20},
                ],
            },
            {
                # Same range, other gameType: ranked as its own bucket.
                'gameType': 1,
                'groupId': 200003,
                'groupInfo': [
                    {'unionId': 3100020005, 'unionName': '精锐甲', 'masterName': '戊', 'rank': 1, 'cityScore': 5},
                ],
            },
        ]
        ranks = {3100010001: {'unionScore': 30, 'unionRank': 7}}
        powers = {
            3100010001: '10',
            3100020001: '900',
            3100020002: '800',
            3100020003: '800',
            3100020004: '100',
            3100020005: '1',
        }
        history = {
            3100020001: {'rank': 1, 'point': 50, 'score': 30},
            3100020002: {'rank': 2, 'point': 40, 'score': 20},
            3100020003: {'rank': 3, 'point': 30, 'score': 20},
            3100020004: {'rank': 4, 'point': 20, 'score': 10},
            3100020005: {'rank': 1, 'point': 5, 'score': 12},
        }
        capture = collector.build_capture(
            {'gameType': 2, 'group': 100001}, groups, ranks, powers,
            captured_at=dt.datetime(2026, 12, 19, 13, 30, tzinfo=dt.timezone.utc),
            history_points=history,
        )
        rows = {
            row['unionId']: row
            for group in capture['groups']
            for row in group['alliances']
        }
        # Own half keeps the authoritative 209517 rank untouched.
        self.assertEqual(rows['3100010001']['overallRank'], 7)
        # Sibling half: score desc, then captured power desc (same score),
        # then union id asc.  200002 is a separate group of the same half.
        self.assertEqual(rows['3100020001']['overallRank'], 1)
        self.assertEqual(rows['3100020002']['overallRank'], 2)
        self.assertEqual(rows['3100020003']['overallRank'], 3)
        self.assertEqual(rows['3100020004']['overallRank'], 4)
        # Different gameType in the same range has its own leaderboard.
        self.assertEqual(rows['3100020005']['overallRank'], 1)

    def test_overall_rank_derivation_skips_halves_with_missing_scores(self):
        groups = [
            {
                'gameType': 2,
                'groupId': 200001,
                'alliances': [
                    {'unionId': '3100020001', 'score': 20, 'power': '10', 'overallRank': None},
                    {'unionId': '3100020002', 'score': None, 'power': '20', 'overallRank': None},
                ],
            },
        ]
        self.assertEqual(collector.derive_missing_overall_ranks(groups), 0)
        self.assertTrue(all(group_row.get('overallRank') is None for group_row in groups[0]['alliances']))

    def test_collection_summary_accepts_group_rank_and_city_score_as_rank_evidence(self):
        capture = self._capture(week=2, result_week=0, scores=[None] * 12)
        for index, row in enumerate(capture['groups'][0]['alliances']):
            row['groupRank'] = index + 1
            row['cityScore'] = 0
        # groupRank + cityScore replace the unavailable tier-wide overallRank,
        # but a missing cumulative score still counts as incomplete.
        self.assertEqual(collector.capture_collection_summary(capture)['missingRankCount'], 12)
        for row in capture['groups'][0]['alliances']:
            row['score'] = 13 - row['groupRank']
        summary = collector.capture_collection_summary(capture)
        self.assertEqual(summary['missingRankCount'], 0)
        self.assertFalse(summary['partial'])

    def test_collect_live_uses_group_point_history_for_uncovered_block_halves(self):
        class FakeWs:
            async def close(self):
                return None

        point_calls = []
        capture_calls = []

        async def fake_reconnect(_args):
            return FakeWs(), 99, []

        async def fake_base_info(_ws, _player_id, _timeout, _raw_frames):
            return {
                'ret': 0,
                'gameType': 2,
                'group': 100001,
                'gameTypeGroupDataArray': [{'gameType': 2, 'groupIdArray': [100001]}],
            }

        async def fake_group(_ws, _player_id, _game_type, _group_id, _timeout, _raw_frames):
            return {
                'ret': 0,
                'groupInfo': [
                    {'unionId': 3100010001, 'unionName': '榜单覆盖盟', 'masterName': '盟主1', 'rank': 1, 'cityScore': 500},
                    {'unionId': 3100010002, 'unionName': '历史补全盟', 'masterName': '盟主2', 'rank': 2, 'cityScore': 300},
                    {'unionId': 3100010003, 'unionName': '历史失败盟', 'masterName': '盟主3', 'rank': 3, 'cityScore': 100},
                ],
            }

        async def fake_rank_list(ws, player, game_type, group_id, start, end, timeout, frames):
            capture_calls.append('rank')
            return {'ret': 0, 'unionRankDataArray': [
                {'unionId': 3100010001, 'unionScore': 300, 'unionRank': 4},
            ]}

        async def fake_group_point_info(_ws, _player_id, union_id, _timeout, _raw_frames):
            point_calls.append(union_id)
            if union_id == 3100010002:
                return {'ret': 0, 'unionName': '历史补全盟', 'groupId': 100001, 'info': [
                    {'rank': 2, 'point': 300, 'gameType': 2, 'time': 1797685209},
                    {'rank': 5, 'point': 30, 'gameType': 2, 'time': 1797080407},
                ]}
            return {'ret': 30, 'unionName': '', 'info': [], 'groupId': None}

        async def fake_member_list(_ws, _player_id, union_id, _timeout, _raw_frames):
            capture_calls.append(('member', union_id))
            return {'ret': 0, 'joinMemberList': [{'fightValue': '10'}]}

        original_reconnect = collector.reconnect
        original_base_info = collector.holy.request_base_info
        original_group = collector.holy.request_group
        original_rank_list = collector.holy.request_rank_list
        original_group_point_info = collector.holy.request_group_point_info
        original_member_list = collector.holy.request_member_list
        collector.reconnect = fake_reconnect
        collector.holy.request_base_info = fake_base_info
        collector.holy.request_group = fake_group
        collector.holy.request_rank_list = fake_rank_list
        collector.holy.request_group_point_info = fake_group_point_info
        collector.holy.request_member_list = fake_member_list
        try:
            with mock.patch.object(collector.asyncio, 'sleep', new=mock.AsyncMock()):
                capture = asyncio.run(collector.collect_live(
                    SimpleNamespace(
                        account_id='fixture', timeout=0.1, sleep=0, retry_sleep=0,
                        skip_group_retry=True, stop_on_request_error=True,
                    ),
                    lambda *_args: None,
                ))
        finally:
            collector.reconnect = original_reconnect
            collector.holy.request_base_info = original_base_info
            collector.holy.request_group = original_group
            collector.holy.request_rank_list = original_rank_list
            collector.holy.request_group_point_info = original_group_point_info
            collector.holy.request_member_list = original_member_list

        # The 209517-covered union never needs 209507; a ret=30 lookup is
        # retried once, then stops further history reads without failing.
        self.assertEqual(point_calls, [3100010002, 3100010003, 3100010003])
        rows = {row['unionId']: row for row in capture['groups'][0]['alliances']}
        self.assertEqual(rows['3100010001']['score'], 300)
        self.assertEqual(rows['3100010001']['groupRank'], 1)
        self.assertEqual(rows['3100010001']['cityScore'], 500)
        self.assertEqual(rows['3100010002']['score'], 19)
        self.assertEqual(rows['3100010002']['groupRank'], 2)
        self.assertEqual(rows['3100010002']['cityScore'], 300)
        self.assertIsNone(rows['3100010003']['score'])
        self.assertEqual(rows['3100010003']['groupRank'], 3)
        self.assertEqual(rows['3100010003']['cityScore'], 100)
        self.assertIn('group_point_history', {
            warning['phase'] for warning in capture.get('collectionWarnings') or []
        })


class FinalBlockCollectionTests(unittest.TestCase):
    """One final role reads its own range plus the paired zone's adjacent range."""

    @staticmethod
    def _collect(base_info, responses, known_zones):
        class FakeWs:
            async def close(self):
                return None

        calls = []

        async def fake_reconnect(_args):
            return FakeWs(), 99, []

        async def fake_base_info(_ws, _player_id, _timeout, _raw_frames):
            return base_info

        async def fake_group(_ws, _player_id, game_type, group_id, _timeout, _raw_frames):
            calls.append((game_type, group_id))
            response = responses.get(group_id, {'ret': 9501, 'groupInfo': []})
            return {**response, 'groupInfo': list(response.get('groupInfo') or [])}

        def fake_known_zones(_month):
            return dictated_known_zones

        dictated_known_zones = known_zones
        original_reconnect = collector.reconnect
        original_base_info = collector.holy.request_base_info
        original_group = collector.holy.request_group
        original_known = collector.load_known_weekly_union_zones
        collector.reconnect = fake_reconnect
        collector.holy.request_base_info = fake_base_info
        collector.holy.request_group = fake_group
        collector.load_known_weekly_union_zones = fake_known_zones
        try:
            args = SimpleNamespace(
                account_id='fixture-final-block',
                timeout=0.1,
                sleep=0,
                retry_sleep=0,
                groups_only=True,
                skip_group_retry=True,
                stop_on_request_error=True,
                block_collect=True,
                final_block_collect=True,
                expected_jiuyou_scope=(None, None, None),
            )
            capture = asyncio.run(collector.collect_live(args, lambda *_: None))
        finally:
            collector.reconnect = original_reconnect
            collector.holy.request_base_info = original_base_info
            collector.holy.request_group = original_group
            collector.load_known_weekly_union_zones = original_known
        return capture, calls

    @staticmethod
    def _union_id(range_index, offset, row):
        return range_index * 1_000_000 + offset * 100 + row

    def _responses(self):
        responses = {}
        for range_index, total in {18: 4, 17: 3}.items():
            for offset in range(1, total + 1):
                group_id = range_index * 100000 + offset
                responses[group_id] = {
                    'ret': 0,
                    'groupInfo': [
                        {
                            'unionId': self._union_id(range_index, offset, row),
                            'unionName': f'决赛联盟{group_id}-{row}',
                            'masterName': f'盟主{row}',
                            'rank': row,
                        }
                        for row in range(1, 4)
                    ],
                }
            responses[range_index * 100000 + total + 1] = {'ret': 9501, 'groupInfo': []}
        return responses

    def _base_info(self):
        return {
            'ret': 0,
            'gameType': 3,
            'group': 1800001,
            'gameTypeGroupDataArray': [
                {'gameType': 3, 'groupIdArray': [1800001, 1800002, 1800003]},
                {'gameType': 4, 'groupIdArray': [1800004]},
            ],
        }

    def _known_zones(self):
        known = {}
        for offset in range(1, 5):
            for row in range(1, 4):
                known[str(self._union_id(18, offset, row))] = 2
        for offset in range(1, 4):
            for row in range(1, 4):
                known[str(self._union_id(17, offset, row))] = 1
        return known

    def test_final_block_reads_adjacent_zone_and_keeps_primary_resolution(self):
        capture, calls = self._collect(self._base_info(), self._responses(), self._known_zones())
        group_types = {
            (collector.clean_int(group.get('groupId')), group.get('gameType'))
            for group in capture['groups']
        }
        self.assertEqual(group_types, {
            (1700003, 4),
            (1700001, 3), (1700002, 3),
            (1800001, 3), (1800002, 3), (1800003, 3), (1800004, 4),
        })
        # Primary range votes zone 2 (even), so the paired zone is the lower
        # adjacent range 17.
        self.assertEqual(capture['half'], 'final')
        self.assertEqual(capture['zone'], 2)
        self.assertEqual(capture['detectedZone'], 3)
        partner_ids = [group_id for _type, group_id in calls if group_id // 100000 == 17]
        self.assertTrue(all(group_id // 100000 == 17 for group_id in partner_ids))
        self.assertEqual({group_id % 100000 for group_id in partner_ids}, {1, 2, 3, 4})
        self.assertNotIn('final_block_partner', [
            warning.get('phase') for warning in capture.get('collectionWarnings') or []
        ])

    def test_final_block_scopes_cover_both_resolved_zones(self):
        known = self._known_zones()
        known.update({str(self._union_id(18, offset, row)): 9
                      for offset in range(1, 5) for row in range(1, 4)})
        known.update({str(self._union_id(17, offset, row)): 10
                      for offset in range(1, 4) for row in range(1, 4)})
        capture = {
            'half': 'final',
            'eventMonth': '2026-12',
            'groups': [
                {'gameType': 3, 'groupId': 1800001,
                 'alliances': [{'unionId': str(self._union_id(18, 1, row))} for row in (1, 2, 3)]},
                {'gameType': 3, 'groupId': 1700001,
                 'alliances': [{'unionId': str(self._union_id(17, 1, row))} for row in (1, 2, 3)]},
            ],
        }
        with mock.patch.object(collector, 'load_known_weekly_union_zones', return_value=known):
            scopes = collector.final_capture_scopes(capture)
        self.assertEqual(scopes, [{'zone': 9, 'half': 'final'}, {'zone': 10, 'half': 'final'}])

    def test_final_zone_range_overrides_resolve_mixed_final_ranges(self):
        groups = [
            {'gameType': 3, 'groupId': 800001, 'alliances': []},
            {'gameType': 3, 'groupId': 900001, 'alliances': []},
            {'gameType': 3, 'groupId': 1000001, 'alliances': []},
            {'gameType': 3, 'groupId': 1200001, 'alliances': []},
            {'gameType': 3, 'groupId': 1300001, 'alliances': []},
        ]
        self.assertEqual(
            collector.final_zone_by_range(groups, {}, '2026-12'),
            {8: 13, 9: 14, 10: 15, 12: 10, 13: 11},
        )

    def test_final_zone_overrides_when_vote_has_no_consensus(self):
        capture = {
            'half': 'final',
            'eventMonth': '2026-12',
            'zone': 5,
            'detectedZone': 5,
            'primaryGroupId': 900001,
            'groups': [{
                'gameType': 3,
                'groupId': 900001,
                'alliances': [{'unionId': '101'}, {'unionId': '102'}],
            }],
        }
        with mock.patch.object(collector, 'load_known_weekly_union_zones', return_value={}):
            resolved = collector.resolve_final_capture_zone(capture)
        self.assertEqual(resolved['zone'], 14)
        self.assertEqual(resolved['detectedZone'], 5)

    def test_final_block_probes_adjacent_range_without_weekly_vote(self):
        capture, calls = self._collect(self._base_info(), self._responses(), {})
        self.assertEqual(len(capture['groups']), 7)
        self.assertTrue(any(group_id // 100000 == 17 for _type, group_id in calls))
        self.assertNotIn('final_block_partner', [
            warning.get('phase') for warning in capture.get('collectionWarnings') or []
        ])


if __name__ == '__main__':
    unittest.main()
