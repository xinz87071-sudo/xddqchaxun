#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""用已保存账号密码刷新 XDDQ player/login 登录 JSON。

流程：私密 CSV 账号密码 -> 37 渠道 SDK 登录 -> app_pst/uid -> /player/login ->
secrets/login_materials/*.secrets.json。失败时只标记错误，不清空旧登录 JSON。
"""

from __future__ import annotations

from account_task_lock import storage_lock

import argparse
import json
import os
import pathlib
import re
import sys
import time
import uuid
from contextlib import nullcontext
from typing import Any, Iterable, Mapping

import channel_login
import device_profiles
import game_session
import game_server_discovery
import network_profiles
import network_transport
import ni_login
from login_providers import LoginProviderConfigError, normalize_login_provider, resolve_login_provider
from login_diagnostics import (
    LoginStageError, failure_details, mark_failure, mark_stage, material_ready,
    sanitize_diagnostics,
)
from ni_login_authorization_store import (
    FILE_NAME as NI_AUTHORIZATION_FILE_NAME,
    NiAuthorizationStoreError,
    load_authorization as load_ni_authorization,
    save_authorization as save_ni_authorization,
)
from runtime_paths import runtime_root
from private_accounts_workbook import (
    PRIVATE_ACCOUNT_HEADER,
    read_csv_rows,
    sync_csv_from_workbook,
    sync_workbook_from_csv,
    write_csv_rows,
)


ROOT = runtime_root(__file__)
SECRETS_DIR = ROOT / 'secrets'
ACCOUNTS_FILE = SECRETS_DIR / 'cross_accounts.local.json'
PRIVATE_CSV = SECRETS_DIR / 'cross_accounts.private.csv'
PRIVATE_WORKBOOK = pathlib.Path(os.environ.get('XDDQ_PRIVATE_WORKBOOK_FILE') or PRIVATE_CSV.with_suffix('.xlsx'))
REGIONS_FILE = ROOT.parent / '复刻' / 'samples' / 'regions.json'
CONTEXT_PATH = SECRETS_DIR / 'channel_sdk_context.local.json'
DEVICE_PROFILES_PATH = SECRETS_DIR / 'device_profiles.private.json'
NETWORK_PROFILES_PATH = SECRETS_DIR / 'network_profiles.private.json'
OUTPUT_DIR = SECRETS_DIR / 'login_materials'
JOBS_DIR = ROOT / 'outputs' / 'collection_jobs'
SENSITIVE_KEYS = {'password', 'pwd', 'app_pst', 'token', 'openid', 'authorization', 'data'}
PROGRESS_TOTAL = 6


class LoginRefreshCancelled(RuntimeError):
    """A batch stopped while a bounded synchronous login request was in flight."""


def _check_cancelled(cancel_event: Any | None) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise LoginRefreshCancelled('批次已停止，登录刷新已取消')


class AccountLibrarySyncError(RuntimeError):
    """Safe, stable failure raised when the private account library cannot sync.

    The underlying workbook/CSV exception may contain local paths or provider
    details, so callers should use ``error_code`` and ``phase`` instead of
    serialising the original exception.  The public message is deliberately
    fixed and contains no account credentials.
    """

    error_code = 'account_library_sync_error'

    def __init__(self, phase: str):
        self.phase = phase
        super().__init__('账号库 XLSX 同步失败')


def now_iso() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def read_json(path: pathlib.Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, json.JSONDecodeError):
        return fallback


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temp.replace(path)


def clean_text(value: Any) -> str:
    return '' if value is None else str(value).strip()


def to_int(value: Any) -> int | None:
    try:
        if value is None or value == '':
            return None
        return int(value)
    except (TypeError, ValueError):
        return None


def load_region_sort_orders(regions_file: pathlib.Path = REGIONS_FILE) -> dict[int, int]:
    data = read_json(pathlib.Path(regions_file), [])
    if not isinstance(data, list):
        return {}
    orders: dict[int, int] = {}
    for item in data:
        if not isinstance(item, Mapping):
            continue
        region_id = to_int(item.get('id'))
        if not region_id:
            continue
        orders[region_id] = to_int(item.get('sort_order')) or region_id
    return orders


def server_range_start(value: Any) -> int | None:
    match = re.search(r'(\d{6,})\s*[-–]', clean_text(value))
    return int(match.group(1)) if match else None


def sort_private_rows(
    rows: list[dict[str, str]],
    regions_file: pathlib.Path = REGIONS_FILE,
) -> list[dict[str, str]]:
    def row_key(row: Mapping[str, str]) -> tuple[int, int, str, str]:
        region_id = to_int(row.get('region_id'))
        missing = 10**12
        return (
            server_range_start(row.get('server_range')) or missing,
            region_id or missing,
            clean_text(row.get('account_id')),
            clean_text(row.get('account')),
        )

    return sorted((dict(row) for row in rows), key=row_key)


def redact(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {
            str(key): '***' if str(key).lower() in SENSITIVE_KEYS and val else redact(val)
            for key, val in value.items()
        }
    if isinstance(value, list):
        return [redact(item) for item in value]
    return value


def safe_json(value: Any) -> str:
    return json.dumps(redact(value), ensure_ascii=False, sort_keys=True)


def job_path(job_id: str, jobs_dir: pathlib.Path = JOBS_DIR) -> pathlib.Path:
    return pathlib.Path(jobs_dir) / f'{job_id}.json'


def write_job(job_id: str, job: dict[str, Any], jobs_dir: pathlib.Path = JOBS_DIR) -> None:
    from login_gateway import decorate_job
    write_json(job_path(job_id, jobs_dir), decorate_job(json.loads(safe_json(job))))


def set_progress(job: dict[str, Any], current: int, message: str) -> None:
    current = max(0, min(PROGRESS_TOTAL, int(current)))
    job['progress'] = {
        'phase': 'refresh-login-material',
        'current': current,
        'total': PROGRESS_TOTAL,
        'percent': round(current * 100 / PROGRESS_TOTAL),
        'message': message,
    }
    job['message'] = message


def read_accounts(accounts_file: pathlib.Path = ACCOUNTS_FILE) -> list[dict[str, Any]]:
    data = read_json(pathlib.Path(accounts_file), [])
    if not isinstance(data, list):
        raise RuntimeError('cross_accounts.local.json 必须是数组')
    return [item for item in data if isinstance(item, dict)]


def write_accounts(accounts: list[dict[str, Any]], accounts_file: pathlib.Path = ACCOUNTS_FILE) -> None:
    write_json(pathlib.Path(accounts_file), accounts)


def find_account(account_id: str, accounts_file: pathlib.Path = ACCOUNTS_FILE) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    accounts = read_accounts(accounts_file)
    account = next((item for item in accounts if clean_text(item.get('id')) == account_id), None)
    if not account:
        raise RuntimeError('未找到跨区账号')
    if not to_int(account.get('regionId')):
        raise RuntimeError('跨区账号缺少 regionId')
    return account, accounts


def _is_disabled_account_record(value: Mapping[str, Any]) -> bool:
    """Recognize the shared runtime/private-pool disabled status spelling."""
    return any(
        clean_text(value.get(key)).lower() == 'disabled'
        for key in ('tokenStatus', 'token_status')
    )


def find_unique_enabled_runtime_account(
    account_id: str,
    accounts_file: pathlib.Path = ACCOUNTS_FILE,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Resolve a currently configured, unique, non-disabled batch account."""
    accounts = read_accounts(accounts_file)
    matches = [item for item in accounts if clean_text(item.get('id')) == account_id]
    if len(matches) != 1:
        raise RuntimeError('未找到唯一的运行态跨区账号')
    account = matches[0]
    if _is_disabled_account_record(account):
        raise RuntimeError('运行态跨区账号已停用')
    if not to_int(account.get('regionId')):
        raise RuntimeError('跨区账号缺少 regionId')
    return account, accounts


def region_id_from_account_id(account_id: str) -> int | None:
    match = re.match(r'^cross-(\d+)(?:\b|[-_])', clean_text(account_id))
    return int(match.group(1)) if match else None


def private_row_for_account_id(rows: list[dict[str, str]], account_id: str) -> dict[str, str] | None:
    row = next((item for item in rows if clean_text(item.get('account_id')) == account_id), None)
    if row:
        return row
    region_id = region_id_from_account_id(account_id)
    if not region_id:
        return None
    candidates = [
        item
        for item in rows
        if not clean_text(item.get('account_id'))
        and to_int(item.get('region_id')) == region_id
    ]
    if len(candidates) == 1:
        candidates[0]['account_id'] = account_id
        return candidates[0]
    return None


def parse_server_range_text(server_range: str) -> tuple[int | None, int | None]:
    match = re.search(r'(\d{6,})\s*[-–]\s*(\d{6,})', clean_text(server_range))
    if not match:
        return None, None
    start, end = int(match.group(1)), int(match.group(2))
    if end < start:
        return None, None
    return start, end


def private_row_to_runtime_account(row: Mapping[str, str], account_id: str) -> dict[str, Any]:
    region_id = to_int(row.get('region_id'))
    if not region_id:
        raise RuntimeError('私密 CSV 行缺少 region_id，无法创建运行态账号')
    cross_server_name = clean_text(row.get('cross_server_name')) or f'跨服 {region_id}'
    account_text = clean_text(row.get('account'))
    server_start, server_end = parse_server_range_text(clean_text(row.get('server_range')))
    player_id = to_int(row.get('player_id'))
    top_n = to_int(row.get('top_n')) or 3
    now = now_iso()
    runtime: dict[str, Any] = {
        'id': clean_text(account_id),
        'label': f'{region_id} {cross_server_name}{(" " + account_text) if account_text else ""}',
        'crossServerName': cross_server_name,
        'regionId': region_id,
        'serverId': player_server_id(
            player_id,
            (server_start, server_end) if is_game_server_range(server_start, server_end) else None,
        ) if player_id else None,
        'playerId': player_id,
        'serverRange': clean_text(row.get('server_range')) or None,
        'serverStart': server_start,
        'serverEnd': server_end,
        'topN': max(1, min(20, int(top_n))),
        'loginMaterialPath': clean_text(row.get('login_material_path')) or None,
        'deviceProfileId': clean_text(row.get('device_profile_id')) or None,
        'tokenStatus': clean_text(row.get('token_status')) or 'pending',
        'lastVerifiedAt': clean_text(row.get('last_verified_at')) or None,
        'lastCollectedAt': None,
        'lastError': None,
        'note': clean_text(row.get('note')) or '私密 CSV 自动补入；等待刷新登录 JSON',
        'createdAt': now,
        'updatedAt': now,
    }
    return runtime


def find_or_create_account_from_private_csv(
    account_id: str,
    accounts_file: pathlib.Path = ACCOUNTS_FILE,
    private_csv: pathlib.Path = PRIVATE_CSV,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    try:
        return find_account(account_id, accounts_file)
    except RuntimeError as exc:
        if '未找到跨区账号' not in str(exc):
            raise
    accounts = read_accounts(accounts_file)
    private_rows = read_private_rows(private_csv)
    row = private_row_for_account_id(private_rows, account_id)
    if not row:
        raise RuntimeError('未找到跨区账号，且私密 CSV 中没有匹配 account_id 的行')
    account = private_row_to_runtime_account(row, account_id)
    accounts = [account, *[item for item in accounts if clean_text(item.get('id')) != account_id]]
    accounts.sort(key=lambda item: (to_int(item.get('regionId')) or 0, clean_text(item.get('id'))))
    write_accounts(accounts, accounts_file)
    # 如果是按“缺 account_id 但唯一 region”兼容到的旧行，这里立即写回，避免后续再丢关联。
    if any(clean_text(item.get('account_id')) == account_id for item in private_rows):
        write_private_rows(private_rows, private_csv)
    return account, accounts


def read_private_rows(private_csv: pathlib.Path = PRIVATE_CSV) -> list[dict[str, str]]:
    try:
        workbook_path = PRIVATE_WORKBOOK if pathlib.Path(private_csv) == PRIVATE_CSV else None
        if os.environ.get('XDDQ_PRIVATE_CSV_AUTHORITATIVE') != '1':
            sync_csv_from_workbook(private_csv, PRIVATE_ACCOUNT_HEADER, REGIONS_FILE, workbook_path=workbook_path)
        return read_csv_rows(private_csv, PRIVATE_ACCOUNT_HEADER)
    except AccountLibrarySyncError:
        raise
    except Exception as exc:
        raise AccountLibrarySyncError('account_library_read') from exc


def write_private_rows(
    rows: list[dict[str, str]],
    private_csv: pathlib.Path = PRIVATE_CSV,
    *,
    regions_file: pathlib.Path = REGIONS_FILE,
) -> None:
    try:
        write_csv_rows(private_csv, rows, PRIVATE_ACCOUNT_HEADER, regions_file)
        workbook_path = PRIVATE_WORKBOOK if pathlib.Path(private_csv) == PRIVATE_CSV else None
        sync_workbook_from_csv(private_csv, PRIVATE_ACCOUNT_HEADER, regions_file, workbook_path=workbook_path)
    except AccountLibrarySyncError:
        raise
    except Exception as exc:
        raise AccountLibrarySyncError('account_library_write') from exc


def find_private_credential(
    account_id: str,
    private_csv: pathlib.Path = PRIVATE_CSV,
    account: Mapping[str, Any] | None = None,
    *,
    strict_exact: bool = False,
) -> tuple[dict[str, str], list[dict[str, str]]]:
    rows = read_private_rows(private_csv)
    if strict_exact:
        exact_matches = [row for row in rows if clean_text(row.get('account_id')) == account_id]
        if len(exact_matches) != 1:
            raise RuntimeError('未找到唯一的精确账号凭据')
        credential = exact_matches[0]
        if _is_disabled_account_record(credential):
            raise RuntimeError('精确账号凭据已停用')
    else:
        credential = next((row for row in rows if clean_text(row.get('account_id')) == account_id), None)
    if not credential and account:
        region_id = to_int(account.get('regionId'))
        candidates = [
            row
            for row in rows
            if not clean_text(row.get('account_id'))
            and to_int(row.get('region_id')) == region_id
        ]
        if len(candidates) == 1:
            credential = candidates[0]
            # 旧版本保存的 CSV 有账号密码但没有 account_id；这里回填到内存行，
            # 后续成功/失败写回 CSV 时会永久补齐，避免每日更新自动刷新时误判“没保存账号密码”。
            credential['account_id'] = account_id
    if not credential:
        raise RuntimeError('该跨区账号没有保存账号密码，请先在管理员页保存账号密码')
    if not clean_text(credential.get('account')) or not clean_text(credential.get('password')):
        raise RuntimeError('该跨区账号的账号或密码为空')
    return credential, rows


def _credential_identity(credential: Mapping[str, Any]) -> tuple[str, str]:
    """Return the in-memory account/password identity without logging it."""
    return str(credential.get('account') or ''), str(credential.get('password') or '')


def _validate_strict_batch_association(
    account_id: str,
    *,
    accounts_file: pathlib.Path,
    private_csv: pathlib.Path,
    expected_identity: tuple[str, str] | None = None,
) -> tuple[dict[str, Any], list[dict[str, Any]], dict[str, str], list[dict[str, str]]]:
    account, accounts = find_unique_enabled_runtime_account(account_id, accounts_file)
    credential, private_rows = find_private_credential(
        account_id,
        private_csv,
        account,
        strict_exact=True,
    )
    if expected_identity is not None and _credential_identity(credential) != expected_identity:
        raise RuntimeError('批次期间账号凭据关联已变更')
    return account, accounts, credential, private_rows


def assign_device_profile_to_private_row(
    rows: list[dict[str, str]],
    account_id: str,
    profile_id: str,
) -> None:
    for row in rows:
        if clean_text(row.get('account_id')) == account_id:
            row['device_profile_id'] = profile_id


def resolve_sdk_context_for_credential(
    account_id: str,
    credential: dict[str, str],
    rows: list[dict[str, str]],
    *,
    context_path: pathlib.Path = CONTEXT_PATH,
    device_profiles_path: pathlib.Path = DEVICE_PROFILES_PATH,
    allow_mumu_context: bool = True,
    adb: str = '',
    serial: str = '',
) -> tuple[dict[str, str], str]:
    profile_id = clean_text(credential.get('device_profile_id')) or device_profiles.default_profile_id(account_id)
    if not clean_text(credential.get('device_profile_id')):
        credential['device_profile_id'] = profile_id
        assign_device_profile_to_private_row(rows, account_id, profile_id)

    profiles = device_profiles.load_device_profiles(device_profiles_path)
    if profile_id in profiles:
        return channel_login.normalize_sdk_context(profiles[profile_id]), profile_id

    template = channel_login.load_sdk_context(
        pathlib.Path(context_path),
        allow_mumu=allow_mumu_context,
        adb=adb,
        serial=serial,
    )
    profile = device_profiles.ensure_device_profile(
        pathlib.Path(device_profiles_path),
        profile_id,
        seed=device_profiles.profile_seed(account_id, credential.get('account', '')),
        template=template,
    )
    return channel_login.normalize_sdk_context(profile), profile_id


def account_server_range(account: Mapping[str, Any], credential: Mapping[str, str] | None = None) -> tuple[int, int] | None:
    for start_key, end_key in (('serverStart', 'serverEnd'), ('bid', 'eid'), ('min_sid', 'max_sid')):
        start = to_int(account.get(start_key))
        end = to_int(account.get(end_key))
        if is_game_server_range(start, end):
            return start, end
    server_range = clean_text(account.get('serverRange')) or clean_text((credential or {}).get('server_range'))
    match = re.search(r'(\d{6,7})\s*[-–]\s*(\d{6,7})', server_range)
    if match:
        start, end = int(match.group(1)), int(match.group(2))
        if is_game_server_range(start, end):
            return start, end
    return None


def player_server_id_candidates(player_id: Any) -> list[int]:
    text = clean_text(player_id)
    if not re.fullmatch(r'\d{6,}', text):
        return []
    lengths = (7, 6) if len(text) >= 7 else (6,)
    return uniq([int(text[:length]) for length in lengths])


def player_server_id(
    player_id: Any,
    server_range: tuple[int, int] | None = None,
) -> int | None:
    candidates = player_server_id_candidates(player_id)
    if server_range:
        matched = next((item for item in candidates if is_in_server_range(item, server_range)), None)
        if matched is not None:
            return matched
    # Existing six-digit servers remain the default when no maintained range is available.
    return candidates[-1] if candidates else None


def is_game_server_id(value: int | None) -> bool:
    return value is not None and 100_000 <= value <= 9_999_999


def is_game_server_range(start: int | None, end: int | None) -> bool:
    return (
        is_game_server_id(start)
        and is_game_server_id(end)
        and end >= start
    )


def is_in_server_range(server_id: int | None, server_range: tuple[int, int] | None) -> bool:
    if not is_game_server_id(server_id):
        return False
    return server_range is None or (server_range[0] <= server_id <= server_range[1])


def uniq(items: Iterable[int]) -> list[int]:
    seen: set[int] = set()
    out: list[int] = []
    for item in items:
        if item in seen:
            continue
        seen.add(item)
        out.append(item)
    return out


def candidate_server_ids(
    account: Mapping[str, Any],
    credential: Mapping[str, str],
    *,
    explicit_server_id: int | None = None,
    probe_range: bool = True,
    max_probe: int = 64,
) -> list[int]:
    """Return one maintained target or [] for discovery; never expand ranges.

    probe_range/max_probe remain accepted for old callers, but no longer cause
    numeric range enumeration or multiple player/login requests.
    """
    server_range = account_server_range(account, credential)
    if explicit_server_id is not None:
        if type(explicit_server_id) is not int or not is_game_server_id(explicit_server_id):
            raise game_server_discovery.ServerSelectionError('server_selection_required', [])
        if not is_in_server_range(explicit_server_id, server_range):
            raise game_server_discovery.ServerSelectionError('server_scope_mismatch', [])
        return [explicit_server_id]
    server_id = to_int(account.get('serverId'))
    if server_id:
        if not is_in_server_range(server_id, server_range):
            raise game_server_discovery.ServerSelectionError('server_scope_mismatch', [])
        return [server_id]
    if server_range is not None:
        inferred = uniq([sid for pid in (account.get('playerId'), credential.get('player_id'))
                         for sid in player_server_id_candidates(pid) if is_in_server_range(sid, server_range)])
        if len(inferred) == 1:
            return inferred
        if server_range[0] == server_range[1]:
            return [server_range[0]]
    # Six/seven-digit playerId prefixes without a maintained scope are not
    # authoritative enough to guess a server. Ask server/list instead.
    return []


def truthy(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    return clean_text(value).lower() in {'1', 'true', 'yes'}


def player_login_once(
    *,
    region_id: int,
    server_id: int,
    sdk_material: Mapping[str, Any],
    sdk_context: Mapping[str, Any],
    output_dir: pathlib.Path,
    timeout: float = 15,
    opener: Any | None = None,
) -> dict[str, Any]:
    client_id = clean_text(sdk_material.get('client_id')) or channel_login.context_value(sdk_context, 'client_id')
    android_id = channel_login.context_value(sdk_context, 'ue_androidid', 'android_id') or 'unknown'
    model = channel_login.context_value(sdk_context, 'phone_model_name', 'phone_model', default='Android')
    payload = game_session.build_player_login_payload(
        app_pst=clean_text(sdk_material.get('app_pst')),
        uid=clean_text(sdk_material.get('uid')),
        uname=clean_text(sdk_material.get('uname') or sdk_material.get('login_account')),
        client_id=client_id,
        android_id=android_id,
        model=model,
    )
    if opener is None:
        parsed_raw = game_session.post_player_login(server_id, payload, timeout=timeout)
    else:
        parsed_raw = game_session.post_player_login(server_id, payload, timeout=timeout, opener=opener)
    parsed = game_session.normalize_player_login_response(parsed_raw)
    if truthy(parsed.get('createPlayer')):
        raise RuntimeError(f'server {server_id} 没有现有角色（createPlayer=true）')
    player_id_text = clean_text(parsed.get('playerId'))
    if player_id_text and not player_id_text.startswith(str(server_id)):
        raise RuntimeError(f'server {server_id} 返回 playerId 服号不匹配')
    artifact = game_session.build_login_artifact(
        region_id=region_id,
        server_id=server_id,
        parsed=parsed,
        source='credential-sdk-player-login',
    )
    path = game_session.write_login_material(artifact, pathlib.Path(output_dir))
    return {
        'ok': True,
        'regionId': region_id,
        'serverId': server_id,
        'playerId': int(parsed['playerId']),
        'loginMaterialPath': str(path),
        'wsAddress': parsed['wsAddress'],
        'token': parsed['token'],
        'loginDiagnostics': material_ready(at=artifact['capturedAt']),
    }


def player_login_probe(
    *,
    region_id: int,
    server_ids: list[int],
    sdk_material: Mapping[str, Any],
    sdk_context: Mapping[str, Any],
    output_dir: pathlib.Path,
    timeout: float = 15,
    job: dict[str, Any] | None = None,
    job_id: str = '',
    jobs_dir: pathlib.Path = JOBS_DIR,
    opener: Any | None = None,
    cancel_event: Any | None = None,
) -> dict[str, Any]:
    """Compatibility entry point: exactly one selected server, no retries."""
    if len(server_ids) != 1:
        raise game_server_discovery.ServerSelectionError('server_selection_required', server_ids)
    _check_cancelled(cancel_event)
    server_id = server_ids[0]
    if job is not None and job_id:
        set_progress(job, 4, f'正在请求所选区服 player/login（s{server_id}）')
        write_job(job_id, job, jobs_dir)
    return player_login_once(region_id=region_id, server_id=server_id, sdk_material=sdk_material,
                             sdk_context=sdk_context, output_dir=output_dir, timeout=timeout, opener=opener)


def apply_success_account(
    account: Mapping[str, Any],
    result: Mapping[str, Any],
    diagnostics: Any = None,
) -> dict[str, Any]:
    updated = dict(account)
    updated.update({
        'serverId': int(result['serverId']),
        'playerId': int(result['playerId']),
        'loginMaterialPath': clean_text(result['loginMaterialPath']),
        'token': clean_text(result.get('token')),
        # Legacy compatibility: valid means a material exists, not game login proof.
        'tokenStatus': 'valid',
        'lastVerifiedAt': None,
        'loginMaterialCapturedAt': now_iso(),
        'loginDiagnostics': material_ready(diagnostics or result.get('loginDiagnostics')),
        'lastError': None,
        'updatedAt': now_iso(),
    })
    return updated


def apply_failure_account(account: Mapping[str, Any], error: str, diagnostics: Any = None) -> dict[str, Any]:
    updated = dict(account)
    updated['tokenStatus'] = 'error'
    updated['lastError'] = error[:240]
    updated['loginDiagnostics'] = sanitize_diagnostics(diagnostics) if diagnostics else mark_failure(
        account.get('loginDiagnostics'), error, 'channel',
    )
    updated['updatedAt'] = now_iso()
    return updated


def replace_account(accounts: list[dict[str, Any]], updated: Mapping[str, Any]) -> list[dict[str, Any]]:
    return [dict(updated) if clean_text(item.get('id')) == clean_text(updated.get('id')) else item for item in accounts]


def update_private_success(
    rows: list[dict[str, str]],
    account_id: str,
    result: Mapping[str, Any],
) -> list[dict[str, str]]:
    next_rows: list[dict[str, str]] = []
    for row in rows:
        if clean_text(row.get('account_id')) == account_id:
            row = dict(row)
            row['login_material_path'] = clean_text(result.get('loginMaterialPath'))
            row['player_id'] = clean_text(result.get('playerId'))
            row['token_status'] = 'valid'
            row['last_verified_at'] = ''
            row['note'] = clean_text(row.get('note')) or '已获取登录 JSON，尚未验证游戏 WSS'
        next_rows.append(row)
    return next_rows


def update_private_failure(rows: list[dict[str, str]], account_id: str, error: str) -> list[dict[str, str]]:
    next_rows: list[dict[str, str]] = []
    for row in rows:
        if clean_text(row.get('account_id')) == account_id:
            row = dict(row)
            row['token_status'] = 'error'
            row['note'] = f'刷新登录 JSON 失败：{error[:180]}'
        next_rows.append(row)
    return next_rows


class NiResumeRejected(RuntimeError):
    """内部标记：NI 已保存的渠道授权被渠道明确拒绝。

    同一任务、同一提供方内允许回退一次完整 NI 登录；网络错误、风控、
    格式异常和角色绑定不一致不会转成这里，也不会触发密码登录。
    """

    def __init__(self, stage_error: LoginStageError):
        self.stage_error = stage_error
        super().__init__('NI 已保存的渠道授权不可用')


def _ni_resume_rejection(error: LoginStageError) -> bool:
    return (
        error.phase in {'server_list', 'player_login'}
        and error.status in {'rejected', 'expired', 'captcha_required'}
    )


def _ni_session_login(
    *,
    account: Mapping[str, Any],
    region_id: int,
    target_server_ids: list[int],
    authorization: Mapping[str, str],
    output_dir: pathlib.Path,
    timeout: float,
    opener: Any,
    on_stage: Any,
    cancel_event: Any | None,
    resume: bool = False,
) -> tuple[dict[str, Any], list[int]]:
    """NI 登录后两步：区服目录 + 角色登录（NI 的 server/list 与 player/login）。

    续登（resume=True）时只发送一次 server/list 与一次 player/login；渠道
    明确拒绝缓存令牌会抛 NiResumeRejected，由调用方在同一任务内回退一次完整
    NI 登录。完整登录路径中的拒绝原样抛出。
    """
    token = clean_text(authorization.get('token'))
    uid = clean_text(authorization.get('uid'))
    uname = clean_text(authorization.get('uname'))
    if not (token and uid and uname):
        raise NiResumeRejected(LoginStageError('channel', 'expired', message='NI 已保存的渠道授权不完整'))

    on_stage('server_list', 'checking', None)
    try:
        directory = ni_login.fetch_server_directory(uid, timeout=timeout, opener=opener)
        server_id, address = ni_login.select_server(
            directory,
            preferred=target_server_ids[0] if target_server_ids else None,
            server_range=account_server_range(account),
        )
    except game_server_discovery.ServerSelectionError:
        # 角色候选与已配置区服不一致属于绑定结果，不是授权失效；不要转密码登录。
        raise
    except LoginStageError as exc:
        if resume and _ni_resume_rejection(exc):
            raise NiResumeRejected(exc) from None
        raise
    _check_cancelled(cancel_event)
    on_stage('server_list', 'passed', None)

    on_stage('player_login', 'checking', None)
    try:
        result = ni_login.player_login(
            address=address,
            token=token,
            uid=uid,
            uname=uname,
            region_id=region_id,
            server_id=server_id,
            output_dir=output_dir,
            timeout=timeout,
            opener=opener,
        )
    except LoginStageError as exc:
        if resume and _ni_resume_rejection(exc):
            raise NiResumeRejected(exc) from None
        raise
    _check_cancelled(cancel_event)
    on_stage('player_login', 'passed', 0)
    return result, [server_id]


def _refresh_account_login_material_impl(
    account_id: str,
    *,
    accounts_file: pathlib.Path = ACCOUNTS_FILE,
    private_csv: pathlib.Path = PRIVATE_CSV,
    context_path: pathlib.Path = CONTEXT_PATH,
    device_profiles_path: pathlib.Path = DEVICE_PROFILES_PATH,
    network_profiles_path: pathlib.Path = NETWORK_PROFILES_PATH,
    network_profile_id: str = '',
    output_dir: pathlib.Path = OUTPUT_DIR,
    jobs_dir: pathlib.Path = JOBS_DIR,
    allow_mumu_context: bool = True,
    adb: str = '',
    serial: str = '',
    explicit_server_id: int | None = None,
    probe_range: bool = True,
    max_probe: int = 64,
    auto_discover_server: bool = True,
    timeout: float = 20,
    job_id: str = '',
    account_library_lock: Any | None = None,
    cancel_event: Any | None = None,
    strict_batch_runtime: bool = False,
    login_provider: str = '',
) -> dict[str, Any]:
    job_id = job_id or str(uuid.uuid4())
    try:
        explicit_provider = normalize_login_provider(login_provider)
    except LoginProviderConfigError:
        return {
            'ok': False,
            'jobId': job_id,
            'accountId': account_id,
            'error': '未知的登录方式配置',
            'errorCode': 'login_provider_invalid',
            'phase': 'channel',
        }
    task_provider = ''
    job = {
        'id': job_id,
        'accountId': account_id,
        'regionId': 0,
        'status': 'running',
        'createdAt': now_iso(),
        'finishedAt': None,
        'message': '准备刷新登录 JSON',
    }
    set_progress(job, 0, '准备刷新登录 JSON')
    write_job(job_id, job, jobs_dir)

    latest_account: dict[str, Any] | None = None
    accounts: list[dict[str, Any]] = []
    private_rows: list[dict[str, str]] = []
    strict_credential_identity: tuple[str, str] | None = None
    runtime_account_persisted = False
    diagnostics = sanitize_diagnostics(None)
    phase = 'account_storage'
    try:
        set_progress(job, 1, '读取跨服账号与私密 CSV')
        write_job(job_id, job, jobs_dir)
        with storage_lock(pathlib.Path(accounts_file).parent), (account_library_lock if account_library_lock is not None else nullcontext()):
            _check_cancelled(cancel_event)
            if strict_batch_runtime:
                account, accounts = find_unique_enabled_runtime_account(account_id, accounts_file)
            else:
                account, accounts = find_or_create_account_from_private_csv(account_id, accounts_file, private_csv)
            latest_account = account
            region_id = int(account.get('regionId') or 0)
            job['regionId'] = region_id
            # 登录方式在任务开始时固定一次：显式单任务参数 > 账号保存的 loginMethod > NI 登录。
            # 未知配置在发出任何网络请求前失败关闭。
            task_provider = resolve_login_provider(explicit_provider, account.get('loginMethod'))
            job['loginProvider'] = task_provider
            job['message'] = '准备刷新登录 JSON（NI 登录）' if task_provider == 'ni' else '准备刷新登录 JSON'
            write_job(job_id, job, jobs_dir)
            credential, private_rows = find_private_credential(
                account_id,
                private_csv,
                account,
                strict_exact=strict_batch_runtime,
            )
            if strict_batch_runtime:
                strict_credential_identity = _credential_identity(credential)

        # Reject invalid explicit routing before generating profiles or logging in.
        server_ids = candidate_server_ids(account, credential, explicit_server_id=explicit_server_id,
                                          probe_range=probe_range, max_probe=max_probe)
        if not server_ids and not auto_discover_server:
            raise game_server_discovery.ServerSelectionError('server_selection_required', [])

        set_progress(job, 2, '加载 SDK 设备上下文')
        write_job(job_id, job, jobs_dir)
        with storage_lock(pathlib.Path(accounts_file).parent), (account_library_lock if account_library_lock is not None else nullcontext()):
            _check_cancelled(cancel_event)
            # New per-account device profiles also share one backing file.
            sdk_context, device_profile_id = resolve_sdk_context_for_credential(
                account_id,
                credential,
                private_rows,
                context_path=pathlib.Path(context_path),
                device_profiles_path=pathlib.Path(device_profiles_path),
                allow_mumu_context=allow_mumu_context,
                adb=adb,
                serial=serial,
            )
        if device_profile_id:
            job['deviceProfileId'] = device_profile_id

        profiles, bindings = network_profiles.load_network_profiles(pathlib.Path(network_profiles_path))
        network_profile = network_profiles.profile_for_account(
            account_id,
            profiles,
            bindings,
            profile_id=network_profile_id,
        )
        transport = network_transport.build_transport(network_profile)
        job.update({
            'networkProfileId': network_profile.profile_id,
            'proxyRegion': network_profile.region,
            'network': transport.redacted_meta(),
        })
        write_job(job_id, job, jobs_dir)
        # Direct mode also needs one CookieJar for channel/challenge/resume/player.
        login_opener = transport.opener

        set_progress(job, 3, '正在执行渠道 SDK 账号密码登录' if task_provider == 'legacy' else '正在准备 NI 登录')
        phase = 'channel'
        write_job(job_id, job, jobs_dir)
        _check_cancelled(cancel_event)
        def on_login_stage(stage_name, status, code):
            nonlocal diagnostics
            _check_cancelled(cancel_event)
            diagnostics = mark_stage(diagnostics, stage_name, status, code=code)
            job['loginDiagnostics'] = diagnostics
            write_job(job_id, job, jobs_dir)

        resumed_session = False
        if task_provider == 'ni':
            result = None
            ni_inventory = pathlib.Path(accounts_file).parent / NI_AUTHORIZATION_FILE_NAME
            try:
                ni_authorization = load_ni_authorization(
                    ni_inventory, account_id, credential.get('account'), credential.get('password'))
            except NiAuthorizationStoreError:
                raise LoginStageError('channel', 'storage_error', message='NI 授权缓存不可用或格式无效') from None

            if ni_authorization is not None:
                set_progress(job, 3, '正在使用已保存的 NI 授权续登')
                write_job(job_id, job, jobs_dir)
                try:
                    result, server_ids = _ni_session_login(
                        account=account, region_id=region_id, target_server_ids=server_ids,
                        authorization=ni_authorization, output_dir=pathlib.Path(output_dir) / job_id,
                        timeout=timeout, opener=login_opener, on_stage=on_login_stage,
                        cancel_event=cancel_event, resume=True)
                except NiResumeRejected as rejected:
                    # 渠道明确拒绝已保存授权：同一任务、同一提供方内回退一次完整 NI 登录。
                    diagnostics = mark_stage(diagnostics, rejected.stage_error.phase, 'expired',
                                             code=rejected.stage_error.numeric_code)
                    job['loginDiagnostics'] = diagnostics
                    write_job(job_id, job, jobs_dir)
                else:
                    resumed_session = True
                    diagnostics = mark_stage(diagnostics, 'channel', 'not_checked')
                    job['loginDiagnostics'] = diagnostics

            if result is None:
                set_progress(job, 3, '正在执行 NI 渠道登录（绑定 + 渠道登录）')
                write_job(job_id, job, jobs_dir)
                on_login_stage('channel', 'checking', None)
                channel_material = ni_login.full_channel_login(
                    account=credential['account'], password=credential['password'],
                    timeout=timeout, opener=login_opener)
                on_login_stage('channel', 'passed', channel_material.get('responseCode'))
                _check_cancelled(cancel_event)
                ni_authorization = {
                    'token': channel_material['app_pst'],
                    'uid': channel_material['uid'],
                    'uname': channel_material['uname'],
                }
                result, server_ids = _ni_session_login(
                    account=account, region_id=region_id, target_server_ids=server_ids,
                    authorization=ni_authorization, output_dir=pathlib.Path(output_dir) / job_id,
                    timeout=timeout, opener=login_opener, on_stage=on_login_stage,
                    cancel_event=cancel_event, resume=False)
                try:
                    save_ni_authorization(
                        ni_inventory, account_id, credential.get('account'), credential.get('password'),
                        token=ni_authorization['token'], uid=ni_authorization['uid'], uname=ni_authorization['uname'])
                except NiAuthorizationStoreError:
                    raise LoginStageError('account_storage', 'storage_error', message='NI 授权缓存保存失败') from None
            job['sessionResumed'] = resumed_session
            diagnostics = material_ready(diagnostics)
            job['loginDiagnostics'] = diagnostics
            phase = 'account_storage'
        else:
            sdk_material = channel_login.channel_login(
                account=credential['account'],
                password=credential['password'],
                sdk_context=sdk_context,
                timeout=timeout,
                opener=login_opener,
                on_stage=on_login_stage,
                network_profile=network_profile,
                cancelled=lambda: bool(cancel_event is not None and cancel_event.is_set()),
            )
            diagnostics = mark_stage(diagnostics, 'channel', 'passed', code=sdk_material.get('responseCode'))
            job['loginDiagnostics'] = diagnostics
            _check_cancelled(cancel_event)

            if not server_ids:
                phase = 'server_list'
                diagnostics = mark_stage(diagnostics, phase, 'checking')
                job['loginDiagnostics'] = diagnostics
                set_progress(job, 4, '正在查询当前渠道身份的角色区服候选，不遍历登录')
                write_job(job_id, job, jobs_dir)
                servers = game_server_discovery.fetch_role_servers(
                    clean_text(sdk_material.get('uid')), opener=login_opener, timeout=timeout,
                    user_agent=channel_login.context_value(sdk_context, 'captcha_user_agent',
                                                           default=game_server_discovery.DEFAULT_USER_AGENT),
                    cancelled=lambda: bool(cancel_event is not None and cancel_event.is_set()),
                )
                _check_cancelled(cancel_event)
                server_id = game_server_discovery.select_role_server(
                    servers, server_range=account_server_range(account, credential))
                server_ids = [server_id]
                diagnostics = mark_stage(diagnostics, 'server_list', 'passed')
                job['loginDiagnostics'] = diagnostics
            phase = 'player_login'
            result = player_login_probe(
                region_id=region_id,
                server_ids=server_ids,
                sdk_material=sdk_material,
                sdk_context=sdk_context,
                # Concurrent aliases can resolve to the same player in the same
                # second. Give each refresh its own directory so login material
                # atomic temp paths cannot collide across accounts.
                output_dir=pathlib.Path(output_dir) / job_id,
                timeout=timeout,
                job=job,
                job_id=job_id,
                jobs_dir=jobs_dir,
                opener=login_opener,
                **({'cancel_event': cancel_event} if cancel_event is not None else {}),
            )
            diagnostics = material_ready(diagnostics)
            job['loginDiagnostics'] = diagnostics
            phase = 'account_storage'

        set_progress(job, 5, '写入登录 JSON 并更新账号状态')
        write_job(job_id, job, jobs_dir)
        with storage_lock(pathlib.Path(accounts_file).parent), (account_library_lock if account_library_lock is not None else nullcontext()):
            _check_cancelled(cancel_event)
            if strict_batch_runtime:
                account, accounts, _credential, private_rows = _validate_strict_batch_association(
                    account_id,
                    accounts_file=accounts_file,
                    private_csv=private_csv,
                    expected_identity=strict_credential_identity,
                )
                latest_account = account
            else:
                # Other account logins may have finished since the initial read.
                # Merge into the current catalog, never write a stale snapshot.
                accounts = read_accounts(accounts_file)
                account = next((row for row in accounts if clean_text(row.get('id')) == account_id), account)
                _, private_rows = find_private_credential(account_id, private_csv, account)
                for row in private_rows:
                    if clean_text(row.get('account_id')) == account_id and not clean_text(row.get('device_profile_id')):
                        row['device_profile_id'] = device_profile_id
            updated = apply_success_account(account, result, diagnostics)
            write_accounts(replace_account(accounts, updated), accounts_file)
            runtime_account_persisted = True
            latest_account = updated
            write_private_rows(update_private_success(private_rows, account_id, result), private_csv)
            diagnostics = mark_stage(updated['loginDiagnostics'], 'account_storage', 'passed')
            # Keep this write under the same shared catalog lock.
            updated['loginDiagnostics'] = diagnostics
            write_accounts(replace_account(accounts, updated), accounts_file)
        set_progress(job, 6, '登录 JSON 已获取，游戏 WSS 尚未验证')
        job.update({
            'status': 'success',
            'finishedAt': now_iso(),
            'loginProvider': task_provider,
            'loginMaterialPath': result['loginMaterialPath'],
            'playerId': result['playerId'],
            'serverId': result['serverId'],
            'loginDiagnostics': diagnostics,
            **({'sessionResumed': resumed_session} if task_provider == 'ni' else {}),
        })
        write_job(job_id, job, jobs_dir)
        return {
            'ok': True,
            'jobId': job_id,
            'accountId': account_id,
            'regionId': region_id,
            'serverId': result['serverId'],
            'playerId': result['playerId'],
            'loginMaterialPath': result['loginMaterialPath'],
            'loginProvider': task_provider,
            'loginDiagnostics': diagnostics,
            **({'sessionResumed': resumed_session} if task_provider == 'ni' else {}),
        }
    except Exception as exc:
        if isinstance(exc, LoginProviderConfigError):
            pass  # 配置错误发生在任何登录阶段之前，不写入阶段诊断。
        else:
            if isinstance(exc, LoginStageError) and exc.phase == 'material':
                diagnostics = mark_stage(diagnostics, 'player_login', 'passed', code=0)
            diagnostics = mark_failure(diagnostics, exc, phase)
        job['loginDiagnostics'] = diagnostics
        account_library_error = isinstance(exc, AccountLibrarySyncError)
        if isinstance(exc, LoginProviderConfigError):
            message = '未知的登录方式配置'
            error_code = 'login_provider_invalid'
            error_phase = 'channel'
        elif account_library_error:
            message = str(exc)
            error_code = exc.error_code
            error_phase = exc.phase
        else:
            message = channel_login.redact_text(str(exc)).replace('\n', ' ')[:240]
            detail = failure_details(exc, phase)
            error_code = f"{detail['phase']}_{detail['status']}"
            error_phase = detail['phase']
            if isinstance(exc, game_server_discovery.ServerSelectionError):
                error_code = exc.error_code
                job['serverCandidates'] = list(exc.candidates)
        cancelled = isinstance(exc, LoginRefreshCancelled) or bool(cancel_event is not None and cancel_event.is_set())
        if runtime_account_persisted and latest_account is not None and not cancelled:
            # A library-sync failure must not erase already-issued HTTP material.
            # Still expose its distinct storage phase instead of a false green row.
            try:
                with storage_lock(pathlib.Path(accounts_file).parent), (account_library_lock if account_library_lock is not None else nullcontext()):
                    current_accounts = read_accounts(accounts_file)
                    current = next((item for item in current_accounts if clean_text(item.get('id')) == account_id), None)
                    if current and current.get('loginMaterialPath') == latest_account.get('loginMaterialPath'):
                        current['loginDiagnostics'] = diagnostics
                        write_accounts(replace_account(current_accounts, current), accounts_file)
            except Exception:
                pass
        if (strict_batch_runtime and latest_account is not None and strict_credential_identity is not None
                and not runtime_account_persisted and not cancelled):
            try:
                with storage_lock(pathlib.Path(accounts_file).parent), (account_library_lock if account_library_lock is not None else nullcontext()):
                    latest_account, accounts, _credential, live_private_rows = _validate_strict_batch_association(
                        account_id,
                        accounts_file=accounts_file,
                        private_csv=private_csv,
                        expected_identity=strict_credential_identity,
                    )
                    write_accounts(
                        replace_account(accounts, apply_failure_account(latest_account, message, diagnostics)),
                        accounts_file,
                    )
                    if private_rows and not account_library_error:
                        write_private_rows(
                            update_private_failure(live_private_rows, account_id, message),
                            private_csv,
                        )
            except Exception:
                pass
        elif latest_account is not None and not runtime_account_persisted and not cancelled and not strict_batch_runtime:
            try:
                with storage_lock(pathlib.Path(accounts_file).parent), (account_library_lock if account_library_lock is not None else nullcontext()):
                    accounts = read_accounts(accounts_file)
                    latest_account = next((row for row in accounts if clean_text(row.get('id')) == account_id), latest_account)
                    write_accounts(replace_account(accounts, apply_failure_account(latest_account, message, diagnostics)), accounts_file)
            except Exception:
                pass
        # A private-library sync failure means the preceding write may already
        # have replaced the CSV before XLSX sync failed.  Retrying here would
        # invoke the same failing XLSX sync a second time and could leave the
        # job stuck in ``running``.  For other failures, preserve the existing
        # best-effort account error writeback.
        if private_rows and not account_library_error and not cancelled and not strict_batch_runtime:
            try:
                with storage_lock(pathlib.Path(accounts_file).parent), (account_library_lock if account_library_lock is not None else nullcontext()):
                    _, private_rows = find_private_credential(account_id, private_csv, latest_account)
                    write_private_rows(update_private_failure(private_rows, account_id, message), private_csv)
            except Exception:
                pass
        job.update({
            'status': 'failed',
            'finishedAt': now_iso(),
            'message': message,
            **({'errorCode': error_code, 'phase': error_phase} if error_code else {}),
        })
        set_progress(job, PROGRESS_TOTAL, f'登录 JSON 刷新失败：{message}')
        try:
            write_job(job_id, job, jobs_dir)
        except Exception:
            pass
        result = {
            'ok': False,
            'jobId': job_id,
            'accountId': account_id,
            'error': message,
            'loginDiagnostics': diagnostics,
            **({'loginProvider': task_provider} if task_provider else {}),
        }
        if error_code:
            result.update({'errorCode': error_code, 'phase': error_phase})
        if 'serverCandidates' in job:
            result['serverCandidates'] = job['serverCandidates']
        return result


def refresh_account_login_material(account_id: str, **kwargs) -> dict[str, Any]:
    """Compatibility facade: every pool caller crosses the shared gateway."""
    from login_gateway import run_pool_refresh
    return run_pool_refresh(_refresh_account_login_material_impl, account_id, **kwargs)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Refresh login material from saved private credentials')
    parser.add_argument('--account-id', required=True)
    parser.add_argument('--job-id', default='')
    parser.add_argument('--accounts-file', default=str(ACCOUNTS_FILE))
    parser.add_argument('--private-csv', default=str(PRIVATE_CSV))
    parser.add_argument('--context-json', default=str(CONTEXT_PATH))
    parser.add_argument('--device-profiles-json', default=str(DEVICE_PROFILES_PATH))
    parser.add_argument('--network-profiles-json', default=str(NETWORK_PROFILES_PATH))
    parser.add_argument('--network-profile-id', default='')
    parser.add_argument('--output-dir', default=str(OUTPUT_DIR))
    parser.add_argument('--jobs-dir', default=str(JOBS_DIR))
    parser.add_argument('--server-id', type=int, default=0)
    parser.add_argument('--no-probe-range', action='store_true', help='兼容旧参数；所有模式均不再遍历服段')
    parser.add_argument('--max-probe', type=int, default=64, help='兼容旧参数；不再产生多区服登录')
    parser.add_argument('--no-server-discovery', action='store_true', help='未知区服时不请求 server/list，直接要求选择')
    parser.add_argument('--no-mumu-context', action='store_true')
    parser.add_argument('--adb', default='')
    parser.add_argument('--serial', default='')
    parser.add_argument('--timeout', type=float, default=20)
    parser.add_argument('--login-provider', default='', help='单任务覆盖登录方式：legacy 或 ni；缺省使用账号保存的 loginMethod，未配置时使用 ni')
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    result = refresh_account_login_material(
        args.account_id,
        accounts_file=pathlib.Path(args.accounts_file),
        private_csv=pathlib.Path(args.private_csv),
        context_path=pathlib.Path(args.context_json),
        device_profiles_path=pathlib.Path(args.device_profiles_json),
        network_profiles_path=pathlib.Path(args.network_profiles_json),
        network_profile_id=args.network_profile_id,
        output_dir=pathlib.Path(args.output_dir),
        jobs_dir=pathlib.Path(args.jobs_dir),
        allow_mumu_context=not args.no_mumu_context,
        adb=args.adb,
        serial=args.serial,
        explicit_server_id=args.server_id or None,
        probe_range=not args.no_probe_range,
        max_probe=args.max_probe,
        auto_discover_server=not args.no_server_discovery,
        timeout=args.timeout,
        job_id=args.job_id,
        login_provider=args.login_provider,
    )
    print(safe_json(result))
    return 0 if result.get('ok') else 1


if __name__ == '__main__':
    raise SystemExit(main())
