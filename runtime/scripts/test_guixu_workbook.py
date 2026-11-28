from __future__ import annotations

import pathlib
import tempfile
import unittest

from openpyxl import load_workbook

import guixu_workbook


def build_fixture_alliances() -> list[dict]:
    """Offline-only 16-alliance fixture shared by workbook/API acceptance tests."""
    alliances = []
    for index in range(16):
        union_id = 9_007_199_254_740_993 + index
        name = "=1+1" if index in (0, 1) else f"联/盟:{index}"
        player_id = 9_007_199_254_740_993_123 + index
        fight_value = 9_007_199_254_740_993_999 if index == 0 else (0 if index == 1 else 100 + index)
        member = {
            "playerId": player_id,
            "nickName": "=HYPERLINK(\"https://example.invalid\",\"x\")" if index == 0 else f"成员{index}",
            "fightValue": fight_value,
            "exp": 0 if index == 1 else None,
            "exploit": 0,
            "position": 0,
            "isCommander": 0,
            "serverId": 311000 + index,
            "region": "=1+2" if index == 0 else "测试区",
            "reviveItemNum": 0 if index == 1 else None,
            "reviveCount": 0 if index == 1 else None,
            "freeReviveCount": 0 if index == 1 else None,
            "petLv": None,
            "seasonExp": None,
            "bodyFightValues": ["900719925474099312345"] if index == 0 else [],
        }
        alliances.append({"unionId": union_id, "name": name, "members": [member]})
    return alliances


class GuixuWorkbookTests(unittest.TestCase):
    def test_builds_17_sheets_rank_zero_large_exact_values_and_missing_cells(self) -> None:
        alliances = build_fixture_alliances()
        with tempfile.TemporaryDirectory() as tmp:
            out = pathlib.Path(tmp) / "result.xlsx"
            summaries = guixu_workbook.build_workbook(out, alliances)
            workbook = load_workbook(out, read_only=False, data_only=False)
            try:
                self.assertEqual(len(workbook.sheetnames), 17)
                summary = workbook["汇总"]
                self.assertEqual(summary.cell(1, 1).value, "排名")
                self.assertEqual(summary.cell(2, 1).value, 1)
                self.assertEqual(summary.cell(2, 3).value, str(alliances[0]["unionId"]))
                self.assertEqual(summary.cell(2, 5).value, str(alliances[0]["members"][0]["fightValue"]))
                self.assertEqual(summary.cell(2, 5).data_type, "s")
                self.assertEqual(summaries[0]["totalPower"], str(alliances[0]["members"][0]["fightValue"]))
                zero_union_id = str(alliances[1]["unionId"])
                zero_summary = next(row for row in summary.iter_rows(min_row=2, values_only=True) if row[2] == zero_union_id)
                self.assertEqual(zero_summary[4], 0)

                ranked_sheet = workbook.worksheets[1]
                self.assertEqual(ranked_sheet.cell(2, 1).value, "playerId")
                self.assertEqual(ranked_sheet.cell(3, 1).value, str(alliances[0]["members"][0]["playerId"]))
                self.assertEqual(ranked_sheet.cell(3, 1).data_type, "s")
                self.assertEqual(ranked_sheet.cell(3, 2).data_type, "s")
                self.assertEqual(ranked_sheet.cell(3, 2).value, alliances[0]["members"][0]["nickName"])
                self.assertNotEqual(ranked_sheet.cell(3, 2).data_type, "f")
                self.assertEqual(ranked_sheet.cell(3, 13).data_type, "s")
                self.assertEqual(ranked_sheet.cell(3, 13).value, "=1+2")
                self.assertIsNone(ranked_sheet.cell(3, 5).value)
                self.assertIsNone(ranked_sheet.cell(3, 14).value)
                self.assertEqual(ranked_sheet.cell(3, 15).value, "900719925474099312345")
                self.assertEqual(ranked_sheet.cell(2, 16).value, "归墟等级")
                self.assertIsNone(ranked_sheet.cell(3, 16).value)

                zero_sheet = next(ws for ws in workbook.worksheets[1:] if ws.cell(3, 2).value == "成员1")
                self.assertEqual(zero_sheet.cell(3, 3).value, 0)
                self.assertEqual(zero_sheet.cell(3, 4).value, 0)
                self.assertEqual(zero_sheet.cell(3, 5).value, 0)
                self.assertEqual(zero_sheet.cell(3, 6).value, 0)
                self.assertEqual(zero_sheet.cell(3, 7).value, 0)
                self.assertEqual(zero_sheet.cell(3, 5).data_type, "n")
                self.assertEqual(zero_sheet.cell(3, 16).value, 1)
                self.assertEqual(zero_sheet.cell(3, 16).data_type, "n")
            finally:
                workbook.close()

    def test_level_column_uses_member_exp_and_respects_model_specific_bounds(self) -> None:
        alliances = build_fixture_alliances()
        alliances[2]["members"][0].update(exp="718842", seasonExp=735801, guixuLevel=999)
        alliances[3]["members"][0].update(exp=718843)
        alliances[4]["members"][0].update(exp=889629522)
        alliances[5]["members"][0].update(exp=1896330800)
        alliances[6]["members"][0].update(exp=1897622726)
        alliances[7]["members"][0].update(seasonExp=718843, guixuLevel=85)
        with tempfile.TemporaryDirectory() as tmp:
            for kwargs, expected in (
                ({}, [84, 85, None, None, None, None]),
                ({"level_model": 1}, [84, 85, 1201, 2000, None, None]),
            ):
                with self.subTest(kwargs=kwargs):
                    out = pathlib.Path(tmp) / "levels.xlsx"
                    guixu_workbook.build_workbook(out, alliances, **kwargs)
                    workbook = load_workbook(out, read_only=True, data_only=True)
                    try:
                        members = [
                            next(sheet.iter_rows(min_row=3, max_row=3, min_col=1, max_col=16, values_only=True))
                            for sheet in workbook.worksheets[1:]
                        ]
                        by_name = {row[1]: row for row in members}
                        self.assertEqual([by_name[f"成员{i}"][15] for i in range(2, 8)], expected)
                        self.assertEqual(by_name["成员2"][3], 718842)
                        self.assertEqual(by_name["成员2"][13], 735801)
                    finally:
                        workbook.close()

    def test_duplicate_alliance_names_get_uid_sheet_suffix_and_invalid_names_are_sanitized(self) -> None:
        alliances = build_fixture_alliances()
        alliances[1]["name"] = alliances[0]["name"]
        alliances[2]["name"] = "bad/name?*[]:\\"
        with tempfile.TemporaryDirectory() as tmp:
            out = pathlib.Path(tmp) / "same.xlsx"
            guixu_workbook.build_workbook(out, alliances)
            workbook = load_workbook(out, read_only=True, data_only=True)
            try:
                names = workbook.sheetnames[1:]
                self.assertEqual(len(names), 16)
                self.assertTrue(any(str(alliances[0]["unionId"]) in name for name in names))
                self.assertTrue(any(str(alliances[1]["unionId"]) in name for name in names))
                self.assertFalse(any(char in name for name in names for char in ":\\/?*[]"))
                self.assertEqual(len(set(names)), 16)
            finally:
                workbook.close()

    def test_rejects_incomplete_duplicate_ids_or_noninteger_power(self) -> None:
        fixture = build_fixture_alliances()
        with self.assertRaises(guixu_workbook.WorkbookDataError):
            guixu_workbook.normalize_alliances(fixture[:15])
        duplicate = build_fixture_alliances()
        duplicate[1]["unionId"] = duplicate[0]["unionId"]
        with self.assertRaises(guixu_workbook.WorkbookDataError):
            guixu_workbook.normalize_alliances(duplicate)
        duplicate = build_fixture_alliances()
        duplicate[1]["members"][0]["playerId"] = duplicate[0]["members"][0]["playerId"]
        with self.assertRaises(guixu_workbook.WorkbookDataError):
            guixu_workbook.normalize_alliances(duplicate)
        invalid = build_fixture_alliances()
        invalid[0]["members"][0]["fightValue"] = "1.0"
        with self.assertRaises(guixu_workbook.WorkbookDataError):
            guixu_workbook.normalize_alliances(invalid)


if __name__ == "__main__":
    unittest.main()
