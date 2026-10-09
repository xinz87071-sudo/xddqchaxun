from __future__ import annotations

import io
import json
import re
import sys
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.worksheet.worksheet import Worksheet

GUILD_HEADERS = [
    '排名', '角色名', '评级', '战力', '等级', '增伤', '减伤', '强疗', '弱疗', '强灵', '弱灵',
    '格挡', '抗格挡', '破甲', '抗破甲',
]
SUMMARY_HEADERS = ['跨区', '妖盟', *GUILD_HEADERS]
RATE_LABELS = {4: '至尊', 3: '巅峰', 2: '精锐', 1: '逍遥', 0: '云游'}
HEADER_FILL = PatternFill('solid', fgColor='1D4E3A')
HEADER_FONT = Font(color='FFFFFF', bold=True)
THIN_BORDER = Border(
    left=Side(style='thin', color='CBD5D0'),
    right=Side(style='thin', color='CBD5D0'),
    top=Side(style='thin', color='CBD5D0'),
    bottom=Side(style='thin', color='CBD5D0'),
)
INVALID_SHEET_CHARS = re.compile(r'[\\/*?:\[\]]')
POWER_UNITS = {
    '': Decimal('1'),
    '万': Decimal('10000'),
    '亿': Decimal('100000000'),
    '万亿': Decimal('1000000000000'),
    '兆': Decimal('1000000000000'),
    '京': Decimal('10000000000000000'),
}


def as_int(value: Any, default: int = 0) -> int:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return default


def power_text(value: Any) -> str:
    text = str(value if value is not None else '0').strip()
    if not re.fullmatch(r'-?\d+', text):
        return text or '0'
    try:
        raw = Decimal(text)
    except InvalidOperation:
        return text
    for divisor, unit in ((Decimal('1000000000000'), '万亿'), (Decimal('100000000'), '亿'), (Decimal('10000'), '万')):
        if abs(raw) >= divisor:
            scaled = (raw / divisor).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP)
            return f'{scaled:.2f}'.rstrip('0').rstrip('.') + unit
    return str(int(raw))


def power_sort_key(member: dict[str, Any]) -> tuple[int, Decimal]:
    text = str(member.get('power') if member.get('power') is not None else '0').strip().replace(',', '')
    match = re.fullmatch(r'(-?\d+(?:\.\d+)?)(京|万亿|兆|亿|万)?', text)
    if not match:
        return (0, Decimal('0'))
    try:
        return (1, Decimal(match.group(1)) * POWER_UNITS.get(match.group(2) or '', Decimal('1')))
    except InvalidOperation:
        return (0, Decimal('0'))


def rate_label(value: Any) -> str:
    # Missing/expired ratings are blank, not the explicit legal game rate 0.
    if isinstance(value, bool) or value is None:
        return ''
    text = str(value).strip()
    return RATE_LABELS[int(text)] if text in {'0', '1', '2', '3', '4'} else ''


def attr_text(value: Any) -> str:
    try:
        percent = (Decimal(str(value)) / Decimal('10')).quantize(Decimal('0.1'), rounding=ROUND_HALF_UP)
    except (InvalidOperation, TypeError, ValueError):
        percent = Decimal('0.0')
    return f'{percent:.1f}%'


def raw_attr_text(member: dict[str, Any], snake_case: str, camel_case: str) -> str:
    """Export the unscaled combat attribute as text; a missing value stays blank."""
    value = member[camel_case] if camel_case in member else member.get(snake_case)
    return '' if value is None or value == '' else str(value)


def member_cells(member: dict[str, Any], rank: int) -> list[Any]:
    return [
        rank,
        str(member.get('name') or f'成员{rank}'),
        rate_label(member.get('rate')),
        power_text(member.get('power')),
        as_int(member.get('level')),
        attr_text(member.get('damageBuff')),
        attr_text(member.get('damageReduction')),
        attr_text(member.get('strongHeal')),
        attr_text(member.get('weakHeal')),
        attr_text(member.get('strongSpirit')),
        attr_text(member.get('weakSpirit')),
        raw_attr_text(member, 'parry', 'parry'),
        raw_attr_text(member, 'reduce_parry', 'reduceParry'),
        raw_attr_text(member, 'breaking_armor', 'breakingArmor'),
        raw_attr_text(member, 'reduce_breaking_armor', 'reduceBreakingArmor'),
    ]


def safe_sheet_title(base: Any, used: set[str]) -> str:
    cleaned = INVALID_SHEET_CHARS.sub(' ', str(base or '妖盟')).strip() or '妖盟'
    cleaned = cleaned[:31]
    candidate = cleaned
    number = 2
    while candidate in used:
        suffix = f' ({number})'
        candidate = f'{cleaned[:31 - len(suffix)]}{suffix}'
        number += 1
    used.add(candidate)
    return candidate


def style_sheet(sheet: Worksheet, headers: list[str], widths: list[int]) -> None:
    sheet.freeze_panes = 'A2'
    sheet.auto_filter.ref = f'A1:{chr(64 + len(headers))}1'
    for index, cell in enumerate(sheet[1], start=1):
        cell.fill = HEADER_FILL
        cell.font = HEADER_FONT
        cell.alignment = Alignment(horizontal='center', vertical='center')
        cell.border = THIN_BORDER
        sheet.column_dimensions[chr(64 + index)].width = widths[index - 1]
    sheet.row_dimensions[1].height = 22
    for row in sheet.iter_rows(min_row=2, max_col=len(headers)):
        for cell in row:
            cell.border = THIN_BORDER
            cell.alignment = Alignment(vertical='center')


def build_workbook(manifest: dict[str, Any]) -> Workbook:
    workbook = Workbook()
    summary = workbook.active
    summary.title = '成员汇总'
    summary.append(SUMMARY_HEADERS)
    used_titles = {summary.title}
    summary_rows: list[tuple[tuple[int, Decimal], list[Any]]] = []

    for region in manifest.get('regions') or []:
        if not isinstance(region, dict):
            continue
        region_name = str(region.get('regionName') or f"跨区 {region.get('regionId', '')}").strip()
        for guild in region.get('guilds') or []:
            if not isinstance(guild, dict):
                continue
            guild_name = str(guild.get('name') or f"妖盟 {guild.get('unionId', '')}").strip()
            guild_sheet = workbook.create_sheet(safe_sheet_title(guild_name, used_titles))
            guild_sheet.append(GUILD_HEADERS)
            members = sorted(
                (member for member in guild.get('members') or [] if isinstance(member, dict)),
                key=power_sort_key,
                reverse=True,
            )
            for rank, member in enumerate(members, start=1):
                row = member_cells(member, rank)
                guild_sheet.append(row)
                summary_rows.append((power_sort_key(member), [region_name, guild_name, *row]))
            style_sheet(guild_sheet, GUILD_HEADERS, [8, 20, 10, 18, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10])

    for rank, (_, row) in enumerate(sorted(summary_rows, key=lambda item: item[0], reverse=True), start=1):
        row[2] = rank
        summary.append(row)
    style_sheet(summary, SUMMARY_HEADERS, [20, 20, 8, 20, 10, 18, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10, 10])
    return workbook


def main() -> int:
    try:
        manifest = json.loads(sys.stdin.buffer.read().decode('utf-8-sig'))
        if not isinstance(manifest, dict):
            raise ValueError('导出清单必须是 JSON 对象')
        output = io.BytesIO()
        build_workbook(manifest).save(output)
        sys.stdout.buffer.write(output.getvalue())
        return 0
    except Exception as error:
        print(f'生成跨服成员 Excel 失败：{error}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
