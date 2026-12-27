import asyncio
import datetime as dt
import hashlib
import inspect
import json
import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import closing, nullcontext
from unittest.mock import patch

from history_db import init_db

from collect_manual_rating_backfill import (
    EligibleManualAccount,
    append_attempt_record,
    atomic_write_json,
    build_arg_parser,
    build_initial_job,
    build_work_items,
    calculate_complete_missing_ranges,
    classify_rating_response,
    compact_sid_ranges,
    eligible_manual_accounts,
    intersect_scope,
    merge_target_attempts,
    mark_job_failed,
    normalize_rating_members,
    collect_account_targets,
    parse_manual_scope,
    prepare_offline_job,
    stable_snapshot_sha256,
    run_manual_rating_backfill,
    summarize_current_month_rating_coverage,
    update_manual_rating_backfill_state,
    valid_game_rate,
)


def target(sid, region_id, union_id, server_id=None, name=None):
    return {
        'targetSid': sid,
        'targetRegionId': region_id,
        'targetUnionId': str(union_id),
        'targetServerId': server_id if server_id is not None else sid * 1000 + 1,
        'unionName': name or f'妖盟-{union_id}',
    }


class ManualRatingBackfillCoreTest(unittest.TestCase):
    def write_login(self, folder, name='login.json', **overrides):
        parsed = {
            'ret': 0,
            'playerId': 31100112345,
            'token': 'private-token',
            'wsAddress': 'wss://unit.invalid/ws',
        }
        parsed.update(overrides)
        path = pathlib.Path(folder) / name
        path.write_text(
            json.dumps({'results': [{'parsed': parsed}]}, ensure_ascii=False),
            encoding='utf-8',
        )
        return path

    def account(self, account_id, login_path, **overrides):
        row = {
            'id': account_id,
            'label': f'账号-{account_id}',
            'regionId': 77,
            'ratingAccount': True,
            'tokenStatus': 'valid',
            'loginMaterialPath': str(login_path),
            'homeMountainSid': 3,
            'manualRatingScope': {'minSid': 2, 'maxSid': 5, 'updatedAt': '2026-09-20T00:00:00Z'},
        }
        row.update(overrides)
        return row

    def test_scope_parsing_and_intersection_are_strict_and_inclusive(self):
        self.assertEqual(parse_manual_scope({'manualRatingScope': {'minSid': 2, 'maxSid': 5}}), {'minSid': 2, 'maxSid': 5})
        self.assertIsNone(parse_manual_scope({'manualRatingScope': {'minSid': '2', 'maxSid': 5}}))
        self.assertIsNone(parse_manual_scope({'manualRatingScope': {'minSid': 6, 'maxSid': 5}}))
        self.assertEqual(intersect_scope({'minSid': 2, 'maxSid': 5}, {'minSid': 5, 'maxSid': 8}), {'minSid': 5, 'maxSid': 5})
        self.assertIsNone(intersect_scope({'minSid': 2, 'maxSid': 4}, {'minSid': 5, 'maxSid': 8}))

    def test_eligible_accounts_require_a_real_complete_login_material(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            good = self.write_login(root, 'good.json')
            bad_ret = self.write_login(root, 'bad-ret.json', ret=36)
            no_ws = self.write_login(root, 'no-ws.json', wsAddress='')
            malformed = root / 'malformed.json'
            malformed.write_text('{', encoding='utf-8')
            missing = root / 'missing.json'
            rows = [
                self.account('good', good),
                self.account('ordinary-scoped-account', good, ratingAccount=False),
                self.account('expired', good, tokenStatus='expired'),
                self.account('no-scope', good, manualRatingScope=None),
                self.account('outside', good, manualRatingScope={'minSid': 20, 'maxSid': 30}),
                self.account('missing-path', ''),
                self.account('missing-file', missing),
                self.account('bad-json', malformed),
                self.account('bad-ret', bad_ret),
                self.account('no-ws', no_ws),
            ]

            selected = eligible_manual_accounts(rows, {'minSid': 1, 'maxSid': 10})

            self.assertEqual([row.account_id for row in selected], ['good', 'ordinary-scoped-account'])
            self.assertIsInstance(selected[0], EligibleManualAccount)
            self.assertEqual(selected[0].responsibility_min_sid, 2)
            self.assertEqual(selected[0].responsibility_max_sid, 5)
            self.assertEqual(selected[0].login_player_id, 31100112345)
            self.assertEqual(selected[0].token, 'private-token')
            self.assertEqual(selected[0].home_region_id, 77)

    def test_explicit_account_mode_selects_only_that_scoped_account(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            login = self.write_login(root, 'login.json')
            rows = [
                self.account('selected', login, ratingAccount=False),
                self.account('other', login),
            ]

            selected = eligible_manual_accounts(
                rows,
                {'minSid': 1, 'maxSid': 10},
                account_id='selected',
            )

            self.assertEqual([row.account_id for row in selected], ['selected'])

    def test_ignore_saved_scope_uses_requested_range_only_for_the_explicit_account(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            login = self.write_login(root, 'login.json')
            rows = [
                # A block launcher account may have no saved scope or a stale scope
                # outside this block; the explicit request defines its responsibility.
                self.account('block-account', login, manualRatingScope=None),
                self.account('stale-account', login, manualRatingScope={'minSid': 20, 'maxSid': 30}),
                self.account('other', login),
            ]

            selected = eligible_manual_accounts(
                rows,
                {'minSid': 1, 'maxSid': 10},
                account_id='block-account',
                ignore_saved_scope=True,
            )
            self.assertEqual([row.account_id for row in selected], ['block-account'])
            self.assertEqual(selected[0].responsibility_min_sid, 1)
            self.assertEqual(selected[0].responsibility_max_sid, 10)

            stale = eligible_manual_accounts(
                rows,
                {'minSid': 1, 'maxSid': 10},
                account_id='stale-account',
                ignore_saved_scope=True,
            )
            self.assertEqual([row.account_id for row in stale], ['stale-account'])
            self.assertEqual(stale[0].responsibility_min_sid, 1)
            self.assertEqual(stale[0].responsibility_max_sid, 10)

            # Without an explicit account id the flag must never broaden every
            # account; and without the flag the saved intersection still governs.
            with self.assertRaises(ValueError):
                eligible_manual_accounts(rows, {'minSid': 1, 'maxSid': 10}, ignore_saved_scope=True)
            self.assertEqual(
                eligible_manual_accounts(
                    rows, {'minSid': 1, 'maxSid': 10}, account_id='block-account',
                ),
                [],
            )

    def test_ignore_saved_scope_still_rejects_unusable_login_material(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            login = self.write_login(root, 'login.json')
            bad = self.write_login(root, 'bad.json', ret=36)
            rows = [
                self.account('expired', login, tokenStatus='expired', manualRatingScope=None),
                self.account('bad-login', bad, manualRatingScope=None),
                self.account('missing-file', str(root / 'missing.json'), manualRatingScope=None),
            ]
            self.assertEqual(eligible_manual_accounts(
                rows, {'minSid': 1, 'maxSid': 10}, account_id='expired',
                ignore_saved_scope=True,
            ), [])
            self.assertEqual(eligible_manual_accounts(
                rows, {'minSid': 1, 'maxSid': 10}, account_id='bad-login',
                ignore_saved_scope=True,
            ), [])
            self.assertEqual(eligible_manual_accounts(
                rows, {'minSid': 1, 'maxSid': 10}, account_id='missing-file',
                ignore_saved_scope=True,
            ), [])

    def test_cli_ignore_account_scope_requires_explicit_account(self):
        args = build_arg_parser().parse_args([
            '--job-id', 'j', '--target-snapshot', 's', '--accounts-file', 'a',
            '--db', 'd', '--output-root', 'o', '--state-file', 'st', '--ignore-account-scope',
        ])
        self.assertTrue(args.ignore_account_scope)
        self.assertEqual(args.account_id, '')

    def test_relative_login_path_is_resolved_from_accounts_file_directory(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            self.write_login(root, 'relative.json')
            rows = [self.account('relative', 'relative.json')]
            selected = eligible_manual_accounts(
                rows,
                {'minSid': 1, 'maxSid': 10},
                accounts_base_dir=root,
            )
            self.assertEqual([row.account_id for row in selected], ['relative'])
            self.assertEqual(selected[0].login_material_path, root / 'relative.json')

    def test_work_items_keep_overlapping_accounts_but_dedupe_unique_targets(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            login = self.write_login(root)
            accounts = eligible_manual_accounts([
                self.account('a', login, manualRatingScope={'minSid': 1, 'maxSid': 3}),
                self.account('b', login, manualRatingScope={'minSid': 2, 'maxSid': 4}),
            ], {'minSid': 1, 'maxSid': 4})
            targets = [
                target(1, 10, 'u1'),
                target(2, 20, 'u2'),
                target(2, 20, 'u2', server_id=999999, name='重复目标'),
                target(4, 40, 'u4'),
                target(8, 80, 'outside'),
            ]

            items = build_work_items(accounts, targets, {'minSid': 1, 'maxSid': 4})

            self.assertEqual(
                [(item.attempt_sequence, item.account.account_id, item.target['targetUnionId']) for item in items],
                [(1, 'a', 'u1'), (2, 'a', 'u2'), (3, 'b', 'u2'), (4, 'b', 'u4')],
            )
            job = build_initial_job(
                'job-1',
                {
                    'requestedMinSid': 1,
                    'requestedMaxSid': 4,
                    'targets': targets,
                    'sha256': 'a' * 64,
                },
                accounts,
                items,
                now='2026-09-20T08:00:00+08:00',
            )
            self.assertEqual(job['targetUnionTotal'], 3)
            self.assertEqual(job['attemptTotal'], 4)
            self.assertEqual(job['participatingAccountCount'], 2)
            serialized = json.dumps(job, ensure_ascii=False)
            self.assertNotIn('private-token', serialized)
            self.assertNotIn('login.json', serialized)
            self.assertNotIn('wss://', serialized)

    def test_game_rates_and_member_normalization_are_strict(self):
        candidates = [0, 1, 4, 5, -1, True, False, 4.0, 4.5, '0', '4', '00', '4.0']
        self.assertEqual([value for value in candidates if valid_game_rate(value)], [0, 1, 4, '0', '4'])
        response = {
            'ret': 0,
            'memberList': [
                {'playerData': {'playerId': 1001}, 'rate': 0},
                {'playerData': {'playerId': '1002'}, 'rate': 4},
                {'playerData': {'playerId': 1003}, 'rate': True},
                {'playerData': {'playerId': 1004}, 'rate': '0'},
                {'playerData': {'playerId': 1005}, 'rate': '3'},
                {'playerData': {}, 'rate': 2},
            ],
        }
        self.assertEqual(
            normalize_rating_members(target(1, 10, 'u1'), response),
            [
                {'playerId': '1001', 'rate': 0},
                {'playerId': '1002', 'rate': 4},
                {'playerId': '1004', 'rate': 0},
                {'playerId': '1005', 'rate': 3},
            ],
        )

    def test_response_classification_preserves_observed_public_and_internal_categories(self):
        success = classify_rating_response({'ret': 0, 'memberList': [{'playerData': {'playerId': 1}, 'rate': 3}]})
        self.assertEqual((success['status'], success['errorCategory'], success['validRateCount']), ('success', '', 1))

        no_rate = classify_rating_response({'ret': 0, 'memberList': [{'playerData': {'playerId': 1}, 'rate': ''}]})
        self.assertEqual((no_rate['status'], no_rate['errorCategory']), ('success_without_rate', 'no_valid_rating'))

        rejected = classify_rating_response({'ret': 36, 'memberList': []})
        self.assertEqual((rejected['status'], rejected['errorCategory'], rejected['ret']), ('server_rejected', 'ret_error', 36))

        limited = classify_rating_response({'ret': 1654, 'memberList': []})
        self.assertEqual((limited['status'], limited['errorCategory']), ('suspected_rate_limit', 'ret_error'))

        timeout = classify_rating_response(error='request timed out', error_category='timeout')
        self.assertEqual((timeout['status'], timeout['errorCategory']), ('timeout', 'timeout'))

        login = classify_rating_response(error='material vanished', error_category='login_unavailable')
        self.assertEqual((login['status'], login['errorCategory']), ('login_unavailable', 'login_unavailable'))

        persist = classify_rating_response(error='sqlite write failed', error_category='persist_failed')
        self.assertEqual((persist['status'], persist['errorCategory']), ('unknown_error', 'persist_failed'))

        protocol = classify_rating_response({'unexpected': True})
        self.assertEqual((protocol['status'], protocol['errorCategory']), ('protocol_error', 'protocol_error'))

        malformed_success = classify_rating_response({'ret': 0})
        self.assertEqual(
            (malformed_success['status'], malformed_success['errorCategory']),
            ('protocol_error', 'protocol_error'),
        )

    def test_missing_summary_uses_any_success_and_never_creates_partial_missing(self):
        targets = [
            target(1, 10, 'a'),
            target(1, 10, 'b'),
            target(3, 30, 'c'),
            target(4, 40, 'd'),
            target(4, 40, 'd'),
        ]
        summary = calculate_complete_missing_ranges(
            targets,
            {(10, 'b')},
            {'minSid': 1, 'maxSid': 5},
        )
        self.assertEqual(summary['completeMissingMountainRanges'], [{'minSid': 3, 'maxSid': 4}])
        self.assertEqual(summary['noTargetMountainRanges'], [{'minSid': 2, 'maxSid': 2}, {'minSid': 5, 'maxSid': 5}])

    def test_month_summary_counts_union_member_keys_and_accepts_zero(self):
        summary = summarize_current_month_rating_coverage(
            [target(1, 10, 'u1'), target(1, 10, 'u2')],
            {(10, 'u1', 'player-1'): 0},
            {'minSid': 1, 'maxSid': 1},
        )

        self.assertEqual(summary['status'], 'available')
        self.assertEqual(summary['ratedMemberCount'], 1)
        self.assertEqual(summary['targetUnionTotal'], 2)
        self.assertEqual(summary['targetUnionRated'], 1)
        self.assertEqual(summary['targetUnionMissing'], 1)
        self.assertEqual(summary['completeMissingMountainRanges'], [])
        self.assertEqual(summary['mountains'], [{
            'sid': 1,
            'status': 'has_success',
            'targetUnionCount': 2,
            'successUnionCount': 1,
        }])

    def test_persisted_success_is_monotonic_and_latest_legal_member_value_wins(self):
        attempts = [
            {
                **target(1, 10, 'u1'),
                'attemptSequence': 1,
                'finishedAt': '2026-09-20T01:00:00+08:00',
                'status': 'success',
                'persisted': True,
                'members': [{'playerId': '1001', 'rate': 1}, {'playerId': '1002', 'rate': 2}],
            },
            {
                **target(1, 10, 'u1'),
                'attemptSequence': 2,
                'finishedAt': '2026-09-20T02:00:00+08:00',
                'status': 'server_rejected',
                'persisted': False,
                'members': [],
            },
            {
                **target(1, 10, 'u1'),
                'attemptSequence': 3,
                'finishedAt': '2026-09-20T03:00:00+08:00',
                'status': 'success',
                'persisted': True,
                'members': [{'playerId': '1001', 'rate': 4}, {'playerId': '1002', 'rate': 9}],
            },
            {
                **target(2, 20, 'u2'),
                'attemptSequence': 4,
                'finishedAt': '2026-09-20T04:00:00+08:00',
                'status': 'success',
                'persisted': False,
                'members': [{'playerId': '2001', 'rate': 3}],
            },
        ]

        merged = merge_target_attempts(attempts)

        self.assertEqual([(row['targetRegionId'], row['targetUnionId'], row['status']) for row in merged], [
            (10, 'u1', 'success'),
            (20, 'u2', 'failed'),
        ])
        self.assertEqual(merged[0]['members'], [
            {'playerId': '1001', 'rate': 4},
            {'playerId': '1002', 'rate': 2},
        ])
        self.assertEqual(merged[1]['members'], [])

    def test_compact_ranges_dedupes_and_orders_positive_sids(self):
        self.assertEqual(
            compact_sid_ranges([5, 3, 4, 4, 9, 0, -1]),
            [{'minSid': 3, 'maxSid': 5}, {'minSid': 9, 'maxSid': 9}],
        )

    def test_stable_snapshot_digest_excludes_sha_and_is_order_independent_for_keys(self):
        left = {'jobId': 'j', 'targets': [{'targetSid': 1, 'unionName': '甲'}], 'schemaVersion': 1}
        right = {'schemaVersion': 1, 'targets': [{'unionName': '甲', 'targetSid': 1}], 'jobId': 'j', 'sha256': 'wrong'}
        expected = hashlib.sha256(
            json.dumps(left, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode('utf-8')
        ).hexdigest()
        self.assertEqual(stable_snapshot_sha256(left), expected)
        self.assertEqual(stable_snapshot_sha256(right), expected)

    def test_atomic_json_write_replaces_document_without_temp_residue(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp) / 'nested' / 'job.json'
            atomic_write_json(path, {'schemaVersion': 1, 'status': 'running'})
            atomic_write_json(path, {'schemaVersion': 1, 'status': 'completed'})
            self.assertEqual(json.loads(path.read_text(encoding='utf-8'))['status'], 'completed')
            self.assertEqual([entry.name for entry in path.parent.iterdir()], ['job.json'])

    def test_mark_job_failed_preserves_completed_progress_and_redacts_exception_text(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp) / 'job.json'
            atomic_write_json(path, {
                'schemaVersion': 1,
                'type': 'manual-rating-backfill',
                'jobId': 'job-1',
                'status': 'running',
                'phase': 'persisting',
                'attemptTotal': 4,
                'attemptCompleted': 2,
                'persistedMemberRatingCount': 8,
            })
            failed = mark_job_failed(
                path,
                'job-1',
                RuntimeError('token=private-token D:\\secret\\login.json'),
                now='2026-09-20T09:00:00+08:00',
            )
            self.assertEqual(failed['status'], 'failed')
            self.assertEqual(failed['phase'], 'persisting')
            self.assertEqual(failed['attemptCompleted'], 2)
            self.assertEqual(failed['persistedMemberRatingCount'], 8)
            serialized = path.read_text(encoding='utf-8')
            self.assertNotIn('private-token', serialized)
            self.assertNotIn('login.json', serialized)

    def test_cli_exposes_only_the_independent_manual_backfill_arguments(self):
        parser = build_arg_parser()
        args = parser.parse_args([
            '--job-id', 'job-1',
            '--target-snapshot', 'target_snapshot.json',
            '--accounts-file', 'accounts.json',
            '--db', 'history.sqlite3',
            '--output-root', 'outputs',
            '--state-file', 'state.json',
            '--max-account-concurrency', '3',
            '--request-timeout', '12.5',
            '--request-sleep', '8',
        ])
        self.assertEqual(args.job_id, 'job-1')
        self.assertEqual(args.max_account_concurrency, 3)
        self.assertEqual(args.request_timeout, 12.5)
        self.assertEqual(args.request_sleep, 8)

    def test_cli_defaults_to_the_original_unthrottled_request_speed(self):
        parser = build_arg_parser()
        args = parser.parse_args([
            '--job-id', 'job-default-speed',
            '--target-snapshot', 'target_snapshot.json',
            '--accounts-file', 'accounts.json',
            '--db', 'history.sqlite3',
            '--output-root', 'outputs',
            '--state-file', 'state.json',
        ])

        self.assertEqual(args.request_sleep, 0)

    def test_explicit_account_plan_rejects_account_that_is_still_ineligible_after_refresh(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            snapshot = {
                'schemaVersion': 1,
                'jobId': 'job-explicit-ineligible',
                'requestedMinSid': 2,
                'requestedMaxSid': 5,
                'targets': [target(3, 30, 'u3')],
            }
            snapshot['sha256'] = stable_snapshot_sha256(snapshot)
            snapshot_path = root / 'target_snapshot.json'
            accounts_path = root / 'accounts.json'
            atomic_write_json(snapshot_path, snapshot)
            atomic_write_json(accounts_path, [
                self.account('selected', root / 'missing-login.json', ratingAccount=False),
            ])
            args = build_arg_parser().parse_args([
                '--job-id', snapshot['jobId'],
                '--target-snapshot', str(snapshot_path),
                '--accounts-file', str(accounts_path),
                '--db', str(root / 'history.sqlite3'),
                '--output-root', str(root / 'outputs'),
                '--state-file', str(root / 'state.json'),
                '--account-id', 'selected',
            ])

            with self.assertRaisesRegex(ValueError, '指定账号刷新后仍没有可用登录材料或有效责任范围'):
                prepare_offline_job(args)

            self.assertFalse((root / 'outputs' / snapshot['jobId'] / 'job.json').exists())

    def test_cli_plan_rejects_an_empty_target_snapshot_before_writing_a_job(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            login = self.write_login(root)
            snapshot = {
                'schemaVersion': 1,
                'jobId': 'job-empty-targets',
                'requestedMinSid': 740,
                'requestedMaxSid': 800,
                'targets': [],
            }
            snapshot['sha256'] = stable_snapshot_sha256(snapshot)
            snapshot_path = root / 'target_snapshot.json'
            accounts_path = root / 'accounts.json'
            atomic_write_json(snapshot_path, snapshot)
            atomic_write_json(accounts_path, [self.account(
                'selected',
                login,
                manualRatingScope={'minSid': 740, 'maxSid': 800},
            )])
            args = build_arg_parser().parse_args([
                '--job-id', snapshot['jobId'],
                '--target-snapshot', str(snapshot_path),
                '--accounts-file', str(accounts_path),
                '--db', str(root / 'history.sqlite3'),
                '--output-root', str(root / 'outputs'),
                '--state-file', str(root / 'state.json'),
            ])

            with self.assertRaisesRegex(ValueError, '目标快照没有可采集妖盟'):
                prepare_offline_job(args)

            self.assertFalse((root / 'outputs' / snapshot['jobId'] / 'job.json').exists())

    def test_cli_plan_rejects_targets_without_any_account_work_item(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            login = self.write_login(root)
            snapshot = {
                'schemaVersion': 1,
                'jobId': 'job-no-work-items',
                'requestedMinSid': 1,
                'requestedMaxSid': 10,
                'targets': [target(10, 100, 'u10')],
            }
            snapshot['sha256'] = stable_snapshot_sha256(snapshot)
            snapshot_path = root / 'target_snapshot.json'
            accounts_path = root / 'accounts.json'
            atomic_write_json(snapshot_path, snapshot)
            atomic_write_json(accounts_path, [self.account(
                'selected',
                login,
                manualRatingScope={'minSid': 1, 'maxSid': 5},
            )])
            args = build_arg_parser().parse_args([
                '--job-id', snapshot['jobId'],
                '--target-snapshot', str(snapshot_path),
                '--accounts-file', str(accounts_path),
                '--db', str(root / 'history.sqlite3'),
                '--output-root', str(root / 'outputs'),
                '--state-file', str(root / 'state.json'),
            ])

            with self.assertRaisesRegex(ValueError, '没有可用账号覆盖目标妖盟'):
                prepare_offline_job(args)

            self.assertFalse((root / 'outputs' / snapshot['jobId'] / 'job.json').exists())

    def test_attempt_jsonl_is_allowlisted_and_redacts_diagnostic_secrets(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp) / 'attempts.jsonl'
            append_attempt_record(path, {
                'jobId': 'job-1',
                'attemptSequence': 1,
                'accountId': 'account-1',
                'accountLabel': '测试账号',
                'targetSid': 1,
                'targetRegionId': 10,
                'targetUnionId': 'u1',
                'requestId': 201604,
                'responseId': 1604,
                'status': 'timeout',
                'errorCategory': 'timeout',
                'message': 'Authorization: Bearer private-token Cookie: sid=private; path=D:\\secret\\login.json wss://private/ws',
                'password': 'plain-password',
                'token': 'private-token',
                'loginMaterialPath': 'D:\\secret\\login.json',
                'rawFrames': [{'private': True}],
            })
            payload = json.loads(path.read_text(encoding='utf-8').strip())
            serialized = json.dumps(payload, ensure_ascii=False)
            self.assertEqual(payload['requestId'], 201604)
            self.assertEqual(payload['responseId'], 1604)
            for secret in ('plain-password', 'private-token', 'login.json', 'wss://private', 'rawFrames'):
                self.assertNotIn(secret, serialized)

    def test_only_completed_summarized_jobs_update_scoped_long_term_state(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp) / 'manual_rating_backfill_state.json'
            original = {
                'schemaVersion': 1,
                'updatedAt': '2026-09-19T00:00:00+08:00',
                'mountains': {
                    '1': {
                        'sid': 1,
                        'status': 'has_success',
                        'jobId': 'old',
                        'checkedAt': '2026-09-19T00:00:00+08:00',
                        'targetUnionCount': 1,
                        'successUnionCount': 1,
                        'targetSnapshotSha256': 'b' * 64,
                    },
                    '9': {
                        'sid': 9,
                        'status': 'has_success',
                        'jobId': 'outside',
                        'checkedAt': '2026-09-19T00:00:00+08:00',
                        'targetUnionCount': 1,
                        'successUnionCount': 1,
                        'targetSnapshotSha256': 'c' * 64,
                    },
                },
            }
            atomic_write_json(path, original)
            failed_job = {
                'jobId': 'failed',
                'status': 'failed',
                'phase': 'summarizing',
                'requestedMinSid': 1,
                'requestedMaxSid': 2,
                'finishedAt': '2026-09-20T01:00:00+08:00',
                'targetSnapshotSha256': 'a' * 64,
            }
            rows = [
                {'sid': 1, 'status': 'complete_missing', 'targetUnionCount': 1, 'successUnionCount': 0},
                {'sid': 2, 'status': 'no_target', 'targetUnionCount': 0, 'successUnionCount': 0},
            ]
            self.assertFalse(update_manual_rating_backfill_state(path, failed_job, rows))
            self.assertEqual(json.loads(path.read_text(encoding='utf-8')), original)

            completed_job = {
                **failed_job,
                'jobId': 'completed',
                'status': 'completed_with_failures',
            }
            self.assertTrue(update_manual_rating_backfill_state(path, completed_job, rows))
            state = json.loads(path.read_text(encoding='utf-8'))
            self.assertEqual(state['mountains']['1']['status'], 'complete_missing')
            self.assertEqual(state['mountains']['2']['status'], 'no_target')
            self.assertEqual(state['mountains']['9'], original['mountains']['9'])

    def test_invalid_snapshot_digest_or_non_summarizing_job_cannot_update_state(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp) / 'state.json'
            rows = [{'sid': 1, 'status': 'has_success', 'targetUnionCount': 1, 'successUnionCount': 1}]
            base = {
                'jobId': 'job',
                'status': 'completed',
                'phase': 'summarizing',
                'requestedMinSid': 1,
                'requestedMaxSid': 1,
                'finishedAt': '2026-09-20T01:00:00+08:00',
                'targetSnapshotSha256': 'not-a-sha',
            }
            self.assertFalse(update_manual_rating_backfill_state(path, base, rows))
            self.assertFalse(path.exists())
            self.assertFalse(update_manual_rating_backfill_state(path, {**base, 'phase': 'collecting', 'targetSnapshotSha256': 'a' * 64}, rows))
            self.assertFalse(path.exists())

    def test_corrupt_or_unknown_state_is_never_overwritten_as_an_empty_state(self):
        with tempfile.TemporaryDirectory() as temp:
            path = pathlib.Path(temp) / 'state.json'
            job = {
                'jobId': 'job',
                'status': 'completed',
                'phase': 'summarizing',
                'requestedMinSid': 1,
                'requestedMaxSid': 1,
                'finishedAt': '2026-09-20T01:00:00+08:00',
                'targetSnapshotSha256': 'a' * 64,
            }
            rows = [{'sid': 1, 'status': 'has_success', 'targetUnionCount': 1, 'successUnionCount': 1}]

            path.write_text('{broken', encoding='utf-8')
            self.assertFalse(update_manual_rating_backfill_state(path, job, rows))
            self.assertEqual(path.read_text(encoding='utf-8'), '{broken')

            unknown = {'schemaVersion': 99, 'updatedAt': 'future', 'mountains': {}}
            path.write_text(json.dumps(unknown), encoding='utf-8')
            self.assertFalse(update_manual_rating_backfill_state(path, job, rows))
            self.assertEqual(json.loads(path.read_text(encoding='utf-8')), unknown)


class FakeManualRatingWs:
    def __init__(self, account_id, player_id, on_close):
        self.account_id = account_id
        self.player_id = player_id
        self.closed = False
        self._on_close = on_close

    async def close(self):
        if not self.closed:
            self.closed = True
            self._on_close()


class ManualRatingBackfillAsyncTest(unittest.IsolatedAsyncioTestCase):
    def write_login(self, root, account_id, player_id):
        path = pathlib.Path(root) / f'{account_id}.json'
        path.write_text(json.dumps({
            'results': [{
                'parsed': {
                    'ret': 0,
                    'playerId': player_id,
                    'token': f'token-{account_id}',
                    'wsAddress': f'wss://{account_id}.invalid/ws',
                },
            }],
        }), encoding='utf-8')
        return path

    def make_account(self, root, account_id, player_id, min_sid, max_sid, *, home_region_id=None):
        return EligibleManualAccount(
            account_id=account_id,
            account_label=f'账号-{account_id}',
            home_mountain_sid=min_sid,
            responsibility_min_sid=min_sid,
            responsibility_max_sid=max_sid,
            login_material_path=self.write_login(root, account_id, player_id),
            login_player_id=player_id,
            token=f'token-{account_id}',
            ws_address=f'wss://{account_id}.invalid/ws',
            home_region_id=home_region_id,
        )

    async def test_quota_only_backfill_completes_only_with_persisted_full_caps_and_preserves_ratings(self):
        for variant in ('complete', 'partial', 'missing', 'write-failed', 'database-write-failed'):
            with self.subTest(variant=variant), tempfile.TemporaryDirectory() as temp:
                root = pathlib.Path(temp)
                db_path = root / 'history.sqlite3'
                now = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec='seconds')
                month = now[:7]
                with closing(sqlite3.connect(db_path)) as db:
                    init_db(db)
                    db.execute(
                        '''insert into member_union_status
                           (region_id, union_id, player_id, server_id, last_power, rate, first_seen_at, last_seen_at)
                           values (10, '101', '1001', 9001, '1', '4', ?, ?)''', (now, now),
                    )
                    db.execute("insert into member_union_collection_runs values (10, '101', ?, 1)", (now,))
                    db.execute("insert into member_monthly_ratings values (?, 10, '101', '1001', 4, ?, 'game')",
                               (month, now))
                    db.commit()
                account = self.make_account(root, 'fixture', 10001, 1, 1, home_region_id=10)
                targets = [target(1, 10, '101', 9001)]
                snapshot = {'jobId': f'fixture-{variant}', 'requestedMinSid': 1, 'requestedMaxSid': 1, 'targets': targets}
                items = build_work_items([account], targets, {'minSid': 1, 'maxSid': 1})
                job = build_initial_job(snapshot['jobId'], snapshot, [account], items, now=now)
                outputs = root / 'outputs'
                grades = [{'rate': rate, 'current': int(rate == 4), 'limit': limit}
                          for rate, limit in zip((4, 3, 2, 1), (0, 3, 5, 5))]
                if variant == 'write-failed':
                    # Reads see no evidence yet, but the atomic writer cannot
                    # create the evidence directory because a file is in its way.
                    outputs.mkdir()
                    (outputs / 'full_union_pool').write_text('fixture obstruction', encoding='utf-8')
                requested = []

                async def fake_connect(args, send_ping=False):
                    ws = FakeManualRatingWs('fixture', args.login_player_id, lambda: None)
                    return ws, args.login_player_id, args.ws_url, {'ret': 0}, []

                async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                    requested.append((union_id, server_id))
                    return {
                        'ret': 0,
                        # Quota-only processing must not write this changed rate.
                        'memberList': [{'playerData': {'playerId': '1001'}, 'rate': 2}],
                        'otherUnionData': {
                            'baseData': {'unionId': 101, 'serverId': 9001, 'memberNum': 1},
                            'gradeList': grades if variant in ('complete', 'write-failed', 'database-write-failed') else
                                         grades[:3] if variant == 'partial' else [],
                        },
                    }

                with (
                    patch('collect_manual_rating_backfill._now_iso', return_value=now),
                    patch('collect_manual_rating_backfill.persist_quota_observations',
                          side_effect=sqlite3.OperationalError('fixture DB write failure'), create=True)
                    if variant == 'database-write-failed' else nullcontext(),
                ):
                    result = await run_manual_rating_backfill(
                        job=job, snapshot=snapshot, accounts=[account], work_items=items,
                        db_path=db_path, job_path=root / 'job.json', attempts_path=root / 'attempts.jsonl',
                        state_path=root / 'state.json', quota_output_root=outputs,
                        max_account_concurrency=1, request_timeout=1.0,
                        connect_and_login=fake_connect, request_union_detail=fake_request,
                    )

                complete = variant == 'complete'
                self.assertEqual(requested, [(101, 9001)])
                self.assertEqual(result['status'], 'completed' if complete else 'completed_with_failures')
                sidecar_verified = variant in ('complete', 'database-write-failed')
                self.assertEqual(result['targetUnionSuccess'], int(sidecar_verified))
                self.assertEqual(result['backfillCounts'], {
                    'complete': int(sidecar_verified), 'rating_missing': 0,
                    'quota_missing': int(not sidecar_verified),
                    'both_missing': 0, 'unknown': 0,
                })
                self.assertEqual(result['persistedMemberRatingCount'], 0)
                with closing(sqlite3.connect(db_path)) as db:
                    self.assertEqual(db.execute('select rate from member_monthly_ratings').fetchall(), [(4,)])
                    self.assertEqual(db.execute('select rate from member_union_status').fetchall(), [('4',)])
                    self.assertEqual(db.execute('select count(*) from member_rating_observations').fetchone(), (0,))
                    if variant in ('complete', 'partial', 'missing'):
                        [saved] = db.execute(
                            '''select rating_month, source_region_id, union_id, server_id, grade_list_json
                               from union_rating_quota_observations'''
                        ).fetchall()
                        self.assertEqual(saved[:4], (month, 10, '101', 9001))
                        self.assertEqual(json.loads(saved[4]) if saved[4] is not None else None,
                                         grades if complete else None)
                self.assertEqual(result.get('quotaDatabaseWriteFailed', False), variant == 'database-write-failed')
                sidecars = list((outputs / 'full_union_pool').glob('*_rating_quota.json'))
                self.assertEqual(len(sidecars), int(variant != 'write-failed'))
                if sidecar_verified:
                    [row] = json.loads(sidecars[0].read_text(encoding='utf-8'))['results']
                    self.assertEqual(row['grade_list'], grades)
                elif variant in ('partial', 'missing'):
                    [row] = json.loads(sidecars[0].read_text(encoding='utf-8'))['results']
                    self.assertEqual(row['grade_list'], [])
                    self.assertEqual(row['quota_error'], 'incomplete_or_invalid_grade_list')
                    [attempt] = [json.loads(line) for line in (root / 'attempts.jsonl').read_text(encoding='utf-8').splitlines()]
                    self.assertEqual(attempt['status'], 'failed')
                    self.assertEqual(attempt['errorCategory'], 'quota_missing')

    async def test_cross_protocol_is_primary_and_external_no_rate_never_uses_group_fallback(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 740, 800, home_region_id=1091)
            items = build_work_items(
                [account],
                [target(740, 1070, '101', 9001), target(800, 1145, '102', 9002)],
                {'minSid': 740, 'maxSid': 800},
            )
            calls = []
            sleeps = []

            async def fake_connect(args, send_ping=False):
                return FakeManualRatingWs('a', args.login_player_id, lambda: None), args.login_player_id, args.ws_url, {'ret': 0}, []

            async def cross_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                calls.append(('22106', union_id))
                if union_id == 101:
                    return {'ret': 0, 'memberList': [{'playerData': {'playerId': 5001}, 'rate': 4}]}
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 5002}}]}

            async def group_request(*args):
                self.fail('external target must not use 201604 fallback')

            async def fake_sleep(seconds):
                sleeps.append(seconds)

            rows = await collect_account_targets(
                account,
                items,
                job_id='job-cross-primary',
                request_timeout=1,
                request_sleep=8,
                connect_and_login=fake_connect,
                request_union_detail_cross=cross_request,
                request_union_detail_in_group=group_request,
                sleep=fake_sleep,
            )

            self.assertEqual(calls, [('22106', 101), ('22106', 102)])
            self.assertEqual(sleeps, [8])
            self.assertEqual([row['status'] for row in rows], ['success', 'success_without_rate'])
            self.assertEqual([(row['requestId'], row['responseId']) for row in rows], [(22106, 2106), (22106, 2106)])
            self.assertTrue(all(row['requestSent'] is True and row['requestCount'] == 1 for row in rows))

    async def test_home_region_can_fallback_to_group_protocol_after_cross_response_has_no_rate(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 757, 757, home_region_id=1091)
            items = build_work_items([account], [target(757, 1091, '101', 9001)], {'minSid': 757, 'maxSid': 757})
            calls = []
            sleeps = []

            async def fake_connect(args, send_ping=False):
                return FakeManualRatingWs('a', args.login_player_id, lambda: None), args.login_player_id, args.ws_url, {'ret': 0}, []

            async def cross_request(*args):
                calls.append('22106')
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 5001}}]}

            async def group_request(*args):
                calls.append('201604')
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 5001}, 'rate': 3}]}

            async def fake_sleep(seconds):
                sleeps.append(seconds)

            rows = await collect_account_targets(
                account,
                items,
                job_id='job-home-fallback',
                request_timeout=1,
                request_sleep=8,
                connect_and_login=fake_connect,
                request_union_detail_cross=cross_request,
                request_union_detail_in_group=group_request,
                sleep=fake_sleep,
            )

            self.assertEqual(calls, ['22106', '201604'])
            self.assertEqual(sleeps, [8])
            self.assertEqual(rows[0]['status'], 'success')
            self.assertEqual((rows[0]['requestId'], rows[0]['responseId']), (201604, 1604))
            self.assertEqual(rows[0]['queryMethod'], 'union_detail_in_group_fallback')
            self.assertEqual(rows[0]['requestCount'], 2)

    async def test_topology_observation_precedes_rating_uses_home_region_and_connected_player(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 1, 1, home_region_id=401)
            items = build_work_items(
                [account], [target(1, 999, '101', 9001)], {'minSid': 1, 'maxSid': 1},
            )
            db_path = root / 'explicit-history.sqlite3'
            events = []

            async def fake_connect(args, send_ping=False):
                events.append(('connect',))
                ws = FakeManualRatingWs('a', 7770001, lambda: None)
                return ws, 7770001, args.ws_url, {'ret': 0}, []

            async def fake_topology(session, *, db_path, timeout, source_path):
                events.append((
                    'topology', session.candidate.region_id, session.candidate.player_id,
                    session.websocket.player_id, pathlib.Path(db_path), timeout, source_path,
                ))
                return {
                    'confirmed': True,
                    'recorded': True,
                    'status': 'baseline',
                    'regionId': session.candidate.region_id,
                    'serverCount': 16,
                }

            async def fake_request(ws, player_id, union_id, server_id, timeout, raw_frames):
                events.append(('rating', ws.player_id, player_id, union_id))
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 55}, 'rate': 4}]}

            topology_results = []
            rows = await collect_account_targets(
                account,
                items,
                job_id='job-topology-before-rating',
                request_timeout=2,
                connect_and_login=fake_connect,
                db_path=db_path,
                topology_recorder=fake_topology,
                topology_results=topology_results,
                request_union_detail=fake_request,
            )

            self.assertEqual(rows[0]['status'], 'success')
            self.assertEqual(events[0], ('connect',))
            self.assertEqual(events[1], (
                'topology', 401, 7770001, 7770001, db_path, 2.0,
                'manual-rating-backfill#201651',
            ))
            self.assertEqual(events[2], ('rating', 7770001, 7770001, 101))
            self.assertEqual(topology_results[0]['regionId'], 401)
            self.assertEqual(topology_results[0]['status'], 'baseline')
            self.assertNotIn(999, [events[1][1], topology_results[0]['regionId']])

    async def test_invalid_home_region_skips_topology_without_guessing_target_region(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 1, 1, home_region_id=None)
            items = build_work_items(
                [account], [target(1, 999, '101', 9001)], {'minSid': 1, 'maxSid': 1},
            )
            recorder_calls = []
            topology_results = []

            async def fake_connect(args, send_ping=False):
                return FakeManualRatingWs('a', args.login_player_id, lambda: None), args.login_player_id, args.ws_url, {'ret': 0}, []

            async def fake_topology(*args, **kwargs):
                recorder_calls.append((args, kwargs))
                return {'confirmed': True, 'recorded': True, 'status': 'baseline'}

            async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 55}, 'rate': 4}]}

            rows = await collect_account_targets(
                account,
                items,
                job_id='job-invalid-home-region',
                request_timeout=1,
                connect_and_login=fake_connect,
                db_path=root / 'history.sqlite3',
                topology_recorder=fake_topology,
                topology_results=topology_results,
                request_union_detail=fake_request,
            )

            self.assertEqual(rows[0]['status'], 'success')
            self.assertEqual(recorder_calls, [])
            self.assertEqual(topology_results[0]['status'], 'invalid_home_region_id')
            self.assertIsNone(topology_results[0]['regionId'])
            self.assertFalse(topology_results[0]['confirmed'])

    async def test_topology_recorder_failure_does_not_block_rating_or_leak_exception_text(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 1, 1, home_region_id=401)
            items = build_work_items(
                [account], [target(1, 999, '101', 9001)], {'minSid': 1, 'maxSid': 1},
            )
            rating_calls = []
            topology_results = []

            async def fake_connect(args, send_ping=False):
                return FakeManualRatingWs('a', args.login_player_id, lambda: None), args.login_player_id, args.ws_url, {'ret': 0}, []

            async def failing_topology(*args, **kwargs):
                raise RuntimeError('do-not-serialize private-token-or-wss-url')

            async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                rating_calls.append(union_id)
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 55}, 'rate': 4}]}

            rows = await collect_account_targets(
                account,
                items,
                job_id='job-topology-failure',
                request_timeout=1,
                connect_and_login=fake_connect,
                db_path=root / 'history.sqlite3',
                topology_recorder=failing_topology,
                topology_results=topology_results,
                request_union_detail=fake_request,
            )

            self.assertEqual(rating_calls, [101])
            self.assertEqual(rows[0]['status'], 'success')
            self.assertEqual(topology_results[0]['status'], 'collector_error')
            self.assertFalse(topology_results[0]['confirmed'])
            self.assertNotIn('private-token', json.dumps(topology_results))
            self.assertNotIn('wss://', json.dumps(topology_results))

    async def test_rate_limit_stops_account_and_marks_remaining_targets_not_sent(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 1, 3, home_region_id=77)
            items = build_work_items(
                [account],
                [target(1, 10, '101'), target(2, 20, '102'), target(3, 30, '103')],
                {'minSid': 1, 'maxSid': 3},
            )
            request_calls = []

            async def fake_connect(args, send_ping=False):
                return FakeManualRatingWs('a', args.login_player_id, lambda: None), args.login_player_id, args.ws_url, {'ret': 0}, []

            async def limited_request(*args):
                request_calls.append(1)
                return {'ret': 1654, 'memberList': []}

            async def unused_group(*args):
                self.fail('rate limit must not fall back to 201604')

            rows = await collect_account_targets(
                account,
                items,
                job_id='job-rate-limit',
                request_timeout=1,
                request_sleep=0,
                connect_and_login=fake_connect,
                request_union_detail_cross=limited_request,
                request_union_detail_in_group=unused_group,
            )

            self.assertEqual(len(request_calls), 1)
            self.assertEqual([row['status'] for row in rows], [
                'suspected_rate_limit',
                'not_executed_after_stop',
                'not_executed_after_stop',
            ])
            self.assertEqual([row['requestSent'] for row in rows], [True, False, False])
            self.assertEqual([row['requestCount'] for row in rows], [1, 0, 0])

    async def test_ret_30_reconnects_once_then_stops_but_ret_36_continues_without_retry(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 1, 3, home_region_id=77)
            items = build_work_items(
                [account],
                [target(1, 10, '101'), target(2, 20, '102'), target(3, 30, '103')],
                {'minSid': 1, 'maxSid': 3},
            )
            connect_count = 0
            request_calls = []
            topology_calls = []
            event_order = []
            sleeps = []

            async def fake_connect(args, send_ping=False):
                nonlocal connect_count
                connect_count += 1
                event_order.append(('connect', connect_count))
                return FakeManualRatingWs(f'a-{connect_count}', args.login_player_id, lambda: None), args.login_player_id, args.ws_url, {'ret': 0}, []

            async def fake_topology(session, **kwargs):
                topology_calls.append((session.websocket.account_id, session.candidate.region_id, kwargs['source_path']))
                event_order.append(('topology', session.websocket.account_id))
                return {'confirmed': True, 'recorded': True, 'status': 'same_topology', 'serverCount': 32}

            async def mixed_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                request_calls.append((ws.account_id, union_id))
                event_order.append(('rating', ws.account_id, union_id))
                if union_id == 101:
                    return {'ret': 36, 'memberList': []}
                return {'ret': 30, 'memberList': []}

            async def unused_group(*args):
                self.fail('rejected responses must not fall back to 201604')

            async def fake_sleep(seconds):
                sleeps.append(seconds)

            rows = await collect_account_targets(
                account,
                items,
                job_id='job-reconnect',
                request_timeout=1,
                request_sleep=8,
                connect_and_login=fake_connect,
                db_path=root / 'history.sqlite3',
                topology_recorder=fake_topology,
                request_union_detail_cross=mixed_request,
                request_union_detail_in_group=unused_group,
                sleep=fake_sleep,
            )

            self.assertEqual(connect_count, 2)
            self.assertEqual(topology_calls, [
                ('a-1', 77, 'manual-rating-backfill#201651'),
                ('a-2', 77, 'manual-rating-backfill#201651'),
            ])
            self.assertEqual(event_order, [
                ('connect', 1), ('topology', 'a-1'),
                ('rating', 'a-1', 101), ('rating', 'a-1', 102),
                ('connect', 2), ('topology', 'a-2'),
                ('rating', 'a-2', 102),
            ])
            self.assertEqual(request_calls, [('a-1', 101), ('a-1', 102), ('a-2', 102)])
            self.assertEqual([row['status'] for row in rows], [
                'server_rejected',
                'server_rejected',
                'not_executed_after_stop',
            ])
            self.assertEqual([row['requestCount'] for row in rows], [1, 2, 0])
            self.assertEqual(sleeps, [8, 8])

    async def test_bounded_account_concurrency_serial_account_requests_and_single_ordered_writer(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            accounts = [
                self.make_account(root, 'a', 10001, 1, 2, home_region_id=77),
                self.make_account(root, 'b', 20001, 1, 1, home_region_id=78),
            ]
            targets = [target(1, 10, '101', 9001), target(2, 20, '102', 9002)]
            requested = {'minSid': 1, 'maxSid': 2}
            items = build_work_items(accounts, targets, requested)
            snapshot = {
                'requestedMinSid': 1,
                'requestedMaxSid': 2,
                'targets': targets,
                'sha256': 'a' * 64,
            }
            job = build_initial_job('job-async', snapshot, accounts, items, now='2026-09-20T08:00:00+08:00')

            active_accounts = 0
            max_active_accounts = 0
            active_requests = {}
            max_requests_by_account = {}
            request_calls = []
            persisted_sequences = []
            topology_db_paths = []

            async def fake_connect(args, send_ping=False):
                nonlocal active_accounts, max_active_accounts
                self.assertFalse(send_ping)
                account_id = pathlib.Path(args.login_json).stem
                active_accounts += 1
                max_active_accounts = max(max_active_accounts, active_accounts)

                def on_close():
                    nonlocal active_accounts
                    active_accounts -= 1

                ws = FakeManualRatingWs(account_id, args.login_player_id, on_close)
                return ws, args.login_player_id, args.ws_url, {'ret': 0}, []

            async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                self.assertEqual(login_player_id, ws.player_id)
                self.assertGreater(timeout, 0)
                self.assertEqual(raw_frames, [])
                request_calls.append((ws.account_id, union_id, server_id, 201604, 1604))
                active_requests[ws.account_id] = active_requests.get(ws.account_id, 0) + 1
                max_requests_by_account[ws.account_id] = max(
                    max_requests_by_account.get(ws.account_id, 0),
                    active_requests[ws.account_id],
                )
                await asyncio.sleep(0.03 if ws.account_id == 'a' else 0.001)
                active_requests[ws.account_id] -= 1
                return {
                    'ret': 0,
                    'memberList': [{
                        'playerData': {'playerId': int(f'{union_id}01')},
                        'rate': 3 if ws.account_id == 'a' else 4,
                    }],
                }

            async def fake_topology(session, *, db_path, timeout, source_path):
                topology_db_paths.append((pathlib.Path(db_path), session.candidate.region_id, source_path))
                return {
                    'confirmed': True,
                    'recorded': True,
                    'status': 'baseline',
                    'regionId': session.candidate.region_id,
                    'serverCount': 16,
                }

            def fake_persist(rows, **kwargs):
                persisted_sequences.append(kwargs['attempt_sequence'])
                return {
                    'received': len(rows),
                    'valid': len(rows),
                    'observed': len(rows),
                    'statusUpdated': len(rows),
                    'dailyUpdated': 0,
                    'skipped': 0,
                }

            result = await run_manual_rating_backfill(
                job=job,
                snapshot=snapshot,
                accounts=accounts,
                work_items=items,
                db_path=root / 'history.sqlite3',
                job_path=root / 'job.json',
                attempts_path=root / 'attempts.jsonl',
                state_path=root / 'state.json',
                max_account_concurrency=2,
                request_timeout=1.0,
                connect_and_login=fake_connect,
                request_union_detail=fake_request,
                topology_recorder=fake_topology,
                persist_ratings=fake_persist,
            )

            self.assertEqual(max_active_accounts, 2)
            self.assertEqual(max_requests_by_account, {'a': 1, 'b': 1})
            self.assertEqual(request_calls, [
                ('a', 101, 9001, 201604, 1604),
                ('b', 101, 9001, 201604, 1604),
                ('a', 102, 9002, 201604, 1604),
            ])
            self.assertEqual(persisted_sequences, [1, 2, 3])
            self.assertEqual(
                {row[0] for row in topology_db_paths},
                {root / 'history.sqlite3'},
            )
            self.assertEqual({row[1] for row in topology_db_paths}, {77, 78})
            self.assertEqual({row[2] for row in topology_db_paths}, {'manual-rating-backfill#201651'})
            self.assertEqual(result['ratingTopology']['observationCount'], 2)
            self.assertEqual(result['ratingTopology']['recordedCount'], 2)
            self.assertEqual(result['attemptCompleted'], 3)
            self.assertEqual(result['requestSentCount'], 3)
            self.assertEqual(result['successWithoutRateCount'], 0)
            self.assertEqual(result['serverRejectedCount'], 0)
            self.assertEqual(result['suspectedRateLimitCount'], 0)
            self.assertEqual(result['notExecutedAfterStopCount'], 0)
            self.assertEqual(result['loginUnavailableCount'], 0)
            self.assertEqual(result['targetUnionSuccess'], 2)
            self.assertEqual(result['targetUnionFailed'], 0)
            self.assertEqual(result['status'], 'completed')
            attempts = [json.loads(line) for line in (root / 'attempts.jsonl').read_text(encoding='utf-8').splitlines()]
            self.assertEqual([row['attemptSequence'] for row in attempts], [1, 2, 3])
            self.assertTrue(all(row['requestId'] == 22106 and row['responseId'] == 2106 for row in attempts))
            serialized = json.dumps(attempts)
            self.assertNotIn('token-a', serialized)
            self.assertNotIn('wss://', serialized)
            self.assertFalse((root / 'state.json').exists())
            self.assertEqual(result['monthlyCoverage']['status'], 'unknown')
            self.assertFalse(result['stateUpdated'])
            self.assertTrue(all(ws_count == 0 for ws_count in active_requests.values()))

    async def test_default_connector_path_enables_topology_recorder(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 1, 1, home_region_id=401)
            targets = [target(1, 999, '101', 9001)]
            snapshot = {
                'requestedMinSid': 1,
                'requestedMaxSid': 1,
                'targets': targets,
                'sha256': 'a' * 64,
            }
            items = build_work_items([account], targets, {'minSid': 1, 'maxSid': 1})
            job = build_initial_job('job-default-topology', snapshot, [account], items)
            events = []
            db_path = root / 'default-path.sqlite3'

            async def fake_connect(args, send_ping=False):
                events.append(('connect',))
                return FakeManualRatingWs('a', 7770001, lambda: None), 7770001, args.ws_url, {'ret': 0}, []

            async def fake_topology(session, *, db_path, timeout, source_path):
                events.append(('topology', session.candidate.region_id, session.candidate.player_id, pathlib.Path(db_path), source_path))
                return {
                    'confirmed': True,
                    'recorded': True,
                    'status': 'baseline',
                    'regionId': session.candidate.region_id,
                    'serverCount': 16,
                }

            async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                events.append(('rating', union_id))
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 55}, 'rate': 4}]}

            def fake_persist(members, **kwargs):
                return {'received': len(members), 'valid': len(members), 'observed': len(members)}

            with (
                patch('direct_cross_top_unions_ws.ws_connect_and_login', new=fake_connect),
                patch('collect_full_union_pool.record_session_rating_topology', new=fake_topology),
            ):
                result = await run_manual_rating_backfill(
                    job=job,
                    snapshot=snapshot,
                    accounts=[account],
                    work_items=items,
                    db_path=db_path,
                    job_path=root / 'job.json',
                    attempts_path=root / 'attempts.jsonl',
                    state_path=root / 'state.json',
                    max_account_concurrency=1,
                    request_timeout=1,
                    request_union_detail=fake_request,
                    persist_ratings=fake_persist,
                )

            self.assertEqual(events, [
                ('connect',),
                ('topology', 401, 7770001, db_path, 'manual-rating-backfill#201651'),
                ('rating', 101),
            ])
            self.assertEqual(result['ratingTopology']['recordedCount'], 1)
            self.assertEqual(result['targetUnionSuccess'], 1)

    async def test_runner_keeps_safe_topology_failure_summary_and_completes_rating(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 1, 1, home_region_id=401)
            targets = [target(1, 999, '101', 9001)]
            snapshot = {
                'requestedMinSid': 1,
                'requestedMaxSid': 1,
                'targets': targets,
                'sha256': 'a' * 64,
            }
            items = build_work_items([account], targets, {'minSid': 1, 'maxSid': 1})
            job = build_initial_job('job-topology-safe-summary', snapshot, [account], items)

            async def fake_connect(args, send_ping=False):
                return FakeManualRatingWs('a', args.login_player_id, lambda: None), args.login_player_id, args.ws_url, {'ret': 0}, []

            async def failing_topology(*args, **kwargs):
                raise RuntimeError('must-not-escape private credential')

            async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 55}, 'rate': 4}]}

            def fake_persist(members, **kwargs):
                return {'received': len(members), 'valid': len(members), 'observed': len(members)}

            result = await run_manual_rating_backfill(
                job=job,
                snapshot=snapshot,
                accounts=[account],
                work_items=items,
                db_path=root / 'history.sqlite3',
                job_path=root / 'job.json',
                attempts_path=root / 'attempts.jsonl',
                state_path=root / 'state.json',
                max_account_concurrency=1,
                request_timeout=1,
                connect_and_login=fake_connect,
                request_union_detail=fake_request,
                topology_recorder=failing_topology,
                persist_ratings=fake_persist,
            )

            self.assertEqual(result['status'], 'completed')
            self.assertEqual(result['targetUnionSuccess'], 1)
            self.assertEqual(result['ratingTopology']['observationCount'], 1)
            self.assertEqual(result['ratingTopology']['confirmedCount'], 0)
            self.assertEqual(result['ratingTopology']['observations'][0]['status'], 'collector_error')
            self.assertFalse(result['ratingTopology']['observations'][0]['confirmed'])
            saved_job = (root / 'job.json').read_text(encoding='utf-8')
            self.assertNotIn('private credential', saved_job)
            self.assertNotIn('wss://', saved_job)

    async def test_offline_end_to_end_replay_freezes_targets_persists_only_rates_and_reports_complete_missing(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            db_path = root / 'history.sqlite3'
            today = dt.datetime.now().astimezone().date().isoformat()
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.executemany(
                    '''insert into member_union_status (
                       region_id, union_id, player_id, server_id, player_name, union_name,
                       last_power, realm_id, position, rate, first_seen_at, last_seen_at, departed_at
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    [
                        (10, '101', '1001', 9001, '甲', '一盟', '111', 11, '1', '1', '2026-09-01 00:00:00', f'{today} 01:00:00', None),
                        (20, '201', '2001', 9003, '乙', '二盟', '222', 22, '2', '2', '2026-09-01 00:00:00', f'{today} 01:00:00', None),
                        (30, '301', '3001', 9004, '丙', '三盟', '333', 33, '3', '3', '2026-09-01 00:00:00', f'{today} 01:00:00', None),
                    ],
                )
                conn.executemany(
                    '''insert into member_daily_history (
                       player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                       player_name, union_name, fight_power, realm_id, position, rate,
                       damage_buff, damage_reduction, universe_level, divine_spinal_level
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    [
                        ('1001', today, f'{today} 01:00:00', 10, '101', 9001, '甲', '一盟', '111', 11, '1', '1', '120', '220', 8, 6),
                        ('3001', today, f'{today} 01:00:00', 30, '301', 9004, '丙', '三盟', '333', 33, '3', '3', '130', '230', 9, 7),
                    ],
                )
                conn.commit()

            accounts = [
                self.make_account(root, 'a', 10001, 1, 3),
                self.make_account(root, 'b', 20001, 1, 2),
            ]
            targets = [
                target(1, 10, '101', 9001, '一盟'),
                target(1, 10, '102', 9002, '一山失败盟'),
                target(2, 20, '201', 9003, '二盟'),
                target(3, 30, '301', 9004, '三盟'),
            ]
            snapshot = {
                'schemaVersion': 1,
                'jobId': 'job-offline-e2e',
                'generatedAt': '2026-09-20T08:00:00+08:00',
                'catalogDigest': 'catalog-fixture',
                'exclusionDigest': 'exclusion-fixture',
                'requestedMinSid': 1,
                'requestedMaxSid': 4,
                'targets': targets,
            }
            snapshot['sha256'] = stable_snapshot_sha256(snapshot)
            snapshot_path = root / 'target_snapshot.json'
            atomic_write_json(snapshot_path, snapshot)
            items = build_work_items(accounts, targets, {'minSid': 1, 'maxSid': 4})
            job = build_initial_job(
                snapshot['jobId'],
                snapshot,
                accounts,
                items,
                now='2026-09-20T08:00:00+08:00',
            )

            async def fake_connect(args, send_ping=False):
                account_id = pathlib.Path(args.login_json).stem
                ws = FakeManualRatingWs(account_id, args.login_player_id, lambda: None)
                return ws, args.login_player_id, args.ws_url, {'ret': 0}, []

            async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                del login_player_id, server_id, timeout, raw_frames
                if ws.account_id == 'a' and union_id == 101:
                    return {'ret': 0, 'memberList': [{'playerData': {'playerId': '1001'}, 'rate': 4}]}
                if ws.account_id == 'a' and union_id == 301:
                    return {'ret': 0, 'memberList': [{'playerData': {'playerId': '3001'}, 'rate': 0}]}
                return {'ret': 36, 'memberList': []}

            result = await run_manual_rating_backfill(
                job=job,
                snapshot=snapshot,
                accounts=accounts,
                work_items=items,
                db_path=db_path,
                job_path=root / 'job.json',
                attempts_path=root / 'attempts.jsonl',
                state_path=root / 'state.json',
                max_account_concurrency=2,
                request_timeout=1.0,
                connect_and_login=fake_connect,
                request_union_detail=fake_request,
            )

            self.assertEqual(len({(item.target['targetRegionId'], item.target['targetUnionId']) for item in items}), 4)
            self.assertEqual(len(items), 7)
            self.assertEqual(result['targetUnionTotal'], 4)
            self.assertEqual(result['targetUnionSuccess'], 2)
            self.assertEqual(result['targetUnionFailed'], 2)
            self.assertEqual(result['completeMissingMountainRanges'], [{'minSid': 2, 'maxSid': 2}])
            self.assertEqual(result['noTargetMountainRanges'], [{'minSid': 4, 'maxSid': 4}])
            self.assertEqual(result['status'], 'completed_with_failures')
            self.assertTrue(result['stateUpdated'])

            stored_snapshot = json.loads(snapshot_path.read_text(encoding='utf-8'))
            self.assertEqual(stored_snapshot['sha256'], stable_snapshot_sha256(stored_snapshot))
            state = json.loads((root / 'state.json').read_text(encoding='utf-8'))
            self.assertEqual(
                {sid: row['status'] for sid, row in state['mountains'].items()},
                {'1': 'has_success', '2': 'complete_missing', '3': 'has_success', '4': 'no_target'},
            )

            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(
                    conn.execute("select rate, last_power, realm_id, player_name from member_union_status where player_id = '1001'").fetchone(),
                    ('4', '111', 11, '甲'),
                )
                self.assertEqual(
                    conn.execute("select rate, last_power, realm_id, player_name from member_union_status where player_id = '2001'").fetchone(),
                    ('2', '222', 22, '乙'),
                )
                self.assertEqual(
                    conn.execute("select rate, last_power, realm_id, player_name from member_union_status where player_id = '3001'").fetchone(),
                    ('0', '333', 33, '丙'),
                )
                self.assertEqual(
                    conn.execute("select rate, fight_power, realm_id, damage_buff, damage_reduction, universe_level, divine_spinal_level from member_daily_history where player_id = '1001'").fetchone(),
                    ('4', '111', 11, '120', '220', 8, 6),
                )
                self.assertEqual(conn.execute('select count(*) from member_rating_observations').fetchone()[0], 2)

            public_artifacts = ''.join([
                (root / 'job.json').read_text(encoding='utf-8'),
                (root / 'attempts.jsonl').read_text(encoding='utf-8'),
                (root / 'state.json').read_text(encoding='utf-8'),
            ]).lower()
            for forbidden in ('token-a', 'token-b', 'wss://', 'loginmaterialpath', 'cookie', 'authorization'):
                self.assertNotIn(forbidden, public_artifacts)

    async def test_current_month_snapshot_survives_a_new_success_without_rate_and_failure(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            db_path = root / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_monthly_ratings
                       (rating_month, region_id, union_id, player_id, rate, first_success_at, source)
                       values ('2026-10', 10, '101', '1001', 0, '2026-10-02 01:00:00', 'game')'''
                )
                # A retained daily rate is deliberately not month evidence.
                conn.execute(
                    '''insert into member_daily_history
                       (player_id, recorded_day, recorded_at, region_id, union_id, fight_power, rate)
                       values ('2001', '2026-10-03', '2026-10-03 01:00:00', 10, '102', '100', '4')'''
                )
                conn.commit()

            account = self.make_account(root, 'a', 10001, 1, 1)
            targets = [
                target(1, 10, '101', 9001),
                target(1, 10, '102', 9002),
            ]
            requested = {'minSid': 1, 'maxSid': 1}
            items = build_work_items([account], targets, requested)
            snapshot = {
                'schemaVersion': 1,
                'jobId': 'job-month-cumulative',
                'generatedAt': '2026-10-05T08:00:00+08:00',
                'requestedMinSid': 1,
                'requestedMaxSid': 1,
                'targets': targets,
            }
            snapshot['sha256'] = stable_snapshot_sha256(snapshot)
            job = build_initial_job(
                snapshot['jobId'],
                snapshot,
                [account],
                items,
                now='2026-10-05T08:00:00+08:00',
            )

            async def fake_connect(args, send_ping=False):
                ws = FakeManualRatingWs('a', args.login_player_id, lambda: None)
                return ws, args.login_player_id, args.ws_url, {'ret': 0}, []

            async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                del ws, login_player_id, server_id, timeout, raw_frames
                if union_id == 101:
                    return {'ret': 0, 'memberList': [{'playerData': {'playerId': '1001'}}]}
                return {'ret': 36, 'memberList': []}

            with patch('collect_manual_rating_backfill._now_iso', return_value='2026-10-10T10:00:00+08:00'):
                result = await run_manual_rating_backfill(
                    job=job,
                    snapshot=snapshot,
                    accounts=[account],
                    work_items=items,
                    db_path=db_path,
                    job_path=root / 'job.json',
                    attempts_path=root / 'attempts.jsonl',
                    state_path=root / 'state.json',
                    max_account_concurrency=1,
                    request_timeout=1.0,
                    connect_and_login=fake_connect,
                    request_union_detail=fake_request,
                )

            self.assertEqual(result['status'], 'completed_with_failures')
            self.assertEqual(result['successWithoutRateCount'], 1)
            self.assertEqual(result['serverRejectedCount'], 1)
            # Per-run diagnostics remain failures; cumulative month evidence is separate.
            self.assertEqual(result['targetUnionSuccess'], 0)
            self.assertEqual(result['targetUnionFailed'], 2)
            self.assertEqual(result['completeMissingMountainRanges'], [{'minSid': 1, 'maxSid': 1}])
            self.assertEqual(result['monthlyCoverage']['status'], 'available')
            self.assertEqual(result['monthlyCoverage']['ratingMonth'], '2026-10')
            self.assertEqual(result['monthlyCoverage']['targetUnionRated'], 1)
            self.assertEqual(result['monthlyCoverage']['targetUnionMissing'], 1)
            self.assertEqual(result['monthlyCoverage']['ratedMemberCount'], 1)
            self.assertEqual(result['monthlyCoverage']['completeMissingMountainRanges'], [])
            self.assertTrue(result['stateUpdated'])

            state = json.loads((root / 'state.json').read_text(encoding='utf-8'))
            self.assertEqual(state['months']['2026-10']['mountains']['1']['status'], 'has_success')
            self.assertEqual(state['months']['2026-10']['mountains']['1']['successUnionCount'], 1)
            attempts = [
                json.loads(line)
                for line in (root / 'attempts.jsonl').read_text(encoding='utf-8').splitlines()
            ]
            self.assertEqual([row['status'] for row in attempts], ['success_without_rate', 'server_rejected'])

    async def test_login_revalidation_failure_stops_only_that_account_and_other_account_finishes(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            accounts = [
                self.make_account(root, 'bad', 10001, 1, 1),
                self.make_account(root, 'good', 20001, 2, 2),
            ]
            targets = [target(1, 10, '101', 9001), target(2, 20, '102', 9002)]
            requested = {'minSid': 1, 'maxSid': 2}
            items = build_work_items(accounts, targets, requested)
            snapshot = {'requestedMinSid': 1, 'requestedMaxSid': 2, 'targets': targets, 'sha256': 'b' * 64}
            job = build_initial_job('job-login', snapshot, accounts, items)
            accounts[0].login_material_path.write_text('{broken', encoding='utf-8')
            connected = []

            async def fake_connect(args, send_ping=False):
                account_id = pathlib.Path(args.login_json).stem
                connected.append(account_id)
                ws = FakeManualRatingWs(account_id, args.login_player_id, lambda: None)
                return ws, args.login_player_id, args.ws_url, {'ret': 0}, []

            async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 5001}, 'rate': 2}]}

            def fake_persist(rows, **kwargs):
                return {'observed': len(rows), 'valid': len(rows), 'received': len(rows), 'statusUpdated': len(rows), 'dailyUpdated': 0, 'skipped': 0}

            result = await run_manual_rating_backfill(
                job=job,
                snapshot=snapshot,
                accounts=accounts,
                work_items=items,
                db_path=root / 'db.sqlite3',
                job_path=root / 'job.json',
                attempts_path=root / 'attempts.jsonl',
                state_path=root / 'state.json',
                max_account_concurrency=2,
                request_timeout=1,
                connect_and_login=fake_connect,
                request_union_detail=fake_request,
                persist_ratings=fake_persist,
            )

            self.assertEqual(connected, ['good'])
            attempts = [json.loads(line) for line in (root / 'attempts.jsonl').read_text(encoding='utf-8').splitlines()]
            self.assertEqual([(row['accountId'], row['status']) for row in attempts], [
                ('bad', 'login_unavailable'),
                ('good', 'success'),
            ])
            self.assertEqual(result['targetUnionSuccess'], 1)
            self.assertEqual(result['targetUnionFailed'], 1)
            self.assertEqual(result['completeMissingMountainRanges'], [{'minSid': 1, 'maxSid': 1}])
            self.assertEqual(result['status'], 'completed_with_failures')

    async def test_persist_failure_never_marks_target_success(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 1, 1)
            targets = [target(1, 10, '101', 9001)]
            requested = {'minSid': 1, 'maxSid': 1}
            items = build_work_items([account], targets, requested)
            snapshot = {'requestedMinSid': 1, 'requestedMaxSid': 1, 'targets': targets, 'sha256': 'c' * 64}
            job = build_initial_job('job-persist', snapshot, [account], items)

            async def fake_connect(args, send_ping=False):
                ws = FakeManualRatingWs('a', args.login_player_id, lambda: None)
                return ws, args.login_player_id, args.ws_url, {'ret': 0}, []

            async def fake_request(ws, login_player_id, union_id, server_id, timeout, raw_frames):
                return {'ret': 0, 'memberList': [{'playerData': {'playerId': 5001}, 'rate': 2}]}

            def failed_persist(rows, **kwargs):
                raise RuntimeError('sqlite transaction failed token=must-not-leak')

            result = await run_manual_rating_backfill(
                job=job,
                snapshot=snapshot,
                accounts=[account],
                work_items=items,
                db_path=root / 'db.sqlite3',
                job_path=root / 'job.json',
                attempts_path=root / 'attempts.jsonl',
                state_path=root / 'state.json',
                max_account_concurrency=1,
                request_timeout=1,
                connect_and_login=fake_connect,
                request_union_detail=fake_request,
                persist_ratings=failed_persist,
            )

            attempt = json.loads((root / 'attempts.jsonl').read_text(encoding='utf-8').strip())
            self.assertEqual((attempt['status'], attempt['errorCategory']), ('unknown_error', 'persist_failed'))
            self.assertNotIn('must-not-leak', json.dumps(attempt))
            self.assertEqual(result['targetUnionSuccess'], 0)
            self.assertEqual(result['targetUnionFailed'], 1)
            self.assertEqual(result['completeMissingMountainRanges'], [{'minSid': 1, 'maxSid': 1}])

    async def test_external_cancellation_is_not_converted_into_an_account_failure(self):
        with tempfile.TemporaryDirectory() as temp:
            root = pathlib.Path(temp)
            account = self.make_account(root, 'a', 10001, 1, 1)
            items = build_work_items([account], [target(1, 10, '101', 9001)], {'minSid': 1, 'maxSid': 1})

            async def cancelled_connect(args, send_ping=False):
                raise asyncio.CancelledError()

            async def unused_request(*args, **kwargs):
                self.fail('request must not run after cancellation')

            with self.assertRaises(asyncio.CancelledError):
                await collect_account_targets(
                    account,
                    items,
                    job_id='job-cancel',
                    request_timeout=1,
                    connect_and_login=cancelled_connect,
                    request_union_detail=unused_request,
                )

    def test_account_collector_source_has_no_discovery_or_union_list_requests(self):
        source = inspect.getsource(collect_account_targets)
        self.assertNotIn('request_cross_servers', source)
        self.assertNotIn('request_union_list', source)
        self.assertNotIn('22103', source)


if __name__ == '__main__':
    unittest.main()
