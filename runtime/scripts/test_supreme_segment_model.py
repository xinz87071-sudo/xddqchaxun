import unittest
from unittest.mock import patch
import contextlib
import io
import json
import sys
import tempfile
import sqlite3
from pathlib import Path

from supreme_segment_model import fit_boundary, predict_catalog, load_observations, main
from query_supreme_lines import _as_of


def scope(sid, first, tier=32, expanded=False):
    return dict(id=sid, name=str(sid), mergeSize=tier, bid=10000+sid*32,
                eid=10000+sid*32+tier-1, sourceRegionIds=[sid],
                sequenceKey='test', firstMountain=first, lastMountain=first,
                originMountain=1, expanded=expanded)


def observation(sid, grade, power, latest=None):
    return dict(scopeId=sid, grade=grade, anchorPower=power,
                latestPower=power if latest is None else latest,
                latestAt='2026-11-12 00:00:00', anchorAt='2026-11-01 00:00:00',
                recentPower=power, recentAt='2026-11-02 00:00:00')


class SegmentModelTests(unittest.TestCase):
    def test_forecast_preserves_current_scope_geometry_for_downstream_planning(self):
        current = scope(407, 40)
        result = predict_catalog([current],
            [observation(407, 3, 100), observation(407, 4, 120)],
            '2026-11-13T10:00:00+08:00')
        identity = result['byScope']['407']['scope']
        for key in ('id', 'name', 'mergeSize', 'sequenceKey', 'bid', 'eid'):
            self.assertEqual(identity.get(key), current[key], key)

    def test_one_per_class_identifies_a_boundary_without_an_eight_person_gate(self):
        result = fit_boundary([(3, 100), (4, 120)])
        self.assertEqual(result['power'], 110)
        self.assertEqual(result['peakCount'], 1)
        self.assertEqual(result['supremeCount'], 1)

    def test_overlapping_and_wide_boundaries_produce_predictions_and_diagnostics(self):
        self.assertIsNotNone(fit_boundary([(3, 200), (4, 100)])['power'])
        self.assertIsNotNone(fit_boundary([(3, 10), (4, 1000)])['power'])

    def test_segment_audit_records_anomalies_without_removing_predictions(self):
        result=predict_catalog([scope(1,1)],
            [observation(1,3,10),observation(1,4,1000)],'2026-11-12T12:00:00+08:00')
        self.assertEqual(result['byScope']['1']['today']['status'],'estimated')
        self.assertIn('today_range_too_wide',[f['code'] for f in result['segments'][0].get('auditFlags',[])])

    def test_three_supremes_share_the_segment_without_a_local_whitelist(self):
        regs = [scope(405, 30), scope(406, 32)]
        rows = [observation(405, 3, 100), observation(405, 4, 120),
                observation(405, 4, 130), observation(405, 4, 140)]
        result = predict_catalog(regs, rows, '2026-11-12T12:00:00+08:00')
        self.assertEqual(len(result['byScope']), 2)
        self.assertEqual(result['byScope']['405']['today']['power'], '110')
        self.assertEqual(result['byScope']['406']['today']['power'], '110')
        self.assertEqual(result['byScope']['405']['nextMonth']['status'], 'estimated')

    def test_empty_segment_borrows_same_tier_in_same_sequence(self):
        result = predict_catalog([scope(1, 1), scope(2, 120)],
            [observation(1, 3, 100), observation(1, 4, 120)], '2026-11-12T12:00:00+08:00')
        self.assertEqual(result['byScope']['2']['today']['power'], '110')
        self.assertIn('borrowed_same_tier', result['byScope']['2']['model']['flags'])

    def test_noncontiguous_scopes_do_not_need_a_minimum_run_or_supporting_scope_count(self):
        result = predict_catalog([scope(1, 1), scope(3, 80)],
            [observation(1, 3, 100), observation(1, 4, 120)], '2026-11-12T12:00:00+08:00')
        for sid in ('1', '3'):
            self.assertEqual(result['byScope'][sid]['today']['power'], '110')
            self.assertEqual(result['byScope'][sid]['nextMonth']['power'], '110')
            self.assertIn('physical_gap', result['byScope'][sid]['model']['flags'])

    def test_missing_tier_is_predicted_by_a_learned_tier_relationship(self):
        result=predict_catalog([scope(1,1),scope(2,1,tier=16),scope(3,1,tier=8)],
            [observation(1,3,100),observation(1,4,120),observation(2,3,50),observation(2,4,60)],
            '2026-11-12T12:00:00+08:00')
        self.assertEqual(result['byScope']['3']['today']['power'],'28')
        self.assertIn('tier_regression',result['byScope']['3']['model']['flags'])

    def test_unlabelled_tier_uses_observed_power_scale_instead_of_tier_extrapolation(self):
        result=predict_catalog([scope(1,1),scope(2,1,tier=16),scope(3,1,tier=1)],
            [observation(1,3,100),observation(1,4,120),observation(2,3,50),observation(2,4,60)],
            '2026-11-12T12:00:00+08:00',power_scales={1:200,2:100,3:80})
        self.assertEqual(result['byScope']['3']['today']['power'],'44')
        self.assertIn('power_distribution_transfer',result['byScope']['3']['model']['flags'])

    def test_single_class_segment_uses_a_reference_instead_of_abstaining(self):
        result=predict_catalog([scope(1,1),scope(2,120)],
            [observation(1,3,100),observation(1,4,120),observation(2,3,105)],
            '2026-11-12T12:00:00+08:00')
        self.assertEqual(result['byScope']['2']['today']['power'],'110')

    def test_expansion_does_not_train_new_tier_on_its_old_labels(self):
        result = predict_catalog([scope(1, 1), scope(2, 120, expanded=True)],
            [observation(1, 3, 100), observation(1, 4, 120),
             observation(2, 3, 10000), observation(2, 4, 12000)], '2026-11-12T12:00:00+08:00')
        self.assertEqual(result['byScope']['2']['today']['power'], '110')
        self.assertIn('expanded_scope', result['byScope']['2']['model']['flags'])

    def test_growth_is_estimated_from_observed_changes_without_minimum_count(self):
        result = predict_catalog([scope(1, 1)],
            [observation(1, 3, 100, 110), observation(1, 4, 120, 132)], '2026-11-12T00:00:00+08:00')
        line = result['byScope']['1']
        self.assertEqual(line['today']['power'], '121')
        self.assertGreater(int(line['nextMonth']['power']), 121)

    def test_no_cross_sequence_borrowing_or_synthetic_zero_predictions(self):
        other = {**scope(2, 1), 'sequenceKey': 'other'}
        result = predict_catalog([scope(1, 1), other],
            [observation(1, 3, 100), observation(1, 4, 120)], '2026-11-12T12:00:00+08:00')
        self.assertIsNone(result['byScope']['2']['today']['power'])

    def test_yesterdays_observation_is_extrapolated_and_its_date_is_preserved(self):
        rows = [observation(1, 3, 100), observation(1, 4, 120)]
        for row in rows:
            row['latestAt'] = '2026-11-11 00:00:00'
        result = predict_catalog([scope(1, 1)], rows, '2026-11-12T12:00:00+08:00')
        self.assertEqual(result['byScope']['1']['today']['status'], 'estimated')
        self.assertEqual(result['byScope']['1']['latestPowerAt'], '2026-11-11 00:00:00')

    def test_optional_query_timeout_preserves_the_default_and_allows_a_longer_readonly_query(self):
        with tempfile.TemporaryDirectory() as folder:
            file = Path(folder) / 'timeout.sqlite3'
            conn = sqlite3.connect(file)
            conn.executescript('''
              create table member_monthly_ratings(region_id integer,union_id text,player_id text,rate integer,rating_month text,source text,first_success_at text);
              create table member_daily_history(player_id text,region_id integer,union_id text,recorded_day text,recorded_at text,server_id integer,fight_power text);
            ''')
            conn.executemany('insert into member_monthly_ratings values(?,?,?,?,?,?,?)', [
                (1, 'u', str(player), 4, '2026-11', 'game', '2026-11-01 00:00:00')
                for player in range(4000)
            ])
            conn.commit()
            conn.close()
            before = file.read_bytes()
            now = _as_of('2026-11-12T12:00:00+08:00')
            # First clock read sets the deadline; the progress handler then sees 121s.
            clock_calls = []
            def clock():
                clock_calls.append(None)
                return 0 if len(clock_calls) == 1 else 121
            with patch('supreme_segment_model.time.monotonic', side_effect=clock):
                with self.assertRaisesRegex(sqlite3.OperationalError, 'interrupted'):
                    load_observations(file, [scope(1, 1)], now)
            self.assertGreater(len(clock_calls), 1)
            clock_calls.clear()
            with patch('supreme_segment_model.time.monotonic', side_effect=clock):
                self.assertEqual(load_observations(file, [scope(1, 1)], now,
                                                   query_timeout_seconds=3600), [])
            self.assertGreater(len(clock_calls), 1)
            self.assertEqual(file.read_bytes(), before)

    def test_cli_keeps_the_120_second_default_and_passes_explicit_timeout_without_changing_math(self):
        with tempfile.TemporaryDirectory() as folder:
            catalog = Path(folder) / 'catalog.json'
            catalog.write_text(json.dumps({'regions': []}), encoding='utf-8')
            for extra, expected in [([], 120), (['--query-timeout-seconds', '1'], 1),
                                    (['--query-timeout-seconds', '3600'], 3600),
                                    (['--query-timeout-seconds', '86400'], 86400)]:
                with (
                    self.subTest(extra=extra),
                    patch.object(sys, 'argv', ['supreme_segment_model.py', '--db-path', 'fixture.sqlite3',
                                              '--catalog-path', str(catalog), '--as-of',
                                              '2026-11-12T12:00:00+08:00', *extra]),
                    patch('supreme_segment_model.load_observations', return_value=[]) as loader,
                    patch('supreme_segment_model.load_scope_power_scales', return_value={}),
                    patch('supreme_segment_model.predict_catalog', return_value={'fixture': True}) as predictor,
                    contextlib.redirect_stdout(io.StringIO()) as output,
                ):
                    main()
                    loader.assert_called_once_with('fixture.sqlite3', [],
                        _as_of('2026-11-12T12:00:00+08:00'), query_timeout_seconds=expected)
                    predictor.assert_called_once_with([], [], _as_of('2026-11-12T12:00:00+08:00'), power_scales={})
                    self.assertEqual(json.loads(output.getvalue()), {'fixture': True})

    def test_cli_rejects_invalid_timeout_before_reading_catalog_or_database(self):
        for value in ('0', '-1', '86401', '1.5', 'nan'):
            with (
                self.subTest(value=value),
                patch.object(sys, 'argv', ['supreme_segment_model.py', '--db-path', 'missing.sqlite3',
                                          '--catalog-path', 'missing.json', '--as-of',
                                          '2026-11-12T12:00:00+08:00', '--query-timeout-seconds', value]),
                patch('supreme_segment_model.load_observations') as loader,
                contextlib.redirect_stderr(io.StringIO()),
            ):
                with self.assertRaises(SystemExit) as error:
                    main()
                self.assertEqual(error.exception.code, 2)
                loader.assert_not_called()

    def test_boundary_is_fitted_on_latest_observed_powers_not_scaled_anchor(self):
        rows = []
        for grade, anchor_power, latest_power, recent_power in (
            (3, 100, 150, 140),
            (4, 200, 240, 230),
        ):
            rows.append(dict(
                scopeId=1, grade=grade, anchorPower=anchor_power, latestPower=latest_power,
                latestAt='2026-11-12 00:00:00', anchorAt='2026-11-01 00:00:00',
                recentPower=recent_power, recentAt='2026-11-09 00:00:00',
            ))
        result = predict_catalog([scope(1, 1)], rows, '2026-11-12T00:00:00+08:00')
        line = result['byScope']['1']
        expected = fit_boundary([(3, 150), (4, 240)])['power']
        self.assertEqual(line['today']['power'], str(expected))
        center = int(line['today']['power'])
        self.assertLessEqual(int(line['today']['range']['lower']), center)
        self.assertGreaterEqual(int(line['today']['range']['upper']), center)
        self.assertGreater(int(line['nextMonth']['power']), center)

    def test_loader_uses_monthly_labels_and_same_identity_without_writing_database(self):
        with tempfile.TemporaryDirectory() as folder:
            file=Path(folder)/'history.sqlite3'; conn=sqlite3.connect(file)
            conn.executescript('''
              create table member_monthly_ratings(region_id integer,union_id text,player_id text,rate integer,rating_month text,source text,first_success_at text);
              create table member_daily_history(player_id text,region_id integer,union_id text,recorded_day text,recorded_at text,server_id integer,fight_power text);
              create index idx_member_daily_player on member_daily_history(player_id,recorded_day);
            ''')
            conn.execute("insert into member_monthly_ratings values(1,'u','p',4,'2026-11','game','2026-11-09 00:00:00')")
            conn.executemany('insert into member_daily_history values(?,?,?,?,?,?,?)',[
              ('p',1,'u','2026-10-31','2026-10-31 00:00:00',10032,'120'),
              ('p',1,'u','2026-11-12','2026-11-12 00:00:00',10032,'132'),
              ('p',1,'wrong','2026-11-12','2026-11-12 01:00:00',10032,'999999'),
              ('p',1,'u','2026-11-13','2026-11-13 00:00:00',10032,'999999')])
            conn.commit();conn.close();before=file.read_bytes()
            rows=load_observations(file,[scope(1,1)],_as_of('2026-11-12T12:00:00+08:00'))
            self.assertEqual(len(rows),1)
            self.assertEqual(rows[0]['grade'],4)
            self.assertEqual(rows[0]['anchorPower'],120)
            self.assertEqual(rows[0]['latestPower'],132)
            self.assertEqual(file.read_bytes(),before)


if __name__ == '__main__':
    unittest.main()
