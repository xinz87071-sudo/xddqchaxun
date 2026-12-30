import unittest
from io import StringIO
import sqlite3
import hashlib
import gzip
import json
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch
from contextlib import closing, redirect_stdout
from planner_test_support import planner_fixture, seed_current_scope
from planner_local_data import open_readonly, audit_scope, summary_inventory, classify_point, eligible_growth_intervals, observation_proofs
from history_db import query_monthly_rated_members


class PlannerFixtureTests(unittest.TestCase):
    def test_fixture_is_disposable_and_not_real_runtime(self):
        with planner_fixture() as fixture:
            root = fixture.db_path.parent
            self.assertTrue(fixture.db_path.is_file())
            self.assertEqual(fixture.scope['catalogVersion'], 'synthetic-catalog-v1')
            self.assertNotIn('问鼎台5199', str(root))
        self.assertFalse(root.exists())


class PlannerReadonlyTests(unittest.TestCase):
    def test_simulated_roster_only_uses_in_scope_same_day_attributes_and_real_ratings(self):
        from planner_local_data import simulation_roster
        with planner_fixture() as f:
            seed_current_scope(f)
            f.scope['currentQuota'] = None
            self.change(f, """INSERT INTO member_latest_attributes
                (player_id,server_id,region_id,union_id,damage_buff,damage_reduction,strong_heal,weak_heal,updated_at)
                VALUES ('synthetic-1',310001,101,'test-a','0','202',NULL,'400','2026-11-03 12:00:00'),
                       ('synthetic-2',310001,101,'test-b','999','999','999','999','2026-11-03 11:00:00'),
                       ('synthetic-3',310001,101,'test-b','999','999','999','999','2026-11-02 11:00:00')""")
            self.change(f, "UPDATE member_monthly_ratings SET source='manual' WHERE player_id='synthetic-3'")
            before = hashlib.sha256(f.db_path.read_bytes()).hexdigest()
            with patch('planner_local_data.query_monthly_rated_members', side_effect=AssertionError), \
                    patch('planner_local_data.observation_proofs', side_effect=AssertionError):
                preview = simulation_roster(f.db_path, f.scope, f.evidence_root, include_analysis=False)
            self.assertEqual(len(preview['members']), 3)
            self.assertFalse(any('rate' in m or 'damageBuff' in m for m in preview['members']))
            data = simulation_roster(f.db_path, f.scope, f.evidence_root)
            players = {m['playerId']:m for m in data['members']}
            self.assertEqual([players['synthetic-1'][key] for key in
                              ('power','damageBuff','damageReduction','strongHeal','weakHeal','rate')],
                             ['9007199254740993123','0','202',None,'400',4])
            self.assertEqual(players['synthetic-2']['rate'], 0)
            self.assertIsNone(players['synthetic-3']['rate'])
            for player in ('synthetic-2','synthetic-3'):
                self.assertIsNone(players[player]['damageBuff'])
            self.assertEqual(hashlib.sha256(f.db_path.read_bytes()).hexdigest(), before)

    def test_simulated_roster_excludes_departures_duplicates_and_stale_status(self):
        from planner_local_data import simulation_roster
        with planner_fixture() as f:
            seed_current_scope(f)
            self.change(f, """INSERT INTO member_union_status
                (region_id,union_id,player_id,server_id,last_power,first_seen_at,last_seen_at)
                SELECT region_id,'test-b',player_id,server_id,last_power,first_seen_at,last_seen_at
                FROM member_union_status WHERE player_id='synthetic-1'""")
            self.change(f, "UPDATE member_union_status SET departed_at=last_seen_at WHERE player_id='synthetic-2'")
            self.change(f, "UPDATE member_union_status SET last_seen_at='2026-11-02 18:00:00' WHERE player_id='synthetic-3'")
            for details in (False, True):
                result = simulation_roster(f.db_path, f.scope, f.evidence_root, include_analysis=details)
                self.assertEqual(result['members'], [])

    def test_only_interrupted_sqlite_reads_are_timeouts(self):
        from planner_local_data import main
        for code, expected in [(sqlite3.SQLITE_INTERRUPT, 'planner_timeout'),
                               (sqlite3.SQLITE_BUSY, 'planner_unavailable')]:
            error = sqlite3.OperationalError('private database detail')
            error.sqlite_errorcode = code
            with self.subTest(code=code), patch('planner_local_data.summary_inventory', side_effect=error), \
                    redirect_stdout(StringIO()) as output:
                self.assertEqual(main(['summary', '--db', 'synthetic']), 1)
                self.assertEqual(json.loads(output.getvalue()), {'type': 'error', 'code': expected})

    def test_scoped_ratings_span_batches_without_returning_unrequested_members(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            wanted = {(101, f'test-az-{i}', 'missing') for i in range(399)}
            a, b = (101, 'test-a', 'synthetic-1'), (101, 'test-b', 'synthetic-3')
            with closing(open_readonly(f.db_path)) as c:
                self.assertEqual(query_monthly_rated_members(c, '2026-11', required_keys=set()), {})
                self.assertEqual(query_monthly_rated_members(c, '2026-11', required_keys=wanted | {a, b}),
                                 {a: 4, b: 2})

    def test_shared_64_anchor_uses_actual_population_and_integer_order_statistics(self):
        from planner_local_data import shared_supreme_estimate
        self.assertIsNone(shared_supreme_estimate([100], 0))
        self.assertEqual(shared_supreme_estimate([100], 1)['power'], '100')
        for observed, expected in [(300,(140,145,150)), (120,(56,58,60)), (61,(28,29,31))]:
            values = [10**25+i for i in range(observed)]
            estimate = shared_supreme_estimate(values, observed)
            self.assertEqual(tuple(estimate[key] for key in ('low','middle','high')), expected)
            self.assertEqual(estimate['power'], str(values[-expected[1]]))
            self.assertEqual(estimate['lowerPower'], str(values[-expected[2]]))
            self.assertEqual(estimate['upperPower'], str(values[-expected[0]]))

    def test_shared_reference_is_read_only_and_does_not_expand_the_roster(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            self.change(f, 'UPDATE member_monthly_ratings SET rate=4')
            f.scope['referenceGuilds'] = [['test-a',310001,310032],['test-b',310001,310032]]
            before = hashlib.sha256(f.db_path.read_bytes()).hexdigest()
            result = audit_scope(f.db_path,f.scope,f.evidence_root,include_snapshot=True)
            self.assertEqual(result['snapshot']['estimate']['observed'], 3)
            self.assertEqual(len(result['snapshot']['members']), 3)
            self.assertEqual(hashlib.sha256(f.db_path.read_bytes()).hexdigest(), before)
            f.scope['referenceGuilds'] = [['test-b',310001,310032]]
            single = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
            self.assertEqual(single['snapshot']['estimate']['observed'], 1)
            self.change(f, "UPDATE member_monthly_ratings SET rate=3 WHERE union_id='test-b'")
            self.assertIn('rating_model_unavailable',{i['code'] for i in self.audit(f)['issues']})

    def test_shared_ratings_batch_only_rescues_unresolved_guilds_and_preserves_cutoffs(self):
        from planner_local_data import shared_reference
        with planner_fixture() as f:
            seed_current_scope(f)
            f.scope['referenceGuilds'] = [['test-a',310001,310032],['test-b',310001,310032]]
            self.change(f, "UPDATE member_monthly_ratings SET rate=4")
            proofs, _ = observation_proofs(f.evidence_root, f.scope['asOfDay'])
            def run():
                statements = []
                with closing(open_readonly(f.db_path)) as c:
                    c.set_trace_callback(statements.append)
                    estimate = shared_reference(c, f.scope, proofs)
                return estimate, [s for s in statements if 'from member_rating_observations' in s.lower()]
            estimate, reads = run()
            self.assertEqual(estimate['observed'], 3)
            self.assertEqual(reads, [])
            self.change(f, "DELETE FROM member_monthly_ratings WHERE union_id='test-b'")
            self.change(f, """INSERT INTO member_rating_observations VALUES
                ('early',1,101,'test-b','synthetic-3',3,'2026-11-02 00:00:00'),
                ('later',2,101,'test-b','synthetic-3',4,'2026-11-03 00:00:00')""")
            estimate, reads = run()
            self.assertEqual(estimate['observed'], 2)
            self.assertEqual(len(reads), 1)
            self.assertNotIn('test-a', reads[0])
            self.change(f, "INSERT INTO rating_merge_server_invalidations VALUES(310001,'2026-11-02 10:00:00','merge')")
            self.assertEqual(run()[0]['observed'], 1)  # Only the other server remains eligible.
            self.change(f, "UPDATE member_monthly_ratings SET first_success_at='2026-11-03 01:00:00'")
            self.assertEqual(run()[0]['observed'], 3)
            self.change(f, "UPDATE member_monthly_ratings SET source='manual' WHERE player_id='synthetic-1'")
            self.change(f, """INSERT INTO member_rating_observations VALUES
                ('manual',1,101,'test-a','synthetic-1',4,'2026-11-03 02:00:00')""")
            self.assertEqual(run()[0]['observed'], 2)
            proofs = {proof for proof in proofs if proof[4] != 'test-b'}
            self.assertEqual(run()[0]['observed'], 1)
            proofs.clear()
            self.assertIsNone(run()[0])

    def audit(self, fixture):
        return audit_scope(fixture.db_path, fixture.scope, fixture.evidence_root)

    def change(self, fixture, sql):
        with closing(sqlite3.connect(fixture.db_path)) as conn, conn:
            conn.execute(sql)

    def test_missing_database_is_not_created(self):
        with planner_fixture() as f:
            path = f.db_path.parent / 'missing.sqlite3'
            with self.assertRaises(FileNotFoundError):
                open_readonly(path)
            self.assertFalse(path.exists())

    def test_connection_rejects_writes(self):
        with planner_fixture() as f, closing(open_readonly(f.db_path)) as conn:
            with self.assertRaises(sqlite3.OperationalError):
                conn.execute('create table forbidden(value text)')

    def test_unknown_catalog_is_blocked_not_empty_ready(self):
        with planner_fixture() as f:
            self.assertIn('pool_incomplete', {i['code'] for i in self.audit(f)['issues']})

    def test_current_complete_scope_and_zero_rating(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            before = hashlib.sha256(f.db_path.read_bytes()).hexdigest()
            report = self.audit(f)
            self.assertEqual(report['dataState'], 'ready')
            self.assertEqual(report['counts']['ratedMembers'], 3)
            self.assertEqual(report['counts']['ownMembers'], 2)
            self.assertEqual(report['dataDay'], '2026-11-03')
            self.assertNotIn('9007199254740993123', str(report))
            self.assertEqual(hashlib.sha256(f.db_path.read_bytes()).hexdigest(), before)

    def large_roster(self, f):
        seed_current_scope(f)
        file = next(f.evidence_root.glob('*.json'))
        proof = json.loads(file.read_text(encoding='utf-8'))
        with closing(sqlite3.connect(f.db_path)) as db, db:
            for i in range(63):
                player = 'extra-' + str(i)
                for table in ('member_union_status', 'member_daily_history', 'member_monthly_ratings'):
                    columns = [row[1] for row in db.execute(f'PRAGMA table_info({table})')]
                    fields = ','.join('?' if key == 'player_id' else key for key in columns)
                    db.execute(f"INSERT INTO {table} SELECT {fields} FROM {table} WHERE player_id='synthetic-2'", (player,))
                proof['members'].append(dict(proof['members'][1], player_id=player))
            db.execute("UPDATE member_union_collection_runs SET member_count=65 WHERE union_id='test-a'")
        f.scope['guilds'][0].update(expectedMembers=65, queriedAt='2026-11-03 09:00:00')
        file.write_text(json.dumps(proof), encoding='utf-8')

    def test_newer_roster_confirms_departure_without_reusing_yesterday_or_reserving_a_seat(self):
        with planner_fixture() as f:
            self.large_roster(f)
            self.change(f, "UPDATE member_union_status SET departed_at=last_seen_at WHERE player_id='extra-1'")
            self.change(f, "UPDATE member_union_collection_runs SET member_count=64 WHERE union_id='test-a'")
            result = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
            self.assertEqual(result['audit']['dataState'], 'ready')
            self.assertEqual(result['audit']['counts']['ownMembers'], 64)
            self.assertEqual(result['audit']['counts']['reservedOwn'], 0)
            self.assertEqual(result['audit']['counts']['missingMembers'], 1)
            self.assertNotIn('extra-1', {m['playerId'] for m in result['snapshot']['members']})

    def test_incomplete_own_evidence_is_not_recruited_or_counted_as_empty(self):
        with planner_fixture() as f:
            self.large_roster(f)
            for table, player in [('member_union_status','extra-1'), ('member_daily_history','extra-2'),
                                  ('member_monthly_ratings','extra-3')]:
                self.change(f, f"DELETE FROM {table} WHERE player_id='{player}'")
            result = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
            self.assertEqual(result['audit']['counts']['reservedOwn'], 3)
            self.assertEqual(result['audit']['counts']['ownMembers'], 62)
            self.assertEqual(len(result['snapshot']['members']), 63)
            self.assertFalse({'extra-1','extra-2','extra-3'} & {m['playerId'] for m in result['snapshot']['members']})
            self.change(f, "UPDATE member_daily_history SET fight_power='1' WHERE player_id='synthetic-1'")
            self.assertEqual(self.audit(f)['dataState'], 'blocked')

    def test_historical_alliance_of_any_size_is_counted_as_a_gap_never_as_current_members(self):
        with planner_fixture() as f:
            self.large_roster(f)
            f.scope['guilds'].append(dict(f.scope['guilds'][1], unionId='retired', disposition='unavailable',
                                          queriedAt=None, expectedMembers=5))
            result = self.audit(f)
            self.assertEqual(result['dataState'], 'ready')
            self.assertEqual(result['counts']['missingMembers'], 5)
            self.assertEqual(result['counts']['activeMembers'], 66)
            self.assertEqual(result['counts']['completeGuilds'], 2)
            f.scope['guilds'][-1]['expectedMembers'] = 65
            result = self.audit(f)
            self.assertEqual(result['dataState'], 'ready')
            self.assertEqual(result['counts']['missingMembers'], 65)
            self.assertEqual(result['counts']['activeMembers'], 66)

    def test_missing_players_are_skipped_even_below_ninety_percent(self):
        for table in ('member_union_status', 'member_daily_history', 'member_monthly_ratings'):
            with self.subTest(table=table), planner_fixture() as f:
                seed_current_scope(f)
                self.change(f, f"DELETE FROM {table} WHERE player_id='synthetic-1'")
                result = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
                self.assertEqual(result['audit']['dataState'], 'ready')
                self.assertEqual(result['audit']['counts']['reservedOwn'], 1)
                self.assertEqual({m['playerId'] for m in result['snapshot']['members']}, {'synthetic-2', 'synthetic-3'})

    def test_skip_two_unproven_points_preserve_real_players_and_protect_own_seats(self):
        with planner_fixture() as f:
            self.large_roster(f)
            file = next(f.evidence_root.glob('*.json'))
            proof = json.loads(file.read_text(encoding='utf-8'))
            missing = {'extra-1', 'extra-2'}
            proof['members'] = [row for row in proof['members'] if row['player_id'] not in missing]
            file.write_text(json.dumps(proof), encoding='utf-8')
            result = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
            counts = result['audit']['counts']
            self.assertEqual(result['audit']['dataState'], 'ready')
            self.assertEqual((counts['unprovenPoints'], counts['missingMembers'], counts['reservedOwn']), (2, 2, 2))
            self.assertEqual(len(result['snapshot']['members']), 64)
            self.assertFalse(missing & {m['playerId'] for m in result['snapshot']['members']})

    def test_empty_and_placeholder_powers_skip_only_the_affected_players(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            self.change(f, "UPDATE member_daily_history SET fight_power='0' WHERE player_id='synthetic-1'")
            self.change(f, "UPDATE member_union_status SET last_power='' WHERE player_id='synthetic-3'")
            result = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
            self.assertEqual(result['audit']['dataState'], 'ready')
            self.assertEqual(result['audit']['counts']['reservedOwn'], 1)
            self.assertEqual(result['audit']['counts']['unprovenPoints'], 2)
            self.assertEqual(result['snapshot']['reservedTiers'], [1,0,0,0,0])
            self.assertEqual([(m['playerId'],m['power'],m['rate']) for m in result['snapshot']['members']],
                             [('synthetic-2','200',0)])

    def test_conflicts_and_missing_day_are_not_zero_filled(self):
        for sql, code in [
            ("UPDATE member_daily_history SET fight_power='1' WHERE player_id='synthetic-1'", 'roster_mismatch'),
            ("UPDATE member_daily_history SET recorded_day='2026-11-02'", 'stale_snapshot'),
            ("UPDATE member_union_status SET server_id=320001 WHERE player_id='synthetic-1'", 'roster_mismatch'),
        ]:
            with self.subTest(sql=sql), planner_fixture() as f:
                seed_current_scope(f)
                self.change(f, sql)
                result = self.audit(f)
                self.assertEqual(result['dataState'], 'blocked')
                self.assertIn(code, {i['code'] for i in result['issues']})

    def test_status_rate_is_not_monthly_evidence(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            self.change(f, 'DELETE FROM member_monthly_ratings')
            self.change(f, "UPDATE member_union_status SET rate='4'")
            self.assertEqual(self.audit(f)['counts']['ratedMembers'], 0)

    def test_scoped_ratings_equal_global_slice_and_observations_only_rescue_missing_rows(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            self.change(f, "DELETE FROM member_monthly_ratings WHERE player_id='synthetic-2'")
            for player in ('synthetic-1', 'synthetic-2'):
                self.change(f, f"""INSERT INTO member_rating_observations VALUES
                    ('first',1,101,'test-a','{player}',1,'2026-11-02 01:00:00'),
                    ('later',2,101,'test-a','{player}',3,'2026-11-03 01:00:00')""")
            with closing(open_readonly(f.db_path)) as conn:
                all_rates = query_monthly_rated_members(conn, '2026-11')
                scoped = query_monthly_rated_members(conn, '2026-11', union_id='test-a')
                self.assertEqual(scoped, {key: rate for key, rate in all_rates.items() if key[1] == 'test-a'})
                self.assertEqual(scoped[(101, 'test-a', 'synthetic-1')], 4)
                self.assertEqual(scoped[(101, 'test-a', 'synthetic-2')], 1)
            self.assertEqual(self.audit(f)['dataState'], 'ready')
            self.change(f, "UPDATE member_monthly_ratings SET source='manual' WHERE player_id='synthetic-1'")
            self.assertEqual(self.audit(f)['counts']['ratedMembers'], 2)

    def test_manual_monthly_source_is_not_game_evidence(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            self.change(f, "UPDATE member_monthly_ratings SET source='manual'")
            self.assertEqual(self.audit(f)['counts']['ratedMembers'], 0)

    def test_same_player_cannot_count_in_two_guilds(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            self.change(f, "INSERT INTO member_union_status(region_id,union_id,player_id,server_id,last_power,first_seen_at,last_seen_at) VALUES(101,'test-b','synthetic-1',310001,'1','2026-11-03 10:00:00','2026-11-03 10:00:00')")
            self.assertIn('roster_mismatch', {i['code'] for i in self.audit(f)['issues']})

    def test_invalidated_rating_does_not_survive_merge(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            self.change(f, "INSERT INTO rating_merge_invalidations VALUES(101,'2026-11-02 00:00:00','synthetic-merge')")
            result = self.audit(f)
            self.assertIn('rating_invalidated', {i['code'] for i in result['issues']})
            self.assertEqual(result['counts']['ratedMembers'], 0)

    def test_cutoff_without_old_game_evidence_is_missing_not_invalidated(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            self.change(f, 'DELETE FROM member_monthly_ratings')
            self.change(f, "INSERT INTO rating_merge_invalidations VALUES(101,'2026-11-02 00:00:00','synthetic-merge')")
            self.assertNotIn('rating_invalidated', {i['code'] for i in self.audit(f)['issues']})

    def test_rating_alias_is_joined_only_inside_the_trusted_frozen_scope(self):
        for alias_in_scope, wanted in [(True, 3), (False, 0)]:
            with self.subTest(alias_in_scope=alias_in_scope), planner_fixture() as f:
                seed_current_scope(f)
                self.change(f, 'UPDATE member_monthly_ratings SET region_id=201')
                if alias_in_scope:
                    f.scope['sourceRegionIds'].append(201)
                    for guild in f.scope['guilds']:
                        guild['sourceRegionIds'].append(201)
                self.assertEqual(self.audit(f)['counts']['ratedMembers'], wanted)

    def test_unknown_quota_is_not_zero_and_failed_guild_keeps_denominator(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            f.scope['currentQuota'] = None
            f.scope['guilds'][1]['disposition'] = 'failed'
            report = self.audit(f)
            self.assertEqual(report['counts']['expectedGuilds'], 2)
            self.assertEqual(report['dataState'], 'blocked')
            self.assertTrue({'pool_incomplete', 'quota_unknown'} <= {i['code'] for i in report['issues']})

    def test_inventory_is_diagnostic_not_ready(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            report = summary_inventory(f.db_path)
            self.assertEqual(report['reportKind'], 'inventory-audit')
            self.assertEqual(report['dailyRows'], 3)
            self.assertNotIn('ready', str(report))

    def test_audit_never_attempts_database_mutation(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            writes = []
            conn = open_readonly(f.db_path)
            forbidden = {sqlite3.SQLITE_INSERT, sqlite3.SQLITE_UPDATE, sqlite3.SQLITE_DELETE,
                sqlite3.SQLITE_CREATE_TABLE, sqlite3.SQLITE_DROP_TABLE, sqlite3.SQLITE_ALTER_TABLE}
            def authorize(operation, first, second, database, trigger):
                if operation in forbidden:
                    writes.append(operation)
                    return sqlite3.SQLITE_DENY
                return sqlite3.SQLITE_OK
            conn.set_authorizer(authorize)
            with patch('planner_local_data.open_readonly', return_value=conn):
                self.assertEqual(self.audit(f)['dataState'], 'ready')
            self.assertEqual(writes, [])
            with self.assertRaises(sqlite3.ProgrammingError):
                conn.execute('select 1')


class PlannerProvenanceTests(unittest.TestCase):
    def delayed_batch(self, f):
        seed_current_scope(f)
        original = f.evidence_root / 'full_member_data_20261103_synthetic.json'
        artifact = json.loads(original.read_text(encoding='utf-8'))
        original.unlink()
        artifact.update(mode='all-existing', startedAt='2026-11-03T09:30:00+08:00',
                        completedAt='2026-11-03T10:05:00+08:00')
        for member in artifact['members']:
            member['recorded_at'] = '2026-11-03T09:59:40+08:00'
        file = f.evidence_root / 'full_member_proof_20261103_093000.json'
        file.write_text(json.dumps(artifact), encoding='utf-8')
        return file, artifact

    def test_compact_proof_links_whole_roster_to_one_write_and_verified_attribute_retry(self):
        with planner_fixture() as f:
            self.delayed_batch(f)
            f.scope['referenceGuilds'] = [['test-a',310001,310032],['test-b',310001,310032]]
            with closing(sqlite3.connect(f.db_path)) as db, db:
                db.execute('UPDATE member_monthly_ratings SET rate=4')
                db.execute("UPDATE member_daily_history SET recorded_at='2026-11-03 12:00:00' WHERE player_id='synthetic-1'")
                db.execute("""INSERT INTO member_latest_attributes (player_id,region_id,union_id,server_id,updated_at)
                            VALUES ('synthetic-1',101,'test-a',310001,'2026-11-03 12:00:00')""")
            def audit():
                return audit_scope(f.db_path,f.scope,f.evidence_root,include_snapshot=True)
            self.assertEqual({m['playerId'] for m in audit()['snapshot']['members']}, {'synthetic-2', 'synthetic-3'})  # A late update alone is not a collection.
            retry = f.evidence_root / 'full_member_proof_20261103_115500.json'
            retry.write_text(json.dumps(dict(mode='only-pending-today', status='partial', members=[],
                startedAt='2026-11-03T11:55:00+08:00', completedAt='2026-11-03T12:05:00+08:00')))
            result = audit()
            self.assertEqual(result['audit']['counts']['unprovenPoints'], 0)
            self.assertEqual(result['snapshot']['estimate']['observed'], 3)
            with closing(sqlite3.connect(f.db_path)) as db, db:
                db.execute("UPDATE member_latest_attributes SET updated_at='2026-11-03 12:00:01'")
            self.assertEqual({m['playerId'] for m in audit()['snapshot']['members']}, {'synthetic-2', 'synthetic-3'})

    def test_cannot_match_by_same_day_alone_or_rescue_ambiguous_incomplete_batches(self):
        for change in ('second_run','wrong_seen','wrong_power','missing_row','split_roster','after_run',
                       'missing_start','wrong_mode','different_day','no_observation','projection'):
            with self.subTest(change=change), planner_fixture() as f:
                file, data = self.delayed_batch(f)
                with closing(sqlite3.connect(f.db_path)) as db, db:
                    if change=='second_run':
                        db.execute("INSERT INTO member_union_collection_runs VALUES (101,'test-a','2026-11-03 09:59:50',2)")
                    elif change=='wrong_seen':
                        db.execute("UPDATE member_union_status SET last_seen_at='2026-11-03 09:59:57' WHERE player_id='synthetic-1'")
                    elif change=='projection':
                        db.execute('CREATE TABLE member_daily_projection_audit(player_id text, target_day text)')
                        db.execute("INSERT INTO member_daily_projection_audit VALUES ('synthetic-1','2026-11-03')")
                if change=='wrong_power': data['members'][0]['fight_power']='999'
                if change=='missing_row': data['members'].pop(0)
                if change=='split_roster': data['members'][0]['recorded_at']='2026-11-03 09:59:42'
                if change=='after_run':
                    for m in data['members']: m['recorded_at']='2026-11-03 10:00:01'
                if change=='missing_start': data.pop('startedAt')
                if change=='wrong_mode': data['mode']='other'
                if change=='different_day': data['startedAt']='2026-11-02 09:00:00'
                if change=='no_observation': data['members'][0].pop('recorded_at')
                file.write_text(json.dumps(data), encoding='utf-8')
                result = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
                if result['snapshot'] is not None:
                    self.assertNotIn('synthetic-1', {m['playerId'] for m in result['snapshot']['members']})
                    self.assertGreater(result['audit']['counts']['reservedOwn'], 0)
                else:
                    self.assertIn('roster_mismatch', {i['code'] for i in result['audit']['issues']})

    def test_proof_filter_preserves_versions_and_skips_inflating_oversize_gzip(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            oversize = f.evidence_root / 'full_member_data_latest.json.gz'
            with gzip.open(oversize, 'wb', compresslevel=1) as out:
                for _ in range(33):
                    out.write(b' ' * (1024 * 1024))
            with patch('planner_local_data.gzip.open', side_effect=AssertionError('should not inflate')):
                proofs, versions = observation_proofs(f.evidence_root, f.scope['asOfDay'])
                selected, filtered_versions = observation_proofs(f.evidence_root, f.scope['asOfDay'], union_ids={'test-b'})
            self.assertIn([oversize.name, 'oversize'], versions)
            self.assertEqual(filtered_versions, versions)
            self.assertEqual(selected, {p for p in proofs if p[4] == 'test-b'})
            self.assertEqual(len(selected), 1)

    def test_requires_positive_proof_and_derived_wins(self):
        for args, want in [((False, False, False), 'unproven'), ((False, False, True), 'observed'),
                           ((True, False, True), 'backfill'), ((False, True, True), 'projection')]:
            self.assertEqual(classify_point(backfilled=args[0], projected=args[1], observed=args[2]), want)

    def test_current_raw_file_without_exact_timestamp_does_not_prove_observation(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            file = f.evidence_root / 'full_member_data_20261103_synthetic.json'
            raw = json.loads(file.read_text(encoding='utf-8'))
            for member in raw['members']:
                member.pop('recorded_at')
            file.write_text(json.dumps(raw), encoding='utf-8')
            report = audit_scope(f.db_path, f.scope, f.evidence_root)
            self.assertEqual(report['dataState'], 'blocked')
            self.assertEqual(report['counts']['unprovenPoints'], 3)

    def test_backfill_and_projection_endpoints_never_become_current_observations(self):
        for table, create, insert, field in [
            ('member_daily_backfill_provenance', 'player_id text, recorded_day text, source_kind text',
             "'synthetic-1','2026-11-03','prior-day'", 'backfillPoints'),
            ('member_daily_projection_audit', 'player_id text, target_day text',
             "'synthetic-1','2026-11-03'", 'projectedPoints'),
        ]:
            with self.subTest(table=table), planner_fixture() as f:
                seed_current_scope(f)
                with closing(sqlite3.connect(f.db_path)) as conn, conn:
                    conn.execute(f'CREATE TABLE {table} ({create})')
                    conn.execute(f'INSERT INTO {table} VALUES ({insert})')
                report = audit_scope(f.db_path, f.scope, f.evidence_root)
                self.assertEqual(report['counts'][field], 1)
                self.assertEqual(report['dataState'], 'ready')
                self.assertEqual(report['counts']['ratedMembers'], 2)
                self.assertEqual(report['counts']['reservedOwn'], 1)

    def test_no_network_needed_for_positive_scope(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            with patch('socket.create_connection', side_effect=AssertionError('network')), \
                 patch('urllib.request.urlopen', side_effect=AssertionError('network')):
                self.assertEqual(audit_scope(f.db_path, f.scope, f.evidence_root)['dataState'], 'ready')

    def test_real_projection_index_checks_all_migrations_without_requiring_a_run_record(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            with closing(sqlite3.connect(f.db_path)) as conn, conn:
                conn.execute('''CREATE TABLE member_daily_projection_audit (
                    migration_id text not null, player_id text not null, target_day text not null,
                    primary key (migration_id, player_id))''')
                conn.executemany('INSERT INTO member_daily_projection_audit VALUES (?,?,?)', [
                    ('previous', 'synthetic-1', '2026-11-02'),
                    ('first', 'synthetic-2', '2026-11-03'),
                    ('second', 'synthetic-2', '2026-11-03'),
                    ('second', 'unrelated', '2026-11-03'),
                ])
            audit = audit_scope(f.db_path, f.scope, f.evidence_root, include_snapshot=True)
            self.assertEqual(audit['audit']['counts']['projectedPoints'], 1)
            self.assertEqual({m['playerId'] for m in audit['snapshot']['members']}, {'synthetic-1', 'synthetic-3'})

    def test_adjacent_derived_point_is_not_skipped_to_make_growth_pair(self):
        points = [{'playerId': 'x', 'at': f'2026-08-{day}T12:00:00+08:00', 'power': power,
                   'source': source, 'scopeKey': 'one'} for day, power, source in
                  [('15', '100', 'observed'), ('16', '110', 'projection'), ('17', '125', 'observed')]]
        self.assertEqual(eligible_growth_intervals(points), [])

    def test_growth_preserves_big_integers_and_excludes_negative_scope_or_time_conflicts(self):
        first = {'playerId': 'x', 'at': '2026-11-01T10:00:00+08:00',
                 'power': '9007199254740993123', 'source': 'observed', 'scopeKey': 'one'}
        second = {**first, 'at': '2026-11-02T10:00:00+08:00', 'power': '9007199254740993126'}
        result = eligible_growth_intervals([second, first])
        self.assertEqual(result[0]['deltaPower'], '3')
        self.assertEqual(result[0]['elapsedSeconds'], 86400)
        for replacement in [{'power': '1'}, {'scopeKey': 'two'}, {'at': first['at']}, {'playerId': 'y'}]:
            self.assertEqual(eligible_growth_intervals([first, {**second, **replacement}]), [])

    def test_conflicting_same_time_points_do_not_choose_a_growth_endpoint(self):
        points = [{'playerId': 'x', 'at': at, 'power': power, 'source': 'observed', 'scopeKey': 'one'}
                  for at, power in [('2026-11-01T10:00:00+08:00', '100'),
                                    ('2026-11-01T10:00:00+08:00', '110'),
                                    ('2026-11-02T10:00:00+08:00', '120')]]
        self.assertEqual(eligible_growth_intervals(points), [])

    def test_many_old_files_do_not_hide_current_positive_proof(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            for number in range(65):
                (f.evidence_root / f'full_member_data_202609{number:02}_synthetic.json').write_text('{}')
            self.assertEqual(audit_scope(f.db_path, f.scope, f.evidence_root)['dataState'], 'ready')

    def test_evidence_replacement_is_snapshot_change_not_an_empty_guild(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            with patch('planner_local_data.observation_proofs', side_effect=ValueError('planner_snapshot_changed')):
                report = audit_scope(f.db_path, f.scope, f.evidence_root)
            self.assertEqual(report['dataState'], 'blocked')
            self.assertIn('snapshot_changed', {i['code'] for i in report['issues']})
            self.assertEqual(report['counts']['activeMembers'], 3)


class PlannerProtocolTests(unittest.TestCase):
    def cli(self, fixture, raw, operation='scope-audit'):
        return subprocess.run([sys.executable, '-B', str(Path(__file__).with_name('planner_local_data.py')),
            operation, '--db', str(fixture.db_path), '--evidence-root', str(fixture.evidence_root)],
            input=raw, capture_output=True, text=True, encoding='utf-8', timeout=5)

    def test_strict_protocol_rejects_invalid_input_without_exposing_paths(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            good = {'schemaVersion': 1, 'operation': 'scope-audit', 'scope': f.scope}
            raw = json.dumps(good)
            for bad in [raw + '{}', raw.replace('"schemaVersion": 1', '"schemaVersion": true'),
                        raw.replace('"schemaVersion": 1', '"schemaVersion": NaN'),
                        raw.replace('"schemaVersion": 1', '"schemaVersion": 1, "schemaVersion": 1')]:
                with self.subTest(raw=bad[:30]):
                    result = self.cli(f, bad)
                    self.assertEqual(result.returncode, 2)
                    self.assertEqual(json.loads(result.stdout), {'type': 'error', 'code': 'planner_invalid_input'})
                    self.assertNotIn(str(f.db_path), result.stdout + result.stderr)

    def test_protocol_returns_one_result_and_summary_remains_diagnostic(self):
        with planner_fixture() as f:
            seed_current_scope(f)
            result = self.cli(f, json.dumps({'schemaVersion': 1, 'operation': 'scope-audit', 'scope': f.scope}))
            self.assertEqual(result.returncode, 0)
            self.assertEqual(len(result.stdout.splitlines()), 1)
            self.assertEqual(json.loads(result.stdout)['value']['dataState'], 'ready')
