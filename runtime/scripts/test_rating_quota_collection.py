import builtins
from contextlib import closing
from io import BytesIO
import json
import sqlite3
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import rating_quota_collection as quota_store
from rating_quota_collection import (
    completion_reason, quota_observation, quota_coverage, save_quota_observations,
    detail_quota_observation, rank_quota_observations,
)


class RatingQuotaCollectionTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.db = sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.at = '2026-11-04T02:57:11+08:00'
        self.grades = [{'rate': rate, 'current': current, 'limit': limit}
                       for rate, current, limit in zip((4, 3, 2, 1), (5, 9, 13, 14), (0, 3, 5, 5))]
        self.target = {'unionId': '12345', 'sourceRegionIds': [159], 'homeServerId': 320001}

    def row(self, grades=None, home=320001, when=None):
        return quota_observation(159, '12345', home, 65, self.grades if grades is None else grades,
                                 when or self.at, 'union_list_exact')

    def test_zero_and_over_limit_are_real_values_and_not_counted_as_missing(self):
        row = self.row()
        self.assertIsNotNone(row)
        save_quota_observations(self.root, [row])
        results = quota_coverage(self.db, self.root, '2026-11', [self.target], as_of='2026-11-13T12:00:00+08:00')
        self.assertEqual(results['12345']['limits'], [0, 3, 5, 5])
        self.assertEqual(results['12345']['state'], 'complete')
        self.assertEqual(completion_reason(True, 'complete'), 'complete')

    def test_incomplete_quota_is_not_replaced_by_occupied_count(self):
        self.assertIsNone(self.row(self.grades[:3]))
        self.assertIsNone(self.row([{k:v for k,v in grade.items() if k != 'limit'} for grade in self.grades]))
        self.assertEqual(completion_reason(True, 'missing'), 'quota_missing')
        self.assertEqual(completion_reason(False, 'missing'), 'both_missing')
        self.assertEqual(completion_reason(False, 'complete'), 'rating_missing')
        self.assertEqual(completion_reason(True, 'unknown'), 'unknown')

    def test_wrong_home_old_month_and_future_do_not_complete_current_target(self):
        save_quota_observations(self.root, [self.row(home=320002),
            self.row(when='2026-10-30T11:00:00+08:00'), self.row(when='2026-11-20T11:00:00+08:00')])
        rows = quota_coverage(self.db, self.root, '2026-11', [self.target], as_of='2026-11-13T12:00:00+08:00')
        self.assertEqual(rows['12345']['state'], 'missing')
        save_quota_observations(self.root, [self.row(when='2026-11-06T00:00:00+08:00')])
        (self.root / 'full_union_pool' / 'full_union_data_20261107_010000.json').write_text(
            json.dumps({'status': 'complete', 'results': [
                self.row(when='2026-11-07T01:00:00+08:00'),
            ]}), encoding='utf-8')
        file = self.root / 'full_union_pool' / 'full_union_data_20261107_invalid.json'
        file.write_text(json.dumps({'status':'partial','results':[
            {**self.row(when='2026-11-07T02:00:00+08:00'), 'grade_list': self.grades[:2]}
        ]}), encoding='utf-8')
        rows = quota_coverage(self.db, self.root, '2026-11', [self.target], as_of='2026-11-13T12:00:00+08:00')
        self.assertEqual(rows['12345']['state'], 'missing')

    def test_inventory_preserves_quota_from_earlier_snapshot_over_old_budget(self):
        pool = self.root / 'full_union_pool'
        pool.mkdir()
        names = [
            f'full_union_data_20261104_{time}.json'
            for time in ('010000', '020000', '030000', '040000', '050000')
        ]
        payloads = {}
        for index, name in enumerate(names):
            doc = json.dumps({'status': 'partial', 'results': [self.row()] if index == 0 else []}).encode()
            (pool / name).write_bytes(doc)
            padded_size = 26 * 1024 * 1024
            payloads[name] = (doc, padded_size)
        original_open = builtins.open

        def padded_open(path, mode='r', *args, **kwargs):
            if Path(path).name in payloads and mode == 'rb':
                doc, size = payloads[Path(path).name]
                return BytesIO(doc.ljust(size, b' '))
            return original_open(path, mode, *args, **kwargs)

        with patch('builtins.open', side_effect=padded_open):
            rows = quota_coverage(self.db, self.root, '2026-11', [self.target],
                                  as_of='2026-11-13T12:00:00+08:00')
        self.assertEqual(rows['12345']['state'], 'complete')

    def test_latest_exact_invalid_response_blocks_old_valid_quota(self):
        for source in ('detail', 'ranking'):
            with self.subTest(source=source):
                output = self.root / source
                save_quota_observations(output, [self.row()])
                later = '2026-11-08T00:00:00+08:00'
                identity = {'unionId': 12345, 'serverId': 320001, 'memberNum': 65}
                if source == 'detail':
                    observation = detail_quota_observation({'ret': 0, 'otherUnionData': {
                        'baseData': identity, 'gradeList': self.grades[:3],
                    }}, 159, '12345', 320001, later)
                else:
                    observations = rank_quota_observations({'createdAt': later, 'unionListRet': 0,
                        'topUnions': [{'unionId': 12345, 'serverId': 320001, 'amount': 65,
                                       'baseData': identity}]}, 159, {'12345': 320001})
                    self.assertEqual(len(observations), 1)
                    observation = observations[0]
                self.assertIsNotNone(observation)
                save_quota_observations(output, [observation])
                rows = quota_coverage(self.db, output, '2026-11', [self.target],
                                      as_of='2026-11-13T12:00:00+08:00')
                self.assertEqual(rows['12345']['state'], 'missing')

    def test_merge_invalidates_prior_quota_and_newer_invalid_configuration_blocks_fallback(self):
        save_quota_observations(self.root, [self.row()])
        self.db.execute('create table rating_merge_server_invalidations (server_id integer, invalidated_at text, event_key text)')
        self.db.execute("insert into rating_merge_server_invalidations values (320001, '2026-11-05 00:00:00', 'merge')")
        rows = quota_coverage(self.db, self.root, '2026-11', [self.target], as_of='2026-11-13T12:00:00+08:00')
        self.assertEqual(rows['12345']['state'], 'missing')

    def test_migrated_database_evidence_is_readable_without_snapshot_files(self):
        path = self.root / 'history.sqlite3'
        save_quota_observations(self.root, [self.row()])
        changes = quota_store.persist_quota_observations(
            path, quota_store.iter_quota_artifact_rows(self.root, '2026-11'),
        )
        self.assertEqual(changes, 1)
        self.assertEqual(quota_store.persist_quota_observations(path, [self.row()]), 0)
        with closing(sqlite3.connect(path)) as conn:
            quotas = quota_coverage(conn, None, '2026-11', [self.target],
                                    as_of='2026-11-13T12:00:00+08:00', include_grades=True)
        self.assertEqual(quotas['12345'], {
            'state': 'complete',
            'limits': [0, 3, 5, 5],
            'observedAt': self.at,
            'grades': self.grades,
        })

    def test_quota_persistence_waits_for_a_concurrent_writer_instead_of_failing(self):
        path = self.root / 'contended.sqlite3'
        blocker = sqlite3.connect(path, timeout=5, isolation_level=None, check_same_thread=False)
        blocker.execute('CREATE TABLE IF NOT EXISTS writer_probe (id INTEGER)')
        blocker.execute('BEGIN IMMEDIATE')
        released = threading.Event()

        def release_lock():
            try:
                blocker.commit()
            finally:
                blocker.close()
                released.set()

        timer = threading.Timer(0.35, release_lock)
        timer.start()
        try:
            changes = quota_store.persist_quota_observations(path, [self.row()])
        finally:
            timer.join(timeout=5)
        self.assertTrue(released.is_set())
        self.assertEqual(changes, 1)
        with closing(sqlite3.connect(path)) as conn:
            quotas = quota_coverage(conn, None, '2026-11', [self.target], include_grades=True)
        self.assertEqual(quotas['12345']['limits'], [0, 3, 5, 5])

    def test_database_and_artifact_evidence_use_observation_time_in_both_directions(self):
        path = self.root / 'history.sqlite3'
        earlier = self.row()
        newer = self.row([*self.grades[:3], {'rate': 1, 'current': 16, 'limit': 7}],
                         when='2026-11-07T12:00:00+08:00')
        save_quota_observations(self.root, [earlier])
        quota_store.persist_quota_observations(path, [newer])
        self.assertEqual(quota_store.persist_quota_observations(path, [earlier]), 0)
        with closing(sqlite3.connect(path)) as conn:
            quotas = quota_coverage(conn, self.root, '2026-11', [self.target])
            self.assertEqual(quotas['12345']['limits'], [0, 3, 5, 7])
            latest_invalid = quota_observation(
                159, '12345', 320001, 65, [], '2026-11-08T12:00:00+08:00',
                'union_detail_sum', retain_invalid=True,
            )
            save_quota_observations(self.root, [latest_invalid])
            quotas = quota_coverage(conn, self.root, '2026-11', [self.target])
            self.assertEqual(quotas['12345']['state'], 'missing')
            quota_store.persist_quota_observations(path, [latest_invalid])
            quotas = quota_coverage(conn, None, '2026-11', [self.target], include_grades=True)
            self.assertEqual(quotas['12345']['state'], 'missing')
            self.assertIsNone(quotas['12345']['grades'])

    def test_equal_observation_time_with_conflicting_grades_cannot_be_replayed_to_valid(self):
        path = self.root / 'history.sqlite3'
        observations = [
            self.row(),
            self.row([*self.grades[:3], {'rate': 1, 'current': 16, 'limit': 5}]),
        ]
        quota_store.persist_quota_observations(path, observations)
        self.assertEqual(quota_store.persist_quota_observations(path, observations[::-1]), 0)
        save_quota_observations(self.root, [observations[0]])
        with closing(sqlite3.connect(path)) as conn:
            quotas = quota_coverage(conn, self.root, '2026-11', [self.target])
        self.assertEqual(quotas['12345']['state'], 'missing')

    def test_database_lookup_excludes_unrelated_and_merge_invalidated_evidence(self):
        path = self.root / 'history.sqlite3'
        changes = quota_store.persist_quota_observations(path, [
            self.row(),
            self.row(home=320002, when='2026-11-09T12:00:00+08:00'),
            self.row(when='2026-10-31T23:59:59+08:00'),
            self.row(when='2099-12-01T00:00:00+08:00'),
            quota_observation(160, '12345', 320001, 65, self.grades,
                              '2026-11-10T12:00:00+08:00', 'union_list_exact'),
        ])
        self.assertEqual(changes, 4)
        with closing(sqlite3.connect(path)) as conn:
            conn.execute('create table rating_merge_server_invalidations (server_id integer, invalidated_at text, event_key text)')
            conn.execute("insert into rating_merge_server_invalidations values (320001, '2026-11-05 00:00:00', 'merge')")
            quotas = quota_coverage(conn, None, '2026-11', [self.target])
            self.assertEqual(quotas['12345']['state'], 'missing')
            quota_store.persist_quota_observations(
                path, [self.row(when='2026-11-06T00:00:00+08:00')],
                connection=conn,
            )
            quotas = quota_coverage(conn, None, '2026-11', [self.target])
            self.assertEqual(quotas['12345']['observedAt'], '2026-11-06T00:00:00+08:00')
            self.assertTrue(conn.in_transaction)
            conn.rollback()
            quotas = quota_coverage(conn, None, '2026-11', [self.target])
            self.assertEqual(quotas['12345']['observedAt'], self.at)
