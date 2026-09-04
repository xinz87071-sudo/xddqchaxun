#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Build a display-only Jiuyou match table from sanitized capture data."""

from __future__ import annotations

import argparse
import json
import pathlib
import tempfile
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side


class MatchTableExportError(ValueError):
    """The supplied public capture payload cannot form a complete match table."""


THIN_BORDER = Border(
    left=Side(style='thin', color='D1D5DB'),
    right=Side(style='thin', color='D1D5DB'),
    top=Side(style='thin', color='D1D5DB'),
    bottom=Side(style='thin', color='D1D5DB'),
)


def half_label(half: str) -> str:
    return '上半区' if half == 'upper' else '下半区'


def power_text(raw: Any) -> str:
    if not isinstance(raw, str) or not raw.isdigit():
        raise MatchTableExportError('存在缺失妖力，无法导出对阵表')
    scaled_100 = (int(raw) * 100 + 500_000_000_000) // 1_000_000_000_000
    whole, fraction = divmod(scaled_100, 100)
    text = f'{whole}.{fraction:02d}'.rstrip('0').rstrip('.')
    return f'{text}万亿'


def required_score(value: Any, week_index: int) -> int:
    if value is None and week_index == 1:
        return 0
    if isinstance(value, bool):
        raise MatchTableExportError('存在缺失积分，无法导出对阵表')
    try:
        score = int(value)
    except (TypeError, ValueError) as error:
        raise MatchTableExportError('存在缺失积分，无法导出对阵表') from error
    if score < 0:
        raise MatchTableExportError('存在缺失积分，无法导出对阵表')
    return score


def normalize_payload(payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise MatchTableExportError('对阵表数据格式无效')
    event_month = str(payload.get('eventMonth') or '').strip()
    week_index = payload.get('weekIndex')
    zone = payload.get('zone')
    halves = payload.get('halves')
    if not event_month or not isinstance(week_index, int) or not isinstance(zone, int):
        raise MatchTableExportError('对阵表范围无效')
    if not isinstance(halves, list) or not halves:
        raise MatchTableExportError('缺少可导出的九幽分组')
    normalized_halves: list[dict[str, Any]] = []
    seen_halves: set[str] = set()
    for item in halves:
        if not isinstance(item, dict):
            raise MatchTableExportError('对阵表分组格式无效')
        half = str(item.get('half') or '')
        if half not in ('upper', 'lower') or half in seen_halves:
            raise MatchTableExportError('对阵表半区格式无效')
        seen_halves.add(half)
        groups = item.get('groups')
        if not isinstance(groups, list) or not groups:
            raise MatchTableExportError('缺少可导出的九幽分组')
        clean_groups: list[dict[str, Any]] = []
        for group in groups:
            if not isinstance(group, dict):
                raise MatchTableExportError('对阵表分组格式无效')
            label = str(group.get('groupLabel') or '').strip()
            alliances = group.get('alliances')
            if not label or not isinstance(alliances, list):
                raise MatchTableExportError('对阵表分组格式无效')
            clean_alliances: list[dict[str, Any]] = []
            for alliance in alliances:
                if not isinstance(alliance, dict):
                    raise MatchTableExportError('对阵表妖盟格式无效')
                name = str(alliance.get('name') or '').strip()
                rank = alliance.get('seedRank')
                if not name or not isinstance(rank, int) or rank < 1:
                    raise MatchTableExportError('存在缺失妖盟名或排名，无法导出对阵表')
                clean_alliances.append({
                    'seedRank': rank,
                    'name': name,
                    'powerText': power_text(alliance.get('power')),
                    'score': required_score(alliance.get('score'), week_index),
                })
            clean_groups.append({
                'groupLabel': label,
                'alliances': sorted(clean_alliances, key=lambda row: row['seedRank']),
            })
        normalized_halves.append({'half': half, 'groups': clean_groups})
    return {
        'eventMonth': event_month,
        'weekIndex': week_index,
        'zone': zone,
        'halves': normalized_halves,
    }


def write_group_block(sheet, start_row: int, groups: list[dict[str, Any]]) -> int:
    slots = (1, 5, 9, 13)
    for index, column in enumerate(slots):
        group = groups[index] if index < len(groups) else None
        sheet.merge_cells(start_row=start_row, start_column=column, end_row=start_row, end_column=column + 2)
        header = sheet.cell(start_row, column)
        header.value = group['groupLabel'] if group else ''
        header.font = Font(bold=True, color='111827', size=10)
        header.fill = PatternFill('solid', fgColor='FDE047' if group else 'F9FAFB')
        header.alignment = Alignment(horizontal='center')
        for cell in sheet[start_row][column - 1:column + 2]:
            cell.border = THIN_BORDER

        for offset, title in enumerate(('序', '妖盟（妖力）', '积分')):
            cell = sheet.cell(start_row + 1, column + offset, title)
            cell.font = Font(bold=True, color='92400E', size=9)
            cell.fill = PatternFill('solid', fgColor='FEF3C7')
            cell.border = THIN_BORDER
            cell.alignment = Alignment(horizontal='center')

        for row_offset in range(12):
            alliance = group['alliances'][row_offset] if group and row_offset < len(group['alliances']) else None
            values = (
                alliance['seedRank'] if alliance else None,
                f"{alliance['name']}（{alliance['powerText']}）" if alliance else '',
                alliance['score'] if alliance else None,
            )
            for value_offset, value in enumerate(values):
                cell = sheet.cell(start_row + 2 + row_offset, column + value_offset, value)
                cell.border = THIN_BORDER
                cell.font = Font(size=9)
                cell.alignment = Alignment(horizontal='center' if value_offset != 1 else 'left')
    return start_row + 15


def write_match_table(payload: Any, output_path: pathlib.Path | str) -> dict[str, Any]:
    data = normalize_payload(payload)
    path = pathlib.Path(output_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = '对阵表'
    sheet.sheet_view.showGridLines = False
    for column in (1, 5, 9, 13):
        sheet.column_dimensions[chr(64 + column)].width = 5.5
    for column in (2, 6, 10, 14):
        sheet.column_dimensions[chr(64 + column)].width = 34
    for column in (3, 7, 11, 15):
        sheet.column_dimensions[chr(64 + column)].width = 8
    for column in (4, 8, 12):
        sheet.column_dimensions[chr(64 + column)].width = 2

    sheet.merge_cells('A1:O1')
    title = sheet['A1']
    title.value = f"九幽对阵表 · {data['eventMonth']} 第{data['weekIndex']}周 · 第{data['zone']}战区"
    title.font = Font(bold=True, color='FFFFFF', size=16)
    title.fill = PatternFill('solid', fgColor='111827')
    title.alignment = Alignment(horizontal='center')

    row = 3
    for half in data['halves']:
        sheet.merge_cells(start_row=row, start_column=1, end_row=row, end_column=15)
        heading = sheet.cell(row, 1, half_label(half['half']))
        heading.font = Font(bold=True, color='111827', size=13)
        heading.fill = PatternFill('solid', fgColor='DBEAFE' if half['half'] == 'upper' else 'FCE7F3')
        heading.alignment = Alignment(horizontal='center')
        row += 2
        groups = half['groups']
        for offset in range(0, len(groups), 4):
            row = write_group_block(sheet, row, groups[offset:offset + 4])
        row += 1

    sheet.freeze_panes = 'A3'
    temp_path: pathlib.Path | None = None
    try:
        with tempfile.NamedTemporaryFile(delete=False, dir=path.parent, suffix='.xlsx') as handle:
            temp_path = pathlib.Path(handle.name)
        workbook.save(temp_path)
        temp_path.replace(path)
    finally:
        workbook.close()
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
    return {'halves': len(data['halves']), 'outputPath': str(path)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description='导出九幽展示对阵表')
    parser.add_argument('--input', required=True)
    parser.add_argument('--output', required=True)
    args = parser.parse_args(argv)
    payload = json.loads(pathlib.Path(args.input).read_text(encoding='utf-8'))
    write_match_table(payload, args.output)
    print(json.dumps({'ok': True, 'output': str(args.output)}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
