"""Synthetic policy contracts; no production model or player fixtures."""
import copy
import importlib
import unittest


def bundle():
    return {'schemaVersion': 1, 'version': 'synthetic-v1', 'status': 'validated',
            'enabled': True, 'eligibleForPlanner': True, 'source': 'site-only',
            'scopeKeys': ['synthetic-scope'],
            'approval': {'confirmed': True, 'at': '2026-10-02T00:00:00+08:00'},
            'validation': {'trainEnd': '2026-08-31', 'testStart': '2026-09-01',
                           'testEnd': '2026-09-30', 'reportSha256': 'a'*64},
            'growth': {'kind': 'exact-day-power-bands-v1', 'bands': [
                {'lower': '0', 'upper': '9999999999999999999999999999999999999999',
                 'factors': {str(d): '1.10' for d in range(1, 32)}}]},
            'rating': {'kind': 'explicit-rank-prefixes-v1', 'prefixes': [1, 2, 3, 4]},
            'rules': {'version': 'synthetic-rule-v1', 'baseQuotas': [1, 1, 1, 1],
                      'cloudRetirement': True, 'settlement': 'month-first'}}


class LocalPolicyTests(unittest.TestCase):
    def module(self):
        return importlib.import_module('planner_local_policies')

    def test_candidate_cannot_be_promoted_by_presence_or_first_position(self):
        b=bundle(); b.update(status='candidate', enabled=False, eligibleForPlanner=False)
        with self.assertRaises(ValueError): self.module().LocalPolicies(b, '2026-11-03', 'synthetic-scope', 1.5)

    def test_future_validation_or_wrong_scope_is_rejected(self):
        for key in ('scope','time'):
            b=bundle()
            if key=='time': b['validation']['testEnd']='2026-12-01'
            with self.subTest(key=key), self.assertRaises(ValueError):
                self.module().LocalPolicies(b, '2026-11-03', 'other' if key=='scope' else 'synthetic-scope', 1.5)

    def test_global_wildcard_scope_bundle_applies_to_any_scope(self):
        b=bundle(); b['scopeKeys']=['*']
        p=self.module().LocalPolicies(b, '2026-11-03', 'any-scope', 1.5)
        self.assertEqual(p.grow('1000000', 30), '1100000')

    def test_hold_is_user_default_not_normal_population_growth(self):
        p=self.module().LocalPolicies(bundle(), '2026-11-03', 'synthetic-scope', 1.5)
        self.assertEqual(p.hold('1000000', 30), '1015000')
        self.assertEqual(p.grow('1000000', 30), '1100000')
        self.assertEqual(p.hold('1000000', 31), '1015500')

    def test_hold_override_and_large_integer_remain_exact(self):
        p=self.module().LocalPolicies(bundle(), '2026-11-03', 'synthetic-scope', 2)
        self.assertEqual(p.hold('9007199254740993123',30), '9187343239835812985')

    def test_no_day_or_power_range_extrapolation(self):
        b=bundle(); b['growth']['bands'][0]['upper']='100'
        p=self.module().LocalPolicies(b, '2026-11-03', 'synthetic-scope', 1.5)
        for power,days in [('101',30),('50',32)]:
            with self.subTest(power=power,days=days), self.assertRaises(ValueError): p.grow(power,days)

    def test_rank_tie_keeps_all_possible_grades(self):
        p=self.module().LocalPolicies(bundle(), '2026-11-03', 'synthetic-scope', 1.5)
        r=p.forecast([{'id':'a','power':'100'},{'id':'b','power':'100'},{'id':'c','power':'50'}])
        self.assertEqual(r['byMember']['a'], [3,4])
        self.assertEqual(r['byMember']['b'], [3,4])
        self.assertEqual(r['byMember']['c'], [2])

    def test_middle_grades_follow_rank_not_absolute_power_or_guild_quota(self):
        p = self.module().LocalPolicies(bundle(), '2026-11-03', 'synthetic-scope', 1.5)
        for above, rate in [(1, 3), (2, 2), (3, 1)]:
            rows = [{'id': str(i), 'power': str(1000 + i)} for i in range(above)]
            rows += [{'id': 'moving', 'power': '999'}, {'id': 'last', 'power': '1'}]
            self.assertEqual(p.forecast(rows)['byMember']['moving'], [rate])
        tied = [{'id': str(i), 'power': '999'} for i in range(5)]
        self.assertEqual(p.forecast(tied)['byMember']['0'], [0, 1, 2, 3, 4])

    def test_missing_rules_do_not_inherit_legacy_base_quota(self):
        b=bundle(); del b['rules']['baseQuotas']
        with self.assertRaises(ValueError): self.module().LocalPolicies(b, '2026-11-03', 'synthetic-scope', 1.5)

    def test_decline_is_not_silently_clamped_into_growth(self):
        b=bundle(); b['growth']['bands'][0]['factors']['30']='0.9'
        with self.assertRaises(ValueError): self.module().LocalPolicies(b, '2026-11-03', 'synthetic-scope', 1.5)

    def test_approval_day_uses_the_site_timezone_not_the_timestamp_text(self):
        b=bundle(); b['approval']['at']='2026-11-03T23:00:00-10:00'
        with self.assertRaises(ValueError): self.module().LocalPolicies(b,'2026-11-03','synthetic-scope',1.5)

    def test_rules_version_is_a_bounded_identifier(self):
        b=bundle(); b['rules']['version']='x'*81
        with self.assertRaises(ValueError): self.module().LocalPolicies(b,'2026-11-03','synthetic-scope',1.5)
