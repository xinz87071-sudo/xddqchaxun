import json
import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import collect_manual_rating_account as collector


class CollectManualRatingAccountTests(unittest.TestCase):
    def test_cli_defaults_to_the_original_unthrottled_request_speed(self):
        args = collector.build_arg_parser().parse_args([
            '--account-id', 'account-one',
            '--job-id', 'job-one',
            '--target-snapshot', 'target_snapshot.json',
        ])

        self.assertEqual(args.request_sleep, 0)

    def test_refreshes_login_then_runs_only_the_explicit_account_scope(self):
        calls: list[list[str]] = []

        def fake_run(command: list[str]) -> subprocess.CompletedProcess[bytes]:
            calls.append(command)
            if 'collect_manual_rating_backfill.py' in command[1]:
                job_dir = output_root / 'job-one'
                job_dir.mkdir(parents=True, exist_ok=True)
                (job_dir / 'job.json').write_text(json.dumps({
                    'jobId': 'job-one',
                    'status': 'completed_with_failures',
                    'requestedMinSid': 300,
                    'requestedMaxSid': 400,
                    'targetUnionTotal': 9,
                    'targetUnionCompleted': 9,
                    'targetUnionSuccess': 7,
                    'targetUnionFailed': 2,
                    'persistedMemberRatingCount': 88,
                    'completeMissingMountainRanges': [{'minSid': 350, 'maxSid': 351}],
                    'noTargetMountainRanges': [],
                }), encoding='utf-8')
            return subprocess.CompletedProcess(command, 0, stdout=b'', stderr=b'')

        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            output_root = root / 'manual'
            jobs_dir = root / 'jobs'
            snapshot = root / 'target_snapshot.json'
            snapshot.write_text(json.dumps({
                'jobId': 'job-one',
                'requestedMinSid': 300,
                'requestedMaxSid': 400,
            }), encoding='utf-8')
            with patch.object(collector, 'run_child', side_effect=fake_run):
                result = collector.collect_manual_rating_account(
                    account_id='account-one',
                    job_id='job-one',
                    target_snapshot=snapshot,
                    accounts_file=root / 'accounts.json',
                    db_path=root / 'history.sqlite3',
                    output_root=output_root,
                    state_file=root / 'state.json',
                    jobs_dir=jobs_dir,
                    max_account_concurrency=1,
                    request_timeout=15,
                    request_sleep=8,
                )

        self.assertEqual(result['status'], 'success')
        self.assertEqual(len(calls), 2)
        self.assertIn('refresh_login_material_from_credentials.py', calls[0][1])
        self.assertIn('collect_manual_rating_backfill.py', calls[1][1])
        self.assertEqual(calls[1][calls[1].index('--account-id') + 1], 'account-one')
        self.assertEqual(calls[1][calls[1].index('--request-sleep') + 1], '8')
        self.assertNotIn('--ignore-account-scope', calls[1])
        self.assertEqual(result['requestedMinSid'], 300)
        self.assertEqual(result['requestedMaxSid'], 400)
        self.assertEqual(result['targetUnionSuccess'], 7)
        self.assertEqual(result['completeMissingMountainRanges'], [{'minSid': 350, 'maxSid': 351}])

    def test_ignore_account_scope_reaches_the_manual_collector_only_when_requested(self):
        calls: list[list[str]] = []

        def fake_run(command: list[str]) -> subprocess.CompletedProcess[bytes]:
            calls.append(command)
            if 'collect_manual_rating_backfill.py' in command[1]:
                job_dir = output_root / 'job-block'
                job_dir.mkdir(parents=True, exist_ok=True)
                (job_dir / 'job.json').write_text(json.dumps({
                    'jobId': 'job-block', 'status': 'completed',
                    'requestedMinSid': 1, 'requestedMaxSid': 103,
                    'targetUnionTotal': 2, 'targetUnionCompleted': 2,
                    'targetUnionSuccess': 2, 'targetUnionFailed': 0,
                    'persistedMemberRatingCount': 20,
                }), encoding='utf-8')
            return subprocess.CompletedProcess(command, 0, stdout=b'', stderr=b'')

        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            output_root = root / 'manual'
            snapshot = root / 'target_snapshot.json'
            snapshot.write_text(json.dumps({
                'jobId': 'job-block', 'requestedMinSid': 1, 'requestedMaxSid': 103,
            }), encoding='utf-8')
            with patch.object(collector, 'run_child', side_effect=fake_run):
                result = collector.collect_manual_rating_account(
                    account_id='account-block',
                    job_id='job-block',
                    target_snapshot=snapshot,
                    accounts_file=root / 'accounts.json',
                    db_path=root / 'history.sqlite3',
                    output_root=output_root,
                    state_file=root / 'state.json',
                    jobs_dir=root / 'jobs',
                    ignore_account_scope=True,
                )
            parser = collector.build_arg_parser()
            parsed = parser.parse_args([
                '--account-id', 'account-block', '--job-id', 'job-block',
                '--target-snapshot', str(snapshot), '--ignore-account-scope',
            ])
        self.assertEqual(result['status'], 'success')
        self.assertTrue(parsed.ignore_account_scope)
        self.assertIn('--ignore-account-scope', calls[1])
        self.assertEqual(calls[1][calls[1].index('--account-id') + 1], 'account-block')

    def test_refresh_failure_stops_before_manual_collection(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            jobs_dir = root / 'jobs'
            jobs_dir.mkdir(parents=True)
            snapshot = root / 'snapshot.json'
            snapshot.write_text(json.dumps({
                'jobId': 'job-fail',
                'requestedMinSid': 1,
                'requestedMaxSid': 32,
            }), encoding='utf-8')
            (jobs_dir / 'job-fail-refresh.json').write_text(json.dumps({
                'status': 'failed',
                'message': 'HTTP 403',
            }), encoding='utf-8')
            with patch.object(
                collector,
                'run_child',
                return_value=subprocess.CompletedProcess([], 1, stdout=b'', stderr=b''),
            ) as run_child:
                result = collector.collect_manual_rating_account(
                    account_id='account-one',
                    job_id='job-fail',
                    target_snapshot=snapshot,
                    accounts_file=root / 'accounts.json',
                    db_path=root / 'history.sqlite3',
                    output_root=root / 'manual',
                    state_file=root / 'state.json',
                    jobs_dir=jobs_dir,
                    max_account_concurrency=1,
                    request_timeout=15,
                )

        self.assertEqual(run_child.call_count, 1)
        self.assertEqual(result['status'], 'failed')
        self.assertEqual(result['message'], 'HTTP 403')
        self.assertEqual(result['progress']['phase'], 'refresh-login')

    def test_exposes_quota_database_failure_from_completed_backfill(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            output_root = root / 'manual'
            snapshot = root / 'target_snapshot.json'
            snapshot.write_text(json.dumps({
                'jobId': 'job-db-failure',
                'requestedMinSid': 50,
                'requestedMaxSid': 80,
            }), encoding='utf-8')
            reason = '名额已归档，数据库写入失败，可从归档回填'

            def fake_run(command):
                if 'collect_manual_rating_backfill.py' in command[1]:
                    job_dir = output_root / 'job-db-failure'
                    job_dir.mkdir(parents=True)
                    (job_dir / 'job.json').write_text(json.dumps({
                        'status': 'completed_with_failures',
                        'quotaDatabaseWriteFailed': True,
                        'message': reason,
                        'persistedMemberRatingCount': 10,
                    }), encoding='utf-8')
                return subprocess.CompletedProcess(command, 0, stdout=b'', stderr=b'')

            with patch.object(collector, 'run_child', side_effect=fake_run):
                result = collector.collect_manual_rating_account(
                    account_id='account-one',
                    job_id='job-db-failure',
                    target_snapshot=snapshot,
                    accounts_file=root / 'accounts.json',
                    db_path=root / 'history.sqlite3',
                    output_root=output_root,
                    state_file=root / 'state.json',
                    jobs_dir=root / 'jobs',
                    max_account_concurrency=1,
                    request_timeout=15,
                )
            self.assertEqual(result['status'], 'failed')
            self.assertEqual(result['message'], reason)
            self.assertEqual(result['persistedMemberRatingCount'], 10)


if __name__ == '__main__':
    unittest.main()
