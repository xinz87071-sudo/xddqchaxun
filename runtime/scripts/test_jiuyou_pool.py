import csv
import json
import pathlib
import tempfile
import unittest
from datetime import datetime
from unittest.mock import patch
import re

import jiuyou_pool as pool
from account_pool_lock import pool_lock


class PoolTests(unittest.TestCase):
    def test_manual_historical_error_does_not_block_a_new_selected_attempt(self):
        account = dict(accountId='fixture-account', tokenStatus='error',
                       hasCredentials=True, loginMaterialPath='fixture.json')
        for force_refresh in (False, True):
            with self.subTest(force_refresh=force_refresh):
                jobs = pool.plan_manual_collection(
                    [account], {'1:upper': 'fixture-account'}, force_refresh=force_refresh)
                self.assertEqual(len(jobs), 1)
                self.assertEqual(jobs[0]['accountId'], 'fixture-account')
                self.assertEqual(bool(jobs[0].get('needsRefresh')), force_refresh)

    def test_manual_error_with_no_usable_login_input_is_still_rejected(self):
        account = dict(accountId='fixture-account', tokenStatus='error',
                       hasCredentials=False, loginMaterialPath=None)
        with self.assertRaisesRegex(ValueError, 'no login material or credentials'):
            pool.plan_manual_collection([account], {'1:upper': 'fixture-account'})

    def test_ineligible_rows_never_reach_login(self):
        rows = [dict(accountId='empty', tokenStatus='', hasCredentials=False, loginMaterialPath=None),
                dict(accountId='error', tokenStatus='error', hasCredentials=True, loginMaterialPath='somewhere'),
                dict(accountId='expired', tokenStatus='expired', hasCredentials=True, loginMaterialPath='somewhere')]
        self.assertEqual(pool.eligible_accounts(rows)[0], [])
        self.assertEqual([a['accountId'] for a in pool.eligible_accounts(rows, True)[0]], ['error', 'expired'])

    def test_missing_login_json_refreshes_when_credentials_exist(self):
        rows = [dict(accountId='missing', tokenStatus='valid', hasCredentials=True, loginMaterialPath=None)]
        usable, excluded = pool.eligible_accounts(rows)
        self.assertEqual([a['accountId'] for a in usable], ['missing'])
        self.assertTrue(usable[0]['needsRefresh'])
        self.assertEqual(excluded['missingMaterial'], 0)

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        self.csv = self.root / 'secrets' / 'cross_accounts.private.csv'
        self.csv.parent.mkdir()
        with self.csv.open('w', newline='', encoding='utf-8') as f:
            writer = csv.DictWriter(f, fieldnames=['account_id', 'account', 'password', 'token_status', 'login_material_path'])
            writer.writeheader()
            writer.writerows([dict(account_id=f'a{i}', account='private-name', password='private-value',
                                  token_status='valid', login_material_path=f'secrets/l{i}.json') for i in range(3)])
        for i in range(3):
            (self.csv.parent / f'l{i}.json').write_text('{}')

    def test_manifest_contains_no_credentials(self):
        accounts = pool.load_accounts(self.csv)
        serialized = json.dumps(accounts)
        self.assertNotIn('private-name', serialized)
        self.assertNotIn('private-value', serialized)
        self.assertEqual(len(accounts), 3)

    def test_worker_interpreter_defaults_to_current_python_when_unset(self):
        with patch.dict(pool.os.environ, {}, clear=True):
            self.assertEqual(pool.resolve_worker_python(), pool.sys.executable)

    def test_manual_execution_reexecutes_configured_python_before_acquiring_pool_lock(self):
        config_path = self.root / 'reexec-config.json'
        config_path.write_text(json.dumps({'enabled': False, 'scheduleMode': 'manual', 'primaryAccounts': {}}))
        interpreter = self.root / 'worker-python'
        interpreter.write_text('')
        interpreter.chmod(0o755)
        with (patch.dict(pool.os.environ, {'XDDQ_PYTHON': str(interpreter), 'XDDQ_JIUYOU_REEXEC': ''}),
              patch.object(pool.subprocess, 'run') as child, patch.object(pool, 'pool_lock') as lock):
            child.return_value.returncode = 7
            argv = ['collect', '--pool', str(self.csv), '--config', str(config_path), '--execute']
            self.assertEqual(pool.main(argv), 7)
            self.assertEqual(child.call_args.args[0][0], str(interpreter))
            self.assertEqual(child.call_args.args[0][2:], argv)
            self.assertEqual(child.call_args.kwargs['env']['XDDQ_JIUYOU_REEXEC'], '1')
            lock.assert_not_called()

    def test_worker_interpreter_prefers_explicit_executable(self):
        interpreter = self.root / 'worker-python'
        interpreter.write_text('', encoding='utf-8')
        interpreter.chmod(0o755)
        with patch.dict(pool.os.environ, {'XDDQ_PYTHON': str(interpreter)}, clear=True):
            self.assertEqual(pool.resolve_worker_python(), str(interpreter))

    def test_worker_interpreter_rejects_invalid_explicit_path_without_disclosing_it(self):
        invalid = self.root / 'not-a-python'
        with patch.dict(pool.os.environ, {'XDDQ_PYTHON': str(invalid)}, clear=True):
            with self.assertRaises(pool.WorkerInterpreterConfigError) as raised:
                pool.resolve_worker_python()
        self.assertEqual(raised.exception.code, 'invalid_worker_interpreter')
        self.assertNotIn(str(invalid), str(raised.exception))

    def test_duplicate_id_is_rejected(self):
        with self.csv.open('a') as f:
            f.write('a0,x,y,valid,secrets/l0.json\n')
        with self.assertRaises(ValueError):
            pool.load_accounts(self.csv)

    def test_month_resume_and_scope_selection(self):
        accounts = pool.load_accounts(self.csv)
        state = pool.empty_state('2026-09')
        state['accounts']['a0'] = dict(status='success', zone=1, half='upper')
        state['accounts']['a1'] = dict(status='success', zone=1, half='upper')
        self.assertEqual([x['accountId'] for x in pool.plan_discovery(accounts, state)], ['a2'])
        selected = pool.plan_collection(accounts, state)
        self.assertEqual(len(selected), 1)
        self.assertEqual(selected[0]['accountId'], 'a0')
        self.assertEqual(selected[0]['backups'], ['a1'])
        self.assertEqual(len(pool.plan_discovery(accounts, pool.empty_state('2026-10'))), 3)

    def test_failures_are_not_automatically_retried(self):
        state = pool.empty_state('2026-09')
        state['accounts']['a0'] = {'status': 'failed'}
        self.assertNotIn('a0', [a['accountId'] for a in pool.plan_discovery(pool.load_accounts(self.csv), state)])

    def test_execute_stops_and_persists_each_result(self):
        state = pool.empty_state('2026-09')
        state_path = self.root / 'state.json'
        jobs = pool.plan_discovery(pool.load_accounts(self.csv), state)
        calls = []
        def worker(job, output):
            calls.append(job['accountId'])
            if len(calls) == 1:
                return {'ok': True, 'scope': {'eventMonth': '2026-09', 'zone': 1, 'half': 'upper', 'groupCount': 11}}
            self.assertEqual(json.loads(state_path.read_text())['accounts']['a0']['status'], 'success')
            return {'ok': False, 'failureCode': 'network_error', 'stage': 'proxy_https'}
        result = pool.execute_jobs('discover', jobs, state, state_path, self.root / 'out', worker, 0)
        self.assertEqual(calls, ['a0', 'a1'])
        self.assertFalse(result['ok'])
        self.assertEqual(state['accounts']['a1']['status'], 'failed')
        self.assertNotIn('a2', state['accounts'])

    def test_execute_can_continue_after_one_account_failure(self):
        state = pool.empty_state('2026-09')
        state_path = self.root / 'continue-state.json'
        jobs = pool.plan_discovery(pool.load_accounts(self.csv), state)
        calls = []

        def worker(job, output):
            calls.append(job['accountId'])
            if job['accountId'] == 'a0':
                return {'ok': False, 'failureCode': 'server_verification'}
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_text(json.dumps({'eventMonth': '2026-09', 'zone': 1, 'half': 'upper'}), encoding='utf-8')
            return {'ok': True, 'scope': {'eventMonth': '2026-09', 'zone': 1, 'half': 'upper'}}

        result = pool.execute_jobs('discover', jobs, state, state_path, self.root / 'continue-out', worker, 0,
                                   continue_on_error=True)
        self.assertEqual(calls, ['a0', 'a1', 'a2'])
        self.assertFalse(result['ok'])
        self.assertTrue(result['completed'])
        self.assertEqual(result['failedCount'], 1)
        self.assertEqual(state['accounts']['a0']['status'], 'failed')
        self.assertEqual(state['accounts']['a1']['status'], 'success')
        self.assertEqual(state['accounts']['a2']['status'], 'success')
        self.assertRegex(result['outputDirectory'], r'\\\d{8}_\d{6}_\d{3}(?:_\d{2})?$')
        self.assertTrue(pathlib.Path(result['outputDirectory']).is_dir())

    def test_proxy_provider_failure_stops_continue_on_error_batch_safely(self):
        state = pool.empty_state('2026-09')
        state_path = self.root / 'proxy-stop-state.json'
        jobs = pool.plan_discovery(pool.load_accounts(self.csv), state)
        calls = []

        def worker(job, output):
            calls.append(job['accountId'])
            return {
                'ok': False,
                'stage': 'proxy_extract',
                'failureCode': 'proxy_order_invalid',
                # A worker must not be able to smuggle provider response data
                # into the persisted job record.
                'providerUrl': 'https://secret.example.invalid/order?token=redact-me',
            }

        result = pool.execute_jobs('discover', jobs, state, state_path, self.root / 'proxy-stop-out', worker, 0,
                                   continue_on_error=True)
        self.assertEqual(calls, ['a0'])
        self.assertFalse(result['ok'])
        self.assertFalse(result['completed'])
        self.assertEqual(result['stoppedReason'], 'proxy_provider_unavailable')
        self.assertEqual(result['failedCount'], 1)
        self.assertEqual(set(state['accounts']), {'a0'})
        self.assertEqual(state['accounts']['a0']['stage'], 'proxy_extract')
        self.assertEqual(state['accounts']['a0']['failureCode'], 'proxy_order_invalid')
        self.assertEqual(state['lastRun']['stoppedReason'], 'proxy_provider_unavailable')

        job_path = pathlib.Path(result['outputDirectory']) / 'job.json'
        persisted = job_path.read_text(encoding='utf-8')
        self.assertNotIn('secret.example.invalid', persisted)
        self.assertNotIn('redact-me', persisted)
        self.assertNotIn('providerUrl', persisted)

    def test_only_provider_proxy_codes_trigger_batch_stop(self):
        for code in ('proxy_order_invalid', 'proxy_api_whitelist',
                     'proxy_provider_rate_limited', 'proxy_provider_rejected'):
            self.assertEqual(pool.proxy_provider_stop_reason({
                'stage': 'proxy_extract', 'failureCode': code,
            }), 'proxy_provider_unavailable')
        self.assertIsNone(pool.proxy_provider_stop_reason({
            'stage': 'proxy_extract', 'failureCode': 'server_verification',
        }))
        self.assertIsNone(pool.proxy_provider_stop_reason({
            'stage': 'proxy_https', 'failureCode': 'proxy_order_invalid',
        }))

    def test_provider_proxy_stop_does_not_set_permanent_halt(self):
        state_dir = self.root / 'provider-stop-main-state'

        def child(command, **kwargs):
            self.assertIn('--login-json', command)
            from types import SimpleNamespace
            return SimpleNamespace(returncode=1, stdout=json.dumps({
                'ok': False,
                'stage': 'proxy_extract',
                'failureCode': 'proxy_provider_rejected',
            }))

        with patch.dict(pool.os.environ, {}, clear=True):
            with patch.object(pool.subprocess, 'run', side_effect=child):
                with patch('builtins.print'):
                    self.assertEqual(pool.main([
                        'discover', '--pool', str(self.csv), '--state-dir', str(state_dir),
                        '--execute', '--limit', '3', '--interval', '0',
                    ]), 1)
        state_path = state_dir / f"{datetime.now(pool.CHINA):%Y-%m}.json"
        saved = json.loads(state_path.read_text(encoding='utf-8'))
        self.assertFalse(saved.get('halted', False))
        self.assertEqual(saved['lastRun']['stoppedReason'], 'proxy_provider_unavailable')
        self.assertFalse(saved['lastRun']['completed'])
        self.assertEqual(set(saved['accounts']), {'a0'})

    def test_collect_result_keeps_only_safe_database_merge_summary(self):
        state = pool.empty_state('2026-09')
        state['accounts']['a0'] = {'status': 'success', 'zone': 1, 'half': 'upper'}
        jobs = pool.plan_collection(pool.load_accounts(self.csv), state)
        self.assertEqual(len(jobs), 1)
        result = pool.execute_jobs(
            'collect', jobs, state, self.root / 'collect-state.json', self.root / 'collect-out',
            lambda *_: {
                'ok': True,
                'databaseImport': {
                    'status': 'updated', 'scoreUpdateCount': 7, 'settledGroupCount': 2,
                    'internalCaptureId': 'must-not-persist',
                },
            },
            0,
        )
        saved = result['results'][0]
        self.assertEqual(saved['databaseImport'], {
            'status': 'updated', 'scoreUpdateCount': 7, 'settledGroupCount': 2,
        })
        self.assertNotIn('internalCaptureId', json.dumps(saved))

    def test_scope_mismatch_is_not_saved_as_success(self):
        state = pool.empty_state('2026-09')
        jobs = pool.plan_discovery(pool.load_accounts(self.csv), state)[:1]
        pool.execute_jobs('discover', jobs, state, self.root / 'state.json', self.root / 'out',
                          lambda *_: {'ok': True, 'scope': {'eventMonth': '2026-08', 'zone': 1, 'half': 'upper'}}, 0)
        self.assertEqual(state['accounts']['a0']['status'], 'failed')

    def test_lock_excludes_another_process(self):
        import subprocess, sys
        with pool_lock(self.csv):
            child = subprocess.run([sys.executable, '-c',
                'from account_pool_lock import pool_lock; import sys\nwith pool_lock(sys.argv[1]): pass', str(self.csv)],
                capture_output=True)
        self.assertNotEqual(child.returncode, 0)

    def test_schedule_uses_china_time_and_discovery_open_day(self):
        config = {'enabled': True, 'discoveryDay': 5, 'discoveryTime': '10:00', 'collectionWeekdays': [6], 'collectionTime': '21:30'}
        self.assertEqual(pool.due_actions(config, pool.empty_state('2026-09'), datetime.fromisoformat('2026-09-04T03:00:00+00:00')), [])
        self.assertIn('discover', pool.due_actions(config, pool.empty_state('2026-09'), datetime.fromisoformat('2026-09-05T02:00:00+00:00')))

    def test_schedule_does_not_repeat_same_slot(self):
        config = {'enabled': True, 'discoveryDay': 5, 'discoveryTime': '10:00', 'collectionWeekdays': [6], 'collectionTime': '21:30'}
        state = pool.empty_state('2026-09')
        state['schedule'] = {'discoveryAttempted': 'done', 'collectionAttempts': ['2026-09-05']}
        self.assertEqual(pool.due_actions(config, state, datetime.fromisoformat('2026-09-05T14:00:00+00:00')), [])

    def test_one_shot_collection_datetime_uses_full_slot_marker(self):
        config = {'enabled': True, 'discoveryDay': 5, 'discoveryTime': '10:00',
                  'collectionWeekdays': [6], 'collectionTime': '21:30',
                  'collectionAt': '2026-09-26T21:30'}
        state = pool.empty_state('2026-09')
        state['schedule']['discoveryAttempted'] = 'done'
        now = datetime.fromisoformat('2026-09-26T14:31:00+00:00')
        self.assertEqual(pool.due_actions(config, state, now), ['collect'])
        state['schedule']['collectionAttempts'] = ['2026-09-26T21:30']
        self.assertEqual(pool.due_actions(config, state, now), [])

    def test_manual_schedule_runs_selected_scope_without_discovery_history(self):
        accounts = pool.load_accounts(self.csv)
        state = pool.empty_state('2026-09')
        selection = {'1:upper': 'a0', '1:lower': 'a1', '1:final': 'a2'}
        jobs = pool.plan_manual_collection(accounts, selection, event_month=state['eventMonth'])
        self.assertEqual([(job['scopeKey'], job['accountId']) for job in jobs], [
            ('1:upper', 'a0'), ('1:lower', 'a1'), ('1:final', 'a2'),
        ])
        self.assertEqual([job['zone'] for job in jobs], [1, 1, 1])
        self.assertTrue(all('backups' not in job for job in jobs))

    def test_manual_schedule_does_not_replay_a_past_month_slot_after_state_reset(self):
        config = {'enabled': True, 'scheduleMode': 'manual',
                  'collectionAt': '2026-09-26T21:30', 'primaryAccounts': {'1:upper': 'a0'}}
        september = pool.empty_state('2026-09')
        now = datetime.fromisoformat('2026-09-26T14:31:00+00:00')
        self.assertEqual(pool.due_actions(config, september, now), ['collect'])
        september['schedule']['collectionAttempts'] = ['2026-09-26T21:30']
        self.assertEqual(pool.due_actions(config, september, now), [])
        october = pool.empty_state('2026-10')
        october_now = datetime.fromisoformat('2026-10-01T00:00:00+00:00')
        self.assertEqual(pool.due_actions(config, october, october_now), [])

    def test_disabled_manual_schedule_does_not_require_legacy_fields_or_datetime(self):
        config = {'enabled': False, 'scheduleMode': 'manual', 'primaryAccounts': {}}
        self.assertEqual(pool.validate_config(config), config)

    def test_enabled_manual_schedule_requires_datetime_and_selected_scope(self):
        with self.assertRaisesRegex(ValueError, 'collection datetime'):
            pool.validate_config({'enabled': True, 'scheduleMode': 'manual', 'primaryAccounts': {}})
        with self.assertRaisesRegex(ValueError, 'selected scope'):
            pool.validate_config({'enabled': True, 'scheduleMode': 'manual',
                                  'collectionAt': '2026-09-26T21:30', 'primaryAccounts': {}})

    def test_manual_missing_json_with_credentials_dispatches_account_id(self):
        rows = list(csv.DictReader(self.csv.read_text(encoding='utf-8').splitlines()))
        rows[0]['token_status'] = ''
        rows[0]['login_material_path'] = ''
        with self.csv.open('w', newline='', encoding='utf-8') as handle:
            writer = csv.DictWriter(handle, fieldnames=rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
        config_path = self.root / 'manual-config.json'
        config_path.write_text(json.dumps({
            'enabled': True, 'scheduleMode': 'manual',
            'discoveryDay': 5, 'discoveryTime': '10:00',
            'collectionWeekdays': [6], 'collectionTime': '21:30',
            'collectionAt': datetime.now(pool.CHINA).strftime('%Y-%m-%dT%H:%M'),
            'disabledAccounts': [], 'primaryAccounts': {'1:upper': 'a0'},
            'refreshLogin': False,
        }), encoding='utf-8')
        state_dir = self.root / 'manual-missing-json-state'
        interpreter = self.root / 'worker-python'
        interpreter.write_text('', encoding='utf-8')
        interpreter.chmod(0o755)
        calls = []

        def scope_batch(jobs, state, state_path, runtime, **kwargs):
            calls.append(jobs)
            self.assertEqual(jobs[0]['accountId'], 'a0')
            self.assertTrue(jobs[0]['needsRefresh'])
            self.assertEqual(jobs[0]['scopeKey'], '1:upper')
            self.assertEqual(runtime, self.root)
            self.assertEqual(kwargs['pool_file'], self.csv)
            return {'ok': True, 'completed': True, 'results': []}

        self.assertTrue(callable(getattr(pool, 'execute_manual_scope_jobs', None)))
        with patch.dict(pool.os.environ, {'XDDQ_PYTHON': pool.sys.executable}, clear=False):
            with patch.object(pool, 'execute_manual_scope_jobs', side_effect=scope_batch):
                self.assertEqual(pool.main(['tick', '--pool', str(self.csv), '--config', str(config_path),
                                            '--state-dir', str(state_dir), '--execute', '--interval', '0']), 0)
        self.assertEqual(len(calls), 1)

    def test_manual_disabled_selected_account_is_explicit_failure(self):
        accounts = pool.load_accounts(self.csv)
        with self.assertRaisesRegex(ValueError, 'Selected primary account is disabled'):
            pool.plan_manual_collection(accounts, {'1:upper': 'a0'}, {'a0'}, event_month='2026-09')

    def test_manual_collect_propagates_scope_batch_failure(self):
        config_path = self.root / 'manual-mismatch-config.json'
        config_path.write_text(json.dumps({
            'enabled': True, 'scheduleMode': 'manual',
            'discoveryDay': 5, 'discoveryTime': '10:00',
            'collectionWeekdays': [6], 'collectionTime': '21:30',
            'collectionAt': datetime.now(pool.CHINA).strftime('%Y-%m-%dT%H:%M'),
            'disabledAccounts': [], 'primaryAccounts': {'1:upper': 'a0'},
            'refreshLogin': False,
        }), encoding='utf-8')
        state_dir = self.root / 'manual-mismatch-state'
        interpreter = self.root / 'worker-python'
        interpreter.write_text('', encoding='utf-8')
        interpreter.chmod(0o755)

        with patch.dict(pool.os.environ, {'XDDQ_PYTHON': pool.sys.executable}, clear=False):
            with patch.object(pool, 'execute_manual_scope_jobs', return_value={
                'ok': False, 'failedCount': 1, 'results': [{'status': 'failed', 'failureCode': 'jiuyou_scope_mismatch'}],
            }) as dispatch:
                self.assertEqual(pool.main(['tick', '--pool', str(self.csv), '--config', str(config_path),
                                            '--state-dir', str(state_dir), '--execute', '--interval', '0']), 1)
                self.assertEqual(dispatch.call_args.args[0][0]['scopeKey'], '1:upper')

    def test_primary_must_belong_to_scope(self):
        state = pool.empty_state('2026-09')
        state['accounts']['a0'] = dict(status='success', zone=1, half='upper')
        with self.assertRaises(ValueError):
            pool.plan_collection(pool.load_accounts(self.csv), state, {'1:upper': 'a1'})

    def test_auto_discovers_until_every_eligible_account_is_classified(self):
        accounts = pool.load_accounts(self.csv)
        state = pool.empty_state('2026-09')
        state['accounts']['a0'] = dict(status='success', zone=1, half='upper')
        state['accounts']['a1'] = dict(status='success', zone=1, half='upper')
        plan = pool.plan_auto(accounts, state)
        self.assertEqual(plan['phase'], 'discover')
        self.assertEqual([job['accountId'] for job in plan['jobs']], ['a2'])

        state['accounts']['a2'] = dict(status='success', zone=1, half='upper')
        plan = pool.plan_auto(accounts, state)
        self.assertEqual(plan['phase'], 'collect')
        self.assertEqual([job['accountId'] for job in plan['jobs']], ['a0'])

    def test_auto_does_not_skip_a_failed_or_running_classification(self):
        accounts = pool.load_accounts(self.csv)
        for status in ('failed', 'running'):
            state = pool.empty_state('2026-09')
            state['accounts']['a0'] = dict(status='success', zone=1, half='upper')
            state['accounts']['a1'] = dict(status=status)
            state['accounts']['a2'] = dict(status='success', zone=1, half='upper')
            plan = pool.plan_auto(accounts, state)
            self.assertEqual(plan['phase'], 'blocked')
            self.assertEqual(plan['reason'], 'manual_review_required')

    def test_auto_can_explicitly_retry_failed_classification(self):
        accounts = pool.load_accounts(self.csv)
        state = pool.empty_state('2026-09')
        state['accounts']['a0'] = dict(status='success', zone=1, half='upper')
        state['accounts']['a1'] = dict(status='failed')
        state['accounts']['a2'] = dict(status='success', zone=1, half='upper')
        plan = pool.plan_auto(accounts, state, retry_failed=True)
        self.assertEqual(plan['phase'], 'discover')
        self.assertEqual([job['accountId'] for job in plan['jobs']], ['a1'])

    def test_auto_retries_a_malformed_success_record(self):
        accounts = pool.load_accounts(self.csv)
        state = pool.empty_state('2026-09')
        state['accounts']['a0'] = dict(status='success', zone=1)
        state['accounts']['a1'] = dict(status='success', zone=1, half='upper')
        state['accounts']['a2'] = dict(status='success', zone=1, half='upper')
        plan = pool.plan_auto(accounts, state)
        self.assertEqual(plan['phase'], 'discover')
        self.assertEqual([job['accountId'] for job in plan['jobs']], ['a0'])

    def test_auto_dry_run_uses_refresh_mode_for_historical_error(self):
        rows = list(csv.DictReader(self.csv.read_text(encoding='utf-8').splitlines()))
        rows[0]['token_status'] = 'error'
        with self.csv.open('w', newline='', encoding='utf-8') as handle:
            writer = csv.DictWriter(handle, fieldnames=rows[0].keys())
            writer.writeheader()
            writer.writerows(rows)
        state_dir = self.root / 'auto-state'
        with patch('builtins.print') as output:
            self.assertEqual(pool.main(['auto', '--pool', str(self.csv), '--state-dir', str(state_dir)]), 0)
        payload = json.loads(output.call_args.args[0])
        self.assertEqual(payload['autoPhase'], 'discover')
        self.assertIn('a0', [job['accountId'] for job in payload['plans']['discover']])

    def test_auto_execute_refreshes_one_account_over_one_proxy_task(self):
        state_dir = self.root / 'auto-state'
        interpreter = self.root / 'worker-python'
        interpreter.write_text('', encoding='utf-8')
        interpreter.chmod(0o755)
        calls = []

        def child(command, **kwargs):
            calls.append(command)
            self.assertIn('--account-id', command)
            self.assertNotIn('--login-json', command)
            self.assertIn('--private-csv', command)
            output = pathlib.Path(command[command.index('--output') + 1])
            month = datetime.now(pool.CHINA).strftime('%Y-%m')
            scope = {'eventMonth': month, 'zone': 1, 'half': 'upper', 'groupCount': 11}
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_text(json.dumps(scope), encoding='utf-8')
            from types import SimpleNamespace
            return SimpleNamespace(returncode=0, stdout=json.dumps({'ok': True, 'scope': scope}))

        with patch.dict(pool.os.environ, {'XDDQ_PYTHON': str(interpreter)}, clear=False):
            with patch.object(pool.subprocess, 'run', side_effect=child):
                self.assertEqual(pool.main(['auto', '--pool', str(self.csv), '--state-dir', str(state_dir),
                                            '--limit', '1', '--execute', '--interval', '0']), 0)
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0][0], str(interpreter))
        state = json.loads((state_dir / f"{datetime.now(pool.CHINA):%Y-%m}.json").read_text(encoding='utf-8'))
        self.assertEqual(state['accounts']['a0']['status'], 'success')

    def test_invalid_worker_interpreter_fails_before_spawning_or_schedule_mutation(self):
        state_dir = self.root / 'invalid-worker-state'
        invalid = self.root / 'missing-python'
        with patch.dict(pool.os.environ, {'XDDQ_PYTHON': str(invalid)}, clear=False):
            with patch.object(pool.subprocess, 'run') as spawn, patch('builtins.print') as output:
                code = pool.main(['discover', '--pool', str(self.csv), '--state-dir', str(state_dir),
                                  '--execute', '--limit', '1', '--interval', '0'])
        self.assertEqual(code, 1)
        spawn.assert_not_called()
        payload = json.loads(output.call_args.args[0])
        self.assertEqual(payload, {'ok': False, 'errorType': 'configuration_error',
                                   'failureCode': 'invalid_worker_interpreter',
                                   'reason': 'configuration_error'})
        self.assertFalse((state_dir / f"{datetime.now(pool.CHINA):%Y-%m}.json").exists())

    def test_auto_retries_previous_failures_and_continues_the_batch(self):
        state_dir = self.root / 'auto-continue-state'
        state_path = state_dir / f"{datetime.now(pool.CHINA):%Y-%m}.json"
        state_dir.mkdir(parents=True)
        state = pool.empty_state(f"{datetime.now(pool.CHINA):%Y-%m}")
        state['accounts']['a0'] = {'status': 'failed', 'failureCode': 'server_verification'}
        atomic = state_path
        atomic.write_text(json.dumps(state), encoding='utf-8')
        calls = []

        def child(command, **kwargs):
            calls.append(command[command.index('--account-id') + 1])
            output = pathlib.Path(command[command.index('--output') + 1])
            month = datetime.now(pool.CHINA).strftime('%Y-%m')
            scope = {'eventMonth': month, 'zone': 1, 'half': 'upper', 'groupCount': 11}
            output.parent.mkdir(parents=True, exist_ok=True)
            if calls[-1] == 'a0':
                return type('Result', (), {'returncode': 1, 'stdout': json.dumps({'ok': False, 'failureCode': 'server_verification'})})()
            output.write_text(json.dumps(scope), encoding='utf-8')
            return type('Result', (), {'returncode': 0, 'stdout': json.dumps({'ok': True, 'scope': scope})})()

        with patch.object(pool.subprocess, 'run', side_effect=child):
            self.assertEqual(pool.main(['auto', '--pool', str(self.csv), '--state-dir', str(state_dir),
                                        '--execute', '--interval', '0']), 1)
        self.assertEqual(calls, ['a0', 'a1', 'a2'])
        saved = json.loads(state_path.read_text(encoding='utf-8'))
        self.assertFalse(saved.get('halted', False))
        self.assertEqual(saved['accounts']['a1']['status'], 'success')

    def test_dry_run_never_spawns_or_modifies_csv(self):
        original = self.csv.read_bytes()
        with patch.object(pool.subprocess, 'run') as spawn:
            self.assertEqual(pool.main(['plan', '--pool', str(self.csv), '--state-dir', str(self.root / 'state')]), 0)
        spawn.assert_not_called()
        self.assertEqual(self.csv.read_bytes(), original)
        self.assertFalse((self.root / 'state').exists())

    def test_coordinator_round_trip_and_repeat_skip(self):
        original = self.csv.read_bytes()
        def child(command, **kwargs):
            output = pathlib.Path(command[command.index('--output') + 1])
            self.assertEqual(kwargs['env']['XDDQ_PRIVATE_CSV_AUTHORITATIVE'], '1')
            scope = {'eventMonth': datetime.now(pool.CHINA).strftime('%Y-%m'), 'zone': 1, 'half': 'upper', 'groupCount': 11}
            mode = command[command.index('--mode') + 1]
            if mode == 'collect':
                self.assertIn('--expected-zone', command)
                data = {'format': 'wendingtai-jiuyou-import', 'capture': scope}
            else:
                data = scope
            output.parent.mkdir(parents=True, exist_ok=True)
            output.write_text(json.dumps(data))
            from types import SimpleNamespace
            return SimpleNamespace(returncode=0, stdout=json.dumps({'ok': True, 'scope': scope}))
        base = ['--pool', str(self.csv), '--state-dir', str(self.root / 'state'), '--execute', '--interval', '0']
        with patch.object(pool.subprocess, 'run', side_effect=child) as spawn:
            self.assertEqual(pool.main(['discover', *base]), 0)
            self.assertEqual(spawn.call_count, 3)
            self.assertEqual(pool.main(['discover', *base]), 0)
            self.assertEqual(spawn.call_count, 3)
            self.assertEqual(pool.main(['collect', *base]), 0)
            self.assertEqual(spawn.call_count, 4)
        self.assertEqual(self.csv.read_bytes(), original)


if __name__ == '__main__':
    unittest.main()
