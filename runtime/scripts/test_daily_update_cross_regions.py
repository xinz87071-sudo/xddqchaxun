import json
import pathlib
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
from contextlib import closing
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from history_db import init_db
from daily_update_cross_regions import (
    filter_accounts_pending_month,
    is_token_expired_message,
    run_daily_update,
    select_rating_accounts,
)


def write_cross_snapshot(path: pathlib.Path, start: int, end: int, marker: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({
        'createdAt': '2026-07-26 10:00:00',
        'crossServers': list(range(start, end + 1)),
        'marker': marker,
        'unions': [],
        'flatRows': [],
    }, ensure_ascii=False), encoding='utf-8')


class DailyUpdateCrossRegionsTests(unittest.TestCase):
    def test_pending_month_does_not_skip_unverifiable_quota_coverage(self):
        now = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec='seconds')
        account = {'id': 'fixture-unknown', 'regionId': 408, 'ratingAccount': True,
                   'lastCollectedAt': now}
        for coverage in (None, {}, {'101': (320001, 'unknown')}):
            with tempfile.TemporaryDirectory() as temp, self.subTest(coverage=coverage):
                db_path = pathlib.Path(temp) / 'history.sqlite3'
                sqlite3.connect(db_path).close()
                with (
                    patch('daily_update_cross_regions.history_db.DEFAULT_DB_PATH', db_path),
                    patch('daily_update_cross_regions.OUTPUT_DIR', pathlib.Path(temp) / 'outputs'),
                    patch('daily_update_cross_regions.load_accounts', return_value=[account]),
                    patch('daily_update_cross_regions.now_iso', return_value=now),
                    patch('daily_update_cross_regions.write_job'),
                    patch('daily_update_cross_regions.cross_collector.rating_snapshot_coverage', return_value=coverage),
                    patch('daily_update_cross_regions.run_one_account', return_value={
                        'accountId': account['id'], 'regionId': 408, 'status': 'failed',
                        'message': '待评级补全：无法核验当前妖盟覆盖',
                    }) as runner,
                ):
                    job = run_daily_update(job_id='fixture-unknown', rating_only=True, only_pending_month=True)
                    self.assertEqual(job['total'], 1)
                    self.assertEqual(job['failed'], 1)
                    runner.assert_called_once()
                    self.assertNotIn('quota_targets', runner.call_args.kwargs)

    def test_pending_rating_update_repairs_only_missing_quotas_without_importing_members(self):
        self._rating_update_quota_only_fixture(only_pending_month=True)

    def test_all_rating_update_repairs_only_missing_quotas_without_importing_members(self):
        self._rating_update_quota_only_fixture(only_pending_month=False)

    def _rating_update_quota_only_fixture(self, only_pending_month):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            outputs = root / 'outputs'
            db_path = root / 'history.sqlite3'
            now = datetime.now(timezone(timedelta(hours=8))).isoformat(timespec='seconds')
            month = now[:7]
            account = {
                'id': 'fixture-rating-408', 'regionId': 408, 'ratingAccount': True,
                'loginMaterialPath': str(root / 'fixture-login.json'),
                'serverStart': 320001, 'serverEnd': 320002, 'serverId': 320001,
                'lastCollectedAt': now,
            }
            pathlib.Path(account['loginMaterialPath']).write_text('{}', encoding='utf-8')
            with closing(sqlite3.connect(db_path)) as db:
                init_db(db)
                for uid, player, server in [('101', '1001', 320001), ('102', '1002', 320002)]:
                    db.execute(
                        '''insert into member_union_status
                           (region_id, union_id, player_id, server_id, last_power, rate, first_seen_at, last_seen_at)
                           values (408, ?, ?, ?, '1', '4', ?, ?)''', (uid, player, server, now, now),
                    )
                    db.execute('insert into member_union_collection_runs values (408, ?, ?, 1)', (uid, now))
                    db.execute('insert into member_monthly_ratings values (?, 408, ?, ?, 4, ?, ?)',
                               (month, uid, player, now, 'game'))
                db.commit()

            def grades(limits):
                return [{'rate': rate, 'current': int(rate == 4), 'limit': limit}
                        for rate, limit in zip((4, 3, 2, 1), limits)]

            def rank(uid, server, grade_list):
                return {'unionId': uid, 'serverId': server, 'amount': 1, 'gradeList': grade_list,
                        'baseData': {'unionId': uid, 'serverId': server}}

            snapshot = outputs / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_latest.json'
            snapshot.parent.mkdir(parents=True)
            snapshot.write_text(json.dumps({
                'createdAt': now, 'crossServers': [320001, 320002], 'unionListRet': 0,
                'topUnions': [rank(101, 320001, []), rank(102, 320002, grades((2, 3, 5, 5)))],
            }), encoding='utf-8')
            original = snapshot.read_bytes()
            evidence_root = outputs / 'full_union_pool'
            evidence_root.mkdir()
            existing = evidence_root / 'full_union_data_latest.json'
            existing.write_text(json.dumps({'status': 'partial', 'results': [{
                'status': 'success', 'union_id': '102', 'server_id': 320002, 'source_region_id': 408,
                'member_count': 1, 'grade_list': grades((2, 3, 5, 5)), 'queried_at': now,
                'query_method': 'union_list_exact',
            }]}), encoding='utf-8')
            original_evidence = existing.read_bytes()
            original_db = db_path.read_bytes()

            def fake_run(command):
                self.assertIn('--quota-only', command)
                stage = pathlib.Path(command[command.index('--output-dir') + 1])
                (stage / 'rating_quota_capture.json').write_text(json.dumps({
                    'createdAt': now, 'crossServers': [320001, 320002], 'unionListRet': 0,
                    'topUnions': [rank(101, 320001, grades((0, 3, 5, 5))), rank(102, 320002, grades((9, 9, 9, 9)))],
                }), encoding='utf-8')
                return subprocess.CompletedProcess(command, 0, stdout=b'', stderr=b'')

            with (
                patch('daily_update_cross_regions.history_db.DEFAULT_DB_PATH', db_path),
                patch('daily_update_cross_regions.OUTPUT_DIR', outputs),
                patch('daily_update_cross_regions.cross_collector.ACCOUNTS_FILE', root / 'accounts.json'),
                patch('daily_update_cross_regions.cross_collector.HISTORY_DB_PATH', db_path),
                patch('daily_update_cross_regions.load_accounts', return_value=[account]),
                patch('daily_update_cross_regions.now_iso', return_value=now),
                patch('daily_update_cross_regions.write_job'),
                patch('daily_update_cross_regions.save_account'),
                patch('daily_update_cross_regions.run_command', side_effect=fake_run) as runner,
            ):
                job = run_daily_update(job_id='fixture-quota-only', rating_only=True,
                                       only_pending_month=only_pending_month)

            self.assertEqual((job['total'], job['success']), (1, 1))
            runner.assert_called_once()
            self.assertEqual(snapshot.read_bytes(), original)
            self.assertEqual(existing.read_bytes(), original_evidence)
            self.assertEqual(db_path.read_bytes(), original_db)
            [sidecar] = evidence_root.glob('*_rating_quota.json')
            saved = json.loads(sidecar.read_text(encoding='utf-8'))['results']
            self.assertEqual([(row['union_id'], row['grade_list']) for row in saved],
                             [('101', grades((0, 3, 5, 5)))])

    def test_ws_no_response_and_unknown_rejections_are_not_expiry(self):
        self.assertFalse(is_token_expired_message('WS 登录未收到响应；seen=[]'))
        self.assertFalse(is_token_expired_message('WS 登录 ret=10001 token=fixture'))
        self.assertTrue(is_token_expired_message('WS 登录 ret=30'))

    def test_rating_update_only_selects_rating_accounts_pending_this_month(self):
        accounts = [
            {
                'id': 'rating-408',
                'regionId': 408,
                'ratingAccount': True,
                'loginMaterialPath': str(pathlib.Path(__file__)),
                'lastCollectedAt': '2026-08-01T01:00:00Z',
            },
            {
                'id': 'rating-409',
                'regionId': 409,
                'ratingAccount': True,
                'loginMaterialPath': str(pathlib.Path(__file__)),
                'lastCollectedAt': '2026-07-31T01:00:00Z',
            },
            {
                'id': 'normal-410',
                'regionId': 410,
                'ratingAccount': False,
                'lastCollectedAt': None,
            },
            {
                'id': 'pending-411',
                'regionId': 411,
                'ratingAccount': True,
                'ratingReviewStatus': 'pending',
                'lastCollectedAt': None,
            },
        ]

        with tempfile.TemporaryDirectory() as tmp:
            legacy_db = pathlib.Path(tmp) / 'old-history.sqlite3'
            sqlite3.connect(legacy_db).close()
            pending = filter_accounts_pending_month(
                accounts[:2], now_text='2026-08-15T04:00:00Z', db_path=legacy_db,
            )
        self.assertEqual([row['regionId'] for row in pending], [409])
        self.assertEqual([row['regionId'] for row in select_rating_accounts(accounts)], [408, 409, 411])

        with tempfile.TemporaryDirectory() as tmp:
            legacy_db = pathlib.Path(tmp) / 'old-history.sqlite3'
            sqlite3.connect(legacy_db).close()
            with (
                patch('daily_update_cross_regions.history_db.DEFAULT_DB_PATH', legacy_db),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.write_job'),
                patch('daily_update_cross_regions.now_iso', return_value='2026-08-15T04:00:00Z'),
                patch('daily_update_cross_regions.cross_collector.rating_snapshot_coverage',
                      return_value={'101': (320001, 'complete')}),
            ):
                job = run_daily_update(
                    job_id='job-rating-month',
                    dry_run=True,
                    rating_only=True,
                    only_pending_month=True,
                )

        self.assertEqual(job['type'], 'rating-monthly-update')
        self.assertEqual(job['mode'], 'only-pending-month')
        self.assertEqual(job['total'], 2)
        self.assertEqual([row['regionId'] for row in job['results']], [409, 411])

    def test_pending_month_respects_latest_region_cutoff_and_future_events_are_bounded(self):
        accounts = [
            {'regionId': 408, 'lastCollectedAt': '2026-08-09T19:59:59Z'},
            {'regionId': 409, 'lastCollectedAt': '2026-08-09T20:00:01Z'},
            {'regionId': 410, 'lastCollectedAt': '2026-08-09T20:00:00Z'},
            {'regionId': 411, 'lastCollectedAt': '2026-08-14T00:00:00Z'},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            conn = sqlite3.connect(db_path)
            conn.execute('create table rating_merge_invalidations(region_id integer, invalidated_at text, event_key text)')
            conn.execute('create table rating_merge_server_invalidations(server_id integer, invalidated_at text, event_key text)')
            conn.executemany(
                'insert into rating_merge_invalidations values (?, ?, ?)',
                [
                    (408, '2026-08-10 04:00:00', 'e408'),
                    (409, '2026-08-10 04:00:00', 'e409'),
                    (410, '2026-08-10 04:00:00', 'e410'),
                    (411, '2026-09-01 00:00:00', 'future'),
                ],
            )
            conn.commit()
            conn.close()

            pending = filter_accounts_pending_month(
                accounts,
                now_text='2026-08-15T04:00:00Z',
                db_path=db_path,
            )
            self.assertEqual([row['regionId'] for row in pending], [408, 410])
            conn = sqlite3.connect(db_path)
            names = {row[0] for row in conn.execute("select name from sqlite_master where type='table'")}
            self.assertEqual(names, {'rating_merge_invalidations', 'rating_merge_server_invalidations'})
            conn.close()

    def test_pending_month_uses_server_cutoffs_for_aliases_and_only_rechecks_possible_overlap(self):
        accounts = [
            {
                'id': 'new-alias', 'regionId': 499,
                'serverStart': 311001, 'serverEnd': 311016,
                'lastCollectedAt': '2026-08-10T03:59:59+08:00',
            },
            {
                'id': 'single-server', 'regionId': 500,
                'serverStart': 600001, 'serverEnd': 600001,
                'lastCollectedAt': '2026-08-11T03:59:59+08:00',
            },
            {
                'id': 'inclusive-overlap', 'regionId': 501,
                'serverStart': 700003, 'serverEnd': 700004,
                'lastCollectedAt': '2026-08-12T11:59:59+08:00',
            },
            {
                'id': 'unknown-scope-stale', 'regionId': 502,
                'serverStart': 0, 'serverEnd': 0,
                'lastCollectedAt': '2026-08-11T12:00:00+08:00',
            },
            {
                'id': 'unknown-scope-fresh', 'regionId': 503,
                'lastCollectedAt': '2026-08-13T12:00:00+08:00',
            },
            {
                'id': 'known-unaffected-range', 'regionId': 504,
                'serverStart': 800001, 'serverEnd': 800010,
                'lastCollectedAt': '2026-08-09T12:00:00+08:00',
            },
        ]
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            conn = sqlite3.connect(db_path)
            conn.execute(
                'create table rating_merge_invalidations(region_id integer, invalidated_at text, event_key text)'
            )
            conn.execute(
                'create table rating_merge_server_invalidations(server_id integer, invalidated_at text, event_key text)'
            )
            conn.execute(
                'insert into rating_merge_invalidations values (?, ?, ?)',
                (501, '2026-08-12 12:00:00', 'region-e3'),
            )
            # The new alias region 499 has no region marker. Its configured
            # range still intersects the exact server IDs invalidated by the
            # confirmed merge, while an unrelated range does not.
            conn.executemany(
                'insert into rating_merge_server_invalidations values (?, ?, ?)',
                [
                    (311001, '2026-08-10 04:00:00', 'e1'),
                    (600001, '2026-08-11 04:00:00', 'e2'),
                    (700004, '2026-08-12 12:00:00', 'e3'),
                ],
            )
            conn.commit()
            conn.close()

            pending = filter_accounts_pending_month(
                accounts, now_text='2026-08-20T12:00:00Z', db_path=db_path,
            )

        self.assertEqual(
            [row['id'] for row in pending],
            ['new-alias', 'single-server', 'inclusive-overlap', 'unknown-scope-stale'],
        )

    def test_unavailable_merge_database_keeps_current_month_accounts_pending(self):
        accounts = [
            {'regionId': 408, 'lastCollectedAt': '2026-08-14T00:00:00Z'},
            {'regionId': 409, 'lastCollectedAt': None},
        ]
        with tempfile.TemporaryDirectory() as tmp:
            missing_db = pathlib.Path(tmp) / 'missing.sqlite3'
            pending = filter_accounts_pending_month(
                accounts,
                now_text='2026-08-15T04:00:00Z',
                db_path=missing_db,
            )
        self.assertEqual([row['regionId'] for row in pending], [408, 409])
    def test_daily_update_runs_existing_login_collections_with_twelve_workers_and_keeps_result_order(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts = []
            for offset in range(13):
                region_id = 408 + offset
                login_path = root / f'{region_id}-login.secrets.json'
                login_path.write_text('{}', encoding='utf-8')
                accounts.append({
                    'id': f'cross-{region_id}',
                    'regionId': region_id,
                    'crossServerName': f'跨服{region_id}',
                    'serverStart': 1000 + offset * 10,
                    'serverEnd': 1000 + offset * 10 + 1,
                    'loginMaterialPath': str(login_path),
                    'createdAt': '2026-07-25T00:00:00Z',
                })

            lock = threading.Lock()
            active = 0
            max_active = 0
            first_twelve_started = threading.Event()

            def fake_run(args):
                nonlocal active, max_active
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                region_id = int(output_dir.name.split('-')[-1])
                account = next(row for row in accounts if row['regionId'] == region_id)
                with lock:
                    active += 1
                    max_active = max(max_active, active)
                    if max_active >= 12:
                        first_twelve_started.set()
                first_twelve_started.wait(timeout=2)
                time.sleep(0.02)
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    account['serverStart'],
                    account['serverEnd'],
                    f'new-{region_id}',
                )
                with lock:
                    active -= 1
                return subprocess.CompletedProcess(args, 0, stdout='更新完成'.encode('utf-8'), stderr=b'')

            with (
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.save_account'),
                patch('daily_update_cross_regions.run_command', side_effect=fake_run),
                patch('daily_update_cross_regions.refresh_account_login_material', return_value={
                    'ok': False,
                    'error': 'refresh failed token=abc123 password=pwd456',
                }),
                patch('daily_update_cross_regions.read_private_rows', return_value=[]),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-concurrent')

            self.assertEqual(job['status'], 'success')
            self.assertEqual(max_active, 12)
            self.assertEqual(
                [row['regionId'] for row in job['results']],
                [408, 409, 410, 411, 412, 413, 414, 415, 416, 417, 418, 419, 420],
            )
            self.assertEqual(job['success'], 13)

    def test_daily_update_serializes_sdk_refreshes_while_collections_are_concurrent(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts = [
                {
                    'id': f'cross-{region_id}',
                    'regionId': region_id,
                    'crossServerName': f'跨服{region_id}',
                    'createdAt': '2026-07-25T00:00:00Z',
                }
                for region_id in (408, 409, 410)
            ]
            active_refreshes = 0
            max_active_refreshes = 0
            refresh_lock = threading.Lock()

            def fake_refresh(account_id, **kwargs):
                nonlocal active_refreshes, max_active_refreshes
                with refresh_lock:
                    active_refreshes += 1
                    max_active_refreshes = max(max_active_refreshes, active_refreshes)
                time.sleep(0.02)
                with refresh_lock:
                    active_refreshes -= 1
                login_path = root / f'{account_id}.secrets.json'
                login_path.write_text('{}', encoding='utf-8')
                return {
                    'ok': True,
                    'accountId': account_id,
                    'loginMaterialPath': str(login_path),
                }

            private_rows = [
                {
                    'account_id': account['id'],
                    'region_id': str(account['regionId']),
                    'account': f"account-{account['regionId']}",
                    'password': 'stored-password',
                }
                for account in accounts
            ]

            with (
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.read_private_rows', return_value=private_rows),
                patch('daily_update_cross_regions.refresh_account_login_material', side_effect=fake_refresh),
                patch('daily_update_cross_regions.save_account'),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-sdk-refresh-serial', dry_run=True)

            self.assertEqual(max_active_refreshes, 1)
            self.assertEqual(job['skipped'], 3)

    def test_updates_accounts_with_login_material_and_skips_missing_material(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            login_path = root / '408-login.secrets.json'
            login_path.write_text('{}', encoding='utf-8')
            accounts = [
                {
                    'id': 'cross-408',
                    'regionId': 408,
                    'crossServerName': '金星5-泰威16',
                    'serverStart': 311185,
                    'serverEnd': 311216,
                    'topN': 2,
                    'loginMaterialPath': str(login_path),
                    'createdAt': '2026-07-25T00:00:00Z',
                },
                {
                    'id': 'cross-409',
                    'regionId': 409,
                    'crossServerName': '泰威17-昆吾-鹿蹄8',
                    'createdAt': '2026-07-25T00:00:00Z',
                },
            ]
            saved_accounts = []

            def fake_run(args):
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311185,
                    311216,
                    'new-408',
                )
                return subprocess.CompletedProcess(args, 0, stdout='更新完成'.encode('utf-8'), stderr=b'')

            with (
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.save_account', side_effect=lambda account: saved_accounts.append(account)),
                patch('daily_update_cross_regions.run_command', side_effect=fake_run) as run_command,
                patch('daily_update_cross_regions.read_private_rows', return_value=[]),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-1')

            self.assertEqual(job['status'], 'success')
            self.assertEqual(job['total'], 2)
            self.assertEqual(job['success'], 1)
            self.assertEqual(job['failed'], 0)
            self.assertEqual(job['skipped'], 1)
            self.assertEqual([row['status'] for row in job['results']], ['success', 'skipped'])
            command = run_command.call_args.args[0]
            self.assertIn('--login-json', command)
            self.assertEqual(command[command.index('--login-json') + 1], str(login_path))
            self.assertEqual(command[command.index('--top-n') + 1], '2')
            self.assertIn('--output-dir', command)
            self.assertIn('.staging', command[command.index('--output-dir') + 1])
            self.assertEqual(saved_accounts[0]['tokenStatus'], 'valid')
            self.assertEqual(saved_accounts[0]['loginMaterialPath'], str(login_path))

    def test_account_without_login_material_refreshes_from_credentials_before_collection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            refreshed_login_path = root / '410-login.secrets.json'
            refreshed_login_path.write_text('{}', encoding='utf-8')
            accounts = [
                {
                    'id': 'cross-410',
                    'regionId': 410,
                    'crossServerName': '昆吾9-阳华-X4',
                    'serverStart': 311249,
                    'serverEnd': 311249,
                    'topN': 2,
                    'createdAt': '2026-07-25T00:00:00Z',
                },
            ]
            saved_accounts = []
            commands = []

            def fake_run(args):
                commands.append(args)
                self.assertEqual(pathlib.Path(args[args.index('--login-json') + 1]), refreshed_login_path)
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311249,
                    311249,
                    'new-410',
                )
                return subprocess.CompletedProcess(args, 0, stdout='更新完成'.encode('utf-8'), stderr=b'')

            with (
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.save_account', side_effect=lambda account: saved_accounts.append(account)),
                patch('daily_update_cross_regions.run_command', side_effect=fake_run),
                patch('daily_update_cross_regions.refresh_account_login_material', return_value={
                    'ok': True,
                    'accountId': 'cross-410',
                    'regionId': 410,
                    'serverId': 311249,
                    'playerId': 31124912345,
                    'loginMaterialPath': str(refreshed_login_path),
                }) as refresh,
                patch('daily_update_cross_regions.read_private_rows', return_value=[{
                    'account_id': 'cross-410',
                    'region_id': '410',
                    'account': 'acct410',
                    'password': 'pwd410',
                }], create=True),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-refresh-missing-login')

            refresh.assert_called_once()
            self.assertEqual(job['status'], 'success')
            self.assertEqual(job['success'], 1)
            self.assertEqual(job['skipped'], 0)
            self.assertEqual(len(commands), 1)
            self.assertEqual(saved_accounts[-1]['loginMaterialPath'], str(refreshed_login_path))
            self.assertEqual(saved_accounts[-1]['tokenStatus'], 'valid')

    def test_missing_login_material_refresh_failure_preserves_anti_abuse_message(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            accounts = [
                {
                    'id': 'cross-410',
                    'regionId': 410,
                    'crossServerName': '昆吾9-阳华-X4',
                    'serverStart': 311249,
                    'serverEnd': 311249,
                    'topN': 2,
                    'createdAt': '2026-07-25T00:00:00Z',
                },
            ]
            saved_accounts = []

            with (
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.save_account', side_effect=lambda account: saved_accounts.append(account)),
                patch('daily_update_cross_regions.run_command'),
                patch('daily_update_cross_regions.refresh_account_login_material', return_value={
                    'ok': False,
                    'error': '渠道登录触发防刷封禁：触发防刷封禁',
                }),
                patch('daily_update_cross_regions.read_private_rows', return_value=[{
                    'account_id': 'cross-410',
                    'region_id': '410',
                    'account': 'acct410',
                    'password': 'pwd410',
                }], create=True),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-anti-abuse-refresh-failed')

            self.assertEqual(job['status'], 'failed')
            self.assertEqual(job['results'][0]['status'], 'failed')
            self.assertIn('账号缺少登录材料路径，自动刷新失败：渠道登录触发防刷封禁', job['results'][0]['message'])
            self.assertNotIn('需要验证码', job['results'][0]['message'])
            self.assertEqual(saved_accounts[0]['tokenStatus'], 'error')

    def test_daily_update_includes_filled_private_csv_rows_missing_from_runtime_accounts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            refreshed_login_path = root / '411-login.secrets.json'
            refreshed_login_path.write_text('{}', encoding='utf-8')
            saved_accounts = []

            def fake_run(args):
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311281,
                    311281,
                    'new-411',
                )
                return subprocess.CompletedProcess(args, 0, stdout='更新完成'.encode('utf-8'), stderr=b'')

            with (
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=[]),
                patch('daily_update_cross_regions.save_account', side_effect=lambda account: saved_accounts.append(account)),
                patch('daily_update_cross_regions.run_command', side_effect=fake_run),
                patch('daily_update_cross_regions.refresh_account_login_material', return_value={
                    'ok': True,
                    'accountId': 'cross-411',
                    'regionId': 411,
                    'serverId': 311281,
                    'playerId': 31128112345,
                    'loginMaterialPath': str(refreshed_login_path),
                }),
                patch('daily_update_cross_regions.read_private_rows', return_value=[
                    {
                        'account_id': 'cross-411',
                        'region_id': '411',
                        'cross_server_name': '阳华1-夸父12',
                        'server_range': '311281-311281',
                        'account': 'acct411',
                        'password': 'pwd411',
                        'top_n': '2',
                    },
                    {
                        'account_id': 'cross-412',
                        'region_id': '412',
                        'cross_server_name': '夸父13-鼓钟-少室4',
                        'server_range': '311313-311313',
                        'account': '',
                        'password': '',
                        'top_n': '3',
                    },
                ], create=True),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-private-csv-source')

            self.assertEqual(job['total'], 1)
            self.assertEqual(job['status'], 'success')
            self.assertEqual(job['results'][0]['accountId'], 'cross-411')
            self.assertEqual(job['results'][0]['regionId'], 411)
            self.assertEqual(saved_accounts[-1]['loginMaterialPath'], str(refreshed_login_path))

    def test_only_pending_today_excludes_regions_already_collected_today(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            collected_login_path = root / '408-login.secrets.json'
            pending_login_path = root / '409-login.secrets.json'
            collected_login_path.write_text('{}', encoding='utf-8')
            pending_login_path.write_text('{}', encoding='utf-8')
            accounts = [
                {
                    'id': 'cross-408',
                    'regionId': 408,
                    'crossServerName': '金星5-泰威16',
                    'loginMaterialPath': str(collected_login_path),
                    'lastCollectedAt': '2026-07-30T00:30:00Z',
                    'createdAt': '2026-07-25T00:00:00Z',
                },
                {
                    'id': 'cross-409',
                    'regionId': 409,
                    'crossServerName': '泰威17-昆吾-鹿蹄8',
                    'loginMaterialPath': str(pending_login_path),
                    'lastCollectedAt': '2026-07-29T12:00:00Z',
                    'createdAt': '2026-07-25T00:00:00Z',
                },
            ]

            with (
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.read_private_rows', return_value=[]),
                patch('daily_update_cross_regions.write_job'),
                patch('daily_update_cross_regions.now_iso', return_value='2026-07-30T04:00:00Z'),
            ):
                job = run_daily_update(
                    job_id='job-only-pending-today',
                    dry_run=True,
                    only_pending_today=True,
                )

            self.assertEqual(job['mode'], 'only-pending-today')
            self.assertEqual(job['total'], 1)
            self.assertEqual([row['regionId'] for row in job['results']], [409])
            self.assertNotIn(408, [row['regionId'] for row in job['results']])

    def test_failed_update_marks_expired_and_redacts_secret_like_output(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            login_path = root / '408-login.secrets.json'
            login_path.write_text('{}', encoding='utf-8')
            accounts = [
                {
                    'id': 'cross-408',
                    'regionId': 408,
                    'crossServerName': '金星5-泰威16',
                    'loginMaterialPath': str(login_path),
                    'createdAt': '2026-07-25T00:00:00Z',
                },
            ]
            saved_accounts = []

            def fake_run(args):
                return subprocess.CompletedProcess(
                    args,
                    1,
                    stdout=b'',
                    stderr='WS 登录 ret=30 token=abc123 password=pwd456'.encode('gbk'),
                )

            with (
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.save_account', side_effect=lambda account: saved_accounts.append(account)),
                patch('daily_update_cross_regions.run_command', side_effect=fake_run),
                patch('daily_update_cross_regions.refresh_account_login_material', return_value={
                    'ok': False,
                    'error': 'refresh failed token=abc123 password=pwd456',
                }),
                patch('daily_update_cross_regions.read_private_rows', return_value=[]),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-2')

            self.assertEqual(job['status'], 'failed')
            self.assertEqual(job['success'], 0)
            self.assertEqual(job['failed'], 1)
            self.assertEqual(job['results'][0]['status'], 'failed')
            self.assertIn('登录材料过期，自动刷新失败', job['results'][0]['message'])
            serialized = json.dumps(job, ensure_ascii=False)
            self.assertNotIn('abc123', serialized)
            self.assertNotIn('pwd456', serialized)
            self.assertEqual(saved_accounts[0]['tokenStatus'], 'expired')
            self.assertNotIn('abc123', saved_accounts[0]['lastError'])


    def test_expired_login_material_refreshes_json_then_retries_collection(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            old_login_path = root / '408-old.secrets.json'
            new_login_path = root / '408-new.secrets.json'
            old_login_path.write_text('{}', encoding='utf-8')
            new_login_path.write_text('{}', encoding='utf-8')
            accounts = [
                {
                    'id': 'cross-408',
                    'regionId': 408,
                    'crossServerName': '金星5-泰威16',
                    'serverStart': 311185,
                    'serverEnd': 311216,
                    'loginMaterialPath': str(old_login_path),
                    'createdAt': '2026-07-25T00:00:00Z',
                },
            ]
            commands = []
            saved_accounts = []

            def fake_run(args):
                commands.append(args)
                login_json = pathlib.Path(args[args.index('--login-json') + 1])
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                if login_json == old_login_path:
                    return subprocess.CompletedProcess(
                        args,
                        1,
                        stdout=b'',
                        stderr='WS 登录 ret=30 token=old-token'.encode('gbk'),
                    )
                self.assertEqual(login_json, new_login_path)
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311185,
                    311216,
                    'new-after-refresh',
                )
                return subprocess.CompletedProcess(args, 0, stdout='更新完成'.encode('utf-8'), stderr=b'')

            def fake_refresh(account_id, **kwargs):
                self.assertEqual(account_id, 'cross-408')
                return {
                    'ok': True,
                    'accountId': account_id,
                    'regionId': 408,
                    'serverId': 311185,
                    'playerId': 31118512345,
                    'loginMaterialPath': str(new_login_path),
                }

            with (
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.save_account', side_effect=lambda account: saved_accounts.append(account)),
                patch('daily_update_cross_regions.run_command', side_effect=fake_run),
                patch('daily_update_cross_regions.refresh_account_login_material', side_effect=fake_refresh),
                patch('daily_update_cross_regions.read_private_rows', return_value=[]),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-refresh-expired')

            self.assertEqual(job['status'], 'success')
            self.assertEqual(job['success'], 1)
            self.assertEqual(job['failed'], 0)
            self.assertEqual(job['results'][0]['status'], 'success')
            self.assertIn('已刷新登录 JSON', job['results'][0]['message'])
            self.assertEqual(len(commands), 2)
            self.assertEqual(pathlib.Path(commands[0][commands[0].index('--login-json') + 1]), old_login_path)
            self.assertEqual(pathlib.Path(commands[1][commands[1].index('--login-json') + 1]), new_login_path)
            self.assertEqual(saved_accounts[-1]['loginMaterialPath'], str(new_login_path))
            self.assertEqual(saved_accounts[-1]['tokenStatus'], 'valid')

    def test_utf8_ws_no_response_is_decoded_without_refreshing_credentials(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            old_login_path = root / '411-old.secrets.json'
            new_login_path = root / '411-new.secrets.json'
            old_login_path.write_text('{}', encoding='utf-8')
            new_login_path.write_text('{}', encoding='utf-8')
            accounts = [
                {
                    'id': 'cross-411-yh1-kf12',
                    'regionId': 411,
                    'crossServerName': '阳华1-夸父12',
                    'serverStart': 311281,
                    'serverEnd': 311312,
                    'loginMaterialPath': str(old_login_path),
                    'createdAt': '2026-07-25T00:00:00Z',
                },
            ]
            commands = []
            saved_accounts = []

            def fake_run(args):
                commands.append(args)
                login_json = pathlib.Path(args[args.index('--login-json') + 1])
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                if login_json == old_login_path:
                    return subprocess.CompletedProcess(
                        args,
                        1,
                        stdout='[1/6] 准备获取跨区常规外盟榜 topN=3'.encode('utf-8'),
                        stderr='[EXCEPTION] RuntimeError: WS 登录未收到响应；seen=[]'.encode('utf-8'),
                    )
                self.assertEqual(login_json, new_login_path)
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311281,
                    311312,
                    'new-411',
                )
                return subprocess.CompletedProcess(args, 0, stdout='更新完成'.encode('utf-8'), stderr=b'')

            with (
                patch('collect_cross_region.locale.getpreferredencoding', return_value='gbk'),
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.save_account', side_effect=lambda account: saved_accounts.append(account)),
                patch('daily_update_cross_regions.run_command', side_effect=fake_run),
                patch('daily_update_cross_regions.refresh_account_login_material', return_value={
                    'ok': True,
                    'accountId': 'cross-411-yh1-kf12',
                    'regionId': 411,
                    'serverId': 311281,
                    'playerId': 31129324379,
                    'loginMaterialPath': str(new_login_path),
                }) as refresh,
                patch('daily_update_cross_regions.read_private_rows', return_value=[]),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-utf8-ws-timeout-refresh')

            refresh.assert_not_called()
            self.assertEqual(len(commands), 1)
            self.assertEqual(job['status'], 'failed')
            self.assertIn('WS 登录未收到响应', job['results'][0]['message'])
            self.assertNotIn('鐧诲綍', json.dumps(job, ensure_ascii=False))

    def test_mismatched_cross_servers_do_not_overwrite_existing_daily_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            login_path = root / '407-login.secrets.json'
            login_path.write_text('{}', encoding='utf-8')
            official_latest = root / 'outputs' / 'cross_regions' / '407' / 'cross_top3_union_member_attrs_latest.json'
            write_cross_snapshot(official_latest, 311153, 311184, 'old-407')
            accounts = [
                {
                    'id': 'cross-407',
                    'regionId': 407,
                    'crossServerName': '番条13-东始-金星4',
                    'serverStart': 311153,
                    'serverEnd': 311184,
                    'loginMaterialPath': str(login_path),
                    'createdAt': '2026-07-25T00:00:00Z',
                },
            ]
            saved_accounts = []

            def fake_run(args):
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311345,
                    311376,
                    'wrong-413',
                )
                return subprocess.CompletedProcess(args, 0, stdout='更新完成'.encode('utf-8'), stderr=b'')

            with (
                patch('daily_update_cross_regions.OUTPUT_DIR', root / 'outputs'),
                patch('daily_update_cross_regions.load_accounts', return_value=accounts),
                patch('daily_update_cross_regions.save_account', side_effect=lambda account: saved_accounts.append(account)),
                patch('daily_update_cross_regions.run_command', side_effect=fake_run) as run_command,
                patch('daily_update_cross_regions.read_private_rows', return_value=[]),
                patch('daily_update_cross_regions.write_job'),
            ):
                job = run_daily_update(job_id='job-mismatch')

            command = run_command.call_args.args[0]
            self.assertIn('.staging', command[command.index('--output-dir') + 1])
            self.assertEqual(job['status'], 'failed')
            self.assertEqual(job['failed'], 1)
            self.assertIn('采集结果服段 311345-311376 与目标 407 311153-311184 不匹配', job['results'][0]['message'])
            official = json.loads(official_latest.read_text(encoding='utf-8'))
            self.assertEqual(official['marker'], 'old-407')
            self.assertEqual(saved_accounts[0]['tokenStatus'], 'error')


if __name__ == '__main__':
    unittest.main()



