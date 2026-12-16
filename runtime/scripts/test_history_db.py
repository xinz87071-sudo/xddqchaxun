import gzip
import json
import pathlib
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from unittest.mock import patch

import history_db
from history_db import (
    import_all_snapshots,
    import_full_union_pool_file,
    import_full_member_rows,
    import_snapshot_file,
    init_db,
    persist_game_ratings,
    backfill_monthly_ratings,
    normalize_game_rate,
    query_monthly_rated_members_from_db,
    query_monthly_rating_union_keys,
    query_member_power_history,
    query_current_union_members,
    query_departed_union_members,
    query_union_monthly_trends,
    query_union_member_changes,
    query_union_power_history,
)


def write_snapshot(path: pathlib.Path, *, created_at: str = '2026-07-26 12:00:00') -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    artifact = {
        'createdAt': created_at,
        'crossServers': [311185, 311186],
        'topN': 2,
        'unionCount': 2,
        'memberCount': 2,
        'okCount': 2,
        'topUnions': [
            {
                'union_rank': 1,
                'union_name': '无极',
                'unionId': 4081,
                'serverId': 311190,
                'union_fight_raw': '245730000000000000',
                'amount': 65,
                'leaderName': '盟主甲',
            },
            {
                'union_rank': 2,
                'union_name': '不周',
                'unionId': 4082,
                'serverId': 311186,
                'union_fight_raw': '219100000000000000',
                'amount': 64,
                'leaderName': '盟主乙',
            },
        ],
        'unions': [
            {
                'union': {
                    'union_rank': 1,
                    'union_name': '无极',
                    'unionId': 4081,
                    'serverId': 311190,
                    'union_fight_raw': '245730000000000000',
                    'amount': 65,
                },
                'memberCount': 2,
                'okCount': 2,
                'memberResults': [
                    {
                        'ok': True,
                        'member': {
                            'playerId': 1001,
                            'name': '酒剑仙',
                            'serverId': 311190,
                            'fight_raw': '25000000000000000',
                            'realmsId': 123,
                            'position': 1,
                            'rate': 4,
                        },
                        'selectedRaw': {
                            '增伤': '19679',
                            '减伤': '19926',
                            '强疗': '15512',
                            '弱疗': '10548',
                            '强灵': '18001',
                            '弱灵': '17002',
                        },
                    },
                    {
                        'ok': True,
                        'member': {
                            'playerId': 1002,
                            'name': '云游',
                            'serverId': 311191,
                            'fight_raw': '15000000000000000',
                            'realmsId': 99,
                            'position': 2,
                            'rate': 3,
                        },
                        'selectedRaw': {'增伤': '10000', '减伤': '9000'},
                    },
                ],
            },
        ],
    }
    path.write_text(json.dumps(artifact, ensure_ascii=False), encoding='utf-8')


def write_partial_snapshot(path: pathlib.Path) -> None:
    write_snapshot(path)
    data = json.loads(path.read_text(encoding='utf-8'))
    data['memberCount'] = 2
    data['okCount'] = 1
    data['unions'][0]['okCount'] = 1
    data['unions'][0]['memberResults'][1]['ok'] = False
    data['unions'][0]['memberResults'][1]['error'] = 'ConnectionClosedError'
    path.write_text(json.dumps(data, ensure_ascii=False), encoding='utf-8')


class _FakeCursor:
    def __init__(self, rows):
        self._rows = rows

    def fetchall(self):
        return self._rows


class _DailyColumnsConnection:
    def __init__(self, *, duplicate_column=None, add_duplicate_column=True, alter_error=None):
        self.columns = set()
        self.duplicate_column = duplicate_column
        self.add_duplicate_column = add_duplicate_column
        self.alter_error = alter_error
        self.alter_calls = []
        self.pragma_calls = 0

    def execute(self, sql):
        normalized = ' '.join(sql.lower().split())
        if normalized.startswith('pragma table_info(member_daily_history)'):
            self.pragma_calls += 1
            return _FakeCursor([(index, column, 'text', 0, None, 0) for index, column in enumerate(sorted(self.columns))])
        if normalized.startswith('alter table member_daily_history add column '):
            column = normalized.split(' add column ', 1)[1].split(' ', 1)[0]
            self.alter_calls.append(column)
            if self.alter_error:
                raise sqlite3.OperationalError(self.alter_error)
            if column == self.duplicate_column:
                if self.add_duplicate_column:
                    self.columns.add(column)
                raise sqlite3.OperationalError(f'duplicate column name: {column}')
            self.columns.add(column)
            return _FakeCursor([])
        raise AssertionError(f'unexpected SQL: {sql}')


class HistoryDbTests(unittest.TestCase):
    def _seed_manual_rating_db(self, db_path: pathlib.Path) -> None:
        with closing(sqlite3.connect(db_path)) as conn:
            init_db(conn)
            conn.executemany(
                '''insert into member_union_status (
                   region_id, union_id, player_id, server_id, player_name, union_name,
                   last_power, realm_id, position, rate, first_seen_at, last_seen_at, departed_at
                 ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                [
                    (408, '4081', 'p1', 311190, '甲', '测试盟', '1000', 101, '1', '1', '2026-09-01 00:00:00', '2026-09-20 01:00:00', None),
                    (408, '4081', 'p2', 311191, '乙', '测试盟', '2000', 102, '2', '2', '2026-09-01 00:00:00', '2026-09-19 01:00:00', '2026-09-19 01:00:00'),
                    (408, '4082', 'p3', 311192, '丙', '其他盟', '3000', 103, '3', '3', '2026-09-01 00:00:00', '2026-09-20 01:00:00', None),
                    (408, '4081', 'p4', 311193, '丁', '测试盟', '4000', 104, '4', '4', '2026-09-01 00:00:00', '2026-09-20 01:00:00', None),
                ],
            )
            conn.executemany(
                '''insert into member_daily_history (
                   player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                   player_name, union_name, fight_power, realm_id, position, rate,
                   damage_buff, damage_reduction, universe_level, divine_spinal_level
                 ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                [
                    ('p1', '2026-09-20', '2026-09-20 01:00:00', 408, '4081', 311190, '甲', '测试盟', '1000', 101, '1', '1', '120', '220', 8, 6),
                    ('p1', '2026-09-19', '2026-09-19 01:00:00', 408, '4081', 311190, '甲', '测试盟', '900', 100, '1', '0', '110', '210', 7, 5),
                    ('p2', '2026-09-20', '2026-09-20 01:00:00', 408, '4081', 311191, '乙', '测试盟', '2000', 102, '2', '2', '130', '230', 9, 7),
                ],
            )
            conn.execute(
                '''insert into collection_runs (
                   region_id, recorded_at, source_path, top_n, cross_server_count,
                   union_count, member_count, ok_count
                 ) values (408, '2026-09-20 01:00:00', 'seed.json', 3, 32, 2, 3, 3)'''
            )
            conn.commit()

    def test_full_member_monthly_writer_accepts_integer_zero_string_but_rejects_boolean_and_fraction(self):
        self.assertEqual([normalize_game_rate(value) for value in [0, 4, '0', '4']], [0, 4, 0, 4])
        self.assertEqual([normalize_game_rate(value) for value in [None, True, False, 0.0, 1.5, '00', '4.0', '']], [None] * 8)

        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            import_full_member_rows(
                [
                    {'region_id': 1, 'union_id': 'u', 'player_id': 'zero', 'rate': 0},
                    {'region_id': 1, 'union_id': 'u', 'player_id': 'zero-string', 'rate': '0'},
                    {'region_id': 1, 'union_id': 'u', 'player_id': 'false', 'rate': False},
                    {'region_id': 1, 'union_id': 'u', 'player_id': 'fraction', 'rate': 1.5},
                ],
                recorded_at='2026-10-07 10:00:00',
                db_path=db_path,
            )

            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(
                    conn.execute(
                        'select player_id, rate from member_monthly_ratings order by player_id'
                    ).fetchall(),
                    [('zero', 0), ('zero-string', 0)],
                )

    def test_persist_game_ratings_updates_only_active_existing_members_and_daily_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            self._seed_manual_rating_db(db_path)

            result = persist_game_ratings(
                [
                    {'player_id': 'p1', 'rate': 4},
                    {'playerId': 'p2', 'rate': 3},
                    {'player_id': 'p3', 'rate': 2},
                    {'player_id': 'missing', 'rate': 1},
                    {'player_id': 'p4', 'rate': 0},
                    {'player_id': 'bad-string', 'rate': '4'},
                    {'player_id': 'bad-bool', 'rate': True},
                ],
                region_id=408,
                union_id='4081',
                recorded_at='2026-09-20 12:34:56',
                job_id='job-1',
                attempt_sequence=1,
                db_path=db_path,
            )

            self.assertEqual(result, {
                'received': 7,
                'valid': 5,
                'observed': 2,
                'monthlyUpdated': 2,
                'statusUpdated': 2,
                'dailyUpdated': 1,
                'skipped': 5,
            })
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(
                    conn.execute(
                        "select rate, last_power, realm_id, departed_at from member_union_status where player_id = 'p1'"
                    ).fetchone(),
                    ('4', '1000', 101, None),
                )
                self.assertEqual(
                    conn.execute(
                        "select rate, fight_power, realm_id, damage_buff, damage_reduction, universe_level, divine_spinal_level from member_daily_history where player_id = 'p1' and recorded_day = '2026-09-20'"
                    ).fetchone(),
                    ('4', '1000', 101, '120', '220', 8, 6),
                )
                self.assertEqual(
                    conn.execute(
                        "select rate from member_daily_history where player_id = 'p1' and recorded_day = '2026-09-19'"
                    ).fetchone()[0],
                    '0',
                )
                self.assertEqual(
                    conn.execute("select rate from member_union_status where player_id = 'p2'").fetchone()[0],
                    '2',
                )
                self.assertEqual(
                    conn.execute("select rate from member_union_status where player_id = 'p4'").fetchone()[0],
                    '0',
                )
                self.assertEqual(conn.execute('select count(*) from member_daily_history').fetchone()[0], 3)
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 1)
                self.assertEqual(conn.execute('select count(*) from member_rating_observations').fetchone()[0], 2)
                self.assertEqual(conn.execute('select count(*) from member_monthly_ratings').fetchone()[0], 2)

    def test_persist_game_ratings_is_idempotent_per_job_attempt_and_player(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            self._seed_manual_rating_db(db_path)
            kwargs = {
                'region_id': 408,
                'union_id': '4081',
                'recorded_at': '2026-09-20 12:34:56',
                'job_id': 'job-replay',
                'attempt_sequence': 7,
                'db_path': db_path,
            }

            first = persist_game_ratings([{'player_id': 'p1', 'rate': 4}], **kwargs)
            replay = persist_game_ratings([{'player_id': 'p1', 'rate': 2}], **kwargs)

            self.assertEqual(first['observed'], 1)
            self.assertEqual(first['monthlyUpdated'], 1)
            self.assertEqual(replay['observed'], 0)
            self.assertEqual(replay['monthlyUpdated'], 0)
            self.assertEqual(replay['statusUpdated'], 0)
            self.assertEqual(replay['dailyUpdated'], 0)
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute("select rate from member_union_status where player_id = 'p1'").fetchone()[0], '4')
                self.assertEqual(conn.execute('select count(*) from member_rating_observations').fetchone()[0], 1)
                self.assertEqual(conn.execute('select count(*) from member_monthly_ratings').fetchone()[0], 1)

    def test_persist_game_ratings_does_not_commit_a_caller_owned_connection(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            self._seed_manual_rating_db(db_path)
            conn = sqlite3.connect(db_path)
            try:
                result = persist_game_ratings(
                    [{'player_id': 'p1', 'rate': 4}],
                    region_id=408,
                    union_id='4081',
                    recorded_at='2026-09-20 12:34:56',
                    job_id='job-external',
                    attempt_sequence=1,
                    connection=conn,
                )
                self.assertEqual(result['observed'], 1)
                self.assertTrue(conn.in_transaction)
                with closing(sqlite3.connect(db_path)) as observer:
                    self.assertEqual(observer.execute("select rate from member_union_status where player_id = 'p1'").fetchone()[0], '1')
                    self.assertEqual(observer.execute('select count(*) from member_rating_observations').fetchone()[0], 0)
                conn.rollback()
            finally:
                conn.close()

            with closing(sqlite3.connect(db_path)) as observer:
                self.assertEqual(observer.execute("select rate from member_union_status where player_id = 'p1'").fetchone()[0], '1')
                self.assertEqual(observer.execute('select count(*) from member_rating_observations').fetchone()[0], 0)

    def test_persist_game_ratings_rolls_back_observation_and_status_when_daily_update_fails(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            self._seed_manual_rating_db(db_path)
            with closing(sqlite3.connect(db_path)) as conn:
                conn.execute(
                    '''create trigger reject_manual_daily_rating
                       before update of rate on member_daily_history
                       begin
                         select raise(abort, 'reject daily rating');
                       end'''
                )
                conn.commit()

            with self.assertRaisesRegex(sqlite3.IntegrityError, 'reject daily rating'):
                persist_game_ratings(
                    [{'player_id': 'p1', 'rate': 4}],
                    region_id=408,
                    union_id='4081',
                    recorded_at='2026-09-20 12:34:56',
                    job_id='job-rollback',
                    attempt_sequence=1,
                    db_path=db_path,
                )

            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute("select rate from member_union_status where player_id = 'p1'").fetchone()[0], '1')
                self.assertEqual(conn.execute('select count(*) from member_rating_observations').fetchone()[0], 0)

    def test_query_union_monthly_trends_defaults_to_calendar_month_in_shanghai(self):
        from datetime import datetime, timezone

        class FixedClock(datetime):
            @classmethod
            def now(cls, tz=None):
                return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)

        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_union_status (
                       region_id, union_id, player_id, server_id, player_name, union_name,
                       last_power, realm_id, position, rate, first_seen_at, last_seen_at, departed_at
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    (408, '4081', 'p1', 1, '甲', '测试盟', '100', 100, '1', '4', '2026-08-01 00:00:00', '2026-08-28 00:00:00', None),
                )
                conn.executemany(
                    '''insert into member_daily_history (
                         player_id, recorded_day, recorded_at, region_id, union_id, player_name, fight_power
                       ) values ('p1', ?, ?, 408, '4081', '甲', ?)''',
                    [(day, f'{day} 01:00:00', power) for day, power in [
                        ('2026-11-04', '100'), ('2026-11-28', '200'),
                        ('2026-12-03', '300'), ('2026-12-06', '400'), ('2026-12-15', '500'),
                    ]],
                )
                conn.commit()

            cases = [
                # UTC November 30 is already December 1 in Shanghai; no snapshot exists on either endpoint.
                ('2026-11-30T16:00', '2026-11-01', '2026-12-01', '100'),
                ('2026-12-01T16:00', '2026-12-01', '2026-12-02', '0'),
                ('2026-12-03T05:00', '2026-12-03', '2026-12-03', '0'),
                ('2026-12-10T05:00', '2026-12-03', '2026-12-06', '100'),
                ('2026-12-31T16:00', '2026-12-01', '2027-01-01', '200'),
            ]
            with patch.object(history_db.dt, 'datetime', FixedClock):
                for utc_time, start, end, delta in cases:
                    with self.subTest(utc_time=utc_time):
                        instant = datetime.fromisoformat(utc_time).replace(tzinfo=timezone.utc)
                        result = query_union_monthly_trends(408, '4081', db_path=db_path)
                        self.assertEqual((result['startDate'], result['endDate']), (start, end))
                        self.assertEqual(result['power']['totalDelta'], delta)

                # Default month-boundary behavior is also shown when there are no active members.
                empty = query_union_monthly_trends(408, '4299', db_path=db_path)
                self.assertEqual((empty['startDate'], empty['endDate']), ('2026-12-01', '2027-01-01'))
                explicit = query_union_monthly_trends(
                    408, '4081', start_date='2026-11-04', end_date='2026-11-28', db_path=db_path,
                )
                self.assertEqual((explicit['startDate'], explicit['endDate']), ('2026-11-04', '2026-11-28'))

    def test_trend_default_skips_missing_days_without_crossing_the_month(self):
        from datetime import datetime, timezone

        class FixedClock(datetime):
            @classmethod
            def now(cls, tz=None):
                return instant.astimezone(tz) if tz else instant.replace(tzinfo=None)

        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute("""insert into member_union_status (
                    region_id, union_id, player_id, server_id, player_name, union_name,
                    last_power, first_seen_at, last_seen_at
                ) values (408, '4081', 'p1', 1, 'Test', 'Test', '400', '2026-11-04', '2026-12-06')""")
                conn.executemany("""insert into member_daily_history (
                    player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                    player_name, union_name, fight_power, parry
                ) values ('p1', ?, ?, 408, '4081', 1, 'Test', 'Test', ?, ?)""", [
                    (day, day, power, parry) for day, power, parry in [
                        ('2026-11-04', '100', '10'), ('2026-11-28', '200', '20'),
                        ('2026-12-02', '0', 'NaN'), ('2026-12-03', '300', None),
                        ('2026-12-04', '0', '30'), ('2026-12-06', '400', '40'),
                        ('2026-12-15', '500', '50'), ('2027-01-01', '600', '60'),
                    ]
                ])
                conn.commit()

            cases = [
                ('2026-12-01T10:00', 'power', '2026-11-01', '2026-12-01'),
                ('2026-12-02T10:00', 'power', '2026-12-01', '2026-12-02'),
                ('2026-12-05T10:00', 'power', '2026-12-03', '2026-12-03'),
                ('2026-12-05T10:00', 'bonus', '2026-12-04', '2026-12-04'),
                ('2026-12-10T10:00', 'power', '2026-12-03', '2026-12-06'),
                ('2026-12-10T10:00', 'bonus', '2026-12-04', '2026-12-06'),
                ('2027-01-03T10:00', 'power', '2027-01-01', '2027-01-01'),
            ]
            with patch.object(history_db.dt, 'datetime', FixedClock):
                for utc_time, view, start, end in cases:
                    with self.subTest(utc_time=utc_time, view=view):
                        instant = datetime.fromisoformat(utc_time).replace(tzinfo=timezone.utc)
                        result = query_union_monthly_trends(408, '4081', view=view, db_path=db_path)
                        self.assertEqual((result['startDate'], result['endDate']), (start, end))
                manual = query_union_monthly_trends(
                    408, '4081', view='bonus', start_date='2026-11-01', end_date='2026-12-03', db_path=db_path,
                )
                self.assertEqual((manual['startDate'], manual['endDate']), ('2026-11-01', '2026-12-03'))
                monthly = query_union_monthly_trends(408, '4081', month='2026-11', db_path=db_path)
                self.assertEqual((monthly['startDate'], monthly['endDate']), ('2026-11-01', '2026-11-30'))

    def test_monthly_trends_cli_accepts_a_date_range_and_bound_guild_arguments(self):
        with patch.object(
            sys,
            'argv',
            [
                'history_db.py', 'query-union-monthly-trends', '--region-id', '408', '--union-id', '4081',
                '--start-date', '2026-08-01', '--end-date', '2026-08-28', '--view', 'bonus',
            ],
        ):
            args = history_db.parse_args()

        self.assertEqual(args.cmd, 'query-union-monthly-trends')
        self.assertEqual(args.region_id, 408)
        self.assertEqual(args.union_id, '4081')
        self.assertEqual(args.start_date, '2026-08-01')
        self.assertEqual(args.end_date, '2026-08-28')
        self.assertEqual(args.view, 'bonus')

    def test_full_member_import_cli_accepts_a_gzip_artifact(self):
        with patch.object(
            sys,
            'argv',
            ['history_db.py', 'import-full-member-pool', '--artifact', 'full_member_data_20260828.json.gz'],
        ):
            args = history_db.parse_args()

        self.assertEqual(args.cmd, 'import-full-member-pool')
        self.assertEqual(args.artifact, 'full_member_data_20260828.json.gz')

    def test_query_union_monthly_trends_uses_active_members_and_real_monthly_bounds(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.executemany(
                    '''insert into member_union_status (
                       region_id, union_id, player_id, server_id, player_name, union_name,
                       last_power, realm_id, position, rate, first_seen_at, last_seen_at, departed_at
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    [
                        (408, '4081', 'p1', 1, '甲', '测试盟', '130', 101, '1', '4', '2026-08-01 00:00:00', '2026-08-31 00:00:00', None),
                        (408, '4081', 'p2', 1, '乙', '测试盟', '200', 50, '2', '3', '2026-08-01 00:00:00', '2026-08-31 00:00:00', None),
                        (408, '4081', 'p3', 1, '丙', '测试盟', '999', 99, '3', '2', '2026-08-01 00:00:00', '2026-08-20 00:00:00', '2026-08-20 00:00:00'),
                    ],
                )
                conn.executemany(
                    '''insert into member_daily_history (
                       player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                       player_name, union_name, fight_power, realm_id, position, rate,
                       damage_buff, damage_reduction
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    [
                        ('p1', '2026-07-20', '2026-07-20 01:00:00', 407, '4071', 1, '旧名', '旧盟', '999', 99, '1', '4', '100', '200'),
                        ('p2', '2026-07-20', '2026-07-20 01:00:00', 407, '4071', 1, '乙', '旧盟', '999', 99, '1', '4', '250', None),
                        ('p1', '2026-08-01', '2026-08-01 01:00:00', 408, '4081', 1, '甲', '测试盟', '100', 100, '1', '4', '100', '200'),
                        ('p1', '2026-08-15', '2026-08-15 01:00:00', 408, '4081', 1, '甲', '测试盟', '150', 103, '1', '4', '120', '205'),
                        ('p1', '2026-08-31', '2026-08-31 01:00:00', 408, '4081', 1, '甲', '测试盟', '130', 101, '1', '4', '125', '210'),
                        ('p2', '2026-08-01', '2026-08-01 01:00:00', 408, '4081', 1, '乙', '测试盟', '200', 50, '2', '3', '250', None),
                        ('p2', '2026-08-31', '2026-08-31 01:00:00', 408, '4081', 1, '乙', '测试盟', '200', 50, '2', '3', '300', '400'),
                        ('p3', '2026-08-31', '2026-08-31 01:00:00', 408, '4081', 1, '丙', '测试盟', '999', 99, '3', '2', '999', '999'),
                    ],
                )
                conn.executemany(
                    '''insert into member_latest_attributes (
                       player_id, server_id, region_id, union_id, player_name, union_name,
                       damage_buff, damage_reduction, strong_heal, weak_heal,
                       strong_spirit, weak_spirit, updated_at, last_error
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    [
                        ('p1', 1, 408, '4081', '甲', '测试盟', '501', '601', '30', '20', '10', '5', '2026-08-31 02:00:00', ''),
                        ('p2', 1, 408, '4081', '乙', '测试盟', '502', '602', '80', '50', '40', '10', '2026-08-31 02:00:00', ''),
                    ],
                )
                conn.commit()

            result = query_union_monthly_trends(408, '4081', month='2026-08', db_path=db_path)

            self.assertEqual(result['month'], '2026-08')
            self.assertEqual(result['startDate'], '2026-08-01')
            self.assertEqual(result['endDate'], '2026-08-31')
            self.assertEqual(result['availableDates'], ['2026-08-01', '2026-08-15', '2026-08-31'])
            self.assertEqual(result['months'], ['2026-08'])
            self.assertEqual(result['memberCount'], 2)
            self.assertEqual(result['power']['improvedCount'], 1)
            self.assertEqual(result['power']['totalDelta'], '30')
            self.assertEqual(result['power']['overallDeltaPercent'], 10.0)
            self.assertEqual(result['power']['highest']['name'], '甲')
            self.assertEqual(result['power']['lowest']['name'], '乙')
            self.assertEqual(result['power']['rows'][0], {
                'name': '乙',
                'minPower': '200',
                'maxPower': '200',
                'powerDelta': '0',
                'powerDeltaPercent': 0.0,
                'minLevel': 50,
                'maxLevel': 50,
                'levelDelta': 0,
            })
            self.assertEqual(result['bonus']['improvedCount'], 1)
            self.assertEqual(result['bonus']['damageBuffDeltaTotal'], 25)
            self.assertEqual(result['bonus']['damageReductionDeltaTotal'], 10)
            self.assertEqual(result['bonus']['rows'][0]['name'], '甲')
            self.assertEqual(result['bonus']['rows'][0]['currentDamageBuff'], 501)
            self.assertEqual(result['bonus']['rows'][0]['currentDamageReduction'], 601)
            self.assertEqual(result['bonus']['rows'][0]['damageBuffDelta'], 25)
            self.assertEqual(result['bonus']['rows'][0]['damageReductionDelta'], 10)
            self.assertEqual(result['bonus']['rows'][0]['currentStrongSpirit'], 10)
            self.assertEqual(result['bonus']['rows'][0]['currentWeakSpirit'], 5)
            self.assertEqual(result['bonus']['rows'][0]['currentStrongHeal'], 30)
            self.assertEqual(result['bonus']['rows'][0]['currentWeakHeal'], 20)
            self.assertEqual(result['bonus']['rows'][1]['damageBuffDelta'], 50)
            self.assertEqual(result['bonus']['rows'][1]['currentDamageBuff'], 502)
            self.assertEqual(result['bonus']['rows'][1]['currentDamageReduction'], 602)
            self.assertIsNone(result['bonus']['rows'][1]['damageReductionDelta'])
            self.assertIsNone(result['bonus']['rows'][1]['bonusDelta'])
            self.assertEqual(result['bonus']['rows'][1]['currentStrongSpirit'], 40)
            self.assertEqual(result['bonus']['rows'][1]['currentWeakSpirit'], 10)
            self.assertEqual(result['bonus']['rows'][1]['currentStrongHeal'], 80)
            self.assertEqual(result['bonus']['rows'][1]['currentWeakHeal'], 50)

            selected_range = query_union_monthly_trends(
                408,
                '4081',
                start_date='2026-08-10',
                end_date='2026-08-20',
                db_path=db_path,
            )

            self.assertEqual(selected_range['startDate'], '2026-08-10')
            self.assertEqual(selected_range['endDate'], '2026-08-20')
            self.assertEqual(selected_range['power']['sampleCount'], 0)
            self.assertEqual(selected_range['power']['rows'][0]['name'], '甲')
            self.assertEqual(selected_range['power']['rows'][0]['minPower'], '150')
            self.assertEqual(selected_range['power']['rows'][0]['maxPower'], '150')
            self.assertIsNone(selected_range['power']['rows'][0]['powerDelta'])
            self.assertIsNone(selected_range['power']['rows'][0]['powerDeltaPercent'])
            self.assertEqual(selected_range['power']['rows'][1]['name'], '乙')
            self.assertIsNone(selected_range['power']['rows'][1]['minPower'])

    def test_query_union_monthly_trends_preserves_power_endpoints_and_uses_attribute_peaks(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.executemany(
                    '''insert into member_union_status (
                         region_id, union_id, player_id, player_name, union_name, last_power,
                         first_seen_at, last_seen_at
                       ) values (408, '4081', ?, ?, '测试盟', '1000', '2026-08-01', '2026-08-31')''',
                    [('p1', '净降'), ('p2', '净升'), ('p3', '单样本')],
                )
                samples = [
                    # These boundary entries are outside the selected date range.
                    ('p1', '净降', '01', '9000', 98, '999', '999'),
                    ('p1', '净降', '06', '', 100, None, None),
                    ('p1', '净降', '07', '2,000', 101, '100', '200'),
                    ('p1', '净降', '08', '2400', 107, '130', '210'),
                    ('p1', '净降', '09', '1600', 103, '80', '190'),
                    ('p1', '净降', '10', 'not-recorded', 104, None, None),
                    ('p1', '净降', '11', '9900', 110, '999', '999'),
                    ('p2', '净升', '02', '9000', 110, '4900', '6100'),
                    ('p2', '净升', '05', '9000', 110, '4800', '6000'),
                    ('p2', '净升', '06', '1000', 100, '4822', '6112'),
                    ('p2', '净升', '08', '1050', 101, '5200', '6000'),
                    ('p2', '净升', '10', '1100', 101, '5154', '5978'),
                    ('p2', '净升', '11', '9999', 110, '9999', '9999'),
                    ('p3', '单样本', '08', '5000', 100, None, None),
                    # The importer uses 0 when a battle power is not present.
                    ('p3', '单样本', '10', '0', 100, None, None),
                ]
                conn.executemany(
                    '''insert into member_daily_history (
                         player_id, player_name, recorded_day, recorded_at, region_id,
                         union_id, fight_power, realm_id, damage_buff, damage_reduction
                       ) values (?, ?, ?, ?, 408, '4081', ?, ?, ?, ?)''',
                    [(pid, name, f'2026-08-{day}', f'2026-08-{day} 01:00:00', power, realm, buff, reduction)
                     for pid, name, day, power, realm, buff, reduction in reversed(samples)],
                )
                conn.commit()

            result = query_union_monthly_trends(
                408, '4081', start_date='2026-08-06', end_date='2026-08-10', db_path=db_path,
            )

        power = result['power']
        by_name = {row['name']: row for row in power['rows']}
        self.assertEqual(by_name['净降'], {
            'name': '净降', 'minPower': '1600', 'maxPower': '2400',
            'powerDelta': '0', 'powerDeltaPercent': 0.0,
            'minLevel': 100, 'maxLevel': 107, 'levelDelta': 7,
        })
        self.assertIsNone(by_name['单样本']['powerDelta'])
        self.assertIsNone(by_name['单样本']['powerDeltaPercent'])
        self.assertEqual(by_name['单样本']['minPower'], '5000')
        self.assertEqual(by_name['单样本']['maxPower'], '5000')
        self.assertEqual(power['sampleCount'], 2)
        self.assertEqual(power['improvedCount'], 1)
        self.assertEqual(power['totalDelta'], '100')
        self.assertEqual(power['overallDeltaPercent'], 3.3)
        self.assertEqual(power['highest'], {'name': '净升', 'powerDelta': '100', 'powerDeltaPercent': 10.0})
        self.assertEqual(power['lowest'], {'name': '净降', 'powerDelta': '0', 'powerDeltaPercent': 0.0})
        bonus = result['bonus']
        self.assertEqual(bonus['sampleCount'], 2)
        self.assertEqual(bonus['improvedCount'], 1)
        self.assertEqual(bonus['damageBuffDeltaTotal'], 300)
        self.assertEqual(bonus['damageReductionDeltaTotal'], 12)
        self.assertEqual(bonus['highest'], {'name': '净升', 'bonusDelta': 312})
        self.assertEqual(bonus['lowest'], {'name': '净降', 'bonusDelta': 0})
        self.assertEqual(
            [(row['name'], row['damageBuffDelta'], row['damageReductionDelta'], row['bonusDelta'])
             for row in bonus['rows']],
            [('净升', 300, 12, 312), ('净降', 0, 0, 0), ('单样本', None, None, None)],
        )

    def test_query_union_monthly_trends_exposes_bonus_dates_when_any_attribute_exists(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_union_status (
                       region_id, union_id, player_id, server_id, player_name, union_name,
                       last_power, realm_id, position, rate, first_seen_at, last_seen_at, departed_at
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    (408, '4081', 'p1', 1, '甲', '测试盟', '130', 101, '1', '4', '2026-08-01 00:00:00', '2026-08-31 00:00:00', None),
                )
                conn.executemany(
                    '''insert into member_daily_history (
                       player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                       player_name, union_name, fight_power, realm_id, position, rate,
                       damage_buff, damage_reduction
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    [
                        ('p1', '2026-08-01', '2026-08-01 01:00:00', 408, '4081', 1, '甲', '测试盟', '100', 100, '1', '4', '110', None),
                        ('p1', '2026-08-15', '2026-08-15 01:00:00', 408, '4081', 1, '甲', '测试盟', '120', 101, '1', '4', '120', '205'),
                        ('p1', '2026-08-31', '2026-08-31 01:00:00', 408, '4081', 1, '甲', '测试盟', '130', 102, '1', '4', '125', '210'),
                    ],
                )
                conn.commit()

            result = query_union_monthly_trends(408, '4081', month='2026-08', db_path=db_path)

        self.assertEqual(result['availableDates'], ['2026-08-01', '2026-08-15', '2026-08-31'])
        self.assertEqual(result['bonusAvailableDates'], ['2026-08-01', '2026-08-15', '2026-08-31'])

    def test_query_union_monthly_trends_calculates_each_attribute_independently(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(path)) as conn:
                init_db(conn)
                conn.execute('''insert into member_union_status (
                    region_id, union_id, player_id, server_id, player_name, union_name,
                    last_power, first_seen_at, last_seen_at
                ) values (408, '4081', 'p1', 1, '甲', '测试盟', '', '2026-08-01', '2026-08-30')''')
                conn.execute('''insert into member_latest_attributes (
                    player_id, server_id, region_id, union_id, player_name, union_name,
                    parry, reduce_parry, strong_spirit, updated_at
                ) values ('p1', 1, 408, '4081', '甲', '测试盟',
                    '90071992547409931234567890123.125', '0', '11265', '2026-08-30')''')
                conn.executemany('''insert into member_daily_history (
                    player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                    player_name, union_name, fight_power, parry, reduce_parry, breaking_armor,
                    reduce_breaking_armor, strong_spirit, weak_spirit, strong_heal, weak_heal,
                    damage_buff, damage_reduction
                ) values ('p1', ?, ?, 408, '4081', 1, '甲', '测试盟', '', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''', [
                    ('2026-08-01', '2026-08-01', '90071992547409931234567890123.1', '0', None, '0', '11240', '0', '2', '-40', None, '20.5'),
                    ('2026-08-03', '2026-08-03', '90071992547409931234567890123.1', '10', None, '0', '11250', '0', '1', '-40', None, None),
                    ('2026-08-05', '2026-08-05', 'invalid', None, '0', None, 'NaN', None, '9', '0', '105', '21'),
                    ('2026-08-08', '2026-08-08', '90071992547409931234567890123.125', '0', None, '0', '11265', '0', '2', '-30', '100', '30'),
                    ('2026-08-10', '2026-08-10', 'invalid', None, None, None, 'NaN', None, None, None, None, None),
                ])
                conn.commit()

            result = query_union_monthly_trends(408, '4081', start_date='2026-08-03', end_date='2026-08-08', db_path=path)
            single = query_union_monthly_trends(408, '4081', start_date='2026-08-03', end_date='2026-08-03', db_path=path)

        self.assertEqual(result['bonusAvailableDates'], ['2026-08-01', '2026-08-03', '2026-08-05', '2026-08-08'])
        self.assertEqual(result['availableDates'], ['2026-08-01', '2026-08-05', '2026-08-08'])
        self.assertEqual(result['bonus']['rows'][0]['attributes'], {
            'damage_buff': {'current': None, 'delta': None},
            'damage_reduction': {'current': None, 'delta': '9.5'},
            'strong_spirit': {'current': '11265', 'delta': '25'},
            'weak_spirit': {'current': None, 'delta': '0'},
            'strong_heal': {'current': None, 'delta': '7'},
            'weak_heal': {'current': None, 'delta': '40'},
            'parry': {'current': '90071992547409931234567890123.125', 'delta': '0.025'},
            'reduce_parry': {'current': '0', 'delta': '10'},
            'breaking_armor': {'current': None, 'delta': None},
            'reduce_breaking_armor': {'current': None, 'delta': '0'},
        })
        self.assertEqual(result['bonus']['rows'][0]['damageReductionDelta'], 9.5)
        self.assertEqual(single['bonus']['rows'][0]['attributes']['strong_spirit'], {'current': '11265', 'delta': '10'})
        self.assertIsNone(single['bonus']['rows'][0]['attributes']['damage_reduction']['delta'])

    def test_query_union_monthly_trends_tolerates_schema_without_extra_attributes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(path)) as conn:
                init_db(conn)
                conn.execute('alter table member_daily_history drop column extra_attributes')
                conn.execute('alter table member_latest_attributes drop column extra_attributes')
                conn.execute('''insert into member_union_status (
                    region_id, union_id, player_id, player_name, union_name,
                    last_power, first_seen_at, last_seen_at
                ) values (408, '4081', 'p1', '甲', '测试盟', '100', '2026-08-01', '2026-08-05')''')
                conn.executemany('''insert into member_daily_history (
                    player_id, recorded_day, recorded_at, region_id, union_id, player_name, union_name,
                    fight_power, damage_buff
                ) values ('p1', ?, ?, 408, '4081', '甲', '测试盟', '100', ?)''', [
                    ('2026-08-01', '2026-08-01', '100'),
                    ('2026-08-03', '2026-08-03', '150'),
                ])
                conn.commit()

            result = query_union_monthly_trends(408, '4081', start_date='2026-08-03', end_date='2026-08-05', db_path=path)

        self.assertEqual(result['bonus']['rows'][0]['attributes']['damage_buff'], {'current': None, 'delta': '50'})
        self.assertNotIn('dodge', result['bonus']['rows'][0]['attributes'])

    def test_extra_attributes_prefer_canonical_keys_and_preserve_numeric_json_precision(self):
        values = history_db.parse_extra_attribute_values(
            '{"dodge":"0","闪避":"123","攻击":900719925474099312345.125,"灵压":false}'
        )
        self.assertEqual(str(values['attack']), '900719925474099312345.125')
        self.assertEqual(values['dodge'], 0)
        self.assertNotIn('spirit_pressure', values)

    def test_query_union_monthly_trends_reads_extra_attributes_json(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(path)) as conn:
                init_db(conn)
                conn.execute('''insert into member_union_status (
                    region_id, union_id, player_id, server_id, player_name, union_name,
                    last_power, first_seen_at, last_seen_at
                ) values (408, '4081', 'p1', 1, '甲', '测试盟', '100', '2026-07-20', '2026-08-05')''')
                conn.execute('''insert into member_latest_attributes (
                    player_id, server_id, region_id, union_id, player_name, union_name,
                    extra_attributes, updated_at
                ) values ('p1', 1, 408, '4081', '甲', '测试盟', ?, '2026-08-05 12:00:00')''', (
                    json.dumps({
                        '闪避': '19330', '攻击': '58416263292600', '灵兽压制': '4843',
                        '强化暴伤': '3923', '无视战斗属性': '0',
                    }, ensure_ascii=False),
                ))
                conn.executemany('''insert into member_daily_history (
                    player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                    player_name, union_name, fight_power, damage_buff, extra_attributes
                ) values ('p1', ?, ?, 408, '4081', 1, '甲', '测试盟', ?, ?, ?)''', [
                    ('2026-07-20', '2026-07-20 01:00:00', '', None,
                     json.dumps({'闪避': '18000', '攻击': '58416263291000', '灵兽压制': '4000'}, ensure_ascii=False)),
                    # Extra-only day: counts towards bonusAvailableDates and the baseline peaks.
                    ('2026-07-25', '2026-07-25 01:00:00', '', None,
                     json.dumps({'闪避': '18500'}, ensure_ascii=False)),
                    ('2026-08-01', '2026-08-01 01:00:00', '100', None,
                     json.dumps({'闪避': '19000', '攻击': '58416263292000', '灵兽压制': '4500', '强化暴伤': '3900'}, ensure_ascii=False)),
                    ('2026-08-03', '2026-08-03 01:00:00', '120', '110',
                     json.dumps({'闪避': '19200', '攻击': '58416263291999', '灵兽压制': '4200', '强化暴伤': 'bad'}, ensure_ascii=False)),
                    # Canonical API keys are accepted alongside Chinese labels.
                    ('2026-08-04', '2026-08-04 01:00:00', '130', '130',
                     json.dumps({'dodge': '19150', 'attack': '58416263292500', 'beast_suppress': '4843'}, ensure_ascii=False)),
                    ('2026-08-05', '2026-08-05 01:00:00', '140', '120', None),
                ])
                conn.commit()

            result = query_union_monthly_trends(408, '4081', start_date='2026-08-03', end_date='2026-08-05', db_path=path)

        self.assertIn('2026-07-25', result['bonusAvailableDates'])
        attributes = result['bonus']['rows'][0]['attributes']
        self.assertEqual(attributes['dodge'], {'current': '19330', 'delta': '200'})
        self.assertEqual(attributes['attack'], {'current': '58416263292600', 'delta': '500'})
        self.assertEqual(attributes['beast_suppress'], {'current': '4843', 'delta': '343'})
        self.assertEqual(attributes['crit_damage_buff'], {'current': '3923', 'delta': None})
        self.assertEqual(attributes['ignore_battle'], {'current': '0', 'delta': None})
        self.assertNotIn('hp', attributes)
        # Existing ten columns remain intact alongside the extra attributes.
        self.assertEqual(attributes['damage_buff'], {'current': None, 'delta': None})

    def test_query_member_power_history_fills_daily_null_attrs_from_same_day_legacy_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            member = {
                'region_id': 371,
                'union_id': '3100040043',
                'player_id': '31000465060',
                'server_id': 310004,
                'player_name': '甲',
                'union_name': '劳资蜀道山',
                'realm_id': 10,
                'position': 1,
                'rate': 4,
                'attrs_ok': False,
                'fight_power': '100',
            }
            import_full_member_rows(
                [member],
                recorded_at='2026-08-01 22:00:00',
                db_path=db_path,
            )
            import_full_member_rows(
                [{
                    **member,
                    'fight_power': '200',
                    'realm_id': 11,
                    'attrs_ok': True,
                    'damage_buff': '201',
                    'damage_reduction': '202',
                }],
                recorded_at='2026-08-02 10:00:00',
                db_path=db_path,
            )
            import_full_member_rows(
                [{
                    **member,
                    'fight_power': '300',
                    'realm_id': 12,
                }],
                recorded_at='2026-08-03 10:00:00',
                db_path=db_path,
            )

            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.executemany(
                    '''
                    insert into member_attr_history (
                      region_id, union_id, player_id, fight_power, realm_id,
                      damage_buff, damage_reduction, ok, error, recorded_at, source_path
                    ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ''',
                    [
                        (371, '3100040043', '31000465060', '90', 9, '101', '102', 1, '', '2026-08-01 08:00:00', 'legacy-early'),
                        (371, '3100040043', '31000465060', '95', 9, '111', '112', 1, '', '2026-08-01 20:00:00', 'legacy-late'),
                        (371, '3100040043', '31000465060', '96', 9, '', '', 0, 'attrs failed', '2026-08-01 21:00:00', 'legacy-failed-late'),
                        (371, '3100040043', '31000465060', '195', 11, '211', '212', 1, '', '2026-08-02 20:00:00', 'legacy-day2'),
                    ],
                )
                conn.execute(
                    '''
                    update member_latest_attributes
                    set damage_buff = ?, damage_reduction = ?, updated_at = ?, last_error = ?
                    where player_id = ?
                    ''',
                    ('999', '998', '2026-08-03 20:00:00', '', '31000465060'),
                )
                conn.commit()

            self.assertEqual(
                query_member_power_history(371, '3100040043', '31000465060', db_path=db_path),
                [
                    {
                        'recorded_at': '2026-08-01 22:00:00',
                        'power': '100',
                        'role_level': 10,
                        'damage_buff': '111',
                        'damage_reduction': '112',
                        'parry': None,
                        'reduce_parry': None,
                        'breaking_armor': None,
                        'reduce_breaking_armor': None,
                    },
                    {
                        'recorded_at': '2026-08-02 10:00:00',
                        'power': '200',
                        'role_level': 11,
                        'damage_buff': '201',
                        'damage_reduction': '202',
                        'parry': None,
                        'reduce_parry': None,
                        'breaking_armor': None,
                        'reduce_breaking_armor': None,
                    },
                    {
                        'recorded_at': '2026-08-03 10:00:00',
                        'power': '300',
                        'role_level': 12,
                        'damage_buff': None,
                        'damage_reduction': None,
                        'parry': None,
                        'reduce_parry': None,
                        'breaking_armor': None,
                        'reduce_breaking_armor': None,
                    },
                ],
            )

    def test_ensure_member_daily_columns_tolerates_duplicate_after_recheck(self):
        conn = _DailyColumnsConnection(
            duplicate_column='damage_buff',
            add_duplicate_column=True,
        )
        helper = getattr(history_db, 'ensure_member_daily_columns', None)
        self.assertIsNotNone(helper)
        if helper is None:
            return

        helper(conn)

        self.assertEqual(
            conn.columns,
            {
                'damage_buff', 'damage_reduction',
                'strong_heal', 'weak_heal', 'strong_spirit', 'weak_spirit',
            },
        )
        self.assertEqual(conn.pragma_calls, 2)

    def test_ensure_member_daily_columns_reraises_duplicate_if_column_is_still_missing(self):
        conn = _DailyColumnsConnection(
            duplicate_column='damage_buff',
            add_duplicate_column=False,
        )
        helper = getattr(history_db, 'ensure_member_daily_columns', None)
        self.assertIsNotNone(helper)
        if helper is None:
            return

        with self.assertRaisesRegex(sqlite3.OperationalError, 'duplicate column name'):
            helper(conn)

        self.assertEqual(conn.pragma_calls, 2)

    def test_ensure_member_daily_columns_reraises_non_duplicate_operational_errors(self):
        conn = _DailyColumnsConnection(alter_error='database is locked')
        helper = getattr(history_db, 'ensure_member_daily_columns', None)
        self.assertIsNotNone(helper)
        if helper is None:
            return

        with self.assertRaisesRegex(sqlite3.OperationalError, 'database is locked'):
            helper(conn)

        self.assertEqual(conn.pragma_calls, 1)

    def test_init_db_creates_nullable_daily_damage_columns(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'

            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                columns = {
                    row[1]: row[3]
                    for row in conn.execute('pragma table_info(member_daily_history)').fetchall()
                }

            self.assertIn('damage_buff', columns)
            self.assertIn('damage_reduction', columns)
            self.assertEqual(columns['damage_buff'], 0)
            self.assertEqual(columns['damage_reduction'], 0)

    def test_init_db_migrates_legacy_daily_schema_with_damage_columns(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'legacy-history.sqlite3'

            with closing(sqlite3.connect(db_path)) as conn:
                conn.execute(
                    '''
                    create table member_daily_history (
                      player_id text not null,
                      recorded_day text not null,
                      recorded_at text not null,
                      region_id integer not null,
                      union_id text not null,
                      server_id integer,
                      player_name text,
                      union_name text,
                      fight_power text not null,
                      realm_id integer,
                      position text,
                      rate text,
                      primary key (player_id, recorded_day)
                    )
                    '''
                )
                init_db(conn)
                columns = {
                    row[1]
                    for row in conn.execute('pragma table_info(member_daily_history)').fetchall()
                }

            self.assertIn('damage_buff', columns)
            self.assertIn('damage_reduction', columns)

    def test_init_db_creates_nullable_world_level_columns_on_all_member_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'

            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                columns_by_table = {
                    table: {
                        row[1]: row[3]
                        for row in conn.execute(f'pragma table_info({table})').fetchall()
                    }
                    for table in (
                        'member_attr_history',
                        'member_daily_history',
                        'member_latest_attributes',
                    )
                }

            for columns in columns_by_table.values():
                self.assertEqual(columns.get('universe_level'), 0)
                self.assertEqual(columns.get('universe_puzzle_level'), 0)
                self.assertEqual(columns.get('divine_spinal_level'), 0)

    def test_world_level_migration_adds_columns_to_existing_member_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'legacy-history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                for table in (
                    'member_attr_history',
                    'member_daily_history',
                    'member_latest_attributes',
                ):
                    conn.execute(f'create table {table} (legacy_id integer)')

                history_db.ensure_member_level_columns(conn)
                history_db.ensure_member_level_columns(conn)

                for table in (
                    'member_attr_history',
                    'member_daily_history',
                    'member_latest_attributes',
                ):
                    columns = {
                        row[1]
                        for row in conn.execute(f'pragma table_info({table})').fetchall()
                    }
                    self.assertTrue(set(history_db.MEMBER_LEVEL_COLUMNS).issubset(columns))

    def test_level_only_response_is_saved_without_marking_six_attrs_successful(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            result = import_full_member_rows(
                [{
                    'region_id': 371,
                    'union_id': '3100040043',
                    'union_name': '劳资蜀道山',
                    'player_id': '31000465060',
                    'server_id': 310004,
                    'player_name': '甲',
                    'fight_power': '100',
                    'realm_id': 10,
                    'attrs_ok': False,
                    'attr_error': 'missing: 增伤',
                    'universe_level': 0,
                    'divine_spinal_level': 5,
                }],
                recorded_at='2026-09-18 10:00:00',
                db_path=db_path,
            )

            with closing(sqlite3.connect(db_path)) as conn:
                row = conn.execute(
                    '''select damage_buff, universe_level, divine_spinal_level, last_error
                       from member_latest_attributes where player_id = ?''',
                    ('31000465060',),
                ).fetchone()

            self.assertEqual(result['attributeFailures'], 1)
            self.assertEqual(row, (None, 0, 5, 'missing: 增伤'))

    def test_newer_legacy_member_row_does_not_clear_known_world_levels(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            base_row = {
                'region_id': 371,
                'union_id': '3100040043',
                'union_name': '劳资蜀道山',
                'player_id': '31000465060',
                'server_id': 310004,
                'player_name': '甲',
                'fight_power': '100',
                'realm_id': 10,
                'attrs_ok': True,
                'damage_buff': '101',
                'damage_reduction': '102',
                'strong_heal': '103',
                'weak_heal': '104',
                'strong_spirit': '105',
                'weak_spirit': '106',
                'universe_level': 18,
                'universe_puzzle_level': 0,
                'divine_spinal_level': 7,
            }

            import_full_member_rows(
                [base_row],
                recorded_at='2026-09-18 10:00:00',
                db_path=db_path,
            )
            import_full_member_rows(
                [{
                    **base_row,
                    'fight_power': '200',
                    'universe_level': None,
                    'universe_puzzle_level': None,
                    'divine_spinal_level': None,
                }],
                recorded_at='2026-09-18 20:00:00',
                db_path=db_path,
            )

            with closing(sqlite3.connect(db_path)) as conn:
                columns = {
                    row[1]
                    for row in conn.execute('pragma table_info(member_daily_history)').fetchall()
                }
                self.assertIn('universe_level', columns)
                if 'universe_level' not in columns:
                    return
                daily = conn.execute(
                    '''select universe_level, universe_puzzle_level, divine_spinal_level
                       from member_daily_history where player_id = ?''',
                    (base_row['player_id'],),
                ).fetchone()
                latest = conn.execute(
                    '''select universe_level, universe_puzzle_level, divine_spinal_level
                       from member_latest_attributes where player_id = ?''',
                    (base_row['player_id'],),
                ).fetchone()

            self.assertEqual(daily, (18, 0, 7))
            self.assertEqual(latest, (18, 0, 7))

    def test_current_union_member_query_returns_world_levels(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            member = {
                'region_id': 371,
                'union_id': '3100040043',
                'union_name': '劳资蜀道山',
                'player_id': '31000465060',
                'server_id': 310004,
                'player_name': '甲',
                'fight_power': '100',
                'realm_id': 10,
                'attrs_ok': True,
                'damage_buff': '101',
                'damage_reduction': '102',
                'strong_heal': '103',
                'weak_heal': '104',
                'strong_spirit': '105',
                'weak_spirit': '106',
                'universe_level': 18,
                'universe_puzzle_level': 3,
                'divine_spinal_level': 7,
            }
            import_full_member_rows(
                [member],
                recorded_at='2026-09-18 10:00:00',
                successful_unions=[{'region_id': 371, 'union_id': '3100040043'}],
                db_path=db_path,
            )

            rows = query_current_union_members(371, '3100040043', db_path=db_path)

            self.assertEqual(len(rows), 1)
            self.assertEqual(rows[0].get('universe_level'), 18)
            self.assertEqual(rows[0].get('universe_puzzle_level'), 3)
            self.assertEqual(rows[0].get('divine_spinal_level'), 7)

    def test_current_union_member_query_uses_active_status_without_collection_run(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_union_status (
                       region_id, union_id, player_id, server_id, player_name, union_name,
                       last_power, realm_id, position, rate, first_seen_at, last_seen_at,
                       departed_at
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    (
                        371, 'status-only', 'active', 310004, '甲', '状态盟', '900', 10,
                        '1', '4', '2026-09-01 00:00:00', '2026-09-20 01:00:00', None,
                    ),
                )
                conn.execute(
                    '''insert into member_union_status (
                       region_id, union_id, player_id, server_id, player_name, union_name,
                       last_power, realm_id, position, rate, first_seen_at, last_seen_at,
                       departed_at
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    (
                        371, 'status-only', 'departed', 310004, '乙', '状态盟', '1000', 11,
                        '2', '3', '2026-09-01 00:00:00', '2026-09-19 01:00:00',
                        '2026-09-19 01:00:00',
                    ),
                )
                conn.execute(
                    '''insert into member_latest_attributes (
                       player_id, server_id, region_id, union_id, player_name, union_name,
                       damage_buff, damage_reduction, strong_heal, weak_heal,
                       strong_spirit, weak_spirit, universe_level, universe_puzzle_level,
                       divine_spinal_level, updated_at, last_error
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                    (
                        'active', 310004, 371, 'status-only', '甲', '状态盟', '101', '202',
                        '303', '404', '505', '606', 18, 3, 7, '2026-09-20 01:00:00', None,
                    ),
                )
                conn.commit()

            rows = query_current_union_members(371, 'status-only', db_path=db_path)

            self.assertEqual([row['player_id'] for row in rows], ['active'])
            self.assertEqual(rows[0]['fight_power'], '900')
            self.assertEqual(rows[0]['damage_buff'], '101')
            self.assertEqual(rows[0]['damage_reduction'], '202')
            self.assertEqual(rows[0]['attrs_updated_at'], '2026-09-20 01:00:00')

    def test_current_month_query_keeps_rating_collected_by_full_member_pool(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            member = {
                'region_id': 371, 'union_id': 'monthly', 'union_name': '月度评级',
                'player_id': 'monthly-player', 'server_id': 310004, 'player_name': '甲',
                'fight_power': '100', 'realm_id': 10, 'rate': 4,
                'attrs_ok': True, 'damage_buff': '1', 'damage_reduction': '2',
            }
            import_full_member_rows(
                [member], recorded_at='2026-09-18 10:00:00',
                successful_unions=[{'region_id': 371, 'union_id': 'monthly'}], db_path=db_path,
            )
            current = query_current_union_members(371, 'monthly', rating_month='2026-09', db_path=db_path)
            previous = query_current_union_members(371, 'monthly', rating_month='2026-10', db_path=db_path)
            self.assertEqual(current[0]['rate'], '4')
            self.assertIsNone(previous[0]['rate'])

    def test_monthly_rating_snapshot_is_immutable_and_backfill_is_idempotent(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.executemany(
                    '''insert into member_rating_observations
                       (job_id, attempt_sequence, region_id, union_id, player_id, rate, recorded_at)
                       values (?, ?, ?, ?, ?, ?, ?)''',
                    [
                        ('old-1', 1, 1, 'u', 'p', 2, '2026-09-03 01:00:00'),
                        ('old-2', 1, 1, 'u', 'p', 4, '2026-09-05 01:00:00'),
                        ('old-3', 1, 1, 'u', 'q', 1, '2026-10-01 01:00:00'),
                        ('fraction', 1, 1, 'u', 'fraction', 1.5, '2026-10-02 01:00:00'),
                    ],
                )
                conn.commit()
            self.assertEqual(backfill_monthly_ratings(db_path=db_path), {'before': 0, 'inserted': 2, 'total': 2})
            self.assertEqual(backfill_monthly_ratings(db_path=db_path), {'before': 2, 'inserted': 0, 'total': 2})
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(
                    conn.execute(
                        "select rating_month, player_id, rate, source from member_monthly_ratings order by rating_month"
                    ).fetchall(),
                    [('2026-09', 'p', 2, 'legacy-observation'), ('2026-10', 'q', 1, 'legacy-observation')],
                )

    def test_backfill_monthly_ratings_never_creates_snapshots_from_daily_only_rates(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_daily_history
                       (player_id, recorded_day, recorded_at, region_id, union_id, fight_power, rate)
                       values ('daily-player', '2026-10-08', '2026-10-08 10:00:00', 1, 'u', '100', '4')'''
                )
                conn.commit()

            self.assertEqual(
                backfill_monthly_ratings(db_path=db_path),
                {'before': 0, 'inserted': 0, 'total': 0},
            )
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from member_monthly_ratings').fetchone()[0], 0)

    def test_backfill_monthly_ratings_never_rewrites_existing_legacy_daily_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_monthly_ratings
                       (rating_month, region_id, union_id, player_id, rate, first_success_at, source)
                       values ('2026-10', 1, 'u', 'p', 3, '2026-10-01 01:00:00', 'legacy-daily')'''
                )
                conn.execute(
                    '''insert into member_rating_observations
                       (job_id, attempt_sequence, region_id, union_id, player_id, rate, recorded_at)
                       values ('new-observation', 1, 1, 'u', 'p', 0, '2026-10-08 10:00:00')'''
                )
                conn.execute(
                    '''insert into member_daily_history
                       (player_id, recorded_day, recorded_at, region_id, union_id, fight_power, rate)
                       values ('p', '2026-10-08', '2026-10-08 10:00:00', 1, 'u', '100', '4')'''
                )
                conn.commit()

            self.assertEqual(
                backfill_monthly_ratings(db_path=db_path),
                {'before': 1, 'inserted': 0, 'total': 1},
            )
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(
                    conn.execute(
                        '''select rate, first_success_at, source from member_monthly_ratings
                           where rating_month = '2026-10' and region_id = 1 and union_id = 'u' and player_id = 'p' '''
                    ).fetchone(),
                    (3, '2026-10-01 01:00:00', 'legacy-daily'),
                )

    def test_monthly_rating_query_prefers_snapshot_and_rescues_only_same_month_observations(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.executemany(
                    '''insert into member_monthly_ratings
                       (rating_month, region_id, union_id, player_id, rate, first_success_at, source)
                       values (?, ?, ?, ?, ?, ?, ?)''',
                    [
                        ('2026-10', 1, 'u', 'snapshot-zero', 0, '2026-10-02 01:00:00', 'game'),
                        ('2026-10', 1, 'u', 'snapshot-fraction', 2.5, '2026-10-02 01:00:00', 'bad-fixture'),
                        ('2026-09', 1, 'u', 'previous-month', 4, '2026-09-30 23:59:00', 'game'),
                    ],
                )
                conn.executemany(
                    '''insert into member_rating_observations
                       (job_id, attempt_sequence, region_id, union_id, player_id, rate, recorded_at)
                       values (?, ?, ?, ?, ?, ?, ?)''',
                    [
                        ('snapshot-conflict', 1, 1, 'u', 'snapshot-zero', 4, '2026-10-03 01:00:00'),
                        ('observation-rescue', 1, 1, 'u', 'observation-zero', 0, '2026-10-04 01:00:00'),
                        ('previous-observation', 1, 1, 'u', 'previous-month-observation', 3, '2026-09-30 23:00:00'),
                    ],
                )
                conn.execute(
                    '''insert into member_daily_history
                       (player_id, recorded_day, recorded_at, region_id, union_id, fight_power, rate)
                       values ('daily-only', '2026-10-05', '2026-10-05 01:00:00', 1, 'u', '100', '3')'''
                )
                conn.commit()

            self.assertEqual(
                query_monthly_rated_members_from_db(db_path, '2026-10'),
                {
                    (1, 'u', 'snapshot-zero'): 0,
                    (1, 'u', 'observation-zero'): 0,
                },
            )
            self.assertEqual(query_monthly_rating_union_keys(db_path, '2026-10'), ['1:u'])

    def test_monthly_rating_union_keys_are_month_bounded_distinct_and_read_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.executemany(
                    '''insert into member_monthly_ratings
                       (rating_month, region_id, union_id, player_id, rate, first_success_at, source)
                       values (?, ?, ?, ?, ?, ?, ?)''',
                    [
                        ('2026-10', 1, 'monthly-zero', 'p0', 0, '2026-10-02 01:00:00', 'game'),
                        ('2026-10', 1, 'shared', 'p1', 4, '2026-10-02 01:00:00', 'game'),
                        ('2026-10', 1, 'invalid-monthly-float', 'p2', 2.5, '2026-10-02 01:00:00', 'fixture'),
                        ('2026-09', 2, 'previous-only', 'p3', 3, '2026-09-30 23:59:00', 'game'),
                    ],
                )
                conn.executemany(
                    '''insert into member_rating_observations
                       (job_id, attempt_sequence, region_id, union_id, player_id, rate, recorded_at)
                       values (?, ?, ?, ?, ?, ?, ?)''',
                    [
                        ('observation-zero', 1, 1, 'observation-only', 'p4', 0, '2026-10-01 00:00:00'),
                        ('same-union-observation', 1, 1, 'shared', 'p5', 2, '2026-10-03 00:00:00'),
                        ('invalid-observation-float', 1, 1, 'invalid-observation-float', 'p6', 1.5, '2026-10-03 00:00:00'),
                        ('next-month-boundary', 1, 3, 'next-month-only', 'p7', 1, '2026-11-01 00:00:00'),
                        ('previous-month', 1, 4, 'previous-observation-only', 'p8', 2, '2026-09-30 23:59:59'),
                    ],
                )
                conn.execute(
                    '''insert into member_daily_history
                       (player_id, recorded_day, recorded_at, region_id, union_id, fight_power, rate)
                       values ('p9', '2026-10-04', '2026-10-04 01:00:00', 5, 'daily-only', '100', '3')'''
                )
                conn.commit()

            original_bytes = db_path.read_bytes()
            expected = ['1:monthly-zero', '1:observation-only', '1:shared']
            self.assertEqual(query_monthly_rating_union_keys(db_path, '2026-10'), expected)
            self.assertEqual(query_monthly_rating_union_keys(db_path, '2026-10'), expected)
            old_member_level_semantics = sorted({
                f'{region_id}:{union_id}'
                for region_id, union_id, _ in query_monthly_rated_members_from_db(db_path, '2026-10')
            })
            self.assertEqual(expected, old_member_level_semantics)
            self.assertEqual(db_path.read_bytes(), original_bytes)

    def test_monthly_rating_union_keys_fail_closed_without_rating_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'uninitialized.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                conn.execute('create table unrelated (value text)')
                conn.commit()

            with self.assertRaises(sqlite3.OperationalError):
                query_monthly_rating_union_keys(db_path, '2026-10')

    def test_monthly_rating_query_rescues_observations_when_snapshot_table_is_absent(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'legacy-observations.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                conn.execute('''create table member_rating_observations (
                  job_id text, attempt_sequence integer, region_id integer,
                  union_id text, player_id text, rate, recorded_at text
                )''')
                conn.executemany(
                    'insert into member_rating_observations values (?, ?, ?, ?, ?, ?, ?)',
                    [
                        ('current', 1, 1, 'u1', 'p0', 0, '2026-10-01 00:00:00'),
                        ('current-invalid-float', 2, 1, 'u1', 'float', 1.5, '2026-10-02 00:00:00'),
                        ('previous', 1, 1, 'u2', 'p1', 4, '2026-09-30 23:59:59'),
                    ],
                )
                conn.commit()

            self.assertEqual(
                query_monthly_rated_members_from_db(db_path, '2026-10'),
                {(1, 'u1', 'p0'): 0},
            )

    def test_monthly_rating_query_rescues_current_month_observations_with_empty_snapshot_table(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'empty-snapshot.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                self.assertEqual(
                    conn.execute('select count(*) from member_monthly_ratings').fetchone()[0],
                    0,
                )
                conn.execute(
                    '''insert into member_rating_observations
                       (job_id, attempt_sequence, region_id, union_id, player_id, rate, recorded_at)
                       values ('current', 1, 1, 'u1', 'p0', 0, '2026-10-01 00:00:00')'''
                )
                conn.execute(
                    '''insert into member_rating_observations
                       (job_id, attempt_sequence, region_id, union_id, player_id, rate, recorded_at)
                       values ('previous', 1, 1, 'u1', 'p1', 4, '2026-09-30 23:59:59')'''
                )
                conn.commit()

            self.assertEqual(
                query_monthly_rated_members_from_db(db_path, '2026-10'),
                {(1, 'u1', 'p0'): 0},
            )

    def test_monthly_rating_query_fails_without_creating_a_missing_database(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'missing.sqlite3'

            with self.assertRaises(FileNotFoundError):
                query_monthly_rated_members_from_db(db_path, '2026-10')

            with self.assertRaises(FileNotFoundError):
                query_monthly_rating_union_keys(db_path, '2026-10')

            self.assertFalse(db_path.exists())

    def test_monthly_rating_query_rejects_an_existing_database_without_rating_schema(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'uninitialized.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                conn.execute('create table unrelated (value text)')
                conn.commit()

            with self.assertRaises(sqlite3.OperationalError):
                query_monthly_rated_members_from_db(db_path, '2026-10')

    def test_full_member_rows_store_daily_damage_values_only_for_successful_attrs(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            base_row = {
                'region_id': 371,
                'union_id': '3100040043',
                'union_name': '劳资蜀道山',
                'player_id': '31000465060',
                'server_id': 310004,
                'player_name': '甲',
                'fight_power': '100',
                'realm_id': 10,
                'attrs_ok': True,
                'damage_buff': '101',
                'damage_reduction': '102',
            }

            import_full_member_rows(
                [base_row],
                recorded_at='2026-08-01 10:00:00',
                db_path=db_path,
            )
            import_full_member_rows(
                [{
                    **base_row,
                    'fight_power': '200',
                    'realm_id': 11,
                    'attrs_ok': False,
                    'damage_buff': None,
                    'damage_reduction': None,
                }],
                recorded_at='2026-08-01 20:00:00',
                db_path=db_path,
            )
            import_full_member_rows(
                [{
                    **base_row,
                    'fight_power': '300',
                    'realm_id': 12,
                    'attrs_ok': False,
                    'damage_buff': '',
                    'damage_reduction': '',
                }],
                recorded_at='2026-08-02 10:00:00',
                db_path=db_path,
            )

            self.assertEqual(
                query_member_power_history(371, '3100040043', '31000465060', db_path=db_path),
                [
                    {
                        'recorded_at': '2026-08-01 20:00:00',
                        'power': '200',
                        'role_level': 11,
                        'damage_buff': '101',
                        'damage_reduction': '102',
                        'parry': None,
                        'reduce_parry': None,
                        'breaking_armor': None,
                        'reduce_breaking_armor': None,
                    },
                    {
                        'recorded_at': '2026-08-02 10:00:00',
                        'power': '300',
                        'role_level': 12,
                        'damage_buff': None,
                        'damage_reduction': None,
                        'parry': None,
                        'reduce_parry': None,
                        'breaking_armor': None,
                        'reduce_breaking_armor': None,
                    },
                ],
            )

    def test_import_full_member_pool_artifact_replays_complete_gzip_into_daily_attributes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            artifact_path = root / 'full_member_data_20260828_031749.json.gz'
            member = {
                'region_id': 371,
                'union_id': '3100040043',
                'union_name': '劳资蜀道山',
                'player_id': '31000465060',
                'server_id': 310004,
                'player_name': '甲',
                'fight_power': '100',
                'realm_id': 10,
                'position': '1',
                'rate': '4',
                'attrs_ok': True,
                'damage_buff': '101',
                'damage_reduction': '102',
                'strong_heal': '103',
                'weak_heal': '104',
                'strong_spirit': '105',
                'weak_spirit': '106',
            }
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_daily_history (
                       player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                       player_name, union_name, fight_power, realm_id, position, rate,
                       damage_buff, damage_reduction
                     ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null, null)''',
                    (
                        member['player_id'], '2026-08-28', '2026-08-28 03:17:49',
                        member['region_id'], member['union_id'], member['server_id'],
                        member['player_name'], member['union_name'], member['fight_power'],
                        member['realm_id'], member['position'], member['rate'],
                    ),
                )
                conn.commit()
            with gzip.open(artifact_path, 'wt', encoding='utf-8') as handle:
                json.dump({
                    'status': 'complete',
                    'completedAt': '2026-08-28T03:17:49+08:00',
                    'unionTotal': 1,
                    'unionSuccess': 1,
                    'unionFailed': 0,
                    'memberTotal': 1,
                    'attributeSuccess': 1,
                    'attributeFailed': 0,
                    'members': [member],
                }, handle, ensure_ascii=False)

            result = history_db.import_full_member_pool_artifact(artifact_path, db_path=db_path)
            repeated = history_db.import_full_member_pool_artifact(artifact_path, db_path=db_path)

            self.assertEqual(result['recordedDay'], '2026-08-28')
            self.assertEqual(result['memberRows'], 1)
            self.assertEqual(result['dailyRows'], 1)
            self.assertEqual(repeated['dailyRows'], 1)
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute(
                    'select count(*) from member_daily_history where recorded_day = ?',
                    ('2026-08-28',),
                ).fetchone()[0], 1)
                self.assertEqual(conn.execute(
                    'select damage_buff, damage_reduction from member_daily_history where player_id = ?',
                    (member['player_id'],),
                ).fetchone(), ('101', '102'))

    def test_import_full_member_pool_artifact_rejects_partial_or_mismatched_snapshot(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            artifact_path = root / 'partial.json.gz'
            with gzip.open(artifact_path, 'wt', encoding='utf-8') as handle:
                json.dump({
                    'status': 'partial',
                    'completedAt': '2026-08-28T03:17:49+08:00',
                    'memberTotal': 2,
                    'attributeSuccess': 1,
                    'attributeFailed': 1,
                    'members': [{'player_id': '1'}],
                }, handle)

            with self.assertRaises(ValueError):
                history_db.import_full_member_pool_artifact(artifact_path, db_path=db_path)
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                self.assertEqual(conn.execute('select count(*) from member_daily_history').fetchone()[0], 0)

    def test_full_member_rows_track_departures_only_after_successful_union_refresh(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            union = {'region_id': 371, 'union_id': '3100040043'}

            def member(player_id: str, name: str, power: str) -> dict:
                return {
                    **union,
                    'union_name': '劳资蜀道山',
                    'player_id': player_id,
                    'server_id': 310004,
                    'player_name': name,
                    'fight_power': power,
                    'realm_id': 10,
                    'position': 2,
                    'rate': 3,
                    'attrs_ok': True,
                    'damage_buff': '101',
                    'damage_reduction': '102',
                    'strong_heal': '103',
                    'weak_heal': '104',
                    'strong_spirit': '105',
                    'weak_spirit': '106',
                }

            first = [member('1001', '甲', '100'), member('1002', '乙', '90')]
            import_full_member_rows(
                first,
                recorded_at='2026-08-01 10:00:00',
                successful_unions=[union],
                db_path=db_path,
            )
            self.assertEqual(query_departed_union_members(371, union['union_id'], db_path=db_path), [])

            second = [member('1001', '甲', '110'), member('1003', '丙', '95')]
            import_full_member_rows(
                second,
                recorded_at='2026-08-01 20:00:00',
                successful_unions=[union],
                db_path=db_path,
            )
            self.assertEqual(
                [row['player_id'] for row in query_current_union_members(371, union['union_id'], db_path=db_path)],
                ['1001', '1003'],
            )
            departed = query_departed_union_members(371, union['union_id'], db_path=db_path)
            self.assertEqual([(row['player_id'], row['departed_at']) for row in departed], [
                ('1002', '2026-08-01 20:00:00'),
            ])

            # A failed union refresh must not turn an incomplete list into departures.
            import_full_member_rows(
                [member('1001', '甲', '120')],
                recorded_at='2026-08-01 21:00:00',
                successful_unions=[],
                db_path=db_path,
            )
            self.assertEqual(
                [row['player_id'] for row in query_current_union_members(371, union['union_id'], db_path=db_path)],
                ['1001', '1003'],
            )

            # Rejoining clears the current departed list but keeps the event history.
            third = [member('1001', '甲', '130'), member('1002', '乙', '105'), member('1003', '丙', '100')]
            import_full_member_rows(
                third,
                recorded_at='2026-08-02 10:00:00',
                successful_unions=[union],
                db_path=db_path,
            )
            self.assertEqual(query_departed_union_members(371, union['union_id'], db_path=db_path), [])
            self.assertEqual(
                query_union_member_changes(
                    371,
                    union['union_id'],
                    days=30,
                    as_of='2026-08-02 12:00:00',
                    db_path=db_path,
                ),
                {'days': 30, 'joined': 2, 'left': 1},
            )

    def test_full_member_rows_keep_daily_latest_and_latest_only_attributes(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            base_row = {
                'region_id': 371,
                'union_id': '3100040043',
                'union_name': '劳资蜀道山',
                'player_id': '31000465060',
                'server_id': 310004,
                'player_name': '甲',
                'fight_power': '100',
                'realm_id': 10,
                'position': 1,
                'rate': 4,
                'attrs_ok': True,
                'damage_buff': '101',
                'damage_reduction': '102',
                'strong_heal': '103',
                'weak_heal': '104',
                'strong_spirit': '105',
                'weak_spirit': '106',
            }
            import_full_member_rows([base_row], recorded_at='2026-08-01 10:00:00', db_path=db_path)
            import_full_member_rows([
                {**base_row, 'fight_power': '200', 'realm_id': 11, 'damage_buff': '201'}
            ], recorded_at='2026-08-01 20:00:00', db_path=db_path)
            import_full_member_rows([
                {**base_row, 'fight_power': '50', 'realm_id': 9, 'damage_buff': '50'}
            ], recorded_at='2026-08-01 08:00:00', db_path=db_path)
            import_full_member_rows([
                {**base_row, 'fight_power': '300', 'realm_id': 12, 'attrs_ok': False, 'attr_error': 'ret=30'}
            ], recorded_at='2026-08-02 20:00:00', db_path=db_path)

            history = query_member_power_history(371, '3100040043', '31000465060', db_path=db_path)
            current = query_current_union_members(371, '3100040043', db_path=db_path)

            self.assertEqual([row['power'] for row in history], ['200', '300'])
            self.assertEqual([row['role_level'] for row in history], [11, 12])
            self.assertEqual(current[0]['fight_power'], '300')
            self.assertEqual(current[0]['damage_buff'], '201')
            self.assertEqual(current[0]['attrs_updated_at'], '2026-08-01 20:00:00')
            self.assertEqual(current[0]['attr_error'], 'ret=30')

    def test_full_member_pool_does_not_overwrite_rating_collected_by_local_account(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            union = {'region_id': 408, 'union_id': '4081'}
            rated = {
                **union,
                'union_name': '无极',
                'player_id': '1001',
                'server_id': 311190,
                'player_name': '甲',
                'fight_power': '100',
                'realm_id': 10,
                'position': 1,
                'rate': 4,
                'attrs_ok': False,
            }
            import_full_member_rows(
                [rated],
                recorded_at='2026-08-01 10:00:00',
                successful_unions=[union],
                db_path=db_path,
            )
            import_full_member_rows(
                [{**rated, 'fight_power': '120', 'rate': None}],
                recorded_at='2026-08-01 20:00:00',
                successful_unions=[union],
                db_path=db_path,
            )

            current = query_current_union_members(408, '4081', db_path=db_path)
            self.assertEqual(current[0]['rate'], '4')
            with closing(sqlite3.connect(db_path)) as conn:
                daily_rate = conn.execute(
                    'select rate from member_daily_history where player_id = ? and recorded_day = ?',
                    ('1001', '2026-08-01'),
                ).fetchone()[0]
            self.assertEqual(daily_rate, '4')

    def test_import_full_union_pool_updates_unions_without_deleting_members(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            snapshot = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260801_120000.json'
            write_snapshot(snapshot, created_at='2026-08-01 12:00:00')
            import_snapshot_file(snapshot, region_id=408, db_path=db_path)

            artifact = root / 'full_union_data_latest.json'
            artifact.write_text(json.dumps({
                'status': 'complete',
                'completedAt': '2026-08-01T13:00:00+08:00',
                'results': [
                    {
                        'status': 'success',
                        'source_region_id': 408,
                        'union_id': '4081',
                        'server_id': 311190,
                        'alliance_name': '无极',
                        'total_power_raw': '300000000000000000',
                        'member_count': 65,
                        'leader_name': '盟主甲',
                    },
                    {
                        'status': 'success',
                        'source_region_id': 408,
                        'union_id': '4083',
                        'server_id': 311191,
                        'alliance_name': '新盟',
                        'total_power_raw': '100000000000000000',
                        'member_count': 50,
                    },
                    {
                        'status': 'success',
                        'stale': True,
                        'source_region_id': 408,
                        'union_id': '4084',
                        'total_power_raw': '999999999999999999',
                    },
                ],
            }, ensure_ascii=False), encoding='utf-8')

            summary = import_full_union_pool_file(artifact, db_path=db_path)

            self.assertEqual(summary['importedRegions'], 1)
            self.assertEqual(summary['unionRows'], 2)
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 1)
                self.assertEqual(conn.execute('select count(*) from union_power_history').fetchone()[0], 2)
                self.assertEqual(conn.execute('select count(*) from member_attr_history').fetchone()[0], 2)
            rows = query_union_power_history(408, 4081, db_path=db_path)
            self.assertEqual(rows[-1]['total_power'], '300000000000000000')
            member_rows = query_member_power_history(408, 4081, 1001, db_path=db_path)
            self.assertEqual(len(member_rows), 1)

    def test_quota_backfill_and_daily_union_import_feed_the_detail_query(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
            artifact = root / 'outputs' / 'full_union_pool' / 'full_union_data_20261101_rating_quota.json'
            artifact.parent.mkdir(parents=True)
            grades = [
                {'rate': 4, 'current': 8, 'limit': 0},
                {'rate': 3, 'current': 3, 'limit': 3},
                {'rate': 2, 'current': 5, 'limit': 5},
                {'rate': 1, 'current': 7, 'limit': 5},
            ]
            observation = {
                'status': 'success', 'source_region_id': 408, 'union_id': '3111900001',
                'server_id': 311190, 'member_count': 65, 'grade_list': grades,
                'query_method': 'union_detail_sum', 'queried_at': '2026-11-01T00:10:00+08:00',
            }
            artifact.write_text(json.dumps({'status': 'partial', 'results': [observation]}), encoding='utf-8')

            def cli(*args):
                process = subprocess.run(
                    [sys.executable, history_db.__file__, '--db-path', str(db_path), *args],
                    capture_output=True, text=True, encoding='utf-8',
                )
                self.assertEqual(process.returncode, 0, process.stderr)
                return json.loads(process.stdout)

            backfill = ('backfill-rating-quotas', '--outputs-root', str(artifact.parent.parent),
                        '--rating-month', '2026-11')
            query = ('query-union-rating-state', '--region-ids', '408', '--union-id', '3111900001',
                     '--rating-month', '2026-11', '--quota-source-region-ids', '408',
                     '--quota-home-server-id', '311190')
            self.assertEqual(cli(*backfill)['observations'], 1)
            self.assertIsNone(cli(*query)['quotaGrades'])
            self.assertEqual(cli(*backfill, '--apply')['stored'], 1)
            self.assertEqual(cli(*backfill, '--apply')['stored'], 0)
            self.assertEqual(cli(*query)['quotaGrades'], grades)
            self.assertIsNone(cli(*query[:-1], '311191')['quotaGrades'])

            updated_grades = [dict(grades[0], limit=4), *grades[1:]]
            latest = artifact.with_name('full_union_data_latest.json')
            latest.write_text(json.dumps({
                'status': 'complete', 'completedAt': '2026-11-02T00:30:00+08:00',
                'results': [dict(observation, queried_at='2026-11-02T00:20:00+08:00',
                                 query_method='union_list_exact', grade_list=updated_grades)],
            }), encoding='utf-8')
            import_full_union_pool_file(latest, db_path=db_path)
            self.assertEqual(cli(*query)['quotaGrades'], updated_grades)

    def test_exact_union_import_updates_only_the_target_and_keeps_sibling_search_visible(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            snapshot = root / 'cross_top3_union_member_attrs_20260801_120000.json'
            write_snapshot(snapshot, created_at='2026-08-01 12:00:00')
            import_snapshot_file(snapshot, region_id=408, db_path=db_path)
            from rating_quota_collection import persist_quota_observations
            target = {
                'status': 'success', 'source_region_id': 408, 'union_id': '4081',
                'server_id': 311190, 'alliance_name': '无极', 'member_count': 65,
                'total_power_raw': '666000000000000001', 'queried_at': '2026-08-01T04:05:00Z',
                'query_method': 'union_list_exact',
                'grade_list': [{'rate': rate, 'current': 1, 'limit': 3} for rate in (4, 3, 2, 1)],
            }
            persist_quota_observations(db_path, [dict(target, queried_at='2026-08-01T04:00:00Z')])
            with closing(sqlite3.connect(db_path)) as conn:
                baseline = {table: conn.execute(f'select * from {table}').fetchall() for table in (
                    'collection_runs', 'member_union_status', 'union_rating_quota_observations',
                )}
                sibling = conn.execute("select * from union_power_history where union_id='4082'").fetchall()
            artifact = root / 'one_union.json'
            artifact.write_text(json.dumps({
                'completedAt': '2026-08-01T12:06:00+08:00',
                'results': [target, dict(target, union_id='4082', total_power_raw='1')],
            }), encoding='utf-8')

            imported = import_full_union_pool_file(artifact, db_path=db_path, exact_union_id='4081')

            self.assertEqual(imported['unionRows'], 1)
            self.assertEqual(imported['quotaRows'], 0)
            self.assertEqual(imported['recordedAt'], '2026-08-01 12:05:00')
            self.assertEqual(query_union_power_history(408, '4081', db_path=db_path)[-1]['total_power'],
                             '666000000000000001')
            for name, union_id, power in (
                ('无极', '4081', '666000000000000001'), ('不周', '4082', '219100000000000000'),
            ):
                matches = history_db.search_latest_local_data(name, scope='alliances', db_path=db_path)['alliances']
                self.assertEqual([(row['union_id'], row['total_power']) for row in matches], [(union_id, power)])
            with closing(sqlite3.connect(db_path)) as conn:
                for table, rows in baseline.items():
                    self.assertEqual(conn.execute(f'select * from {table}').fetchall(), rows)
                self.assertEqual(conn.execute("select * from union_power_history where union_id='4082'").fetchall(),
                                 sibling)
                self.assertEqual(conn.execute(
                    "select count(*) from union_power_history where union_id='4081'").fetchone()[0], 2)

            replay = import_full_union_pool_file(artifact, db_path=db_path, exact_union_id='4081')
            self.assertEqual(replay['unionRows'], 0)
            self.assertEqual(replay['skippedRegions'], 1)

    def test_exact_union_import_requires_unambiguous_fresh_evidence_and_skips_older_observations(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            snapshot = root / 'cross_top3_union_member_attrs_20260801_120000.json'
            write_snapshot(snapshot, created_at='2026-08-01 12:00:00')
            import_snapshot_file(snapshot, region_id=408, db_path=db_path)
            target = {
                'status': 'success', 'source_region_id': 408, 'union_id': '4081',
                'server_id': 311190, 'total_power_raw': '42', 'queried_at': '2026-08-01T11:00:00+08:00',
            }
            artifact = root / 'one_union.json'

            def do_import(rows):
                artifact.write_text(json.dumps({'completedAt': '2026-08-01T13:00:00+08:00',
                                                'results': rows}), encoding='utf-8')
                return import_full_union_pool_file(artifact, db_path=db_path, exact_union_id='4081')

            self.assertEqual(do_import([target])['unionRows'], 0)
            for rows in (
                [dict(target, stale=True)], [dict(target, status='failed')],
                [dict(target, union_id='4082')], [target, dict(target, source_region_id=409)],
                [dict(target, queried_at='')], [dict(target, queried_at='2026-13-01T12:00:00')],
                [dict(target, server_id=0)], [dict(target, total_power_raw='invalid')],
            ):
                with self.subTest(rows=rows), self.assertRaises(ValueError):
                    do_import(rows)
            self.assertEqual(query_union_power_history(408, '4081', db_path=db_path)[-1]['total_power'],
                             '245730000000000000')

    def test_import_snapshot_persists_union_and_member_history_once(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'data' / 'xddq_history.sqlite3'
            snapshot_path = root / 'outputs' / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260726_120000.json'
            write_snapshot(snapshot_path)

            imported = import_snapshot_file(snapshot_path, region_id=408, db_path=db_path)
            imported_again = import_snapshot_file(snapshot_path, region_id=408, db_path=db_path)

            self.assertEqual(imported['unionRows'], 2)
            self.assertEqual(imported['memberRows'], 2)
            self.assertEqual(imported['membershipRows'], 1)
            self.assertEqual(imported_again['unionRows'], 2)
            current = query_current_union_members(408, '4081', db_path=db_path)
            self.assertEqual([row['rate'] for row in current], ['4', '3'])
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 1)
                self.assertEqual(conn.execute('select count(*) from union_power_history').fetchone()[0], 2)
                self.assertEqual(conn.execute('select count(*) from member_attr_history').fetchone()[0], 2)

    def test_query_union_power_history_returns_sorted_power_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'xddq_history.sqlite3'
            first = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260725_120000.json'
            second = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260726_120000.json'
            write_snapshot(second, created_at='2026-07-26 12:00:00')
            write_snapshot(first, created_at='2026-07-25 12:00:00')
            import_snapshot_file(second, region_id=408, db_path=db_path)
            import_snapshot_file(first, region_id=408, db_path=db_path)

            rows = query_union_power_history(408, 4081, db_path=db_path)

            self.assertEqual([row['recorded_at'] for row in rows], [
                '2026-07-25 12:00:00',
                '2026-07-26 12:00:00',
            ])
            self.assertEqual(rows[0]['total_power'], '245730000000000000')
            self.assertEqual(rows[0]['member_count'], 65)

    def test_query_member_power_history_returns_sorted_member_rows(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'xddq_history.sqlite3'
            first = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260725_120000.json'
            second = root / 'cross_regions' / '408' / 'cross_top3_union_member_attrs_20260726_120000.json'
            write_snapshot(first, created_at='2026-07-25 12:00:00')
            write_snapshot(second, created_at='2026-07-26 12:00:00')
            first_data = json.loads(first.read_text(encoding='utf-8'))
            first_data['unions'][0]['memberResults'][0]['member']['fight_raw'] = '24000000000000000'
            first.write_text(json.dumps(first_data, ensure_ascii=False), encoding='utf-8')
            import_snapshot_file(second, region_id=408, db_path=db_path)
            import_snapshot_file(first, region_id=408, db_path=db_path)

            rows = query_member_power_history(408, 4081, 1001, db_path=db_path)

            self.assertEqual(rows, [
                {
                    'recorded_at': '2026-07-25 12:00:00',
                    'power': '24000000000000000',
                    'role_level': 123,
                    'damage_buff': '19679',
                    'damage_reduction': '19926',
                    'parry': None,
                    'reduce_parry': None,
                    'breaking_armor': None,
                    'reduce_breaking_armor': None,
                },
                {
                    'recorded_at': '2026-07-26 12:00:00',
                    'power': '25000000000000000',
                    'role_level': 123,
                    'damage_buff': '19679',
                    'damage_reduction': '19926',
                    'parry': None,
                    'reduce_parry': None,
                    'breaking_armor': None,
                    'reduce_breaking_armor': None,
                },
            ])

    def test_query_member_power_history_uses_backfill_day_for_chart_date(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                conn.execute(
                    '''insert into member_daily_history (
                       player_id, recorded_day, recorded_at, region_id, union_id, server_id,
                       player_name, union_name, fight_power, realm_id, position, rate
                     ) values ('1001', '2026-08-08', '2026-08-07 15:48:08', 408, '4081',
                               311190, '甲', '测试盟', '100', 10, '1', null)'''
                )
                conn.execute(
                    '''create table member_daily_backfill_provenance (
                       player_id text not null, recorded_day text not null,
                       source_kind text not null, source_day text not null,
                       source_recorded_at text not null, imported_at text not null,
                       primary key (player_id, recorded_day)
                     )'''
                )
                conn.execute(
                    "insert into member_daily_backfill_provenance values ('1001', '2026-08-08', 'prior-day', '2026-08-07', '2026-08-07 15:48:08', '2026-08-09 01:00:00')"
                )
                conn.commit()

            rows = query_member_power_history(408, 4081, 1001, db_path=db_path)

            self.assertEqual(rows, [{
                'recorded_at': '2026-08-08T00:00:00+08:00',
                'power': '100',
                'role_level': 10,
                'damage_buff': None,
                'damage_reduction': None,
                'parry': None,
                'reduce_parry': None,
                'breaking_armor': None,
                'reduce_breaking_armor': None,
                'source_kind': 'prior-day',
                'source_recorded_at': '2026-08-07 15:48:08',
            }])

    def test_import_all_snapshots_skips_latest_alias(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            region_dir = root / 'outputs' / 'cross_regions' / '408'
            write_snapshot(region_dir / 'cross_top3_union_member_attrs_20260726_120000.json')
            write_snapshot(region_dir / 'cross_top3_union_member_attrs_latest.json')

            summary = import_all_snapshots(root / 'outputs' / 'cross_regions', db_path=db_path)

            self.assertEqual(summary['importedFiles'], 1)
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 1)

    def test_import_all_snapshots_skips_partial_member_attrs_without_failing(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            db_path = root / 'history.sqlite3'
            region_dir = root / 'outputs' / 'cross_regions' / '407'
            write_partial_snapshot(region_dir / 'cross_top3_union_member_attrs_20260726_120000.json')

            summary = import_all_snapshots(root / 'outputs' / 'cross_regions', db_path=db_path)

            self.assertTrue(summary['ok'])
            self.assertEqual(summary['importedFiles'], 0)
            self.assertEqual(summary['skippedPartial'], 1)
            with closing(sqlite3.connect(db_path)) as conn:
                self.assertEqual(conn.execute('select count(*) from collection_runs').fetchone()[0], 0)

    def test_init_db_creates_expected_tables(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'

            with closing(sqlite3.connect(db_path)) as conn:
                init_db(conn)
                tables = {
                    row[0]
                    for row in conn.execute(
                        "select name from sqlite_master where type='table'"
                    ).fetchall()
                }

            self.assertIn('collection_runs', tables)
            self.assertIn('union_power_history', tables)
            self.assertIn('member_attr_history', tables)
            self.assertIn('member_union_status', tables)
            self.assertIn('member_union_events', tables)
            self.assertIn('member_union_collection_runs', tables)
            self.assertIn('member_rating_observations', tables)


if __name__ == '__main__':
    unittest.main()
