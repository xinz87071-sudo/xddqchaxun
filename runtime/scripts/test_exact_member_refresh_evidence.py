import asyncio
import datetime as dt
import pathlib
import tempfile
import unittest
from contextlib import closing
from functools import partial
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import collect_full_member_pool as collector


class ExactMemberRefreshEvidenceTests(unittest.TestCase):
    source = {'region_id': 408, 'union_id': '3111904081', 'server_id': 311190}
    old_at = '2026-12-01T10:00:00+08:00'
    observed_at = '2026-12-01T11:00:00+08:00'

    def setUp(self):
        quota_as_of = partial(collector.quota_coverage, as_of=self.observed_at)
        clock = patch.object(collector, 'quota_coverage', quota_as_of)
        clock.start()
        self.addCleanup(clock.stop)

    def response(self, *, home=311190, with_quotas=True):
        return {
            'ret': 0,
            'otherUnionData': {
                'baseData': {'unionId': '3111904081', 'serverId': home, 'memberNum': 2},
                'gradeList': [{'rate': rate, 'current': 0, 'limit': 5} for rate in (4, 3, 2, 1)]
                if with_quotas else [],
            },
            'memberList': [
                {'playerData': {'playerId': 1001, 'serverId': 311190, 'fightValue': '123'}, 'rate': 0},
                {'playerData': {'playerId': 1002, 'serverId': 311191, 'fightValue': '0'}},
            ],
        }

    def capture(self, response):
        session = SimpleNamespace(
            candidate=SimpleNamespace(player_id=10, account_id='fixture'),
            websocket=SimpleNamespace(send=AsyncMock()),
        )
        evidence = {}
        with (
            patch.object(collector, 'now_iso', return_value=self.observed_at),
            patch.object(collector.pool.base, 'recv_until', new=AsyncMock(
                return_value=(collector.pool.base.R_UNION_DETAIL, b'fixture', []))),
            patch.object(collector.pool.base, 'decode_rsp_union_detail', return_value=response),
        ):
            members, error = asyncio.run(collector.query_union_members(
                session, self.source, 1.0, exact_evidence=evidence))
        return members, error, evidence

    def test_exact_identity_mismatch_never_attaches_target_ratings_or_quota(self):
        members, error, evidence = self.capture(self.response(home=311191))
        self.assertEqual(members, [])
        self.assertIn('identity mismatch', error)
        self.assertEqual(evidence, {})

    def test_exact_partial_or_duplicate_roster_cannot_replace_the_current_roster(self):
        for make_partial in (
            lambda response: response['memberList'].pop(),
            lambda response: response['memberList'].__setitem__(1, response['memberList'][0]),
        ):
            response = self.response()
            make_partial(response)
            members, error, evidence = self.capture(response)
            self.assertEqual(members, [])
            self.assertIn('roster incomplete', error)
            self.assertEqual(evidence, {})

    def test_summary_counts_only_current_accepted_writes_and_does_not_count_replay(self):
        members, error, evidence = self.capture(self.response())
        self.assertEqual(error, '')
        with tempfile.TemporaryDirectory() as temp_dir:
            db = pathlib.Path(temp_dir) / 'history.sqlite3'
            collector.persist_completed_union(
                [members[0], dict(members[1], fight_power='444')],
                recorded_at=self.old_at, db_path=db,
            )
            with patch('rating_merge_epochs._current_shanghai_month', return_value='2026-12'):
                actual = collector.persist_completed_union(
                    members, recorded_at=self.observed_at, db_path=db, exact_evidence=evidence,
                )
                replay = collector.persist_completed_union(
                    members, recorded_at=self.observed_at, db_path=db, exact_evidence=evidence,
                )
                older = collector.persist_completed_union(
                    members, recorded_at=self.old_at, db_path=db, exact_evidence={**evidence, 'observedAt': self.old_at},
                )
            self.assertEqual(actual['persistedTodayPowerCount'], 1)
            self.assertEqual(actual['persistedMemberCount'], 2)
            self.assertEqual(actual['persistedRatingCount'], 1)
            self.assertIs(actual['ratingQuotasUpdated'], True)
            self.assertEqual(replay['persistedTodayPowerCount'], 0)
            self.assertEqual(replay['persistedMemberCount'], 0)
            self.assertEqual(replay['persistedRatingCount'], 0)
            self.assertIs(replay['ratingQuotasUpdated'], False)
            self.assertEqual(older['persistedTodayPowerCount'], 0)
            self.assertEqual(older['persistedRatingCount'], 0)
            self.assertIs(older['ratingQuotasUpdated'], False)
            with closing(collector.history_db.connect_db(db)) as conn:
                quota = conn.execute('select server_id, observed_at from union_rating_quota_observations').fetchone()
                self.assertEqual(quota[0], 311190)
                self.assertEqual(dt.datetime.fromisoformat(quota[1]), dt.datetime.fromisoformat(self.observed_at))
                members = conn.execute('select player_id, rate from member_monthly_ratings').fetchall()
                self.assertEqual([tuple(row) for row in members], [('1001', 0)])
                retained = conn.execute('select fight_power, recorded_at from member_daily_history '
                                        "where player_id='1002'").fetchone()
                active = conn.execute(
                    "select last_power, departed_at from member_union_status where player_id='1002'"
                ).fetchone()
                self.assertEqual(tuple(retained), ('444', '2026-12-01 10:00:00'))
                self.assertEqual(tuple(active), ('444', None))

    def test_missing_quotas_are_not_reported_as_updated(self):
        members, error, evidence = self.capture(self.response(with_quotas=False))
        self.assertEqual(error, '')
        with tempfile.TemporaryDirectory() as temp_dir:
            db = pathlib.Path(temp_dir) / 'history.sqlite3'
            with patch('rating_merge_epochs._current_shanghai_month', return_value='2026-12'):
                result = collector.persist_completed_union(
                    members, recorded_at=self.observed_at, db_path=db, exact_evidence=evidence,
                )
            self.assertEqual(result['persistedRatingCount'], 1)
            self.assertIs(result['ratingQuotasUpdated'], False)
            with closing(collector.history_db.connect_db(db)) as conn:
                self.assertEqual(conn.execute(
                    "select count(*) from sqlite_master where name='union_rating_quota_observations'"
                ).fetchone()[0], 0)
