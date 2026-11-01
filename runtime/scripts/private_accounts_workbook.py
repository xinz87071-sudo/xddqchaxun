#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""私密跨服账号 XLSX 编辑表与运行 CSV 的同步工具。"""

from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import pathlib
import re
import tempfile
import time
from typing import Any, Iterable, Mapping

from openpyxl import Workbook, load_workbook
from openpyxl.utils import get_column_letter
from account_task_lock import storage_transaction


ROOT = pathlib.Path(__file__).resolve().parents[1]
DEFAULT_PRIVATE_CSV = ROOT / 'secrets' / 'cross_accounts.private.csv'
DEFAULT_REGIONS_FILE = ROOT.parent / '复刻' / 'samples' / 'regions.json'
PRIVATE_ACCOUNT_HEADER = [
    'account_id',
    'region_id',
    'cross_server_name',
    'server_range',
    'account',
    'password',
    'device_profile_id',
    'top_n',
    'login_material_path',
    'player_id',
    'token_status',
    'last_verified_at',
    'note',
]
WORKSHEET_TITLE = '跨服账号'
XML_10_ILLEGAL_CONTROL_CHARS_RE = re.compile(r'[\x00-\x08\x0B\x0C\x0E-\x1F]')
DEFAULT_COLUMN_WIDTHS = {
    'account_id': 28,
    'region_id': 12,
    'cross_server_name': 24,
    'server_range': 22,
    'account': 20,
    'password': 24,
    'device_profile_id': 26,
    'top_n': 10,
    'login_material_path': 42,
    'player_id': 18,
    'token_status': 14,
    'last_verified_at': 24,
    'note': 36,
}


def clean_text(value: Any) -> str:
    return '' if value is None else str(value).strip()


def sanitize_workbook_value(value: Any) -> Any:
    """Return an XLSX-safe copy without changing the source account value."""
    if isinstance(value, str):
        return XML_10_ILLEGAL_CONTROL_CHARS_RE.sub('', value)
    return value


def to_int(value: Any) -> int | None:
    try:
        if value is None or value == '':
            return None
        return int(value)
    except (TypeError, ValueError):
        return None


def server_range_start(value: Any) -> int | None:
    match = re.search(r'(\d{6,})\s*[-–]', clean_text(value))
    return int(match.group(1)) if match else None


def workbook_path_for_csv(
    private_csv: pathlib.Path | str,
    workbook_path: pathlib.Path | str | None = None,
) -> pathlib.Path:
    return pathlib.Path(workbook_path) if workbook_path else pathlib.Path(private_csv).with_suffix('.xlsx')


def sync_state_path_for_csv(private_csv: pathlib.Path | str) -> pathlib.Path:
    return pathlib.Path(private_csv).with_suffix('.sync-state.json')


def decode_csv_bytes(raw: bytes) -> str:
    try:
        return raw.decode('utf-8-sig')
    except UnicodeDecodeError:
        return raw.decode('gb18030')


def normalize_rows(rows: Iterable[Mapping[str, Any]], headers: Iterable[str] = PRIVATE_ACCOUNT_HEADER) -> list[dict[str, str]]:
    column_names = list(headers)
    return [
        {key: clean_text(row.get(key, '')) for key in column_names}
        for row in rows
    ]


def read_csv_rows(private_csv: pathlib.Path | str, headers: Iterable[str] = PRIVATE_ACCOUNT_HEADER) -> list[dict[str, str]]:
    path = pathlib.Path(private_csv)
    try:
        raw = path.read_bytes()
    except FileNotFoundError:
        return []
    reader = csv.DictReader(io.StringIO(decode_csv_bytes(raw), newline=''))
    known_headers = list(dict.fromkeys([*(reader.fieldnames or []), *headers]))
    return normalize_rows(reader, known_headers)


def load_region_sort_orders(regions_file: pathlib.Path | str | None) -> dict[int, int]:
    if not regions_file:
        return {}
    try:
        data = json.loads(pathlib.Path(regions_file).read_text(encoding='utf-8'))
    except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
        return {}
    if not isinstance(data, list):
        return {}
    result: dict[int, int] = {}
    for item in data:
        if not isinstance(item, Mapping):
            continue
        region_id = to_int(item.get('id'))
        if region_id is not None:
            result[region_id] = to_int(item.get('sort_order')) or region_id
    return result


def sort_rows(
    rows: Iterable[Mapping[str, Any]],
    headers: Iterable[str] = PRIVATE_ACCOUNT_HEADER,
    regions_file: pathlib.Path | str | None = DEFAULT_REGIONS_FILE,
) -> list[dict[str, str]]:
    normalized = normalize_rows(rows, headers)
    missing = 10**12
    return sorted(
        normalized,
        key=lambda row: (
            server_range_start(row.get('server_range')) or missing,
            to_int(row.get('region_id')) or missing,
            row.get('account_id', ''),
            row.get('account', ''),
        ),
    )


def write_csv_rows(
    private_csv: pathlib.Path | str,
    rows: Iterable[Mapping[str, Any]],
    headers: Iterable[str] = PRIVATE_ACCOUNT_HEADER,
    regions_file: pathlib.Path | str | None = DEFAULT_REGIONS_FILE,
) -> list[dict[str, str]]:
    path = pathlib.Path(private_csv)
    path.parent.mkdir(parents=True, exist_ok=True)
    column_names = list(headers)
    sorted_rows = sort_rows(rows, column_names, regions_file)
    with tempfile.NamedTemporaryFile('w', encoding='utf-8-sig', newline='', delete=False, dir=path.parent, suffix='.tmp') as handle:
        temp_path = pathlib.Path(handle.name)
        writer = csv.DictWriter(handle, fieldnames=column_names)
        writer.writeheader()
        writer.writerows(sorted_rows)
    temp_path.replace(path)
    return sorted_rows


def read_workbook_rows(workbook_path: pathlib.Path | str, headers: Iterable[str] = PRIVATE_ACCOUNT_HEADER) -> list[dict[str, str]]:
    path = pathlib.Path(workbook_path)
    workbook = load_workbook(path, read_only=True, data_only=False)
    try:
        sheet = workbook.active
        header_cells = next(sheet.iter_rows(min_row=1, max_row=1, values_only=True), ())
        indexes = {clean_text(value): index for index, value in enumerate(header_cells) if clean_text(value)}
        column_names = list(headers)
        missing_headers = [key for key in column_names if key not in indexes]
        if missing_headers:
            raise RuntimeError(f'私密 XLSX 缺少列：{", ".join(missing_headers)}')
        rows: list[dict[str, str]] = []
        for values in sheet.iter_rows(min_row=2, values_only=True):
            row = {
                key: clean_text(values[indexes[key]]) if indexes[key] < len(values) else ''
                for key in column_names
            }
            if any(row.values()):
                rows.append(row)
        return rows
    finally:
        workbook.close()


def prepare_workbook(workbook_path: pathlib.Path, headers: list[str]):
    if workbook_path.exists():
        workbook = load_workbook(workbook_path)
        sheet = workbook.active
    else:
        workbook = Workbook()
        sheet = workbook.active
        sheet.title = WORKSHEET_TITLE
        sheet.freeze_panes = 'A2'
    for index, header in enumerate(headers, start=1):
        cell = sheet.cell(row=1, column=index, value=header)
        cell.number_format = '@'
        letter = get_column_letter(index)
        if sheet.column_dimensions.get(letter) is None:
            sheet.column_dimensions[letter].width = DEFAULT_COLUMN_WIDTHS.get(header, 18)
    return workbook, sheet


def write_workbook_rows(
    workbook_path: pathlib.Path | str,
    rows: Iterable[Mapping[str, Any]],
    headers: Iterable[str] = PRIVATE_ACCOUNT_HEADER,
    regions_file: pathlib.Path | str | None = DEFAULT_REGIONS_FILE,
) -> list[dict[str, str]]:
    path = pathlib.Path(workbook_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    column_names = list(headers)
    sorted_rows = sort_rows(rows, column_names, regions_file)
    workbook, sheet = prepare_workbook(path, column_names)
    try:
        max_column = max(sheet.max_column, len(column_names))
        for row in sheet.iter_rows(min_row=2, max_row=sheet.max_row, max_col=max_column):
            for cell in row:
                cell.value = None
                cell.number_format = '@'
        for row_index, row in enumerate(sorted_rows, start=2):
            for column_index, key in enumerate(column_names, start=1):
                cell = sheet.cell(
                    row=row_index,
                    column=column_index,
                    value=sanitize_workbook_value(row[key]),
                )
                cell.number_format = '@'
        with tempfile.NamedTemporaryFile(delete=False, dir=path.parent, suffix='.xlsx') as handle:
            temp_path = pathlib.Path(handle.name)
        workbook.save(temp_path)
        temp_path.replace(path)
    finally:
        workbook.close()
    return sorted_rows


def workbook_fingerprint(workbook_path: pathlib.Path | str) -> str:
    return hashlib.sha256(pathlib.Path(workbook_path).read_bytes()).hexdigest()


def read_sync_state(private_csv: pathlib.Path | str) -> dict[str, Any]:
    path = sync_state_path_for_csv(private_csv)
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, json.JSONDecodeError, UnicodeDecodeError):
        return {}
    return data if isinstance(data, dict) else {}


def write_sync_state(private_csv: pathlib.Path | str, fingerprint: str) -> None:
    path = sync_state_path_for_csv(private_csv)
    path.parent.mkdir(parents=True, exist_ok=True)
    payload = {
        'version': 1,
        'workbookSha256': fingerprint,
        'updatedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
    }
    temp_path = path.with_suffix(path.suffix + '.tmp')
    temp_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
    temp_path.replace(path)


@storage_transaction(lambda b: pathlib.Path(b['private_csv']).parent)
def sync_csv_from_workbook(
    private_csv: pathlib.Path | str = DEFAULT_PRIVATE_CSV,
    headers: Iterable[str] = PRIVATE_ACCOUNT_HEADER,
    regions_file: pathlib.Path | str | None = DEFAULT_REGIONS_FILE,
    workbook_path: pathlib.Path | str | None = None,
) -> list[dict[str, str]]:
    path = pathlib.Path(private_csv)
    resolved_workbook_path = workbook_path_for_csv(path, workbook_path)
    if not resolved_workbook_path.exists():
        rows = read_csv_rows(path, headers)
        write_workbook_rows(resolved_workbook_path, rows, headers, regions_file)
        write_sync_state(path, workbook_fingerprint(resolved_workbook_path))
        return sort_rows(rows, headers, regions_file)
    fingerprint = workbook_fingerprint(resolved_workbook_path)
    state = read_sync_state(path)
    if state.get('workbookSha256') != fingerprint:
        rows = read_workbook_rows(resolved_workbook_path, headers)
        rows = write_csv_rows(path, rows, headers, regions_file)
        write_sync_state(path, fingerprint)
        return rows
    rows = read_csv_rows(path, headers)
    sorted_rows = sort_rows(rows, headers, regions_file)
    if rows != sorted_rows:
        write_csv_rows(path, sorted_rows, headers, regions_file)
    return sorted_rows


@storage_transaction(lambda b: pathlib.Path(b['private_csv']).parent)
def sync_workbook_from_csv(
    private_csv: pathlib.Path | str = DEFAULT_PRIVATE_CSV,
    headers: Iterable[str] = PRIVATE_ACCOUNT_HEADER,
    regions_file: pathlib.Path | str | None = DEFAULT_REGIONS_FILE,
    workbook_path: pathlib.Path | str | None = None,
) -> list[dict[str, str]]:
    path = pathlib.Path(private_csv)
    rows = read_csv_rows(path, headers)
    resolved_workbook_path = workbook_path_for_csv(path, workbook_path)
    rows = write_workbook_rows(resolved_workbook_path, rows, headers, regions_file)
    write_sync_state(path, workbook_fingerprint(resolved_workbook_path))
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description='同步私密跨服账号 XLSX 与运行 CSV')
    parser.add_argument('--csv', default=str(DEFAULT_PRIVATE_CSV))
    parser.add_argument('--workbook', default='', help='维护中的私密 XLSX 路径；省略时使用 CSV 同名 XLSX')
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--sync-to-csv', action='store_true', help='导入检测到的 XLSX 手动修改；首次自动生成 XLSX')
    group.add_argument('--sync-to-xlsx', action='store_true', help='将当前 CSV 导出为 XLSX，保留现有列宽')
    args = parser.parse_args()
    try:
        rows = (
            sync_workbook_from_csv(args.csv, workbook_path=args.workbook or None)
            if args.sync_to_xlsx
            else sync_csv_from_workbook(args.csv, workbook_path=args.workbook or None)
        )
        print(json.dumps({
            'ok': True,
            'rows': len(rows),
            'csv': str(pathlib.Path(args.csv)),
            'workbook': str(workbook_path_for_csv(args.csv, args.workbook or None)),
        }, ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': f'{type(exc).__name__}: {exc}'}, ensure_ascii=False))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
