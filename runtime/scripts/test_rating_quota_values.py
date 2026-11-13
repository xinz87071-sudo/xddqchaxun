import datetime as dt
import json
import unittest

from rating_quota_values import collected_grade_values, reject_constant, strict_pairs, timestamp


class RatingQuotaValuesTests(unittest.TestCase):
    def row(self):
        return {'member_count': '65', 'grade_list': [
            {'rate': str(rate), 'limit': str(limit), 'current': str(current)}
            for rate, limit, current in zip((1, 2, 3, 4), (5, 5, 3, 0), (14, 13, 9, 5))
        ]}

    def test_digit_strings_are_normalized_in_rating_order_and_over_cap_is_valid(self):
        self.assertEqual(collected_grade_values(self.row()), ([0, 3, 5, 5], [5, 9, 13, 14]))

    def test_boolean_noninteger_negative_and_unbounded_values_are_rejected(self):
        for value in (True, False, 1.0, -1, 201, '3.0', ' 3', '-1', '２０１', None):
            with self.subTest(value=value):
                row = self.row()
                row['grade_list'][0]['limit'] = value
                self.assertIsNone(collected_grade_values(row))

    def test_missing_duplicate_grade_and_impossible_roster_are_rejected(self):
        row = self.row()
        row['grade_list'].pop()
        self.assertIsNone(collected_grade_values(row))
        row = self.row()
        row['grade_list'][0]['rate'] = '2'
        self.assertIsNone(collected_grade_values(row))
        row = self.row()
        row['member_count'] = 40
        self.assertIsNone(collected_grade_values(row))
        row = self.row()
        del row['grade_list'][0]['limit']
        self.assertIsNone(collected_grade_values(row))

    def test_evidence_json_rejects_duplicate_keys_and_nonfinite_numbers(self):
        for raw in ('{"limit":3,"limit":5}', '{"limit":NaN}', '{"limit":Infinity}', '{"limit":-Infinity}'):
            with self.subTest(raw=raw), self.assertRaises(ValueError):
                json.loads(raw, object_pairs_hook=strict_pairs, parse_constant=reject_constant)
        self.assertEqual(json.loads('{"limit":3}', object_pairs_hook=strict_pairs), {'limit': 3})

    def test_evidence_timestamp_uses_shanghai_for_both_naive_and_aware_values(self):
        expected = dt.datetime(2026, 11, 1, tzinfo=dt.timezone(dt.timedelta(hours=8)))
        self.assertEqual(timestamp('2026-11-01T00:00:00'), expected)
        self.assertEqual(timestamp('2026-10-31T16:00:00+00:00'), expected)
        for value in (None, 0, True, 'not-a-time'):
            with self.subTest(value=value), self.assertRaises(ValueError):
                timestamp(value)


if __name__ == '__main__':
    unittest.main()
