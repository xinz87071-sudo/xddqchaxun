import asyncio
from contextlib import ExitStack
import datetime as dt
import json
import os
import pathlib
import sqlite3
import tempfile
import threading
import unittest
from types import SimpleNamespace
from unittest import mock

import collect_jiuyou_admin_groups as collector
import collect_jiuyou_all_groups as coordinator


class JiuyouAllGroupsCoordinatorTests(unittest.TestCase):
    def test_busy_accounts_are_skipped_without_login_while_free_accounts_collect(self):
        self._assert_external_account_occupancy(['a'], ['b'])

    def test_all_busy_accounts_report_explicit_reason_without_any_login(self):
        self._assert_external_account_occupancy(['a', 'b'], [])

    def _assert_external_account_occupancy(self, occupied, expected_calls):
        import account_task_lock as locks
        calls = []
        ready, release = threading.Event(), threading.Event()
        async def collect(args, update):
            calls.append(args.account_id)
            return self._capture(args.account_id, [100001])
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            with mock.patch.dict(os.environ, {'XDDQ_ACCOUNT_LOCK_ROOT': str(root/'locks')}):
                def holder():
                    keys = [key for account_id in occupied for key in locks.account_keys(
                        account_id, accounts_file=collector.holy.DEFAULT_ACCOUNTS_FILE,
                        private_csv=collector.holy.DEFAULT_PRIVATE_CSV)]
                    with locks.AccountLease(keys):
                        ready.set()
                        release.wait(10)
                thread = threading.Thread(target=holder)
                thread.start()
                self.assertTrue(ready.wait(5))
                try:
                    result, _, _ = self._run_with_temp_store(root,
                        [self._account('a', 1), self._account('b', 2)], collect)
                finally:
                    release.set()
                    thread.join(5)
        self.assertEqual(calls, expected_calls)
        busy = [row for row in result['accounts'] if row.get('failureCode') == 'account_busy']
        self.assertEqual(len(busy), len(occupied))
        self.assertTrue(all(row['status'] == 'skipped' for row in busy))
        if not expected_calls:
            self.assertEqual(result['status'], 'failed')
            self.assertIn('所有所选账号均正在执行其他任务', result['message'])

    def test_block_mode_queues_blocks_sharing_login_account_instead_of_skipping(self):
        events = []
        started = []

        async def collect(args, update):
            started.append(args.account_id)
            events.append(('start', args.account_id))
            await asyncio.sleep(0.05 if args.account_id == 'shared-1' else 0.01)
            events.append(('finish', args.account_id))
            return self._capture(args.account_id, [100001])

        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts_file = root / 'accounts.json'
            accounts_file.write_text(json.dumps([
                {'id': 'shared-1', 'playerId': 12345, 'label': 'a'},
                {'id': 'shared-2', 'playerId': 12345, 'label': 'b'},
                {'id': 'other-3', 'playerId': 54321, 'label': 'c'},
            ]), encoding='utf-8')
            csv_file = root / 'accounts.csv'
            csv_file.write_text(
                'account_id,region_id,account,password\n'
                'shared-1,1,userA,p\nshared-2,2,userA,p\nother-3,3,userB,p\n',
                encoding='utf-8',
            )
            accounts = [
                {**self._account('shared-1', 1), 'accountsFile': str(accounts_file), 'privateCsv': str(csv_file)},
                {**self._account('shared-2', 2), 'accountsFile': str(accounts_file), 'privateCsv': str(csv_file)},
                {**self._account('other-3', 3), 'accountsFile': str(accounts_file), 'privateCsv': str(csv_file)},
            ]

            async def scenario(job_id, plan_accounts, jobs, database):
                return await coordinator.run_batch(job_id, plan_accounts, concurrency=3, block_mode=True)

            with mock.patch.dict(os.environ, {'XDDQ_ACCOUNT_LOCK_ROOT': str(root / 'locks')}):
                result, persisted_job, _ = self._run_with_temp_store(
                    root, accounts, collect, scenario=scenario,
                )
        self.assertEqual(result['status'], 'success')
        self.assertEqual(result['accountSuccess'], 3)
        self.assertEqual(result['accountSkipped'], 0)
        self.assertEqual(persisted_job['blockMode'], True)
        self.assertEqual(len(started), 3)
        self.assertEqual(started[0], 'shared-1')
        self.assertIn('other-3', started[:2])
        self.assertEqual(started[2], 'shared-2')
        self.assertLess(events.index(('finish', 'shared-1')), events.index(('start', 'shared-2')))
        self.assertTrue(all(row['status'] == 'success' for row in persisted_job['accounts']))

    def test_scope_for_group_uses_bracket_aware_twenty_zone_mapping(self):
        self.assertEqual(
            coordinator._scope_for_group(1, 4000001),
            {'zone': 20, 'half': 'lower'},
        )
        self.assertEqual(
            coordinator._scope_for_group(3, 1600001),
            {'zone': 1, 'half': 'final'},
        )

    def test_package_write_failure_never_claims_success_or_saves_capture(self):
        async def collect(args, update):
            return self._capture(args.account_id, [100001])

        async def scenario(job_id, accounts, _jobs, _database):
            with (mock.patch.object(collector, 'collect_live', side_effect=collect),
                  mock.patch.object(collector, 'write_local_capture_package', side_effect=collector.LocalExportWriteError('offline')),
                  mock.patch.object(collector, 'save_capture') as save):
                result = await coordinator.run_batch(job_id, accounts, export_packages=True)
                save.assert_not_called()
                return result

        with tempfile.TemporaryDirectory() as tmp:
            result, _, _ = self._run_with_temp_store(pathlib.Path(tmp), [self._account('a', 1)], None, scenario=scenario)
        self.assertEqual(result['accountFailed'], 1)
        self.assertNotIn('exportRelativePath', result['accounts'][0])
        self.assertEqual(result['accounts'][0]['failureCode'], 'local_export_write_error')

    def test_interruption_preserves_scope_concurrency_above_full_pool_limit(self):
        with tempfile.TemporaryDirectory() as tmp:
            accounts = [{**self._account(f'a{i}', i), 'scopeKey': f'{i}:upper'} for i in range(1, 21)]
            job = coordinator._initial_job('scope-interrupted', accounts, '', concurrency=20)
            with mock.patch.object(coordinator, 'JOBS_DIR', pathlib.Path(tmp)):
                coordinator._write_job(job['id'], job)
                result = coordinator._interrupted_job(job['id'], accounts)
            self.assertEqual(result['concurrency'], 20)
            self.assertEqual(result['accountFailed'], 20)
            self.assertEqual(result['accounts'][-1]['scopeKey'], '20:upper')

    def test_scope_batch_parallel_progress_and_capture_package(self):
        async def scenario(job_id, accounts, jobs, _database):
            started = set()
            release = asyncio.Event()

            async def collect(args, update):
                started.add(args.account_id)
                update(42, '已读取九幽积分榜')
                await release.wait()
                capture = self._capture(args.account_id, [100001 if args.account_id == 'a' else 200001])
                capture.update(zone=1 if args.account_id == 'a' else 2, half='upper')
                return capture

            with mock.patch.object(collector, 'collect_live', side_effect=collect), mock.patch.object(collector, 'OUTPUTS_ROOT', jobs.parent):
                task = asyncio.create_task(coordinator.run_batch(job_id, accounts, export_packages=True))
                try:
                    await self._wait_until(lambda: len(started) == 2)
                    progress = json.loads((jobs / f'{job_id}.json').read_text(encoding='utf-8'))
                    self.assertEqual([r.get('progress') for r in progress['accounts']], [42, 42])
                finally:
                    release.set()
                    result = await task
                for row in result['accounts']:
                    relative = row['exportRelativePath']
                    package = json.loads((jobs.parent / 'jiuyou_admin' / 'exports' / relative).read_text(encoding='utf-8'))
                    self.assertEqual(package['format'], 'wendingtai-jiuyou-import')
                    self.assertEqual(package['capture']['half'], 'upper')
                    self.assertEqual(row['progress'], 100)
                return result

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [{**self._account('a', 1), 'scopeKey': '1:upper'}, {**self._account('b', 2), 'scopeKey': '2:upper'}]
            result, _saved, _db = self._run_with_temp_store(pathlib.Path(tmp), accounts, None, scenario=scenario)
        self.assertEqual(result['accountSuccess'], 2)

    def test_scope_batch_serializes_same_account_and_rejects_wrong_scope(self):
        active = set()
        overlap = []

        async def collect(args, update):
            if args.account_id in active:
                overlap.append(args.account_id)
            active.add(args.account_id)
            await asyncio.sleep(0.01)
            active.remove(args.account_id)
            capture = self._capture(args.account_id, [100001])
            capture.update(zone=1, half='upper')
            return capture

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [{**self._account('a', 1), 'scopeKey': '1:upper'}, {**self._account('a', 2), 'scopeKey': '2:upper'}]
            result, _saved, _db = self._run_with_temp_store(pathlib.Path(tmp), accounts, collect)
        self.assertEqual(overlap, [])
        self.assertEqual(result['accountSuccess'], 1)
        self.assertEqual(result['accounts'][1]['failureCode'], 'scope_mismatch')

    @staticmethod
    def _account(account_id, index, status='queued', reason_code=None):
        return {
            'accountId': account_id,
            'index': index,
            'label': f'账号{index}',
            'status': status,
            'reasonCode': reason_code,
            'message': coordinator.SKIP_MESSAGES.get(reason_code),
        }

    @staticmethod
    def _group(group_id):
        return {
            'gameType': 2,
            'groupId': group_id,
            'groupLabel': f'神威-{group_id}',
            'alliances': [
                {
                    'seedRank': index,
                    'unionId': str(group_id * 100 + index),
                    'name': f'妖盟{group_id}-{index}',
                    'leaderName': f'盟主{index}',
                    'power': f'{index * 1000}',
                    'score': index,
                    'overallRank': index,
                }
                for index in range(1, 13)
            ],
        }

    @classmethod
    def _capture(cls, account_id, group_ids, *, event_month=None, week_index=None):
        captured_at = dt.datetime.now(dt.timezone.utc).replace(microsecond=0)
        actual_month, actual_week = collector.event_schedule(captured_at)
        return {
            'id': f'fake-{account_id}',
            'accountId': account_id,
            'eventMonth': event_month or actual_month,
            'weekIndex': week_index or actual_week,
            'resultWeekIndex': 0,
            'createdAt': captured_at.isoformat().replace('+00:00', 'Z'),
            'groups': [cls._group(group_id) for group_id in group_ids],
        }

    @staticmethod
    async def _wait_until(predicate, timeout=5):
        deadline = asyncio.get_running_loop().time() + timeout
        while not predicate():
            if asyncio.get_running_loop().time() >= deadline:
                raise AssertionError('timed out waiting for coordinator state')
            await asyncio.sleep(0.001)

    def _run_with_temp_store(
        self,
        root,
        accounts,
        collect_live,
        *,
        scenario=None,
        append_hook=None,
        period_provider=None,
        concurrency=coordinator.MAX_CONCURRENCY,
        interval_seconds=0.0,
    ):
        jobs = root / 'jiuyou_jobs'
        jobs.mkdir(parents=True, exist_ok=True)
        database = root / 'jiuyou.sqlite'
        job_id = '7c45c8af-040d-4c35-a5c1-5ad19fc512aa'

        def build_args(account_id, _login_json=''):
            return SimpleNamespace(account_id=account_id)

        async def invoke():
            if scenario is not None:
                return await scenario(job_id, accounts, jobs, database)
            return await coordinator.run_batch(
                job_id,
                accounts,
                concurrency=concurrency,
                interval_seconds=interval_seconds,
            )

        read_period = period_provider or (lambda: collector.event_schedule())
        patchers = [
            mock.patch.object(coordinator, 'JOBS_DIR', jobs),
            mock.patch.object(collector, 'JOBS_DIR', jobs),
            mock.patch.object(coordinator, '_current_period', side_effect=read_period),
            mock.patch.object(coordinator, 'PERIOD_CHECK_INTERVAL_SECONDS', 0.005),
            mock.patch.object(collector, 'build_holy_args', side_effect=build_args),
            mock.patch.object(collector, 'collect_live', side_effect=collect_live),
            mock.patch.dict(os.environ, {'XDDQ_JIUYOU_DB': str(database)}),
        ]
        if append_hook is not None:
            patchers.append(mock.patch.object(collector, 'save_capture', side_effect=append_hook))
        with ExitStack() as stack:
            for patcher in patchers:
                stack.enter_context(patcher)
            result = asyncio.run(invoke())
        persisted_job = json.loads((jobs / f'{job_id}.json').read_text(encoding='utf-8'))
        return result, persisted_job, database

    def test_all_ready_accounts_are_collected_once_and_partial_overlaps_are_appended(self):
        calls = []
        tmp_path_holder = ['']

        async def fake_collect_live(args, update):
            calls.append(args.account_id)
            self.assertFalse(args.groups_only)
            self.assertTrue(args.skip_group_retry)
            self.assertTrue(args.stop_on_request_error)
            self.assertTrue(args.async_login_refresh)
            self.assertTrue(args.strict_batch_runtime)
            self.assertFalse(args.existing_login_json_only)
            self.assertTrue(hasattr(args.account_library_lock, 'acquire'))
            self.assertIsInstance(args.login_cancel_event, threading.Event)
            self.assertFalse(args.login_cancel_event.is_set())
            job_file = pathlib.Path(tmp_path_holder[0]) / 'jiuyou_jobs' / '7c45c8af-040d-4c35-a5c1-5ad19fc512aa.json'
            in_progress = json.loads(job_file.read_text(encoding='utf-8'))
            expected_index = 1 if args.account_id == 'account-a' else 3
            self.assertEqual(in_progress['accounts'][expected_index - 1]['status'], 'running')
            update(99, 'fixture completed')
            group_ids = {'account-a': [100001, 100002], 'account-b': [100002, 100003]}[args.account_id]
            return self._capture(args.account_id, group_ids)

        with tempfile.TemporaryDirectory() as tmp:
            tmp_path_holder[0] = tmp
            accounts = [
                self._account('account-a', 1),
                self._account('account-skip', 2, 'skipped', 'missing_password'),
                self._account('account-b', 3),
            ]
            result, persisted_job, database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live,
            )

            self.assertEqual(set(calls), {'account-a', 'account-b'})
            self.assertEqual(result['status'], 'success')
            self.assertTrue(result['partial'])
            self.assertEqual(result['concurrency'], 16)
            self.assertEqual(result['activeAccountCount'], 0)
            self.assertEqual(result['accountTotal'], 3)
            self.assertEqual(result['accountCompleted'], 3)
            self.assertEqual(result['accountSuccess'], 2)
            self.assertEqual(result['accountSkipped'], 1)
            self.assertEqual(result['accountFailed'], 0)
            self.assertEqual(result['groupCount'], 3)
            self.assertEqual(result['addedGroupCount'], 3)
            self.assertEqual(result['duplicateGroupCount'], 1)
            expected_scope = [{'zone': 1, 'half': 'upper'}]
            self.assertEqual(result['accounts'][0]['capturedScopes'], expected_scope)
            self.assertEqual(result['accounts'][2]['capturedScopes'], expected_scope)
            self.assertEqual(result['capturedScopes'], expected_scope)
            self.assertNotIn('accountId', json.dumps(persisted_job))
            self.assertEqual(persisted_job['accounts'][0]['status'], 'success')
            self.assertEqual(persisted_job['accounts'][1]['status'], 'skipped')
            self.assertEqual(persisted_job['accounts'][2]['capturedScopes'], expected_scope)
            self.assertTrue(all(row['status'] not in ('queued', 'running') for row in persisted_job['accounts']))

            conn = sqlite3.connect(database)
            try:
                rows = conn.execute('SELECT payload FROM jiuyou_captures').fetchall()
            finally:
                conn.close()
            saved = [json.loads(row[0]) for row in rows]
            self.assertEqual({group['groupId'] for item in saved for group in item['groups']},
                             {100001, 100002, 100003})
            self.assertTrue(all(item['status'] == 'pending_review' for item in saved))
            self.assertTrue(all(item['resultWeekIndex'] == 0 for item in saved))
            self.assertTrue(all(
                alliance['power'] == str(alliance['seedRank'] * 1000)
                and alliance['score'] == alliance['seedRank']
                and alliance['overallRank'] == alliance['seedRank']
                for item in saved for group in item['groups'] for alliance in group['alliances']
            ))

    def test_twenty_accounts_run_at_sixteen_and_roll_forward_with_serial_dedup(self):
        started = set()
        release = {}
        active = 0
        peak_active = 0
        closed = []
        account_locks = []
        cancel_events = {}
        append_calls = []
        append_active = 0
        append_peak = 0
        original_append = collector.save_capture

        def append_hook(capture, *, detailed=False):
            nonlocal append_active, append_peak
            append_active += 1
            append_peak = max(append_peak, append_active)
            append_calls.append(tuple(group['groupId'] for group in capture['groups']))
            try:
                return original_append(capture, detailed=detailed)
            finally:
                append_active -= 1

        async def fake_collect_live(args, _update):
            nonlocal active, peak_active
            name = args.account_id
            account_locks.append(args.account_library_lock)
            cancel_events[name] = args.login_cancel_event
            active += 1
            peak_active = max(peak_active, active)
            started.add(name)
            release[name] = asyncio.Event()
            try:
                await release[name].wait()
                number = int(name.removeprefix('account-'))
                return self._capture(name, [200000 + ((number - 1) // 2)])
            finally:
                active -= 1
                closed.append(name)

        async def scenario(job_id, accounts, jobs, _database):
            batch = asyncio.create_task(coordinator.run_batch(job_id, accounts))
            await self._wait_until(lambda: len(started) == 16)
            live_job = json.loads((jobs / f'{job_id}.json').read_text(encoding='utf-8'))
            self.assertEqual(live_job['concurrency'], 16)
            self.assertEqual(live_job['activeAccountCount'], 16)

            # Release one slot at a time and prove each completion triggers a
            # rolling replacement while the other 15 sessions remain active.
            for index in range(1, 5):
                release[f'account-{index}'].set()
                await self._wait_until(lambda: f'account-{16 + index}' in started)
                live_job = json.loads((jobs / f'{job_id}.json').read_text(encoding='utf-8'))
                self.assertEqual(live_job['activeAccountCount'], 16)

            for gate in release.values():
                gate.set()
            return await batch

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account(f'account-{index}', index) for index in range(1, 21)]
            result, persisted_job, database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live,
                scenario=scenario,
                append_hook=append_hook,
            )

            self.assertEqual(peak_active, 16)
            self.assertEqual(len(started), 20)
            self.assertEqual(len(set(closed)), 20)
            self.assertEqual(active, 0)
            self.assertEqual(len({id(lock) for lock in account_locks}), 1)
            self.assertEqual(len({id(event) for event in cancel_events.values()}), 20)
            self.assertTrue(all(event.is_set() for event in cancel_events.values()))
            self.assertEqual(append_peak, 1)
            self.assertEqual(len(append_calls), 20)
            self.assertEqual(result['status'], 'success')
            self.assertFalse(result['partial'])
            self.assertEqual(result['concurrency'], 16)
            self.assertEqual(result['activeAccountCount'], 0)
            self.assertEqual(result['accountTotal'], 20)
            self.assertEqual(result['accountCompleted'], 20)
            self.assertEqual(result['accountSuccess'], 20)
            self.assertEqual(result['accountFailed'], 0)
            self.assertEqual(result['accountSkipped'], 0)
            self.assertEqual(result['groupCount'], 10)
            self.assertEqual(result['addedGroupCount'], 10)
            self.assertEqual(result['duplicateGroupCount'], 10)
            self.assertTrue(all(row['status'] == 'success' for row in persisted_job['accounts']))
            self.assertNotIn('accountId', json.dumps(persisted_job))

            conn = sqlite3.connect(database)
            try:
                rows = conn.execute('SELECT payload FROM jiuyou_captures').fetchall()
            finally:
                conn.close()
            saved = [json.loads(row[0]) for row in rows]
            self.assertEqual({group['groupId'] for item in saved for group in item['groups']},
                             set(range(200000, 200010)))

    def test_custom_concurrency_limits_sessions_and_is_reflected_in_jobs(self):
        for concurrency in (1, 3, 16):
            with self.subTest(concurrency=concurrency):
                active = 0
                peak_active = 0

                async def fake_collect_live(args, _update):
                    nonlocal active, peak_active
                    active += 1
                    peak_active = max(peak_active, active)
                    try:
                        await asyncio.sleep(0.01)
                        return self._capture(args.account_id, [100001])
                    finally:
                        active -= 1

                with tempfile.TemporaryDirectory() as tmp:
                    accounts = [self._account(f'account-{index}', index) for index in range(1, 21)]
                    result, persisted_job, _database = self._run_with_temp_store(
                        pathlib.Path(tmp),
                        accounts,
                        fake_collect_live,
                        concurrency=concurrency,
                    )

                self.assertEqual(peak_active, concurrency)
                self.assertEqual(result['concurrency'], concurrency)
                self.assertEqual(persisted_job['concurrency'], concurrency)
                self.assertEqual(result['intervalSeconds'], 0.0)
                self.assertLessEqual(peak_active, concurrency)

    def test_global_start_interval_does_not_pause_already_running_accounts(self):
        interval_seconds = 0.04
        started = []
        active = set()
        release_first = None

        async def fake_collect_live(args, _update):
            name = args.account_id
            started.append((name, asyncio.get_running_loop().time()))
            active.add(name)
            try:
                if name == 'account-1':
                    await release_first.wait()
                else:
                    await asyncio.sleep(0.003)
                return self._capture(name, [100001])
            finally:
                active.remove(name)

        async def scenario(job_id, accounts, _jobs, _database):
            nonlocal release_first
            release_first = asyncio.Event()
            batch = asyncio.create_task(coordinator.run_batch(
                job_id,
                accounts,
                concurrency=3,
                interval_seconds=interval_seconds,
            ))
            await self._wait_until(lambda: len(started) == 4)
            self.assertIn('account-1', active)
            release_first.set()
            return await batch

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account(f'account-{index}', index) for index in range(1, 5)]
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live, scenario=scenario,
            )

        start_times = [started_at for _name, started_at in started]
        self.assertEqual(len(start_times), 4)
        self.assertTrue(all(
            later - earlier >= interval_seconds - 0.002
            for earlier, later in zip(start_times, start_times[1:])
        ))
        self.assertEqual(result['concurrency'], 3)
        self.assertEqual(result['intervalSeconds'], interval_seconds)
        self.assertEqual(persisted_job['intervalSeconds'], interval_seconds)

    def test_period_change_during_interval_wait_stops_without_refilling(self):
        calls = []
        initial_period = collector.event_schedule()
        clock_period = [initial_period]

        async def fake_collect_live(args, _update):
            calls.append(args.account_id)
            return self._capture(args.account_id, [100001])

        async def scenario(job_id, accounts, _jobs, _database):
            batch = asyncio.create_task(coordinator.run_batch(
                job_id,
                accounts,
                concurrency=1,
                interval_seconds=0.2,
            ))
            await self._wait_until(lambda: len(calls) == 1)
            clock_period[0] = ('2099-01', 1)
            return await batch

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account(f'account-{index}', index) for index in range(1, 5)]
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp),
                accounts,
                fake_collect_live,
                scenario=scenario,
                period_provider=lambda: clock_period[0],
            )

        self.assertEqual(calls, ['account-1'])
        self.assertEqual(result['accountSuccess'], 1)
        self.assertEqual(result['accountSkipped'], 3)
        self.assertEqual(result['accounts'][0]['capturedScopes'], [{'zone': 1, 'half': 'upper'}])
        self.assertTrue(all(row['status'] == 'skipped' for row in persisted_job['accounts'][1:]))
        self.assertIn('活动月份或周次发生变化', result['message'])

    def test_existing_json_batch_reports_only_verified_group_scopes_including_duplicates(self):
        async def fake_collect_live(args, _update):
            capture = self._capture(args.account_id, [100001, 200001, 500001])
            capture['groups'][2]['gameType'] = 4
            return capture

        with tempfile.TemporaryDirectory() as tmp:
            account = self._account('account-json', 1)
            account['loginMode'] = 'existing_json'
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), [account], fake_collect_live,
            )

        expected = [
            {'zone': 1, 'half': 'upper'},
            {'zone': 1, 'half': 'lower'},
            {'zone': 3, 'half': 'final'},
        ]
        self.assertEqual(result['status'], 'success')
        self.assertEqual(result['accounts'][0]['capturedScopes'], expected)
        self.assertEqual(result['capturedScopes'], expected)
        self.assertEqual(persisted_job['accounts'][0]['capturedScopes'], expected)
        self.assertEqual(persisted_job['capturedScopes'], expected)
        self.assertNotIn('account-json', json.dumps(persisted_job))
        self.assertNotIn('loginMode', json.dumps(persisted_job))

    def test_failed_or_empty_group_responses_do_not_report_captured_scopes(self):
        async def fake_collect_live(args, _update):
            capture = self._capture(args.account_id, [])
            if args.account_id == 'invalid':
                capture['groups'] = [{'gameType': 2, 'groupId': 99999}]
            return capture

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account('empty', 1), self._account('invalid', 2)]
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live,
            )

        self.assertEqual(result['accountSuccess'], 0)
        self.assertTrue(all(row['status'] == 'failed' for row in result['accounts']))
        self.assertTrue(all(row['capturedScopes'] == [] for row in result['accounts']))
        self.assertEqual(result['capturedScopes'], [])
        self.assertTrue(all(row['capturedScopes'] == [] for row in persisted_job['accounts']))

    def test_cli_options_validate_ranges_and_keep_default_settings(self):
        base = ['--plan-file', 'plan.json', '--job-id', 'job-id']
        defaults = coordinator.parse_args(base)
        self.assertEqual(defaults.concurrency, 16)
        self.assertEqual(defaults.interval_seconds, 0.0)
        parsed = coordinator.parse_args(base + ['--concurrency', '3', '--interval-seconds', '1.25'])
        self.assertEqual(parsed.concurrency, 3)
        self.assertEqual(parsed.interval_seconds, 1.25)
        for option, value in (
            ('--concurrency', '0'),
            ('--concurrency', '17'),
            ('--concurrency', '1.5'),
            ('--interval-seconds', '-0.1'),
            ('--interval-seconds', '300.1'),
            ('--interval-seconds', 'nan'),
            ('--interval-seconds', 'inf'),
        ):
            with self.subTest(option=option, value=value):
                with self.assertRaises(SystemExit):
                    coordinator.parse_args(base + [option, value])

    def test_risk_control_fails_only_current_account_and_keeps_refilling(self):
        calls = []
        closed = []
        cancelled = []
        risk_signal = None
        blocker = None

        async def fake_collect_live(args, _update):
            calls.append(args.account_id)
            try:
                if args.account_id == 'account-1':
                    await risk_signal.wait()
                    raise RuntimeError('captcha challenge')
                await blocker.wait()
                return self._capture(args.account_id, [100001])
            except asyncio.CancelledError:
                cancelled.append(args.account_id)
                raise
            finally:
                closed.append(args.account_id)

        async def scenario(job_id, accounts, jobs, _database):
            nonlocal risk_signal, blocker
            risk_signal = asyncio.Event()
            blocker = asyncio.Event()
            batch = asyncio.create_task(coordinator.run_batch(job_id, accounts))
            await self._wait_until(lambda: len(calls) == 16)
            live_job = json.loads((jobs / f'{job_id}.json').read_text(encoding='utf-8'))
            self.assertEqual(live_job['activeAccountCount'], 16)
            risk_signal.set()
            try:
                await self._wait_until(lambda: batch.done() or len(calls) > 16)
            finally:
                blocker.set()
            return await batch

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account(f'account-{index}', index) for index in range(1, 21)]
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live, scenario=scenario,
            )

            self.assertEqual(len(calls), 20)
            self.assertEqual(len(closed), 20)
            self.assertEqual(cancelled, [])
            self.assertEqual(result['accountFailed'], 1)
            self.assertEqual(result['accountSuccess'], 19)
            self.assertEqual(result['accountSkipped'], 0)
            self.assertEqual(result['accountCompleted'], 20)
            self.assertEqual(result['activeAccountCount'], 0)
            self.assertEqual(persisted_job['accounts'][0]['failureCode'], 'risk_control_or_captcha')
            self.assertTrue(all(row['status'] == 'success' for row in persisted_job['accounts'][1:]))
            self.assertTrue(all(row['status'] not in ('queued', 'running') for row in persisted_job['accounts']))

    def test_three_consecutive_network_failures_stop_refill_and_drain_active_sessions(self):
        calls = []
        closed = []
        cancelled = []
        first_three = {}
        blocker = None

        async def fake_collect_live(args, _update):
            calls.append(args.account_id)
            number = int(args.account_id.removeprefix('network-'))
            try:
                if number <= 3:
                    await first_three[number].wait()
                    raise TimeoutError()
                await blocker.wait()
            except asyncio.CancelledError:
                cancelled.append(args.account_id)
                raise
            finally:
                closed.append(args.account_id)

        async def scenario(job_id, accounts, _jobs, _database):
            nonlocal blocker
            first_three.update({number: asyncio.Event() for number in range(1, 4)})
            blocker = asyncio.Event()
            batch = asyncio.create_task(coordinator.run_batch(job_id, accounts))
            await self._wait_until(lambda: len(calls) == 16)
            for event in first_three.values():
                event.set()
            return await batch

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account(f'network-{index}', index) for index in range(1, 21)]
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live, scenario=scenario,
            )

            self.assertEqual(len(calls), 16)
            self.assertEqual(len(closed), 16)
            self.assertEqual(len(cancelled), 13)
            self.assertEqual(result['status'], 'failed')
            self.assertEqual(result['accountFailed'], 3)
            self.assertEqual(result['accountSkipped'], 17)
            self.assertEqual(result['accountCompleted'], 20)
            self.assertEqual(result['activeAccountCount'], 0)
            self.assertEqual(persisted_job['accounts'][2]['failureCode'], 'network_error')
            self.assertTrue(all(row['status'] == 'skipped' for row in persisted_job['accounts'][3:]))
            self.assertIn('连续网络或会话失败', result['message'])

    def test_external_scheduler_cancel_sets_all_login_events_and_finalizes_job(self):
        calls = []
        closed = []
        events = {}
        blocker = None

        async def fake_collect_live(args, _update):
            calls.append(args.account_id)
            events[args.account_id] = args.login_cancel_event
            try:
                await blocker.wait()
            except asyncio.CancelledError:
                raise
            finally:
                closed.append(args.account_id)

        async def scenario(job_id, accounts, _jobs, _database):
            nonlocal blocker
            blocker = asyncio.Event()
            batch = asyncio.create_task(coordinator.run_batch(job_id, accounts))
            await self._wait_until(lambda: len(calls) == 16)
            batch.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await batch
            self.assertEqual(len(closed), 16)
            self.assertTrue(all(event.is_set() for event in events.values()))
            # main() uses the same recovery path after an interrupted async run.
            return coordinator._interrupted_job(job_id, accounts)

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account(f'account-{index}', index) for index in range(1, 21)]
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live, scenario=scenario,
            )

            self.assertEqual(len(calls), 16)
            self.assertEqual(len(closed), 16)
            self.assertEqual(result['status'], 'failed')
            self.assertEqual(result['accountFailed'], 20)
            self.assertEqual(result['accountCompleted'], 20)
            self.assertEqual(result['activeAccountCount'], 0)
            self.assertTrue(all(row['status'] == 'failed' for row in persisted_job['accounts']))

    def test_period_mismatch_keeps_completed_successes_and_skips_other_active_accounts(self):
        calls = []
        closed = []
        cancelled = []
        mismatch_signal = None
        blocker = None

        async def fake_collect_live(args, _update):
            calls.append(args.account_id)
            try:
                if args.account_id == 'account-1':
                    await mismatch_signal.wait()
                    return self._capture(args.account_id, [300001], event_month='2099-01', week_index=1)
                if args.account_id == 'account-2':
                    await mismatch_signal.wait()
                    return self._capture(args.account_id, [300002])
                await blocker.wait()
            except asyncio.CancelledError:
                cancelled.append(args.account_id)
                raise
            finally:
                closed.append(args.account_id)

        async def scenario(job_id, accounts, _jobs, _database):
            nonlocal mismatch_signal, blocker
            mismatch_signal = asyncio.Event()
            blocker = asyncio.Event()
            batch = asyncio.create_task(coordinator.run_batch(job_id, accounts))
            await self._wait_until(lambda: len(calls) == 16)
            mismatch_signal.set()
            return await batch

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account(f'account-{index}', index) for index in range(1, 21)]
            result, persisted_job, database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live, scenario=scenario,
            )

            self.assertEqual(len(calls), 16)
            self.assertEqual(len(closed), 16)
            self.assertEqual(result['status'], 'success')
            self.assertEqual(result['accountSuccess'], 1)
            self.assertEqual(result['accountFailed'], 1)
            self.assertEqual(result['accountSkipped'], 18)
            self.assertEqual(result['accountCompleted'], 20)
            self.assertEqual(result['activeAccountCount'], 0)
            self.assertEqual(result['accounts'][0]['failureCode'], 'period_changed')
            self.assertEqual(result['accounts'][1]['status'], 'success')
            self.assertTrue(all(row['status'] == 'skipped' for row in persisted_job['accounts'][2:]))
            self.assertEqual(len(cancelled), 14)
            self.assertIn('活动月份或周次发生变化', result['message'])
            self.assertTrue(database.exists())
            conn = sqlite3.connect(database)
            try:
                saved = [json.loads(row[0]) for row in conn.execute('SELECT payload FROM jiuyou_captures')]
            finally:
                conn.close()
            self.assertEqual({group['groupId'] for item in saved for group in item['groups']}, {300002})

    def test_wall_clock_period_change_keeps_completed_expected_period_capture(self):
        calls = []
        closed = []
        cancelled = []
        completed = set()
        release_first = None
        blocker = None
        clock_period = [collector.event_schedule()]

        async def fake_collect_live(args, _update):
            calls.append(args.account_id)
            try:
                if args.account_id == 'account-1':
                    await release_first.wait()
                    capture = self._capture(args.account_id, [350001])
                    completed.add(args.account_id)
                    return capture
                await blocker.wait()
            except asyncio.CancelledError:
                cancelled.append(args.account_id)
                raise
            finally:
                closed.append(args.account_id)

        async def scenario(job_id, accounts, _jobs, _database):
            nonlocal release_first, blocker
            release_first = asyncio.Event()
            blocker = asyncio.Event()
            batch = asyncio.create_task(coordinator.run_batch(job_id, accounts))
            await self._wait_until(lambda: len(calls) == 16)
            clock_period[0] = ('2099-01', 1)
            release_first.set()
            await self._wait_until(lambda: 'account-1' in completed)
            return await batch

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account(f'account-{index}', index) for index in range(1, 21)]
            result, persisted_job, database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live,
                scenario=scenario,
                period_provider=lambda: clock_period[0],
            )

            self.assertEqual(len(calls), 16)
            self.assertEqual(len(closed), 16)
            self.assertEqual(len(cancelled), 15)
            self.assertEqual(result['status'], 'success')
            self.assertEqual(result['accountSuccess'], 1)
            self.assertEqual(result['accountFailed'], 0)
            self.assertEqual(result['accountSkipped'], 19)
            self.assertEqual(result['accountCompleted'], 20)
            self.assertEqual(result['activeAccountCount'], 0)
            self.assertEqual(persisted_job['accounts'][0]['status'], 'success')
            self.assertTrue(all(row['status'] == 'skipped' for row in persisted_job['accounts'][1:]))
            self.assertIn('活动月份或周次发生变化', result['message'])
            conn = sqlite3.connect(database)
            try:
                saved = [json.loads(row[0]) for row in conn.execute('SELECT payload FROM jiuyou_captures')]
            finally:
                conn.close()
            self.assertEqual({group['groupId'] for item in saved for group in item['groups']}, {350001})

    def test_account_configuration_failure_does_not_stop_later_account(self):
        calls = []

        async def fake_collect_live(args, _update):
            calls.append(args.account_id)
            if args.account_id == 'bad-config':
                raise RuntimeError('未找到跨区账号')
            return self._capture(args.account_id, [100001])

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account('bad-config', 1), self._account('working', 2)]
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fake_collect_live,
            )

            self.assertEqual(set(calls), {'bad-config', 'working'})
            self.assertEqual(result['status'], 'success')
            self.assertTrue(result['partial'])
            self.assertEqual(result['accountFailed'], 1)
            self.assertEqual(result['accountSuccess'], 1)
            self.assertEqual(result['activeAccountCount'], 0)
            self.assertEqual(persisted_job['accounts'][0]['failureCode'], 'account_configuration')

    def test_interrupted_job_preserves_written_success_counts_and_group_summary(self):
        with tempfile.TemporaryDirectory() as tmp:
            jobs = pathlib.Path(tmp) / 'jiuyou_jobs'
            jobs.mkdir()
            job_id = '7c45c8af-040d-4c35-a5c1-5ad19fc512aa'
            accounts = [self._account('account-a', 1), self._account('account-b', 2)]
            job = coordinator._initial_job(
                job_id, accounts, '2026-10-09T00:00:00Z', concurrency=3, interval_seconds=1.25,
            )
            job['accounts'][0].update(status='success', groupCount=2, message='已读取 2 个分组')
            job['accounts'][1].update(status='running', message='正在连接并读取九幽分组')
            job.update(
                accountCompleted=1,
                accountSuccess=1,
                groupCount=2,
                addedGroupCount=2,
                activeAccountCount=1,
            )
            collector.write_job(job_id, job, jobs)

            with mock.patch.object(coordinator, 'JOBS_DIR', jobs):
                interrupted = coordinator._interrupted_job(job_id, accounts)

            self.assertEqual(interrupted['status'], 'failed')
            self.assertEqual(interrupted['accountSuccess'], 1)
            self.assertEqual(interrupted['accountFailed'], 1)
            self.assertEqual(interrupted['groupCount'], 2)
            self.assertEqual(interrupted['addedGroupCount'], 2)
            self.assertEqual(interrupted['concurrency'], 3)
            self.assertEqual(interrupted['intervalSeconds'], 1.25)
            self.assertEqual(interrupted['activeAccountCount'], 0)
            self.assertEqual(interrupted['accounts'][0]['status'], 'success')
            self.assertEqual(interrupted['accounts'][1]['failureCode'], 'collection_runtime_error')

    def test_plan_is_deleted_after_read_and_account_ids_are_internal_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            jobs = pathlib.Path(tmp)
            job_id = '7c45c8af-040d-4c35-a5c1-5ad19fc512aa'
            path = jobs / f'{job_id}.plan.json'
            path.write_text(json.dumps({
                'version': 1,
                'accounts': [
                    {'accountId': 'private-account-id', 'label': '显示名称', 'index': 1, 'status': 'queued'},
                    {'accountId': 'skipped-account-id', 'label': '无凭据账号', 'index': 2,
                     'status': 'skipped', 'reasonCode': 'missing_password'},
                ],
            }), encoding='utf-8')
            with mock.patch.object(coordinator, 'JOBS_DIR', jobs):
                accounts = coordinator.read_plan(path, job_id)
            self.assertFalse(path.exists())
            self.assertEqual(accounts[0]['accountId'], 'private-account-id')
            self.assertEqual(accounts[0]['loginMode'], 'refresh_credentials')
            public = coordinator._initial_job(job_id, accounts, '2026-10-09T00:00:00Z')
            self.assertEqual(public['concurrency'], 16)
            self.assertEqual(public['activeAccountCount'], 0)
            self.assertNotIn('private-account-id', json.dumps(public))
            self.assertNotIn('skipped-account-id', json.dumps(public))
            self.assertNotIn('loginMode', json.dumps(public))

    def test_plan_login_mode_is_root_scoped_and_unknown_modes_fail_closed(self):
        with tempfile.TemporaryDirectory() as tmp:
            jobs = pathlib.Path(tmp)
            job_id = '7c45c8af-040d-4c35-a5c1-5ad19fc512aa'
            path = jobs / f'{job_id}.plan.json'
            path.write_text(json.dumps({
                'version': 1,
                'loginMode': 'existing_json',
                'accounts': [
                    {'accountId': 'configured-a', 'label': 'A', 'index': 1, 'status': 'queued'},
                    {'accountId': 'configured-b', 'label': 'B', 'index': 2, 'status': 'skipped',
                     'reasonCode': 'missing_login_material'},
                    {'accountId': 'configured-c', 'label': 'C', 'index': 3, 'status': 'skipped',
                     'reasonCode': 'invalid_login_material'},
                    {'accountId': 'configured-d', 'label': 'D', 'index': 4, 'status': 'skipped',
                     'reasonCode': 'login_material_account_mismatch'},
                    {'accountId': 'configured-e', 'label': 'E', 'index': 5, 'status': 'skipped',
                     'reasonCode': 'login_material_outside_root'},
                ],
            }), encoding='utf-8')
            with mock.patch.object(coordinator, 'JOBS_DIR', jobs):
                accounts = coordinator.read_plan(path, job_id)
            self.assertEqual([row['loginMode'] for row in accounts], ['existing_json'] * 5)
            self.assertEqual(
                [row['reasonCode'] for row in accounts[1:]],
                [
                    'missing_login_material',
                    'invalid_login_material',
                    'login_material_account_mismatch',
                    'login_material_outside_root',
                ],
            )
            public = coordinator._initial_job(job_id, accounts, '2026-10-09T00:00:00Z')
            self.assertNotIn('loginMode', json.dumps(public))

            path.write_text(json.dumps({
                'version': 1,
                'loginMode': 'unknown_mode',
                'accounts': [],
            }), encoding='utf-8')
            with mock.patch.object(coordinator, 'JOBS_DIR', jobs):
                with self.assertRaisesRegex(ValueError, 'Invalid Jiuyou login mode'):
                    coordinator.read_plan(path, job_id)
            self.assertFalse(path.exists())

    def test_existing_json_plan_uses_internal_flag_and_keeps_account_id(self):
        seen = []

        async def fake_collect_live(args, _update):
            self.assertEqual(args.account_id, 'account-json')
            self.assertTrue(args.existing_login_json_only)
            self.assertTrue(args.strict_batch_runtime)
            self.assertTrue(args.async_login_refresh)
            seen.append(args.account_id)
            return self._capture(args.account_id, [300001])

        with tempfile.TemporaryDirectory() as tmp:
            account = self._account('account-json', 1)
            account['loginMode'] = 'existing_json'
            result, public_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), [account], fake_collect_live,
            )

        self.assertEqual(seen, ['account-json'])
        self.assertEqual(result['accountSuccess'], 1)
        self.assertNotIn('loginMode', json.dumps(public_job))

    def test_jiuyou_wss_login_timeout_allows_transient_server_delay(self):
        args = collector.holy.build_arg_parser().parse_args([
            '--account-id', 'account-json',
        ])
        self.assertEqual(args.login_timeout, 20)

    def test_existing_json_confirmed_expiry_refreshes_once_then_collects_with_strict_batch_flags(self):
        calls = []

        async def fake_collect_live(args, _update):
            calls.append({
                'existingOnly': args.existing_login_json_only,
                'forceRefresh': getattr(args, 'force_account_login_refresh', False),
                'strict': args.strict_batch_runtime,
                'groupsOnly': args.groups_only,
                'skipGroupRetry': args.skip_group_retry,
                'stopOnRequestError': args.stop_on_request_error,
                'lock': args.account_library_lock,
                'cancelEvent': args.login_cancel_event,
            })
            if len(calls) == 1:
                raise collector.holy.WebSocketLoginError('session_expired', numeric_ret=30)
            self.assertFalse(args.login_cancel_event.is_set())
            return self._capture(args.account_id, [400001])

        with tempfile.TemporaryDirectory() as tmp:
            account = self._account('account-json', 1)
            account['loginMode'] = 'existing_json'
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), [account], fake_collect_live,
            )

        self.assertEqual(len(calls), 2)
        self.assertTrue(calls[0]['existingOnly'])
        self.assertFalse(calls[0]['forceRefresh'])
        self.assertFalse(calls[1]['existingOnly'])
        self.assertTrue(calls[1]['forceRefresh'])
        self.assertFalse(calls[0]['groupsOnly'])
        self.assertFalse(calls[1]['groupsOnly'])
        for key in ('strict', 'skipGroupRetry', 'stopOnRequestError'):
            self.assertTrue(calls[0][key])
            self.assertTrue(calls[1][key])
        self.assertIs(calls[0]['lock'], calls[1]['lock'])
        self.assertIs(calls[0]['cancelEvent'], calls[1]['cancelEvent'])
        row = result['accounts'][0]
        self.assertEqual(row['status'], 'success')
        self.assertTrue(row['sessionRefreshAttempted'])
        self.assertTrue(row['sessionRefreshRecovered'])
        self.assertEqual(row['originalWSFailureReason'], 'session_expired')
        self.assertNotIn('accountId', json.dumps(persisted_job))
        self.assertNotIn('loginMode', json.dumps(persisted_job))

    def test_existing_json_no_response_refreshes_once_then_collects(self):
        calls = []

        async def fake_collect_live(args, _update):
            calls.append({
                'existingOnly': args.existing_login_json_only,
                'forceRefresh': getattr(args, 'force_account_login_refresh', False),
            })
            if len(calls) == 1:
                raise collector.holy.WebSocketLoginError('login_no_response')
            return self._capture(args.account_id, [401001])

        with tempfile.TemporaryDirectory() as tmp:
            account = self._account('account-json', 1)
            account['loginMode'] = 'existing_json'
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), [account], fake_collect_live,
            )

        self.assertEqual(calls, [
            {'existingOnly': True, 'forceRefresh': False},
            {'existingOnly': False, 'forceRefresh': True},
        ])
        row = result['accounts'][0]
        self.assertEqual(row['status'], 'success')
        self.assertTrue(row['sessionRefreshAttempted'])
        self.assertTrue(row['sessionRefreshRecovered'])
        self.assertEqual(row['originalWSFailureReason'], 'login_no_response')
        self.assertNotIn('accountId', json.dumps(persisted_job))
        self.assertNotIn('loginMode', json.dumps(persisted_job))

    def test_existing_json_ret30_refresh_is_bounded_to_one_attempt_and_reports_safe_reason(self):
        calls = []

        async def fail_both_handshakes(args, _update):
            calls.append((args.existing_login_json_only,
                          getattr(args, 'force_account_login_refresh', False)))
            if len(calls) == 1:
                raise collector.holy.WebSocketLoginError('session_expired', numeric_ret=30)
            raise collector.holy.WebSocketLoginError('login_no_response')

        with tempfile.TemporaryDirectory() as tmp:
            account = self._account('account-json', 1)
            account['loginMode'] = 'existing_json'
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), [account], fail_both_handshakes,
            )

        self.assertEqual(calls, [(True, False), (False, True)])
        row = result['accounts'][0]
        self.assertEqual(row['status'], 'failed')
        self.assertTrue(row['sessionRefreshAttempted'])
        self.assertFalse(row['sessionRefreshRecovered'])
        self.assertEqual(row['originalWSFailureReason'], 'session_expired')
        self.assertNotIn('loginMode', json.dumps(persisted_job))
        self.assertNotIn('account-json', json.dumps(persisted_job))

    def test_non_session_or_non_wss_failures_never_fall_back_to_sdk_login(self):
        cases = [
            ('login material missing', RuntimeError('missing login material')),
            ('login material invalid', RuntimeError('invalid login material')),
            ('account mismatch', RuntimeError('login material account or server mismatch')),
            ('path outside root', RuntimeError('login material outside root')),
            ('network connect timeout', TimeoutError('WebSocket connection timeout')),
            ('group query error', RuntimeError('分组查询返回 ret=4')),
            ('non-session login ret', collector.holy.WebSocketLoginError('login_rejected', 7)),
        ]
        for label, failure in cases:
            with self.subTest(label=label):
                calls = []

                async def fail_without_session_signal(args, _update):
                    calls.append((args.existing_login_json_only,
                                  getattr(args, 'force_account_login_refresh', False)))
                    raise failure

                with tempfile.TemporaryDirectory() as tmp:
                    account = self._account('account-json', 1)
                    account['loginMode'] = 'existing_json'
                    result, _persisted_job, _database = self._run_with_temp_store(
                        pathlib.Path(tmp), [account], fail_without_session_signal,
                    )

                self.assertEqual(calls, [(True, False)])
                self.assertFalse(result['accounts'][0]['sessionRefreshAttempted'])
                self.assertFalse(result['accounts'][0]['sessionRefreshRecovered'])
                self.assertNotIn('originalWSFailureReason', result['accounts'][0])

    def test_refresh_credentials_mode_never_uses_existing_json_recovery(self):
        calls = []

        async def fail_login(args, _update):
            calls.append((args.existing_login_json_only,
                          getattr(args, 'force_account_login_refresh', False)))
            raise collector.holy.WebSocketLoginError('login_no_response')

        with tempfile.TemporaryDirectory() as tmp:
            result, _persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), [self._account('account-refresh', 1)], fail_login,
            )

        self.assertEqual(calls, [(False, False)])
        self.assertFalse(result['accounts'][0]['sessionRefreshAttempted'])
        self.assertFalse(result['accounts'][0]['sessionRefreshRecovered'])

    def test_captcha_during_one_shot_refresh_does_not_cancel_other_accounts(self):
        blocker = None
        calls = []
        cancelled = []

        async def fail_on_recovery(args, _update):
            calls.append(args.account_id)
            if args.account_id == 'account-0':
                if calls.count('account-0') == 1:
                    raise collector.holy.WebSocketLoginError('session_expired', numeric_ret=30)
                raise RuntimeError('captcha challenge')
            try:
                await blocker.wait()
            except asyncio.CancelledError:
                cancelled.append(args.account_id)
                raise
            return self._capture(args.account_id, [500001])

        async def scenario(job_id, accounts, jobs, database):
            nonlocal blocker
            blocker = asyncio.Event()
            batch = asyncio.create_task(coordinator.run_batch(job_id, accounts))
            try:
                await self._wait_until(lambda: batch.done() or len(calls) >= 18)
            finally:
                blocker.set()
            return await batch

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [self._account(f'account-{index}', index + 1) for index in range(18)]
            accounts[0]['loginMode'] = 'existing_json'
            result, persisted_job, _database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, fail_on_recovery, scenario=scenario,
            )

        self.assertEqual(calls.count('account-0'), 2)
        self.assertEqual(len(calls), 19)
        self.assertEqual(cancelled, [])
        self.assertEqual(result['accounts'][0]['failureCode'], 'risk_control_or_captcha')
        self.assertTrue(result['accounts'][0]['sessionRefreshAttempted'])
        self.assertFalse(result['accounts'][0]['sessionRefreshRecovered'])
        self.assertEqual(result['accounts'][0]['originalWSFailureReason'], 'session_expired')
        self.assertEqual(result['accountFailed'], 1)
        self.assertEqual(result['accountSuccess'], 17)
        self.assertEqual(result['accountSkipped'], 0)
        self.assertTrue(all(row['status'] == 'success' for row in result['accounts'][1:]))
        self.assertNotIn('loginMode', json.dumps(persisted_job))

    def test_shared_collection_lock_is_nonblocking_and_uses_configured_path(self):
        with tempfile.TemporaryDirectory() as tmp:
            lock_path = pathlib.Path(tmp) / 'daily.lock'
            with mock.patch.dict(os.environ, {'XDDQ_COLLECTION_LOCK_FILE': str(lock_path)}):
                with coordinator.collection_lock():
                    self.assertTrue(lock_path.exists())
                    with self.assertRaises(coordinator.CollectionLockBusy):
                        with coordinator.collection_lock():
                            self.fail('second batch unexpectedly acquired the collection lock')

    def test_lock_busy_job_preserves_requested_scheduler_settings(self):
        with tempfile.TemporaryDirectory() as tmp:
            jobs = pathlib.Path(tmp) / 'jiuyou_jobs'
            jobs.mkdir()
            accounts = [self._account('account-a', 1)]
            job_id = '7c45c8af-040d-4c35-a5c1-5ad19fc512aa'
            with mock.patch.object(coordinator, 'JOBS_DIR', jobs):
                job = coordinator._lock_busy_job(
                    job_id, accounts, concurrency=1, interval_seconds=2.5,
                )
            self.assertEqual(job['concurrency'], 1)
            self.assertEqual(job['intervalSeconds'], 2.5)
            self.assertEqual(job['status'], 'failed')

    def test_shared_account_pool_lock_uses_holy_private_csv_and_normalizes_busy_state(self):
        locked_paths = []
        busy = [False]

        class fake_lock:
            def __init__(self, path):
                locked_paths.append(path)

            def __enter__(self):
                if busy[0]:
                    raise RuntimeError('Shared account pool is busy')

            def __exit__(self, exc_type, exc_value, traceback):
                return False

        with mock.patch.object(coordinator.account_pool_lock, 'pool_lock', side_effect=lambda path: fake_lock(path)):
            with coordinator.shared_account_pool_lock():
                pass
            self.assertEqual(locked_paths, [collector.holy.DEFAULT_PRIVATE_CSV])
            busy[0] = True
            with self.assertRaises(coordinator.AccountPoolLockBusy):
                with coordinator.shared_account_pool_lock():
                    self.fail('busy account pool lock unexpectedly acquired')

    def test_scope_batch_accepts_role_covering_sibling_half_scope_in_its_block(self):
        async def collect(args, update):
            # A zone 1 role configured for the sibling slot 2:lower still
            # returns the whole block, so its validated groups cover 2:lower.
            capture = self._capture(args.account_id, [100001, 400001])
            capture.update(zone=1, half='upper')
            return capture

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [{**self._account('a', 1), 'scopeKey': '2:lower'}]
            result, _saved, _database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, collect,
            )
        self.assertEqual(result['accountSuccess'], 1)
        scopes = {
            (scope['zone'], scope['half'])
            for scope in result['accounts'][0]['capturedScopes']
        }
        self.assertIn((2, 'lower'), scopes)
        self.assertIn((1, 'upper'), scopes)

    def test_scope_batch_requires_captured_groups_to_cover_requested_scope(self):
        async def collect(args, update):
            # Same block, but the capture only contains 1:upper groups, so the
            # configured 2:upper slot was not actually captured.
            capture = self._capture(args.account_id, [100001])
            capture.update(zone=1, half='upper')
            return capture

        with tempfile.TemporaryDirectory() as tmp:
            accounts = [{**self._account('a', 1), 'scopeKey': '2:upper'}]
            result, _saved, _database = self._run_with_temp_store(
                pathlib.Path(tmp), accounts, collect,
            )
        self.assertEqual(result['accountFailed'], 1)
        self.assertEqual(result['accounts'][0]['failureCode'], 'scope_mismatch')


if __name__ == '__main__':
    unittest.main()
