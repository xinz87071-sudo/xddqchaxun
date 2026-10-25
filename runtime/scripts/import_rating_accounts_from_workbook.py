#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Merge rating accounts from an external private workbook.

The workbook is treated as an input artifact.  This command updates only the
runtime private CSV and the runtime account JSON; it never starts a login or
collection job and never prints row data.
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import tempfile
import time
from typing import Any, Mapping
from server_identity import player_server_id

from private_accounts_workbook import (
    DEFAULT_REGIONS_FILE,
    PRIVATE_ACCOUNT_HEADER,
    read_csv_rows,
    read_workbook_rows,
    write_csv_rows,
    write_workbook_rows,
    write_sync_state,
    workbook_path_for_csv,
    workbook_fingerprint,
)


ROOT = pathlib.Path(__file__).resolve().parents[1]
DEFAULT_PRIVATE_CSV = ROOT / 'secrets' / 'cross_accounts.private.csv'
DEFAULT_RUNTIME_ACCOUNTS = ROOT / 'secrets' / 'cross_accounts.local.json'
DEFAULT_WORKBOOK = os.environ.get('XDDQ_PRIVATE_WORKBOOK_FILE', '')

PRESERVED_PRIVATE_FIELDS = {
    'login_material_path',
    'player_id',
    'token_status',
    'last_verified_at',
}
PASSWORD_KEYS = {'password', 'pwd'}


class ImportValidationError(ValueError):
    """Raised before any write when the workbook cannot be merged safely."""


def clean_text(value: Any) -> str:
    return '' if value is None else str(value).strip()


def to_int(value: Any) -> int | None:
    try:
        if value is None or value == '':
            return None
        return int(value)
    except (TypeError, ValueError):
        return None


def now_iso() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def parse_server_range(value: Any) -> tuple[int | None, int | None]:
    match = re.search(r'(\d{6,})\s*[-–]\s*(\d{6,})', clean_text(value))
    if not match:
        return None, None
    start, end = int(match.group(1)), int(match.group(2))
    return (start, end) if end >= start else (None, None)


def clean_top_n(value: Any) -> int:
    parsed = to_int(value)
    if parsed is None:
        return 3
    return max(1, min(20, parsed))


def runtime_account_id(row: Mapping[str, Any]) -> str:
    return clean_text(row.get('account_id'))


def row_region_id(row: Mapping[str, Any]) -> int:
    return to_int(row.get('region_id')) or 0


def row_account(row: Mapping[str, Any]) -> str:
    return clean_text(row.get('account'))


def generated_account_id(row: Mapping[str, Any]) -> str:
    region_id = row_region_id(row)
    account = re.sub(r'[^0-9A-Za-z_-]+', '-', row_account(row)).strip('-_')[:24]
    return f'cross-{region_id}-{account or "account"}'


def load_runtime_accounts(path: pathlib.Path) -> list[dict[str, Any]]:
    try:
        value = json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return []
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise ImportValidationError('运行账号 JSON 无法读取') from exc
    if not isinstance(value, list) or any(not isinstance(item, dict) for item in value):
        raise ImportValidationError('运行账号 JSON 必须是对象数组')
    return [dict(item) for item in value]


def load_workbook_account_rows(path: pathlib.Path) -> list[dict[str, str]]:
    try:
        rows = read_workbook_rows(path, PRIVATE_ACCOUNT_HEADER)
    except FileNotFoundError as exc:
        raise ImportValidationError('工作簿不存在') from exc
    except RuntimeError as exc:
        raise ImportValidationError('工作簿列不完整') from exc
    except Exception as exc:
        raise ImportValidationError('工作簿读取失败') from exc
    return rows


def _select_valid_workbook_rows(
    rows: list[dict[str, str]],
) -> tuple[list[dict[str, str]], int]:
    valid_rows: list[dict[str, str]] = []
    invalid_rows = 0
    regions: set[int] = set()
    account_ids: set[str] = set()
    for row in rows:
        region_id = row_region_id(row)
        if region_id <= 0 or not row_account(row):
            invalid_rows += 1
            continue
        if region_id in regions:
            raise ImportValidationError('工作簿包含重复区域；未写入任何文件')
        regions.add(region_id)
        account_id = runtime_account_id(row)
        if account_id:
            if account_id in account_ids:
                raise ImportValidationError('工作簿包含重复账号标识；未写入任何文件')
            account_ids.add(account_id)
        valid_rows.append(row)
    if not valid_rows:
        raise ImportValidationError(f'工作簿没有可导入账号；无效行数：{invalid_rows}')
    return valid_rows, invalid_rows


def _find_private_match(
    existing_rows: list[dict[str, str]],
    incoming: Mapping[str, str],
) -> tuple[int | None, str | None]:
    incoming_id = runtime_account_id(incoming)
    if incoming_id:
        id_matches = [index for index, row in enumerate(existing_rows) if runtime_account_id(row) == incoming_id]
        if len(id_matches) > 1:
            raise ImportValidationError('现有私密账号表包含重复账号标识；未写入任何文件')
        if id_matches:
            return id_matches[0], incoming_id

    region_id = row_region_id(incoming)
    account = row_account(incoming)
    pair_matches = [
        index for index, row in enumerate(existing_rows)
        if row_region_id(row) == region_id and row_account(row) == account
    ]
    if len(pair_matches) > 1:
        raise ImportValidationError('区域和账号匹配到多行；未写入任何文件')
    if pair_matches:
        matched = existing_rows[pair_matches[0]]
        return pair_matches[0], runtime_account_id(matched) or incoming_id or None
    return None, incoming_id or None


def merge_private_row(
    existing: Mapping[str, str] | None,
    incoming: Mapping[str, str],
    effective_id: str,
) -> dict[str, str]:
    merged = {key: clean_text(existing.get(key, '')) if existing else '' for key in PRIVATE_ACCOUNT_HEADER}
    for key in PRIVATE_ACCOUNT_HEADER:
        value = clean_text(incoming.get(key, ''))
        if key == 'account_id':
            merged[key] = effective_id
        elif key in PRESERVED_PRIVATE_FIELDS:
            if not merged[key]:
                merged[key] = value
        elif value:
            merged[key] = value
    return merged


def _strip_password_keys(value: Any) -> Any:
    if isinstance(value, dict):
        return {
            str(key): _strip_password_keys(item)
            for key, item in value.items()
            if str(key).lower() not in PASSWORD_KEYS
        }
    if isinstance(value, list):
        return [_strip_password_keys(item) for item in value]
    return value


def _runtime_metadata(row: Mapping[str, str], account_id: str) -> dict[str, Any]:
    region_id = row_region_id(row)
    server_start, server_end = parse_server_range(row.get('server_range'))
    account = row_account(row)
    cross_name = clean_text(row.get('cross_server_name')) or f'跨服 {region_id}'
    return {
        'id': account_id,
        'label': f'{region_id} {cross_name}{(" " + account) if account else ""}',
        'crossServerName': cross_name,
        'regionId': region_id,
        'serverRange': clean_text(row.get('server_range')) or None,
        'serverStart': server_start,
        'serverEnd': server_end,
        'topN': clean_top_n(row.get('top_n')),
        'deviceProfileId': clean_text(row.get('device_profile_id')) or None,
        'note': clean_text(row.get('note')) or '工作簿导入；等待刷新登录 JSON',
    }


def _update_runtime_account(
    existing: Mapping[str, Any] | None,
    row: Mapping[str, str],
    account_id: str,
) -> dict[str, Any]:
    metadata = _runtime_metadata(row, account_id)
    if existing is None:
        now = now_iso()
        player_id = to_int(row.get('player_id'))
        account = {
            **metadata,
            'serverId': player_server_id(player_id, (metadata['serverStart'], metadata['serverEnd'])),
            'playerId': player_id,
            'loginMaterialPath': clean_text(row.get('login_material_path')) or None,
            'tokenStatus': clean_text(row.get('token_status')) or 'pending',
            'lastVerifiedAt': clean_text(row.get('last_verified_at')) or None,
            'lastCollectedAt': None,
            'lastError': None,
            'ratingAccount': True,
            'createdAt': now,
            'updatedAt': now,
        }
        return _strip_password_keys(account)

    updated = dict(existing)
    # Keep login material and collection status owned by the runtime refreshers.
    for key, value in metadata.items():
        if key == 'id' or value not in (None, ''):
            updated[key] = value
    updated['ratingAccount'] = True
    updated['updatedAt'] = now_iso()
    if 'tokenStatus' not in updated:
        updated['tokenStatus'] = clean_text(row.get('token_status')) or 'pending'
    if 'loginMaterialPath' not in updated:
        updated['loginMaterialPath'] = clean_text(row.get('login_material_path')) or None
    if 'playerId' not in updated:
        updated['playerId'] = to_int(row.get('player_id'))
    if 'lastVerifiedAt' not in updated:
        updated['lastVerifiedAt'] = clean_text(row.get('last_verified_at')) or None
    return _strip_password_keys(updated)


def _atomic_write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path: pathlib.Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            'w',
            encoding='utf-8',
            delete=False,
            dir=path.parent,
            prefix=f'.{path.name}.',
            suffix='.tmp',
        ) as handle:
            temp_path = pathlib.Path(handle.name)
            json.dump(value, handle, ensure_ascii=False, indent=2)
            handle.write('\n')
        temp_path.replace(path)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


def _validate_runtime_ids(accounts: list[dict[str, Any]]) -> None:
    ids = [clean_text(account.get('id')) for account in accounts]
    if any(not account_id for account_id in ids) or len(ids) != len(set(ids)):
        raise ImportValidationError('运行账号 JSON 包含无效或重复账号标识；未写入任何文件')


def _validate_private_ids(rows: list[dict[str, str]]) -> None:
    ids = [runtime_account_id(row) for row in rows if runtime_account_id(row)]
    if len(ids) != len(set(ids)):
        raise ImportValidationError('私密账号表包含重复账号标识；未写入任何文件')


def import_workbook(
    workbook_path: pathlib.Path | str,
    private_csv: pathlib.Path | str = DEFAULT_PRIVATE_CSV,
    accounts_json: pathlib.Path | str = DEFAULT_RUNTIME_ACCOUNTS,
    *,
    private_workbook: pathlib.Path | str | None = None,
    regions_file: pathlib.Path | str | None = DEFAULT_REGIONS_FILE,
    dry_run: bool = False,
) -> dict[str, Any]:
    workbook = pathlib.Path(workbook_path)
    csv_path = pathlib.Path(private_csv)
    accounts_path = pathlib.Path(accounts_json)
    target_workbook = workbook_path_for_csv(csv_path, private_workbook)
    workbook_rows = load_workbook_account_rows(workbook)
    incoming_rows, invalid_rows = _select_valid_workbook_rows(workbook_rows)
    existing_rows = read_csv_rows(csv_path, PRIVATE_ACCOUNT_HEADER)
    _validate_private_ids(existing_rows)
    runtime_accounts = load_runtime_accounts(accounts_path)
    _validate_runtime_ids(runtime_accounts)

    next_rows = [dict(row) for row in existing_rows]
    imported_regions: set[int] = set()
    runtime_by_id = {clean_text(account.get('id')): index for index, account in enumerate(runtime_accounts)}
    runtime_next = [dict(account) for account in runtime_accounts]
    imported_runtime_ids: set[str] = set()
    matched_rows = 0
    new_rows = 0
    runtime_updated = 0
    runtime_created = 0
    rating_cleared = 0

    for incoming in incoming_rows:
        existing_index, matched_id = _find_private_match(next_rows, incoming)
        existing_row = next_rows[existing_index] if existing_index is not None else None
        effective_id = runtime_account_id(incoming) or matched_id or generated_account_id(incoming)
        if not effective_id:
            raise ImportValidationError('无法为工作簿行确定账号标识；未写入任何文件')

        if existing_index is None:
            next_rows.append(merge_private_row(None, incoming, effective_id))
            new_rows += 1
        else:
            next_rows[existing_index] = merge_private_row(existing_row, incoming, effective_id)
            matched_rows += 1

        region_id = row_region_id(incoming)
        imported_regions.add(region_id)
        imported_runtime_ids.add(effective_id)
        old_id = runtime_account_id(existing_row) if existing_row else ''
        effective_index = runtime_by_id.get(effective_id)
        old_index = runtime_by_id.get(old_id) if old_id else None
        if effective_index is not None and old_index is not None and effective_index != old_index:
            raise ImportValidationError('工作簿账号标识与运行账号冲突；未写入任何文件')
        runtime_index = effective_index if effective_index is not None else old_index
        if runtime_index is None:
            runtime_next.append(_update_runtime_account(None, next_rows[-1] if existing_index is None else next_rows[existing_index], effective_id))
            runtime_by_id[effective_id] = len(runtime_next) - 1
            runtime_created += 1
        else:
            runtime_next[runtime_index] = _update_runtime_account(
                runtime_next[runtime_index],
                next_rows[existing_index] if existing_index is not None else next_rows[-1],
                effective_id,
            )
            runtime_by_id.pop(old_id, None) if old_id and old_id != effective_id else None
            runtime_by_id[effective_id] = runtime_index
            runtime_updated += 1

    for account in runtime_next:
        if to_int(account.get('regionId')) in imported_regions and account.get('ratingAccount') is True:
            account_id = clean_text(account.get('id'))
            if account_id not in imported_runtime_ids:
                account['ratingAccount'] = False
                rating_cleared += 1
    runtime_next = [_strip_password_keys(account) for account in runtime_next]
    _validate_private_ids(next_rows)
    _validate_runtime_ids(runtime_next)

    result = {
        'dryRun': bool(dry_run),
        'workbookRows': len(workbook_rows),
        'validWorkbookRows': len(incoming_rows),
        'invalidRows': invalid_rows,
        'privateRowsBefore': len(existing_rows),
        'privateRowsAfter': len(next_rows),
        'matchedRows': matched_rows,
        'newRows': new_rows,
        'runtimeRowsBefore': len(runtime_accounts),
        'runtimeRowsAfter': len(runtime_next),
        'runtimeUpdated': runtime_updated,
        'runtimeCreated': runtime_created,
        'ratingCleared': rating_cleared,
        'regionsAffected': len(imported_regions),
        'ratingAccountsAfter': sum(1 for account in runtime_next if account.get('ratingAccount') is True),
    }
    if dry_run:
        return result

    # Existing helpers write through temporary files and replace atomically.
    write_csv_rows(csv_path, next_rows, PRIVATE_ACCOUNT_HEADER, regions_file)
    write_workbook_rows(target_workbook, next_rows, PRIVATE_ACCOUNT_HEADER, regions_file)
    write_sync_state(csv_path, workbook_fingerprint(target_workbook))
    _atomic_write_json(accounts_path, runtime_next)
    return result


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Merge rating accounts from a private XLSX workbook')
    parser.add_argument('--workbook', default=DEFAULT_WORKBOOK)
    parser.add_argument('--private-csv', default=str(DEFAULT_PRIVATE_CSV))
    parser.add_argument('--private-workbook', default='')
    parser.add_argument('--accounts-json', default=str(DEFAULT_RUNTIME_ACCOUNTS))
    parser.add_argument('--regions-file', default=str(DEFAULT_REGIONS_FILE))
    parser.add_argument('--dry-run', action='store_true')
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    if not clean_text(args.workbook):
        print(json.dumps({'ok': False, 'error': '必须指定工作簿'}, ensure_ascii=False))
        return 2
    try:
        result = import_workbook(
            args.workbook,
            args.private_csv,
            args.accounts_json,
            private_workbook=args.private_workbook or None,
            regions_file=args.regions_file or None,
            dry_run=args.dry_run,
        )
        print(json.dumps({'ok': True, **result}, ensure_ascii=False, sort_keys=True))
        return 0
    except ImportValidationError as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}, ensure_ascii=False))
        return 1
    except Exception:
        print(json.dumps({'ok': False, 'error': '评级账号导入失败'}, ensure_ascii=False))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
