"""Offline protocol -> real collector -> pool entry -> SQLite parity with MuMu."""
import asyncio
import datetime as dt
import json
import os
import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import ExitStack, closing
from types import SimpleNamespace
from unittest import mock

import collect_jiuyou_admin_groups as collector
import collect_jiuyou_all_groups as pool


class FixedDatetime(dt.datetime):
    @classmethod
    def now(cls, tz=None):
        instant = cls(2026, 10, 10, 14, tzinfo=dt.timezone.utc)
        return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)


class FullPoolFlowTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        self.database = self.root / 'jiuyou.sqlite3'
        self.jobs = self.root / 'jobs'
        self.requests = []
        self.missing_power_account = None
        self.sockets = []

    @staticmethod
    def group_rows():
        return [{'rank': i, 'unionId': 3100000000 + i, 'unionName': f'fixture妖盟{i}',
                 'masterName': f'fixture盟主{i}'} for i in range(1, 5)]

    def patches(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(mock.patch.dict(os.environ, {'XDDQ_JIUYOU_DB': str(self.database)}))
        stack.enter_context(mock.patch.object(collector.dt, 'datetime', FixedDatetime))
        stack.enter_context(mock.patch.object(pool, 'JOBS_DIR', self.jobs))
        # The synthetic transport only answers the role's own half-zone group
        # targets; block-wide sweeps are covered by dedicated fixtures.
        stack.enter_context(mock.patch.object(pool, 'BLOCK_COLLECT_ENABLED', False))
        stack.enter_context(mock.patch.object(collector, 'JOBS_DIR', self.jobs))
        stack.enter_context(mock.patch.object(collector, 'CAPTURES_FILE', self.root / 'captures.json'))

        async def login(args):
            ws = SimpleNamespace(account_id=args.account_id, close=mock.AsyncMock())
            self.sockets.append(ws)
            return ws, 1, 'fixture', {}, []

        async def base(ws, *_):
            self.requests.append((ws.account_id, 'base'))
            return {'ret': 0, 'gameType': 2, 'group': 100001,
                    'gameTypeGroupDataArray': [{'gameType': 2, 'groupIdArray': [100001]}]}

        async def group(ws, *_):
            self.requests.append((ws.account_id, 'group'))
            return {'ret': 0, 'groupInfo': self.group_rows()}

        async def ranks(ws, *_):
            self.requests.append((ws.account_id, 'ranks'))
            return {'ret': 0, 'unionRankDataArray': [
                {'unionId': 3100000000 + i, 'unionScore': 100 + i, 'unionRank': 5 - i}
                for i in range(1, 5)]}

        async def members(ws, _player_id, union_id, *_):
            self.requests.append((ws.account_id, 'members'))
            if ws.account_id == self.missing_power_account and union_id == 3100000002:
                return {'ret': 0, 'joinMemberList': []}
            return {'ret': 0, 'joinMemberList': [{'fightValue': str((union_id - 3100000000) * 1000)}]}

        original_args = collector.build_holy_args

        def args(account_id='', login_json='', *other):
            result = original_args(account_id, login_json, *other)
            result.sleep = 0
            result.retry_sleep = 0
            return result

        for name, method in [('ws_connect_and_login', login), ('request_base_info', base),
                             ('request_group', group), ('request_rank_list', ranks), ('request_member_list', members)]:
            stack.enter_context(mock.patch.object(collector.holy, name, side_effect=method))
        stack.enter_context(mock.patch.object(collector, 'build_holy_args', side_effect=args))
        return stack

    def collect_pool(self, ids=('fixture-account',)):
        accounts = [{'accountId': value, 'index': i, 'label': f'fixture跨服{i}',
                     'status': 'queued', 'loginMode': 'existing_json'} for i, value in enumerate(ids, 1)]
        return asyncio.run(pool.run_batch('fixture-full-job', accounts, concurrency=1))

    def saved(self):
        with closing(sqlite3.connect(self.database)) as conn:
            return [json.loads(row[0]) for row in conn.execute('select payload from jiuyou_captures')]

    def test_pool_reads_same_rank_and_member_data_as_full_mumu_core_and_keeps_it(self):
        self.patches()
        job = self.collect_pool()
        self.assertIn(('fixture-account', 'ranks'), self.requests)
        self.assertEqual(self.requests.count(('fixture-account', 'members')), 4)
        self.assertEqual(job['powerCollectedCount'], 4)
        self.assertEqual(job['powerMissingCount'], 0)
        self.assertFalse(job['partial'])  # Four real alliances are valid; do not require twelve.
        saved = self.saved()[0]
        mumu = asyncio.run(collector.collect_live(
            collector.build_holy_args('', 'fixture-mumu-json'), lambda *_: None))
        def collected_groups(capture):
            return [{
                **group,
                'alliances': [
                    {key: value for key, value in row.items()
                     if key not in {'finalRank', 'weeklyPoints'}}
                    for row in group['alliances']
                ],
            } for group in capture['groups']]
        # The saved capture settles immediately from the within-group rank;
        # its raw collected fields still match a direct MuMu collection.
        self.assertEqual(collected_groups(saved), collected_groups(mumu))
        self.assertEqual([row['finalRank'] for row in saved['groups'][0]['alliances']], [1, 2, 3, 4])
        self.assertEqual([row['weeklyPoints'] for row in saved['groups'][0]['alliances']], [12, 11, 10, 9])
        self.assertEqual(saved['status'], 'pending_review')
        self.assertIsNone(saved.get('publishedAt'))
        for field in ['eventMonth', 'weekIndex', 'resultWeekIndex', 'zone', 'half']:
            self.assertEqual(saved[field], mumu[field])
        for ws in self.sockets:
            ws.close.assert_awaited_once()

    def test_existing_reviewed_group_is_backfilled_and_settled_without_unpublishing(self):
        self.patches()
        baseline = collector.build_capture(
            {'gameType': 2, 'group': 100001},
            [{'gameType': 2, 'groupId': 100001, 'groupInfo': self.group_rows()}],
            {3100000000 + i: {'unionScore': 100, 'unionRank': i} for i in range(1, 5)},
            {3100000001: '777'}, captured_at=FixedDatetime(2026, 10, 10, 0, tzinfo=dt.timezone.utc),
            account_id='fixture-prior',
        )
        baseline.update(id='fixture-prior-capture', createdAt='2026-10-10T00:00:00Z')
        collector.save_capture(baseline)
        with collector._capture_store_transaction(collector.CAPTURES_FILE) as (store, persist):
            original = store['captures'][0]
            original.update(status='confirmed', reviewedAt='2026-10-10T01:00:00Z',
                            publishedAt='2026-10-10T01:01:00Z')
            original['groups'][0]['factions'] = [{'label': 'fixture阵营', 'unionIds': ['3100000001']}]
            persist(store)
        job = self.collect_pool()
        capture = self.saved()[0]
        self.assertEqual(job['addedGroupCount'], 0)
        self.assertEqual(len(self.saved()), 1)
        self.assertEqual(capture['status'], 'confirmed')
        self.assertEqual(capture['publishedAt'], '2026-10-10T01:01:00Z')
        rows = capture['groups'][0]['alliances']
        self.assertEqual([row['power'] for row in rows], ['777', '2000', '3000', '4000'])
        # 209502 rank for these rows is 1..4, so the direct placement result
        # is finalRank 1..4 and weekly points 12, 11, 10, 9.
        self.assertEqual([row['weeklyPoints'] for row in rows], [12, 11, 10, 9])
        self.assertEqual([row['finalRank'] for row in rows], [1, 2, 3, 4])
        self.assertEqual(job['settlementState'], 'settled')
        self.assertEqual(capture['groups'][0]['factions'][0]['label'], 'fixture阵营')
        self.assertTrue(all('settlementBaselineScore' not in row for row in rows))
        # A second identical collection must not alter the computed results.
        self.collect_pool()
        self.assertEqual([row['finalRank'] for row in self.saved()[0]['groups'][0]['alliances']], [1, 2, 3, 4])

    def test_cross_account_duplicate_can_fill_a_prior_missing_power(self):
        self.patches()
        self.missing_power_account = 'fixture-partial'
        job = self.collect_pool(('fixture-partial', 'fixture-complete'))
        self.assertEqual(job['groupCount'], 1)
        self.assertEqual(job['addedGroupCount'], 1)
        self.assertEqual(job['duplicateGroupCount'], 1)
        self.assertEqual(self.saved()[0]['groups'][0]['alliances'][1]['power'], '2000')
        self.assertTrue(job['accounts'][0]['partial'])
        self.assertFalse(job['accounts'][1]['partial'])

    def test_empty_member_roster_is_reported_as_missing_not_zero_or_full_success(self):
        self.patches()
        self.missing_power_account = 'fixture-account'
        job = self.collect_pool()
        self.assertTrue(job['partial'])
        self.assertEqual(job['powerMissingCount'], 1)
        self.assertEqual(job['powerCollectedCount'], 3)
        self.assertIsNone(self.saved()[0]['groups'][0]['alliances'][1]['power'])


if __name__ == '__main__':
    unittest.main()
