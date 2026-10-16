#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""导出已有登录 JSON 对应跨服的常规妖盟总战力前三。

只执行 WebSocket 登录、跨服确认和妖盟榜请求；不请求妖盟成员详情或成员属性。
账号、密码、token 和登录 JSON 内容不会写入输出文件或标准输出。
"""

from __future__ import annotations

import argparse
import asyncio
import csv
import json
import os
import pathlib
import re
import shutil
import tempfile
import time
from types import SimpleNamespace
from typing import Any, Awaitable, Callable, Iterable, Mapping

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill

import direct_cross_top_unions_ws as cross
import game_ws_session
import login_diagnostics


ROOT = pathlib.Path(__file__).resolve().parents[1]
SECRETS_DIR = ROOT / 'secrets'
ACCOUNTS_FILE = SECRETS_DIR / 'cross_accounts.local.json'
OUTPUT_DIR = ROOT / 'outputs'
TOP_N = 3
EXPORT_COLUMNS = [
    '跨服编号',
    '跨服名称',
    '服段',
    '采集时间',
    '妖盟排名',
    '妖盟名称',
    'union_id',
    '所属区服',
    '妖盟总战力',
    '成员数量',
    '盟主',
    '采集状态',
    '错误信息',
]
TEXT_COLUMNS = {'采集时间', 'union_id', '妖盟总战力'}
REPLACE_ATTEMPTS = 8
REPLACE_RETRY_SECONDS = 0.08

Fetcher = Callable[[dict[str, Any], float], Awaitable[list[dict[str, Any]]]]
Refresher = Callable[[dict[str, Any], float], Mapping[str, Any]]


def clean_text(value: Any) -> str:
    return '' if value is None else str(value).strip()


def now_timestamp() -> str:
    return time.strftime('%Y-%m-%d %H:%M:%S')


def to_int(value: Any, fallback: int = 0) -> int:
    try:
        return int(str(value).strip())
    except (TypeError, ValueError):
        return fallback


def server_range_start(value: Any) -> int:
    match = re.search(r'(\d{6,})\s*[-–]', clean_text(value))
    return int(match.group(1)) if match else 10**12


def account_region_id(account: Mapping[str, Any]) -> int:
    return to_int(account.get('regionId', account.get('region_id')), 0)


def account_name(account: Mapping[str, Any]) -> str:
    return clean_text(account.get('crossServerName', account.get('cross_server_name')))


def account_server_range(account: Mapping[str, Any]) -> str:
    return clean_text(account.get('serverRange', account.get('server_range')))


def account_login_material_path(account: Mapping[str, Any]) -> str:
    return clean_text(account.get('loginMaterialPath', account.get('login_material_path')))


def read_accounts(path: pathlib.Path | str = ACCOUNTS_FILE) -> list[dict[str, Any]]:
    source = pathlib.Path(path)
    try:
        data = json.loads(source.read_text(encoding='utf-8'))
    except FileNotFoundError as exc:
        raise RuntimeError(f'跨服账号配置不存在：{source}') from exc
    except json.JSONDecodeError as exc:
        raise RuntimeError(f'跨服账号配置不是有效 JSON：{source}') from exc
    if not isinstance(data, list):
        raise RuntimeError('跨服账号配置必须是数组')
    return [dict(item) for item in data if isinstance(item, Mapping)]


def select_accounts(accounts: Iterable[Mapping[str, Any]], account_ids: Iterable[str] = ()) -> list[dict[str, Any]]:
    requested = {clean_text(value) for value in account_ids if clean_text(value)}
    selected = [
        dict(account)
        for account in accounts
        if clean_text(account.get('id')) in requested
        or (not requested and account_login_material_path(account))
    ]
    return sorted(
        selected,
        key=lambda account: (
            server_range_start(account_server_range(account)),
            account_region_id(account) or 10**12,
            clean_text(account.get('id')),
        ),
    )


def union_power(union: Mapping[str, Any]) -> int:
    value = union.get('union_fight_value')
    if value not in (None, ''):
        return to_int(value)
    return cross.fight_to_int(union.get('union_fight_raw'))


def build_result_rows(
    account: Mapping[str, Any],
    unions: Iterable[Mapping[str, Any]],
    *,
    collected_at: str | None = None,
) -> list[dict[str, Any]]:
    ranked = sorted((dict(union) for union in unions), key=union_power, reverse=True)[:TOP_N]
    timestamp = collected_at or now_timestamp()
    rows: list[dict[str, Any]] = []
    for rank, union in enumerate(ranked, start=1):
        rows.append({
            '跨服编号': account_region_id(account),
            '跨服名称': account_name(account),
            '服段': account_server_range(account),
            '采集时间': timestamp,
            '妖盟排名': rank,
            '妖盟名称': clean_text(union.get('union_name')),
            'union_id': clean_text(union.get('unionId')),
            '所属区服': clean_text(union.get('server_text')) or clean_text(union.get('serverId')),
            # 必须为文本：游戏总战力可能超过 Excel 的 15 位有效数字限制。
            '妖盟总战力': str(union_power(union)),
            '成员数量': to_int(union.get('amount')),
            '盟主': clean_text(union.get('leaderName')),
            '采集状态': '成功',
            '错误信息': '',
        })
    if rows:
        return rows
    return [failure_row(account, '妖盟榜未返回妖盟数据')]


def failure_row(
    account: Mapping[str, Any],
    error: str,
    *,
    collected_at: str | None = None,
) -> dict[str, Any]:
    return {
        '跨服编号': account_region_id(account),
        '跨服名称': account_name(account),
        '服段': account_server_range(account),
        '采集时间': collected_at or now_timestamp(),
        '妖盟排名': '',
        '妖盟名称': '',
        'union_id': '',
        '所属区服': '',
        '妖盟总战力': '',
        '成员数量': '',
        '盟主': '',
        '采集状态': '失败',
        '错误信息': clean_text(error).replace('\r', ' ').replace('\n', ' ')[:500],
    }


def ws_args(login_json: str, timeout: float) -> SimpleNamespace:
    return SimpleNamespace(
        login_json=login_json,
        ws_url='',
        login_player_id=0,
        token='',
        language='zh_cn',
        login_timeout=timeout,
        union_timeout=timeout,
        ping_wait=0,
        send_ping=True,
    )


async def fetch_top_unions(account: dict[str, Any], timeout: float) -> list[dict[str, Any]]:
    login_json = account_login_material_path(account)
    args = ws_args(login_json, timeout)
    args.account_id = clean_text(account.get('id'))
    args.accounts_file = clean_text(account.get('_accountsFile'))
    args.record_account_diagnostics = bool(args.account_id and args.accounts_file)
    args.account_library_lock = account.get('_accountLibraryLock')
    login_path = pathlib.Path(login_json) if login_json else None
    args._resolved_login_material_path = str(login_path.resolve()) if login_path else ''
    ws: Any | None = None
    if login_path is None:
        error = RuntimeError('缺少登录 JSON')
        login_diagnostics.record_runtime_stage(args, 'material', 'invalid_response')
        login_diagnostics.persist_account_evidence(args)
        raise error
    if not login_path.is_file():
        error = login_diagnostics.LoginStageError(
            'material', 'invalid_response', message='本地登录材料文件不存在'
        )
        login_diagnostics.record_runtime_stage(args, error.phase, error.status)
        login_diagnostics.persist_account_evidence(args)
        raise error

    try:
        ws, player_id, _, _, frames = await cross.ws_connect_and_login(args)
        login_diagnostics.record_runtime_stage(args, 'connection', 'ready')
        login_diagnostics.persist_account_evidence(args)
        login_diagnostics.record_runtime_stage(args, 'business', 'checking')
        cross_servers = await cross.request_cross_servers(ws, player_id, timeout, frames)
        if cross_servers.get('ret') not in (0, None):
            raise RuntimeError(f'跨服信息返回 ret={cross_servers.get("ret")}')
        response = await cross.request_union_list(ws, player_id, timeout, frames)
        if response.get('ret') not in (0, None):
            raise RuntimeError(f'妖盟榜返回 ret={response.get("ret")}')
        server_map = cross.base.load_server_name_map()
        ranked = [cross.normalize_union_rank(item, 0, server_map) for item in response.get('unionList') or []]
        login_diagnostics.record_runtime_stage(args, 'business', 'passed')
        return sorted(ranked, key=union_power, reverse=True)[:TOP_N]
    except Exception as exc:
        details = login_diagnostics.failure_details(exc, 'business')
        login_diagnostics.record_runtime_stage(
            args, details['phase'], details['status'], code=details.get('code'),
            http_status=details.get('httpStatus'),
        )
        login_diagnostics.persist_account_evidence(args)
        raise
    finally:
        if ws is not None:
            await game_ws_session.close_game_websocket(ws, args)
        login_diagnostics.persist_account_evidence(args)


def is_login_material_error(error: BaseException) -> bool:
    if (
        isinstance(error, login_diagnostics.LoginStageError)
        and login_diagnostics.is_explicit_session_expiry(error)
    ):
        return True
    if isinstance(error, FileNotFoundError):
        return True
    if isinstance(error, login_diagnostics.LoginStageError):
        return error.phase == 'material' and error.status == 'invalid_response'
    text = clean_text(error).lower()
    exact_local_markers = (
        '\u7f3a\u5c11\u767b\u5f55 json',
        '\u767b\u5f55 json \u6587\u4ef6\u4e0d\u5b58\u5728',
        '\u767b\u5f55\u6750\u6599\u4e0d\u542b\u6709\u6548',
        '\u767b\u5f55\u6750\u6599\u6587\u4ef6\u4e0d\u542b\u6709\u6548',
        '\u672a\u627e\u5230 ret=0 \u7684 player login \u6570\u636e',
    )
    return any(marker in text for marker in exact_local_markers)


def refresh_account_login_material(account: dict[str, Any], timeout: float) -> dict[str, Any]:
    """复用现有 SDK/player/login 刷新流程，成功后返回更新后的内存账号。"""
    import refresh_login_material_from_credentials as refresher

    account_id = clean_text(account.get('id'))
    if not account_id:
        raise RuntimeError('跨服账号缺少 account_id，无法刷新登录 JSON')

    external_workbook = pathlib.Path(
        os.environ.get('XDDQ_PRIVATE_WORKBOOK_FILE')
        or (ROOT.parent.parent / 'xddq妖盟网页' / 'secrets' / 'cross_accounts.private.xlsx')
    )
    refresher.PRIVATE_WORKBOOK = external_workbook
    configured_accounts_file = clean_text(account.get('_accountsFile'))
    result = refresher.refresh_account_login_material(
        account_id,
        accounts_file=pathlib.Path(configured_accounts_file) if configured_accounts_file else refresher.ACCOUNTS_FILE,
        private_csv=refresher.PRIVATE_CSV,
        context_path=refresher.CONTEXT_PATH,
        device_profiles_path=refresher.DEVICE_PROFILES_PATH,
        output_dir=refresher.OUTPUT_DIR,
        jobs_dir=refresher.JOBS_DIR,
        timeout=max(20, float(timeout)),
    )
    if not result.get('ok'):
        evidence = login_diagnostics.sanitize_diagnostics(result.get('loginDiagnostics'))
        failure = evidence.get('lastFailure')
        if failure:
            raise login_diagnostics.LoginStageError(failure['phase'], failure['status'], failure.get('code'),
                http_status=failure.get('httpStatus'))
        raise RuntimeError(clean_text(result.get('error')) or '自动刷新登录 JSON 失败')
    updated = dict(account)
    if result.get('loginMaterialPath'):
        updated['loginMaterialPath'] = result['loginMaterialPath']
    if result.get('playerId'):
        updated['playerId'] = result['playerId']
    if result.get('serverId'):
        updated['serverId'] = result['serverId']
    return updated


async def collect_accounts(
    accounts: Iterable[Mapping[str, Any]],
    *,
    timeout: float = 12,
    fetcher: Fetcher = fetch_top_unions,
    refresher: Refresher | None = refresh_account_login_material,
    collected_at: str | None = None,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    timestamp = collected_at or now_timestamp()
    for account_value in accounts:
        account = dict(account_value)
        try:
            try:
                unions = await fetcher(account, timeout)
            except Exception as first_error:
                if refresher is None or not is_login_material_error(first_error):
                    raise
                refreshed = refresher(account, timeout)
                account = {**account, **dict(refreshed)}
                unions = await fetcher(account, timeout)
            rows.extend(build_result_rows(account, unions, collected_at=timestamp))
        except Exception as exc:
            rows.append(failure_row(account, f'{type(exc).__name__}: {exc}', collected_at=timestamp))
    return sort_result_rows(rows)


def sort_result_rows(rows: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        (dict(row) for row in rows),
        key=lambda row: (
            server_range_start(row.get('服段')),
            to_int(row.get('跨服编号'), 10**12),
            to_int(row.get('妖盟排名'), TOP_N + 1),
            clean_text(row.get('妖盟名称')),
        ),
    )


def replace_file_with_retry(source: pathlib.Path, destination: pathlib.Path) -> None:
    for attempt in range(REPLACE_ATTEMPTS):
        try:
            os.replace(source, destination)
            return
        except PermissionError:
            if attempt + 1 >= REPLACE_ATTEMPTS:
                raise
            time.sleep(REPLACE_RETRY_SECONDS)


def write_csv(path: pathlib.Path, rows: Iterable[Mapping[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile('w', encoding='utf-8-sig', newline='', delete=False, dir=path.parent, suffix='.tmp') as handle:
        temp_path = pathlib.Path(handle.name)
        writer = csv.DictWriter(handle, fieldnames=EXPORT_COLUMNS)
        writer.writeheader()
        writer.writerows({column: row.get(column, '') for column in EXPORT_COLUMNS} for row in rows)
    try:
        replace_file_with_retry(temp_path, path)
    finally:
        temp_path.unlink(missing_ok=True)


def write_xlsx(path: pathlib.Path, rows: Iterable[Mapping[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    workbook = Workbook()
    sheet = workbook.active
    sheet.title = '跨服妖盟总战力'
    sheet.freeze_panes = 'A2'
    sheet.auto_filter.ref = f'A1:{chr(64 + len(EXPORT_COLUMNS))}1'
    header_fill = PatternFill('solid', fgColor='1F4D3A')
    for index, column in enumerate(EXPORT_COLUMNS, start=1):
        cell = sheet.cell(row=1, column=index, value=column)
        cell.font = Font(bold=True, color='FFFFFF')
        cell.fill = header_fill
        cell.number_format = '@'
    for row_index, row in enumerate(rows, start=2):
        for column_index, column in enumerate(EXPORT_COLUMNS, start=1):
            value = row.get(column, '')
            if column in TEXT_COLUMNS:
                value = clean_text(value)
            cell = sheet.cell(row=row_index, column=column_index, value=value)
            if column in TEXT_COLUMNS:
                cell.number_format = '@'
    widths = [12, 26, 18, 20, 12, 24, 18, 20, 24, 12, 18, 12, 48]
    for index, width in enumerate(widths, start=1):
        sheet.column_dimensions[chr(64 + index)].width = width
    with tempfile.NamedTemporaryFile(delete=False, dir=path.parent, suffix='.xlsx') as handle:
        temp_path = pathlib.Path(handle.name)
    try:
        workbook.save(temp_path)
        replace_file_with_retry(temp_path, path)
    finally:
        workbook.close()
        temp_path.unlink(missing_ok=True)


def copy_latest(source: pathlib.Path, destination: pathlib.Path) -> None:
    with tempfile.NamedTemporaryFile(delete=False, dir=destination.parent, suffix='.tmp') as handle:
        temp_path = pathlib.Path(handle.name)
    try:
        shutil.copyfile(source, temp_path)
        replace_file_with_retry(temp_path, destination)
    finally:
        temp_path.unlink(missing_ok=True)


def write_export(
    rows: Iterable[Mapping[str, Any]],
    *,
    output_dir: pathlib.Path | str = OUTPUT_DIR,
    stamp: str | None = None,
) -> dict[str, pathlib.Path]:
    output = pathlib.Path(output_dir)
    output.mkdir(parents=True, exist_ok=True)
    timestamp = stamp or time.strftime('%Y%m%d_%H%M%S')
    ordered_rows = sort_result_rows(rows)
    csv_path = output / f'cross_union_power_{timestamp}.csv'
    xlsx_path = output / f'cross_union_power_{timestamp}.xlsx'
    latest_csv = output / 'cross_union_power_latest.csv'
    latest_xlsx = output / 'cross_union_power_latest.xlsx'
    write_csv(csv_path, ordered_rows)
    write_xlsx(xlsx_path, ordered_rows)
    copy_latest(csv_path, latest_csv)
    copy_latest(xlsx_path, latest_xlsx)
    return {
        'csv': csv_path,
        'xlsx': xlsx_path,
        'latest_csv': latest_csv,
        'latest_xlsx': latest_xlsx,
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='导出跨服常规妖盟总战力前三（不采集成员数据）')
    parser.add_argument('--accounts-file', default=str(ACCOUNTS_FILE), help='跨服账号配置 JSON 路径')
    parser.add_argument('--account-id', action='append', default=[], help='只处理指定账号 ID；可重复传入')
    parser.add_argument('--output-dir', default=str(OUTPUT_DIR), help='CSV/XLSX 输出目录')
    parser.add_argument('--timeout', type=float, default=12, help='单次 WebSocket 请求超时秒数')
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        selected = select_accounts(read_accounts(args.accounts_file), args.account_id)
        if not selected:
            raise RuntimeError('没有找到可用登录 JSON 的跨服账号')
        accounts_file = str(pathlib.Path(args.accounts_file).resolve())
        for account in selected:
            account['_accountsFile'] = accounts_file
        rows = asyncio.run(collect_accounts(selected, timeout=max(1, float(args.timeout))))
        paths = write_export(rows, output_dir=args.output_dir)
    except KeyboardInterrupt:
        return 130
    except Exception as exc:
        print(f'[EXCEPTION] {type(exc).__name__}: {exc}')
        return 1

    failed = sum(1 for row in rows if row.get('采集状态') == '失败')
    successful_regions = len({row.get('跨服编号') for row in rows if row.get('采集状态') == '成功'})
    print(f'[OK] 跨服成功={successful_regions} 失败={failed} 妖盟行={len(rows)}')
    print(f'[OK] XLSX: {paths["xlsx"]}')
    print(f'[OK] CSV : {paths["csv"]}')
    return 0 if failed == 0 else 2


if __name__ == '__main__':
    raise SystemExit(main())
