import importlib.util
import json
import pathlib
import tempfile
import unittest

from openpyxl import load_workbook


SCRIPT = pathlib.Path(__file__).with_name('export_jiuyou_match_table.py')
spec = importlib.util.spec_from_file_location('export_jiuyou_match_table', SCRIPT)
assert spec and spec.loader
exporter = importlib.util.module_from_spec(spec)
spec.loader.exec_module(exporter)


def capture(half: str, zone: int = 1, week_index: int = 2, score: int | None = 88) -> dict:
    return {
        'eventMonth': '2026-08',
        'weekIndex': week_index,
        'zone': zone,
        'half': half,
        'groups': [{
            'gameType': 2,
            'groupId': 100001 if half == 'upper' else 200001,
            'groupLabel': '神威A',
            'tier': 'divine',
            'alliances': [{
                'seedRank': 1,
                'name': '无极',
                'power': '123000000000000',
                'score': score,
                'unionId': '3111907704',
            }],
        }],
    }


def payload(*captures: dict) -> dict:
    first = captures[0]
    return {
        'eventMonth': first['eventMonth'],
        'weekIndex': first['weekIndex'],
        'zone': first['zone'],
        'halves': [
            {'half': item['half'], 'groups': item['groups']}
            for item in captures
        ],
    }

class JiuyouMatchTableExportTests(unittest.TestCase):
    def test_single_half_workbook_contains_only_display_columns(self):
        with tempfile.TemporaryDirectory() as directory:
            output = pathlib.Path(directory) / 'upper.xlsx'
            exporter.write_match_table(payload(capture('upper')), output)
            workbook = load_workbook(output, read_only=True, data_only=True)
            try:
                self.assertEqual(workbook.sheetnames, ['对阵表'])
                values = [cell for row in workbook['对阵表'].iter_rows(values_only=True) for cell in row if cell]
                self.assertIn('序', values)
                self.assertIn('妖盟（妖力）', values)
                self.assertIn('积分', values)
                self.assertIn('无极（123万亿）', values)
                serialized = json.dumps(values, ensure_ascii=False)
                self.assertNotIn('3111907704', serialized)
                self.assertNotIn('100001', serialized)
            finally:
                workbook.close()

    def test_zone_export_requires_matching_upper_and_lower_captures(self):
        with tempfile.TemporaryDirectory() as directory:
            output = pathlib.Path(directory) / 'zone.xlsx'
            exporter.write_match_table(payload(capture('upper'), capture('lower')), output)
            workbook = load_workbook(output, read_only=True, data_only=True)
            try:
                values = [cell for row in workbook['对阵表'].iter_rows(values_only=True) for cell in row if cell]
                self.assertIn('上半区', values)
                self.assertIn('下半区', values)
            finally:
                workbook.close()

    def test_missing_power_or_score_is_rejected_instead_of_written_as_zero(self):
        incomplete = capture('upper')
        incomplete['groups'][0]['alliances'][0]['power'] = None
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaises(exporter.MatchTableExportError):
                exporter.write_match_table(payload(incomplete), pathlib.Path(directory) / 'bad.xlsx')

    def test_first_week_missing_score_is_written_as_zero(self):
        with tempfile.TemporaryDirectory() as directory:
            output = pathlib.Path(directory) / 'first-week.xlsx'
            exporter.write_match_table(payload(capture('upper', week_index=1, score=None)), output)
            workbook = load_workbook(output, read_only=True, data_only=True)
            try:
                self.assertEqual(workbook['对阵表']['C7'].value, 0)
            finally:
                workbook.close()

    def test_later_week_missing_score_is_rejected(self):
        with tempfile.TemporaryDirectory() as directory:
            output = pathlib.Path(directory) / 'later-week.xlsx'
            with self.assertRaises(exporter.MatchTableExportError):
                exporter.write_match_table(payload(capture('upper', week_index=2, score=None)), output)


if __name__ == '__main__':
    unittest.main()
