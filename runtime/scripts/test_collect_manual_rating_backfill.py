import hashlib
import json
import pathlib
import tempfile
import unittest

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
    normalize_rating_members,
    parse_manual_scope,
    stable_snapshot_sha256,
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
                self.account('wrong-purpose', good, ratingAccount=False),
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

            self.assertEqual([row.account_id for row in selected], ['good'])
            self.assertIsInstance(selected[0], EligibleManualAccount)
            self.assertEqual(selected[0].responsibility_min_sid, 2)
            self.assertEqual(selected[0].responsibility_max_sid, 5)
            self.assertEqual(selected[0].login_player_id, 31100112345)
            self.assertEqual(selected[0].token, 'private-token')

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
        self.assertEqual([value for value in [0, 1, 4, 5, -1, True, '4'] if valid_game_rate(value)], [0, 1, 4])
        response = {
            'ret': 0,
            'memberList': [
                {'playerData': {'playerId': 1001}, 'rate': 0},
                {'playerData': {'playerId': '1002'}, 'rate': 4},
                {'playerData': {'playerId': 1003}, 'rate': True},
                {'playerData': {'playerId': 1004}, 'rate': '3'},
                {'playerData': {}, 'rate': 2},
            ],
        }
        self.assertEqual(
            normalize_rating_members(target(1, 10, 'u1'), response),
            [{'playerId': '1001', 'rate': 0}, {'playerId': '1002', 'rate': 4}],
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
        self.assertEqual(
            [(row['sid'], row['status'], row['targetUnionCount'], row['successUnionCount']) for row in summary['mountains']],
            [
                (1, 'has_success', 2, 1),
                (2, 'no_target', 0, 0),
                (3, 'complete_missing', 1, 0),
                (4, 'complete_missing', 1, 0),
                (5, 'no_target', 0, 0),
            ],
        )
        self.assertNotIn('partial', json.dumps(summary))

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
        ])
        self.assertEqual(args.job_id, 'job-1')
        self.assertEqual(args.max_account_concurrency, 3)
        self.assertEqual(args.request_timeout, 12.5)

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


if __name__ == '__main__':
    unittest.main()
