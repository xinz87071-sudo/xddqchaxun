import pathlib
import json
import os
import sqlite3
import subprocess
import tempfile
import unittest
from contextlib import closing
from unittest.mock import patch

import collect_cross_region as collect_module
from collect_cross_region import (
    apply_job_result,
    apply_capture_progress,
    build_cross_top_command,
    collect,
    capture_login_material_only,
    collect_existing_login_material,
    decode_process_output,
    parse_capture_progress_line,
    replace_file_with_retry,
    safe_job_status,
)
from direct_cross_top_unions_ws import console_text, resolve_output_dir


def write_cross_snapshot(path: pathlib.Path, start: int, end: int, marker: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({
        'createdAt': '2026-07-26 10:00:00',
        'crossServers': list(range(start, end + 1)),
        'marker': marker,
        'unions': [],
        'flatRows': [],
    }, ensure_ascii=False), encoding='utf-8')


def write_collectable_history_snapshot(path: pathlib.Path, start: int, end: int, marker: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({
        'createdAt': '2026-07-26 12:00:00',
        'crossServers': list(range(start, end + 1)),
        'marker': marker,
        'topN': 1,
        'topUnions': [{
            'union_rank': 1,
            'union_name': '无极',
            'unionId': 4081,
            'serverId': start,
            'union_fight_raw': '245730000000000000',
            'amount': 65,
        }],
        'unions': [{
            'union': {
                'union_rank': 1,
                'union_name': '无极',
                'unionId': 4081,
                'serverId': start,
                'union_fight_raw': '245730000000000000',
                'amount': 65,
            },
            'memberCount': 1,
            'okCount': 1,
            'memberResults': [{
                'ok': True,
                'member': {'playerId': 1001, 'name': '甲', 'serverId': start, 'fight_raw': '10'},
                'selectedRaw': {'增伤': '1', '减伤': '2'},
            }],
        }],
        'memberCount': 1,
        'okCount': 1,
    }, ensure_ascii=False), encoding='utf-8')


class CollectCrossRegionTests(unittest.TestCase):
    def test_quota_only_capture_archives_caps_and_persists_them_to_history(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            db_path = root / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as db:
                collect_module.history_db.init_db(db)
            account = {'regionId': 408, 'serverId': 310001}
            grades = [{'rate': rate, 'current': current, 'limit': limit}
                      for rate, current, limit in ((4, 2, 0), (3, 3, 3), (2, 4, 5), (1, 6, 5))]

            def capture_fixture(command):
                staged = pathlib.Path(command[command.index('--output-dir') + 1])
                (staged / 'rating_quota_capture.json').write_text(json.dumps({
                    'createdAt': '2026-12-01T00:01:45+08:00',
                    'unionListRet': 0,
                    'crossServers': [310001],
                    'topUnions': [{
                        'unionId': '101', 'serverId': 310001, 'amount': 30, 'gradeList': grades,
                        'baseData': {'unionId': '101', 'serverId': 310001, 'memberNum': 30},
                    }],
                }), encoding='utf-8')
                return subprocess.CompletedProcess(command, 0)

            with patch('collect_cross_region.HISTORY_DB_PATH', db_path):
                result = collect_module.run_cross_top_and_publish(
                    account, str(root / 'fixture.json'), 'quota-job', command_runner=capture_fixture,
                    output_root=root / 'outputs', quota_only_targets={'101': 310001},
                )
            self.assertEqual(result.returncode, 0)
            artifact = root / 'outputs' / 'full_union_pool' / 'full_union_data_20261201_rating_quota.json'
            archived = json.loads(artifact.read_text(encoding='utf-8'))['results']
            self.assertEqual(archived[0]['grade_list'], grades)
            with closing(sqlite3.connect(db_path)) as db:
                [saved] = db.execute(
                    '''select rating_month, source_region_id, union_id, server_id, grade_list_json
                       from union_rating_quota_observations'''
                ).fetchall()
            self.assertEqual(saved[:4], ('2026-12', 408, '101', 310001))
            self.assertEqual(json.loads(saved[4]), grades)

    def test_single_rating_account_keeps_quota_only_pending_until_caps_are_verified(self):
        for final_reason in ('complete', 'quota_missing', 'unknown'):
            with self.subTest(final_reason=final_reason), tempfile.TemporaryDirectory() as temp:
                root = pathlib.Path(temp)
                login = root / 'fixture.json'
                login.write_text(json.dumps({'results': [{'parsed': {'ret': 0, 'token': 'fixture'}}]}),
                                 encoding='utf-8')
                account = {'id': 'fixture', 'regionId': 408, 'loginMaterialPath': str(login),
                           'lastCollectedAt': '2026-11-01T00:00:00+08:00'}
                saved = []
                with (
                    patch('collect_cross_region.ACCOUNTS_FILE', root / 'accounts.json'),
                    patch('collect_cross_region.OUTPUT_DIR', root / 'outputs'),
                    patch('collect_cross_region.load_accounts', return_value=[account]),
                    patch('collect_cross_region.save_account', side_effect=lambda item: saved.append(dict(item))),
                    patch('collect_cross_region.write_job'),
                    patch('collect_cross_region.rating_snapshot_coverage', side_effect=[
                        {'101': (310001, 'quota_missing')}, {'101': (310001, final_reason)}]),
                    patch('collect_cross_region.run_cross_top_and_publish',
                          return_value=subprocess.CompletedProcess([], 0, stdout=b'', stderr=b'')) as run,
                ):
                    result = collect_existing_login_material('fixture', 'fixture-job', rating_update=True)
                self.assertEqual(result['status'], 'success' if final_reason == 'complete' else 'failed')
                self.assertEqual(run.call_args.kwargs['quota_only_targets'], {'101': 310001})
                self.assertEqual(saved[-1]['lastCollectedAt'], account['lastCollectedAt'])

    def test_publish_uses_actual_merge_scope_instead_of_legacy_32_server_window(self):
        for server_ids in (
            [3120501], list(range(3120501, 3120505)), list(range(3120497, 3120505)),
            list(range(3120497, 3120513)), list(range(3120481, 3120513)),
            list(range(3120481, 3120545)), [3120497, 3120501, 3120506],
        ):
            with self.subTest(server_ids=server_ids), tempfile.TemporaryDirectory() as tmp:
                root = pathlib.Path(tmp)
                stage = root / 'stage'
                final = root / 'official'
                stage.mkdir()
                (stage / collect_module.LATEST_MEMBER_ATTRS_JSON).write_text(json.dumps({
                    'crossServers': server_ids, 'crossServersRet': 0, 'marker': 'actual-scope',
                }), encoding='utf-8')
                published = collect_module.publish_staged_cross_region_output(stage, final, {
                    'regionId': 911, 'serverStart': 3120481, 'serverEnd': 3120512,
                    'serverId': 3120501, 'playerId': 3120501782051,
                })
                self.assertEqual(json.loads(published.read_text())['crossServers'], server_ids)

    def test_publish_rejects_other_source_inside_the_same_legacy_window(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            stage = root / 'stage'
            final = root / 'official'
            stage.mkdir()
            final.mkdir()
            latest = final / collect_module.LATEST_MEMBER_ATTRS_JSON
            latest.write_text('{"marker":"old"}', encoding='utf-8')
            (stage / collect_module.LATEST_MEMBER_ATTRS_JSON).write_text(json.dumps({
                'crossServers': [3120506], 'crossServersRet': 0,
            }), encoding='utf-8')
            with self.assertRaisesRegex(RuntimeError, '不匹配'):
                collect_module.publish_staged_cross_region_output(stage, final, {
                    'regionId': 911, 'serverStart': 3120481, 'serverEnd': 3120512,
                    'serverId': 3120501, 'playerId': 3120501782051,
                })
            self.assertEqual(latest.read_text(), '{"marker":"old"}')

    def test_publish_rejects_conflicting_account_player_and_server_identity(self):
        with tempfile.TemporaryDirectory() as tmp:
            snapshot = pathlib.Path(tmp) / 'snapshot.json'
            snapshot.write_text(json.dumps({'crossServers': [3120506]}), encoding='utf-8')
            with self.assertRaisesRegex(RuntimeError, '源服'):
                collect_module.validate_cross_servers_for_region(snapshot, {
                    'regionId': 911, 'serverStart': 3120481, 'serverEnd': 3120512,
                    'serverId': 3120506, 'playerId': 3120501782051,
                })

    def test_publish_checks_current_session_identity_even_when_cross_list_contains_account_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            snapshot = pathlib.Path(tmp) / 'snapshot.json'
            snapshot.write_text(json.dumps({
                'crossServers': [3120501, 3120506],
                'loginPlayerId': 3120506123456, 'loginServerId': 3120506,
            }), encoding='utf-8')
            with self.assertRaisesRegex(RuntimeError, '登录源服与账号不匹配'):
                collect_module.validate_cross_servers_for_region(snapshot, {
                    'regionId': 911, 'serverStart': 3120481, 'serverEnd': 3120512,
                    'serverId': 3120501, 'playerId': 3120501782051,
                })

    def test_seven_digit_player_home_is_checked_against_the_configured_server_range(self):
        collect_module.validate_player_id_for_region(31209231234567, {
            'regionId': 999, 'serverStart': 3120921, 'serverEnd': 3120940,
        })

    def test_legacy_long_player_id_still_uses_its_six_digit_configured_server_range(self):
        collect_module.validate_player_id_for_region(31116927267, {
            'regionId': 407, 'serverStart': 311153, 'serverEnd': 311184,
        })

    def test_replace_file_with_retry_handles_a_transient_windows_access_denied(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            source = root / 'job.json.tmp'
            destination = root / 'job.json'
            source.write_text('{"status":"running"}', encoding='utf-8')
            original_replace = os.replace
            attempts = 0

            def fail_once_then_replace(src, dest):
                nonlocal attempts
                attempts += 1
                if attempts == 1:
                    raise PermissionError(5, 'Access is denied')
                return original_replace(src, dest)

            with patch('collect_cross_region.os.replace', side_effect=fail_once_then_replace) as replace:
                replace_file_with_retry(source, destination, attempts=2, retry_delay=0)

            self.assertEqual(replace.call_count, 2)
            self.assertEqual(destination.read_text(encoding='utf-8'), '{"status":"running"}')

    def test_apply_job_result_records_success_without_token(self):
        account = {'id': '408-a', 'regionId': 408, 'token': 'private-token'}

        updated = apply_job_result(account, ok=True, login_path='x.secrets.json', error='')

        self.assertEqual(updated['tokenStatus'], 'valid')
        self.assertEqual(updated['loginMaterialPath'], 'x.secrets.json')
        self.assertNotIn('private-token', safe_job_status(updated))

    def test_output_directory_uses_region_specific_path_when_provided(self):
        output_dir = resolve_output_dir(r'D:\data\outputs\cross_regions\408')

        self.assertEqual(output_dir, pathlib.Path(r'D:\data\outputs\cross_regions\408'))

    def test_process_output_uses_the_local_windows_encoding(self):
        output = decode_process_output('采集完成'.encode('gbk'))

        self.assertEqual(output, '采集完成')

    def test_process_output_prefers_utf8_when_windows_locale_would_mojibake(self):
        with patch('collect_cross_region.locale.getpreferredencoding', return_value='gbk'):
            output = decode_process_output('WS 登录未收到响应；seen=[]'.encode('utf-8'))

        self.assertEqual(output, 'WS 登录未收到响应；seen=[]')
        self.assertNotIn('鐧诲綍', output)

    def test_console_text_escapes_characters_unavailable_in_gbk(self):
        text = console_text('❤️浮生梦', encoding='gbk')

        self.assertIn('浮生梦', text)
        text.encode('gbk')

    def test_cross_top_command_uses_single_member_worker_to_avoid_same_account_ws_kick(self):
        command = build_cross_top_command('login.secrets.json', r'D:\data\outputs\cross_regions\408', top_n=2)

        self.assertIn('--top-n', command)
        self.assertEqual(command[command.index('--top-n') + 1], '2')
        self.assertIn('--sleep', command)
        self.assertEqual(command[command.index('--sleep') + 1], '0.08')
        self.assertIn('--member-retries', command)
        self.assertEqual(command[command.index('--member-retries') + 1], '1')
        self.assertIn('--member-concurrency', command)
        self.assertEqual(command[command.index('--member-concurrency') + 1], '1')

    def test_cross_top_command_passes_rating_ledger_only_when_wrapper_has_a_region(self):
        standalone = build_cross_top_command('login.json', 'out')
        self.assertNotIn('--rating-region-id', standalone)
        self.assertNotIn('--rating-db-path', standalone)

        wrapped = build_cross_top_command(
            'login.json',
            'stage',
            rating_region_id=408,
            rating_db_path=r'D:\runtime\history.sqlite3',
            expected_server_range=(311185, 311216),
        )
        self.assertEqual(wrapped[wrapped.index('--rating-region-id') + 1], '408')
        self.assertEqual(wrapped[wrapped.index('--rating-db-path') + 1], r'D:\runtime\history.sqlite3')
        self.assertEqual(wrapped[wrapped.index('--expected-server-start') + 1], '311185')
        self.assertEqual(wrapped[wrapped.index('--expected-server-end') + 1], '311216')

    def test_capture_progress_line_updates_collection_job(self):
        line = '__XDDQ_PROGRESS__ {"current":3,"total":8,"percent":38,"message":"读取 logcat"}'
        progress = parse_capture_progress_line(line)
        job = {'id': 'job-1', 'status': 'running', 'message': ''}

        apply_capture_progress(job, progress)

        self.assertEqual(job['message'], '抓取登录 JSON 3/8：读取 logcat')
        self.assertEqual(job['progress'], {
            'phase': 'capture-login-json',
            'current': 3,
            'total': 8,
            'percent': 38,
            'message': '读取 logcat',
        })

    def test_collect_preserves_captured_login_material_when_cross_top_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            login_path = pathlib.Path(tmp) / 'login.secrets.json'
            login_path.write_text(json.dumps({
                'results': [{'parsed': {'ret': 0, 'token': 'fresh-token'}}],
            }), encoding='utf-8')
            account = {'id': 'cross-402', 'regionId': 402, 'createdAt': '2026-07-25T00:00:00Z'}
            saved = []

            capture_stdout = json.dumps({
                'ok': True,
                'loginMaterialPath': str(login_path),
                'playerId': 31100393365,
            }, ensure_ascii=False).encode('gbk')

            with (
                patch('collect_cross_region.OUTPUT_DIR', pathlib.Path(tmp) / 'outputs'),
                patch('collect_cross_region.load_accounts', return_value=[account]),
                patch('collect_cross_region.save_account', side_effect=lambda updated: saved.append(dict(updated))),
                patch('collect_cross_region.write_job'),
                patch('collect_cross_region.run_capture_command', return_value=subprocess.CompletedProcess([], 0, stdout=capture_stdout, stderr=b'')),
                patch('collect_cross_region.run_command', return_value=subprocess.CompletedProcess([], 1, stdout=b'', stderr='跨区服务器列表超时'.encode('gbk'))),
            ):
                job = collect('cross-402', 'job-402')

            self.assertEqual(job['status'], 'failed')
            self.assertGreaterEqual(len(saved), 2)
            self.assertEqual(saved[0]['tokenStatus'], 'valid')
            self.assertEqual(saved[0]['loginMaterialPath'], str(login_path))
            self.assertEqual(saved[-1]['tokenStatus'], 'valid')
            self.assertEqual(saved[-1]['loginDiagnostics']['lastFailure']['status'], 'network_error')
            self.assertEqual(saved[-1]['loginMaterialPath'], str(login_path))
            self.assertEqual(saved[-1]['token'], 'fresh-token')

    def test_capture_login_material_only_saves_verified_mumu_json_without_starting_cross_top(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            login_path = root / 'current-mumu.secrets.json'
            login_path.write_text(json.dumps({
                'results': [{'parsed': {'ret': 0, 'token': 'fresh-token'}}],
            }), encoding='utf-8')
            account = {
                'id': 'cross-408',
                'regionId': 408,
                'serverStart': 311185,
                'serverEnd': 311216,
                'createdAt': '2026-07-25T00:00:00Z',
            }
            saved = []
            capture_stdout = json.dumps({
                'ok': True,
                'loginMaterialPath': str(login_path),
                'playerId': 3111907704,
            }, ensure_ascii=False).encode('utf-8')

            with (
                patch('collect_cross_region.load_accounts', return_value=[account]),
                patch('collect_cross_region.save_account', side_effect=lambda updated: saved.append(dict(updated))),
                patch('collect_cross_region.write_job'),
                patch('collect_cross_region.run_capture_command', return_value=subprocess.CompletedProcess([], 0, stdout=capture_stdout, stderr=b'')),
                patch('collect_cross_region.run_command') as cross_top,
            ):
                job = capture_login_material_only('cross-408', 'job-mumu-only')

            cross_top.assert_not_called()
            self.assertEqual(job['status'], 'success')
            self.assertEqual(job['message'], '当前 MuMu 登录 JSON 已保存')
            self.assertEqual(saved[-1]['tokenStatus'], 'valid')
            self.assertEqual(saved[-1]['loginMaterialPath'], str(login_path))
            self.assertIsNone(saved[-1].get('lastCollectedAt'))

    def test_collect_existing_login_material_skips_mumu_capture(self):
        with tempfile.TemporaryDirectory() as tmp:
            login_path = pathlib.Path(tmp) / 'login.secrets.json'
            login_path.write_text(json.dumps({
                'results': [{'parsed': {'ret': 0, 'token': 'stored-token'}}],
            }), encoding='utf-8')
            account = {
                'id': 'cross-408',
                'regionId': 408,
                'serverStart': 311185,
                'serverEnd': 311216,
                'topN': 2,
                'loginMaterialPath': str(login_path),
                'createdAt': '2026-07-25T00:00:00Z',
            }
            saved = []

            def fake_run(args):
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311185,
                    311216,
                    'new-408',
                )
                return subprocess.CompletedProcess(args, 0, stdout='OK'.encode('gbk'), stderr=b'')

            with (
                patch('collect_cross_region.OUTPUT_DIR', pathlib.Path(tmp) / 'outputs'),
                patch('collect_cross_region.load_accounts', return_value=[account]),
                patch('collect_cross_region.save_account', side_effect=lambda updated: saved.append(dict(updated))),
                patch('collect_cross_region.write_job'),
                patch('collect_cross_region.run_capture_command') as capture,
                patch('collect_cross_region.run_command', side_effect=fake_run) as run_command,
            ):
                job = collect_existing_login_material('cross-408', 'job-existing')

            capture.assert_not_called()
            self.assertEqual(job['status'], 'success')
            self.assertEqual(job['message'], '已用登录 JSON 完成跨区 Top 采集')
            command = run_command.call_args.args[0]
            self.assertEqual(command[command.index('--login-json') + 1], str(login_path))
            self.assertEqual(command[command.index('--top-n') + 1], '2')
            self.assertIn('.staging', command[command.index('--output-dir') + 1])
            self.assertEqual(command[command.index('--rating-region-id') + 1], '408')
            self.assertEqual(command[command.index('--rating-db-path') + 1], str(collect_module.HISTORY_DB_PATH))
            self.assertEqual(command[command.index('--expected-server-start') + 1], '311185')
            self.assertEqual(command[command.index('--expected-server-end') + 1], '311216')
            self.assertEqual(saved[-1]['tokenStatus'], 'valid')
            self.assertEqual(saved[-1]['loginMaterialPath'], str(login_path))
            self.assertEqual(saved[-1]['token'], 'stored-token')

    def test_existing_login_failure_message_prioritizes_stderr_error(self):
        with tempfile.TemporaryDirectory() as tmp:
            login_path = pathlib.Path(tmp) / 'login.secrets.json'
            login_path.write_text(json.dumps({
                'results': [{'parsed': {'ret': 0, 'token': 'stored-token'}}],
            }), encoding='utf-8')
            account = {
                'id': 'cross-408',
                'regionId': 408,
                'serverStart': 311185,
                'serverEnd': 311216,
                'loginMaterialPath': str(login_path),
            }
            long_stdout = ('采集进度 ' * 80).encode('gbk')
            stderr = '[ERROR] 成员属性不完整，拒绝发布半残快照'.encode('gbk')

            with (
                patch('collect_cross_region.load_accounts', return_value=[account]),
                patch('collect_cross_region.save_account'),
                patch('collect_cross_region.write_job'),
                patch('collect_cross_region.run_command', return_value=subprocess.CompletedProcess([], 2, stdout=long_stdout, stderr=stderr)),
            ):
                job = collect_existing_login_material('cross-408', 'job-partial-attrs')

            self.assertEqual(job['status'], 'failed')
            self.assertIn('成员属性不完整', job['message'])

    def test_existing_login_mismatch_does_not_overwrite_official_latest(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            login_path = root / 'login.secrets.json'
            login_path.write_text(json.dumps({
                'results': [{'parsed': {'ret': 0, 'token': 'stored-token'}}],
            }), encoding='utf-8')
            official_latest = root / 'outputs' / 'cross_regions' / '407' / 'cross_top3_union_member_attrs_latest.json'
            write_cross_snapshot(official_latest, 311153, 311184, 'old-407')
            account = {
                'id': 'cross-407',
                'regionId': 407,
                'serverStart': 311153,
                'serverEnd': 311184,
                'loginMaterialPath': str(login_path),
            }
            saved = []

            def fake_run(args):
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311345,
                    311376,
                    'wrong-413',
                )
                return subprocess.CompletedProcess(args, 0, stdout='OK'.encode('gbk'), stderr=b'')

            with (
                patch('collect_cross_region.OUTPUT_DIR', root / 'outputs'),
                patch('collect_cross_region.load_accounts', return_value=[account]),
                patch('collect_cross_region.save_account', side_effect=lambda updated: saved.append(dict(updated))),
                patch('collect_cross_region.write_job'),
                patch('collect_cross_region.run_capture_command') as capture,
                patch('collect_cross_region.run_command', side_effect=fake_run) as run_command,
            ):
                job = collect_existing_login_material('cross-407', 'job-mismatch')

            capture.assert_not_called()
            command = run_command.call_args.args[0]
            self.assertIn('.staging', command[command.index('--output-dir') + 1])
            self.assertEqual(job['status'], 'failed')
            self.assertIn('采集结果服段 311345-311376 与目标 407 311153-311184 不匹配', job['message'])
            official = json.loads(official_latest.read_text(encoding='utf-8'))
            self.assertEqual(official['marker'], 'old-407')
            self.assertEqual(saved[-1]['tokenStatus'], 'error')
            self.assertIn('不匹配', saved[-1]['lastError'])

    def test_existing_login_match_publishes_staged_latest_to_official_region(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            login_path = root / 'login.secrets.json'
            login_path.write_text(json.dumps({
                'results': [{'parsed': {'ret': 0, 'token': 'stored-token'}}],
            }), encoding='utf-8')
            official_dir = root / 'outputs' / 'cross_regions' / '408'
            official_latest = official_dir / 'cross_top3_union_member_attrs_latest.json'
            write_cross_snapshot(official_latest, 311185, 311216, 'old-408')
            account = {
                'id': 'cross-408',
                'regionId': 408,
                'serverStart': 311185,
                'serverEnd': 311216,
                'loginMaterialPath': str(login_path),
            }

            def fake_run(args):
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                write_cross_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311185,
                    311216,
                    'new-408',
                )
                (output_dir / 'cross_top3_union_member_attrs_latest.csv').write_text('ok\n', encoding='utf-8')
                (output_dir / 'cross_top3_unions_latest.csv').write_text('union\n', encoding='utf-8')
                return subprocess.CompletedProcess(args, 0, stdout='OK'.encode('gbk'), stderr=b'')

            with (
                patch('collect_cross_region.OUTPUT_DIR', root / 'outputs'),
                patch('collect_cross_region.load_accounts', return_value=[account]),
                patch('collect_cross_region.save_account'),
                patch('collect_cross_region.write_job'),
                patch('collect_cross_region.run_command', side_effect=fake_run) as run_command,
            ):
                job = collect_existing_login_material('cross-408', 'job-match')

            command = run_command.call_args.args[0]
            self.assertIn('.staging', command[command.index('--output-dir') + 1])
            self.assertEqual(job['status'], 'success')
            official = json.loads(official_latest.read_text(encoding='utf-8'))
            self.assertEqual(official['marker'], 'new-408')
            self.assertTrue((official_dir / 'cross_top3_union_member_attrs_latest.csv').exists())
            self.assertTrue((official_dir / 'cross_top3_unions_latest.csv').exists())

    def test_existing_login_match_imports_published_timestamp_snapshot_to_sqlite(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            login_path = root / 'login.secrets.json'
            db_path = root / 'data' / 'history.sqlite3'
            login_path.write_text(json.dumps({
                'results': [{'parsed': {'ret': 0, 'token': 'stored-token'}}],
            }), encoding='utf-8')
            account = {
                'id': 'cross-408',
                'regionId': 408,
                'serverStart': 311185,
                'serverEnd': 311216,
                'loginMaterialPath': str(login_path),
            }

            def fake_run(args):
                output_dir = pathlib.Path(args[args.index('--output-dir') + 1])
                write_collectable_history_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_20260726_120000.json',
                    311185,
                    311216,
                    'new-408',
                )
                write_collectable_history_snapshot(
                    output_dir / 'cross_top3_union_member_attrs_latest.json',
                    311185,
                    311216,
                    'new-408',
                )
                return subprocess.CompletedProcess(args, 0, stdout='OK'.encode('gbk'), stderr=b'')

            with (
                patch('collect_cross_region.OUTPUT_DIR', root / 'outputs'),
                patch('collect_cross_region.HISTORY_DB_PATH', db_path, create=True),
                patch('collect_cross_region.load_accounts', return_value=[account]),
                patch('collect_cross_region.save_account'),
                patch('collect_cross_region.write_job'),
                patch('collect_cross_region.run_command', side_effect=fake_run),
            ):
                job = collect_existing_login_material('cross-408', 'job-history')

            self.assertEqual(job['status'], 'success')
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 1)
                row = conn.execute(
                    'select total_power from union_power_history where region_id=408 and union_id=?',
                    ('4081',),
                ).fetchone()
                self.assertEqual(row[0], '245730000000000000')

    def test_collect_rejects_current_mumu_login_from_another_cross_region_before_saving_it(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            old_login_path = root / 'old-407.secrets.json'
            old_login_path.write_text(json.dumps({
                'results': [{'parsed': {'ret': 0, 'token': 'old-token'}}],
            }), encoding='utf-8')
            wrong_login_path = root / 'wrong-413.secrets.json'
            wrong_login_path.write_text(json.dumps({
                'results': [{'parsed': {'ret': 0, 'token': 'wrong-token'}}],
            }), encoding='utf-8')
            account = {
                'id': 'cross-407',
                'regionId': 407,
                'serverStart': 311153,
                'serverEnd': 311184,
                'loginMaterialPath': str(old_login_path),
                'playerId': 31116927267,
            }
            saved = []
            capture_stdout = json.dumps({
                'ok': True,
                'loginMaterialPath': str(wrong_login_path),
                'playerId': 31136019162,
            }, ensure_ascii=False).encode('gbk')

            with (
                patch('collect_cross_region.OUTPUT_DIR', root / 'outputs'),
                patch('collect_cross_region.load_accounts', return_value=[account]),
                patch('collect_cross_region.save_account', side_effect=lambda updated: saved.append(dict(updated))),
                patch('collect_cross_region.write_job'),
                patch('collect_cross_region.run_capture_command', return_value=subprocess.CompletedProcess([], 0, stdout=capture_stdout, stderr=b'')),
                patch('collect_cross_region.run_command') as run_command,
            ):
                job = collect('cross-407', 'job-current-wrong-region')

            run_command.assert_not_called()
            self.assertEqual(job['status'], 'failed')
            self.assertIn('当前 MuMu 登录角色所在服 311360 不在目标 407 311153-311184 内', job['message'])
            self.assertEqual(saved[-1]['tokenStatus'], 'error')
            self.assertEqual(saved[-1]['loginMaterialPath'], str(old_login_path))
            self.assertEqual(saved[-1]['playerId'], 31116927267)


if __name__ == '__main__':
    unittest.main()
