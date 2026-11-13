#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""复用已保存登录材料，批量刷新已有跨服 Top 妖盟数据。"""

from __future__ import annotations

from account_task_lock import account_keys, task_lease, AccountBusy

import argparse
import calendar
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
import json
import pathlib
import re
import sqlite3
import threading
import uuid
from typing import Any, Iterable, Sequence
from zoneinfo import ZoneInfo

import history_db
from rating_quota_collection import quota_only_targets
import collect_cross_region as cross_collector
from login_diagnostics import (
    LoginStageError, MESSAGES, is_explicit_session_expiry, material_ready, sanitize_diagnostics,
)

from collect_cross_region import (
    OUTPUT_DIR,
    apply_job_result,
    load_accounts,
    now_iso,
    process_failure_text,
    run_cross_top_and_publish,
    run_command,
    safe_job_status,
    save_account,
    write_job,
)
from refresh_login_material_from_credentials import (
    PRIVATE_CSV,
    refresh_account_login_material,
    read_private_rows,
)


SECRET_ASSIGN_RE = re.compile(
    r'(?i)\b(token|password|pwd|app_pst|openid|authorization)\s*=\s*([^\s&]+)'
)
MAX_MESSAGE_LEN = 240
DEFAULT_CONCURRENCY = 12
SDK_REFRESH_CONCURRENCY = 1
SAVE_ACCOUNT_LOCK = threading.Lock()
SDK_REFRESH_GATE = threading.BoundedSemaphore(SDK_REFRESH_CONCURRENCY)
LOCAL_TZ = ZoneInfo('Asia/Shanghai')


def sanitize_message(value: object) -> str:
    """压缩命令输出并遮蔽常见 secret=xxx 片段。"""
    text = str(value).replace('\r', ' ').replace('\n', ' ').strip()
    text = re.sub(r'\s+', ' ', text)
    text = SECRET_ASSIGN_RE.sub(lambda m: f'{m.group(1)}=***', text)
    return text[:MAX_MESSAGE_LEN]


def is_token_expired_message(message: str) -> bool:
    return is_explicit_session_expiry(message)


def account_region_id(account: dict[str, Any]) -> int:
    try:
        region_id = int(account.get('regionId') or 0)
    except (TypeError, ValueError):
        return 0
    return region_id if region_id > 0 else 0


def clean_text(value: object) -> str:
    return '' if value is None else str(value).strip()


def to_int(value: object) -> int | None:
    try:
        if value is None or value == '':
            return None
        return int(value)
    except (TypeError, ValueError):
        return None


def parse_server_range(value: object) -> tuple[int | None, int | None]:
    match = re.search(r'(\d{6,})\s*[-–]\s*(\d{6,})', clean_text(value))
    if not match:
        return None, None
    start, end = int(match.group(1)), int(match.group(2))
    if end < start:
        return None, None
    return start, end


def clean_top_n(value: object, default: int = 3) -> int:
    parsed = to_int(value)
    if parsed is None:
        return default
    return max(1, min(20, parsed))


def private_row_has_credentials(row: dict[str, str]) -> bool:
    return bool(clean_text(row.get('account')) and clean_text(row.get('password')))


def private_row_to_account(row: dict[str, str]) -> dict[str, Any]:
    region_id = to_int(row.get('region_id')) or 0
    account_id = clean_text(row.get('account_id')) or (f'cross-{region_id}' if region_id else '')
    cross_server_name = clean_text(row.get('cross_server_name')) or f'跨服 {region_id}'
    account_text = clean_text(row.get('account'))
    server_start, server_end = parse_server_range(row.get('server_range'))
    return {
        'id': account_id,
        'label': f'{region_id} {cross_server_name}{(" " + account_text) if account_text else ""}',
        'regionId': region_id,
        'crossServerName': cross_server_name,
        'serverRange': clean_text(row.get('server_range')) or None,
        'serverStart': server_start,
        'serverEnd': server_end,
        'topN': clean_top_n(row.get('top_n')),
        'loginMaterialPath': clean_text(row.get('login_material_path')) or None,
        'playerId': to_int(row.get('player_id')),
        'tokenStatus': clean_text(row.get('token_status')) or 'pending',
        'lastVerifiedAt': clean_text(row.get('last_verified_at')) or None,
        'lastCollectedAt': None,
        'lastError': None,
        'note': clean_text(row.get('note')) or '私密 CSV 自动补入；等待刷新登录 JSON',
        'createdAt': now_iso(),
        'updatedAt': now_iso(),
    }


def load_private_credential_accounts() -> list[dict[str, Any]]:
    accounts: list[dict[str, Any]] = []
    try:
        rows = read_private_rows(PRIVATE_CSV)
    except Exception:
        return accounts
    for row in rows:
        if not private_row_has_credentials(row):
            continue
        account = private_row_to_account(row)
        if account.get('id') and account_region_id(account):
            accounts.append(account)
    return accounts


def merge_accounts_with_private_credentials(accounts: list[dict[str, Any]]) -> list[dict[str, Any]]:
    existing_ids = {clean_text(account.get('id')) for account in accounts}
    merged = [*accounts]
    for account in load_private_credential_accounts():
        account_id = clean_text(account.get('id'))
        if account_id in existing_ids:
            continue
        existing_ids.add(account_id)
        merged.append(account)
    return merged


def has_private_credentials(account: dict[str, Any]) -> bool:
    account_id = clean_text(account.get('id'))
    region_id = account_region_id(account)
    try:
        rows = read_private_rows(PRIVATE_CSV)
    except Exception:
        return False
    for row in rows:
        if not private_row_has_credentials(row):
            continue
        row_account_id = clean_text(row.get('account_id'))
        if row_account_id and row_account_id == account_id:
            return True
        if not row_account_id and region_id and to_int(row.get('region_id')) == region_id:
            same_region = [item for item in rows if to_int(item.get('region_id')) == region_id and private_row_has_credentials(item)]
            return len(same_region) == 1
    return False


def make_result_row(account: dict[str, Any], *, status: str, message: str, started_at: str) -> dict[str, Any]:
    return {
        'accountId': str(account.get('id') or ''),
        'regionId': account_region_id(account),
        'crossServerName': str(account.get('crossServerName') or account.get('label') or ''),
        'status': status,
        'message': sanitize_message(message),
        'startedAt': started_at,
        'finishedAt': now_iso(),
    }


def recount(job: dict[str, Any]) -> None:
    results = job.get('results') or []
    job['success'] = sum(1 for row in results if row.get('status') == 'success')
    job['failed'] = sum(1 for row in results if row.get('status') == 'failed')
    job['skipped'] = sum(1 for row in results if row.get('status') == 'skipped')


def write_progress(job: dict[str, Any]) -> None:
    recount(job)
    write_job(str(job['id']), job)


def normalize_region_ids(values: Sequence[str] | None) -> set[int] | None:
    if not values:
        return None
    region_ids: set[int] = set()
    for value in values:
        for part in str(value).split(','):
            part = part.strip()
            if not part:
                continue
            region_ids.add(int(part))
    return region_ids


def parse_timestamp(value: object) -> datetime | None:
    text = clean_text(value)
    if not text:
        return None
    normalized = text.replace('Z', '+00:00')
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        for fmt in ('%Y-%m-%d %H:%M:%S', '%Y-%m-%d'):
            try:
                parsed = datetime.strptime(text, fmt)
                break
            except ValueError:
                continue
        else:
            return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=LOCAL_TZ)
    return parsed


def local_date_of(value: object) -> object | None:
    parsed = parse_timestamp(value)
    if not parsed:
        return None
    return parsed.astimezone(LOCAL_TZ).date()


def account_collected_on_local_date(account: dict[str, Any], target_date: object) -> bool:
    return local_date_of(account.get('lastCollectedAt')) == target_date


def local_month_of(value: object) -> tuple[int, int] | None:
    parsed = parse_timestamp(value)
    if not parsed:
        return None
    local_value = parsed.astimezone(LOCAL_TZ)
    return local_value.year, local_value.month


def account_collected_in_local_month(account: dict[str, Any], target_month: tuple[int, int]) -> bool:
    return local_month_of(account.get('lastCollectedAt')) == target_month


def filter_accounts_pending_today(accounts: Iterable[dict[str, Any]], *, now_text: object | None = None) -> list[dict[str, Any]]:
    rows = list(accounts)
    today = local_date_of(now_text or now_iso())
    if today is None:
        today = datetime.now(timezone.utc).astimezone(LOCAL_TZ).date()
    successful_region_ids = {
        account_region_id(account)
        for account in rows
        if account_region_id(account) and account_collected_on_local_date(account, today)
    }
    return [
        account
        for account in rows
        if not account_region_id(account) or account_region_id(account) not in successful_region_ids
    ]


def _read_rating_merge_region_cutoffs(
    db_path: object,
    rating_month: tuple[int, int],
) -> tuple[str, dict[int, str], dict[int, str], frozenset[str]]:
    """Read merge markers without opening/creating a writable history DB.

    Returns the region and server cutoff maps from whichever marker tables are
    present. A readable old DB with neither table is "legacy"; an unreadable
    DB is "unavailable" and intentionally keeps every account pending.
    """
    path = pathlib.Path(db_path)
    if not path.is_file():
        return "unavailable", {}, {}, frozenset()
    year, month = rating_month
    month_end = f"{year:04d}-{month:02d}-{calendar.monthrange(year, month)[1]:02d} 23:59:59"
    conn: sqlite3.Connection | None = None
    try:
        uri = path.resolve().as_uri() + "?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=5)
        tables = {
            str(row[0])
            for row in conn.execute(
                "select name from sqlite_master where type='table' and name in "
                "('rating_merge_invalidations', 'rating_merge_server_invalidations')"
            )
        }
        if not tables:
            return "legacy", {}, {}, frozenset()
        region_cutoffs: dict[int, str] = {}
        server_cutoffs: dict[int, str] = {}
        if "rating_merge_invalidations" in tables:
            rows = conn.execute(
                """
                select region_id, max(invalidated_at)
                from rating_merge_invalidations
                where invalidated_at <= ?
                group by region_id
                """,
                (month_end,),
            ).fetchall()
            for row in rows:
                try:
                    region_id = int(row[0])
                except (TypeError, ValueError):
                    continue
                if region_id > 0 and row[1] is not None:
                    region_cutoffs[region_id] = str(row[1])
        if "rating_merge_server_invalidations" in tables:
            rows = conn.execute(
                """
                select server_id, max(invalidated_at)
                from rating_merge_server_invalidations
                where invalidated_at <= ?
                group by server_id
                """,
                (month_end,),
            ).fetchall()
            for row in rows:
                try:
                    server_id = int(row[0])
                except (TypeError, ValueError):
                    continue
                if server_id > 0 and row[1] is not None:
                    server_cutoffs[server_id] = str(row[1])
        return "available", region_cutoffs, server_cutoffs, frozenset(tables)
    except (OSError, sqlite3.Error, ValueError):
        return "unavailable", {}, {}, frozenset()
    finally:
        if conn is not None:
            conn.close()


def _after_merge_cutoff(collected_at: object, cutoff: str) -> bool:
    parsed = parse_timestamp(collected_at)
    if parsed is None:
        return False
    try:
        # SQLite history timestamps are naive Asia/Shanghai wall-clock values;
        # lastCollectedAt may be a UTC ISO timestamp and is normalized below.
        cutoff_at = datetime.strptime(cutoff, "%Y-%m-%d %H:%M:%S").replace(tzinfo=LOCAL_TZ)
    except ValueError:
        return False
    return parsed.astimezone(timezone.utc) > cutoff_at


def _account_server_scope(account: dict[str, Any]) -> tuple[int, int] | None:
    """Return only a complete, positive configured server range as evidence."""
    def strict_positive_int(value: object) -> int | None:
        if isinstance(value, bool):
            return None
        if isinstance(value, int):
            return value if value > 0 else None
        if isinstance(value, str) and value.isascii() and value.isdigit():
            parsed = int(value)
            return parsed if parsed > 0 else None
        return None

    first = strict_positive_int(account.get('serverStart'))
    last = strict_positive_int(account.get('serverEnd'))
    if first is None or last is None or last < first:
        return None
    return first, last


def filter_accounts_pending_month(
    accounts: Iterable[dict[str, Any]],
    *,
    now_text: object | None = None,
    db_path: object | None = None,
) -> list[dict[str, Any]]:
    rows = list(accounts)
    month = local_month_of(now_text or now_iso())
    if month is None:
        local_now = datetime.now(timezone.utc).astimezone(LOCAL_TZ)
        month = local_now.year, local_now.month
    marker_state, region_cutoffs, server_cutoffs, marker_tables = _read_rating_merge_region_cutoffs(
        db_path if db_path is not None else history_db.DEFAULT_DB_PATH,
        month,
    )
    global_server_cutoff = max(server_cutoffs.values(), default=None)
    global_region_cutoff = max(region_cutoffs.values(), default=None)
    partial_marker_schema = bool(marker_tables) and marker_tables != frozenset({
        'rating_merge_invalidations', 'rating_merge_server_invalidations',
    })

    def applicable_cutoff(account: dict[str, Any]) -> str | None:
        cutoffs: list[str] = []
        region_id = account_region_id(account)
        region_cutoff = region_cutoffs.get(region_id)
        if region_cutoff:
            cutoffs.append(region_cutoff)
        server_scope = _account_server_scope(account)
        if 'rating_merge_server_invalidations' in marker_tables:
            if server_scope is None:
                # Without a trustworthy source range, a later server event may
                # still intersect this account. Compare against the latest
                # known server invalidation rather than marking all accounts
                # pending unconditionally.
                if global_server_cutoff:
                    cutoffs.append(global_server_cutoff)
            else:
                first, last = server_scope
                in_scope = [
                    cutoff for server_id, cutoff in server_cutoffs.items()
                    if first <= server_id <= last
                ]
                cutoffs.extend(in_scope)
        elif partial_marker_schema and global_region_cutoff:
            # A partial marker schema cannot prove that server-scoped events
            # were recorded. Fail closed only for accounts whose last success
            # predates a known invalidation, not for unrelated/newer accounts.
            cutoffs.append(global_region_cutoff)
        return max(cutoffs, default=None)

    successful_region_ids = {
        account_region_id(account)
        for account in rows
        if (
            account_region_id(account)
            and account_collected_in_local_month(account, month)
            and marker_state != "unavailable"
            and (
                marker_state == "legacy"
                or applicable_cutoff(account) is None
                or _after_merge_cutoff(account.get('lastCollectedAt'), applicable_cutoff(account) or '')
            )
        )
    }
    return [
        account
        for account in rows
        if not account_region_id(account) or account_region_id(account) not in successful_region_ids
    ]


def select_rating_accounts(accounts: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    by_region: dict[int, dict[str, Any]] = {}
    for account in accounts:
        region_id = account_region_id(account)
        if (
            not region_id
            or account.get('ratingAccount') is not True
        ):
            continue
        current = by_region.get(region_id)
        if current is None or clean_text(account.get('updatedAt')) > clean_text(current.get('updatedAt')):
            by_region[region_id] = account
    return list(by_region.values())


def select_accounts(
    accounts: Iterable[dict[str, Any]],
    *,
    region_ids: set[int] | None = None,
    limit: int | None = None,
) -> list[dict[str, Any]]:
    selected = [
        account
        for account in accounts
        if region_ids is None or account_region_id(account) in region_ids
    ]
    selected.sort(key=lambda account: (account_region_id(account), str(account.get('id') or '')))
    if limit is not None and limit >= 0:
        return selected[:limit]
    return selected


def failure_message(stdout: bytes | None, stderr: bytes | None) -> str:
    message = process_failure_text(stdout, stderr)
    return sanitize_message(message or '跨服 Top 采集失败')


def save_account_threadsafe(account: dict[str, Any]) -> None:
    with SAVE_ACCOUNT_LOCK:
        save_account(account)


def run_existing_login_once(
    account: dict[str, Any],
    login_path: str,
    *,
    started_at: str,
    stage_label: str,
    quota_targets: dict[str, int] | None = None,
) -> tuple[bool, str]:
    try:
        proc = run_cross_top_and_publish(
            account,
            login_path,
            f'daily-{account_region_id(account)}-{stage_label}-{started_at}',
            command_runner=run_command,
            output_root=OUTPUT_DIR,
            **({'quota_only_targets': quota_targets} if quota_targets else {}),
        )
    except Exception as exc:
        return False, sanitize_message(exc)
    if proc.returncode != 0:
        failure = sanitize_diagnostics(account.get('loginDiagnostics')).get('lastFailure')
        if failure:
            prefix = 'WS 登录' if failure['phase'] == 'wss_login' else '当前阶段未完成'
            return False, str(LoginStageError(failure['phase'], failure['status'], failure.get('code'),
                                             f"{prefix}：{MESSAGES[failure['status']]}"))
        return False, failure_message(proc.stdout, proc.stderr)
    return True, '跨服 Top 更新完成'


def apply_refreshed_login_result(account: dict[str, Any], refresh_result: dict[str, Any]) -> dict[str, Any]:
    updated = dict(account)
    login_path = str(refresh_result.get('loginMaterialPath') or '').strip()
    if login_path:
        updated['loginMaterialPath'] = login_path
        updated['tokenStatus'] = 'valid'  # fresh material, WSS still unverified
        updated['lastError'] = None
    else:
        updated['loginMaterialPath'] = ''  # never silently reuse an old path after a malformed refresh result
    for key in ('serverId', 'playerId'):
        if refresh_result.get(key) not in (None, ''):
            updated[key] = refresh_result[key]
    updated['updatedAt'] = now_iso()
    updated['loginDiagnostics'] = sanitize_diagnostics(refresh_result['loginDiagnostics']) if refresh_result.get('loginDiagnostics') else material_ready()
    updated['loginMaterialCapturedAt'] = now_iso()
    updated['lastVerifiedAt'] = None
    return updated


def refresh_login_material_for_daily(account: dict[str, Any]) -> dict[str, Any]:
    account_id = str(account.get('id') or '').strip()
    if not account_id:
        return {'ok': False, 'error': '账号缺少 accountId'}
    # Only this batch's SDK stage is queued; other jobs/accounts are independent.
    # The refresh implementation protects its short storage writes itself.
    with SDK_REFRESH_GATE:
        result = refresh_account_login_material(
            account_id,
            job_id=f'daily-refresh-{account_region_id(account)}-{uuid.uuid4().hex[:8]}',
            allow_mumu_context=False,
        )
        if result.get('loginDiagnostics'):
            account['loginDiagnostics'] = sanitize_diagnostics(result['loginDiagnostics'])
        return result


@task_lease(lambda b: account_keys(str(b["account"].get("id") or ""), accounts_file=cross_collector.ACCOUNTS_FILE),
    on_busy=lambda b: make_result_row(b["account"], status="skipped", message=str(AccountBusy()), started_at=now_iso()))
def run_one_account(
    account: dict[str, Any],
    *,
    dry_run: bool = False,
    rating_only: bool = False,
    quota_targets: dict[str, int] | None = None,
) -> dict[str, Any]:
    started_at = now_iso()
    region_id = account_region_id(account)
    if not region_id:
        return make_result_row(account, status='skipped', message='账号缺少 regionId', started_at=started_at)

    login_path = str(account.get('loginMaterialPath') or '').strip()
    if not login_path:
        if not has_private_credentials(account):
            return make_result_row(
                account,
                status='skipped',
                message='账号缺少登录材料路径，且未保存账号密码',
                started_at=started_at,
            )
        refresh_result = refresh_login_material_for_daily(account)
        if not refresh_result.get('ok'):
            refresh_error = sanitize_message(refresh_result.get('error') or refresh_result.get('message') or '自动刷新登录 JSON 失败')
            save_account_threadsafe(
                apply_job_result(
                    account,
                    ok=False,
                    error=f'账号缺少登录材料路径，自动刷新失败：{refresh_error}',
                    expired=False,
                )
            )
            return make_result_row(
                account,
                status='failed',
                message=f'账号缺少登录材料路径，自动刷新失败：{refresh_error}',
                started_at=started_at,
            )
        refreshed_account = apply_refreshed_login_result(account, refresh_result)
        refreshed_login_path = str(refreshed_account.get('loginMaterialPath') or '').strip()
        if not refreshed_login_path:
            refresh_error = '自动刷新成功但没有返回登录 JSON 路径'
            save_account_threadsafe(apply_job_result(account, ok=False, error=refresh_error, expired=True))
            return make_result_row(account, status='failed', message=refresh_error, started_at=started_at)
        login_path = refreshed_login_path
        account = refreshed_account

    if not pathlib.Path(login_path).exists():
        message = f'登录材料文件不存在：{login_path}'
        save_account_threadsafe(apply_job_result(account, ok=False, error=sanitize_message(message), expired=False))
        return make_result_row(account, status='failed', message=message, started_at=started_at)

    region_output_dir = OUTPUT_DIR / 'cross_regions' / str(region_id)
    if dry_run:
        return make_result_row(
            account,
            status='skipped',
            message=f'dry-run：将使用 {login_path} 更新 {region_output_dir}',
            started_at=started_at,
        )

    def completed(current, path, refreshed=False):
        save_account_threadsafe(apply_job_result(current, ok=True, login_path=path, collected=not quota_targets))
        if rating_only:
            coverage = cross_collector.rating_snapshot_coverage(
                current, db_path=history_db.DEFAULT_DB_PATH, output_root=OUTPUT_DIR)
            pending = sum(reason != 'complete' for _, reason in (coverage or {}).values())
            if coverage is None or pending:
                return make_result_row(current, status='failed', started_at=started_at,
                    message=f'待评级补全：{pending} 个妖盟缺成员评级或名额上限' if coverage else '待评级补全：无法核验当前妖盟覆盖')
            return make_result_row(current, status='success', started_at=started_at,
                message='成员评级及妖盟名额已齐')
        return make_result_row(current, status='success', started_at=started_at,
            message='已刷新登录 JSON 后完成跨服 Top 更新' if refreshed else '跨服 Top 更新完成')

    quota_args = {'quota_targets': quota_targets} if quota_targets else {}
    ok, message = run_existing_login_once(account, login_path, started_at=started_at, stage_label='existing', **quota_args)
    if not ok:
        expired = is_token_expired_message(message)
        if expired:
            refresh_result = refresh_login_material_for_daily(account)
            if refresh_result.get('ok'):
                refreshed_account = apply_refreshed_login_result(account, refresh_result)
                refreshed_login_path = str(refreshed_account.get('loginMaterialPath') or '').strip()
                if not refreshed_login_path:
                    refresh_error = '自动刷新成功但没有返回登录 JSON 路径'
                    save_account_threadsafe(apply_job_result(account, ok=False, error=refresh_error, expired=True))
                    return make_result_row(account, status='failed', message=refresh_error, started_at=started_at)
                ok, retry_message = run_existing_login_once(
                    refreshed_account,
                    refreshed_login_path,
                    started_at=started_at,
                    stage_label='refreshed',
                    **quota_args,
                )
                if ok:
                    return completed(refreshed_account, refreshed_login_path, refreshed=True)
                save_account_threadsafe(
                    apply_job_result(
                        refreshed_account,
                        ok=False,
                        error=retry_message,
                        expired=is_token_expired_message(retry_message),
                    )
                )
                return make_result_row(
                    refreshed_account,
                    status='failed',
                    message=f'登录 JSON 已刷新，但采集仍失败：{retry_message}',
                    started_at=started_at,
                )
            refresh_error = sanitize_message(refresh_result.get('error') or refresh_result.get('message') or '自动刷新登录 JSON 失败')
            save_account_threadsafe(
                apply_job_result(
                    account,
                    ok=False,
                    error=f'登录材料过期，自动刷新失败：{refresh_error}',
                    expired=True,
                )
            )
            return make_result_row(
                account,
                status='failed',
                message=f'登录材料过期，自动刷新失败：{refresh_error}',
                started_at=started_at,
            )
        save_account_threadsafe(
            apply_job_result(
                account,
                ok=False,
                error=message,
                expired=False,
            )
        )
        return make_result_row(account, status='failed', message=message, started_at=started_at)

    return completed(account, login_path)


def normalized_concurrency(value: int | None, total: int) -> int:
    if total <= 0:
        return 1
    try:
        parsed = int(value or DEFAULT_CONCURRENCY)
    except (TypeError, ValueError):
        parsed = DEFAULT_CONCURRENCY
    return max(1, min(parsed, total))


def run_daily_update(
    job_id: str = '',
    *,
    region_ids: set[int] | None = None,
    limit: int | None = None,
    dry_run: bool = False,
    concurrency: int = DEFAULT_CONCURRENCY,
    only_pending_today: bool = False,
    only_pending_month: bool = False,
    rating_only: bool = False,
) -> dict[str, Any]:
    job_id = job_id or str(uuid.uuid4())
    stored_accounts = load_accounts()
    merged_accounts = (
        select_rating_accounts(stored_accounts)
        if rating_only
        else merge_accounts_with_private_credentials(stored_accounts)
    )
    quota_plans = {}
    if only_pending_month or rating_only:
        pending = filter_accounts_pending_month(merged_accounts) if only_pending_month else list(merged_accounts)
        if rating_only:
            month = '%04d-%02d' % (local_month_of(now_iso()) or (datetime.now(LOCAL_TZ).year, datetime.now(LOCAL_TZ).month))
            coverage_by_region = {}
            planned = {str(account.get('id') or '') for account in pending}
            for account in merged_accounts:
                region = account_region_id(account)
                if not region:
                    continue
                if region not in coverage_by_region:
                    coverage_by_region[region] = cross_collector.rating_snapshot_coverage(
                        account, db_path=history_db.DEFAULT_DB_PATH, output_root=OUTPUT_DIR, month=month)
                coverage = coverage_by_region[region]
                account_id = str(account.get('id') or '')
                if account_id not in planned and (not coverage or any(
                    reason != 'complete' for _, reason in coverage.values()
                )):
                    pending.append(account)
                    planned.add(account_id)
                if account_id in planned:
                    quota_plans[account_id] = quota_only_targets(coverage)
        merged_accounts = pending
    elif only_pending_today:
        merged_accounts = filter_accounts_pending_today(merged_accounts)
    accounts = select_accounts(
        merged_accounts,
        region_ids=region_ids,
        limit=limit,
    )
    if rating_only:
        mode = 'only-pending-month' if only_pending_month else 'all-rating'
        target_label = '本月待评级补全账号' if only_pending_month else '全部评级账号'
    else:
        mode = 'only-pending-today' if only_pending_today else 'all-existing'
        target_label = '今日未成功跨服' if only_pending_today else '已有跨服'
    job: dict[str, Any] = {
        'id': job_id,
        'type': 'rating-monthly-update' if rating_only else 'daily-update',
        'mode': mode,
        'status': 'running',
        'createdAt': now_iso(),
        'finishedAt': None,
        'message': f'准备批量更新{target_label}',
        'total': len(accounts),
        'concurrency': normalized_concurrency(concurrency, len(accounts)),
        'success': 0,
        'failed': 0,
        'skipped': 0,
        'results': [],
    }
    write_progress(job)

    results: list[dict[str, Any] | None] = [None] * len(accounts)
    completed = 0
    worker_count = int(job['concurrency'])
    if accounts:
        job['message'] = f'正在并发更新{target_label}：0/{len(accounts)}，并发 {worker_count}'
        write_progress(job)
    with ThreadPoolExecutor(max_workers=worker_count) as executor:
        future_to_index = {
            executor.submit(
                run_one_account,
                account,
                dry_run=dry_run,
                rating_only=rating_only,
                **({'quota_targets': quota_plans[str(account.get('id') or '')]}
                   if quota_plans.get(str(account.get('id') or '')) else {}),
            ): index
            for index, account in enumerate(accounts)
        }
        for future in as_completed(future_to_index):
            index = future_to_index[future]
            account = accounts[index]
            try:
                result = future.result()
            except Exception as exc:
                result = make_result_row(
                    account,
                    status='failed',
                    message=f'{type(exc).__name__}: {exc}',
                    started_at=now_iso(),
                )
            results[index] = result
            completed += 1
            job['results'] = [row for row in results if row is not None]
            job['message'] = f'正在并发更新{target_label}：{completed}/{len(accounts)}，并发 {worker_count}'
            write_progress(job)

    job['results'] = [row for row in results if row is not None]

    recount(job)
    job['finishedAt'] = now_iso()
    if job['failed']:
        job['status'] = 'failed'
        job['message'] = f'更新完成：成功 {job["success"]}，失败 {job["failed"]}，跳过 {job["skipped"]}'
    elif job['total'] == 0:
        job['status'] = 'success'
        job['message'] = f'没有找到可更新的{target_label}'
    else:
        job['status'] = 'success'
        job['message'] = f'更新完成：成功 {job["success"]}，跳过 {job["skipped"]}'
    write_progress(job)
    return job


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Daily update collected cross regions from saved login materials')
    parser.add_argument('--job-id', default='')
    parser.add_argument('--region-id', action='append', default=[], help='只更新指定 regionId；可重复或逗号分隔')
    parser.add_argument('--limit', type=int, default=None)
    parser.add_argument('--dry-run', action='store_true')
    parser.add_argument('--concurrency', type=int, default=DEFAULT_CONCURRENCY, help='并发更新跨服数量，默认 12；SDK 刷新固定串行')
    parser.add_argument('--only-pending-today', action='store_true', help='只更新按本地日期今天还没有成功采集过的跨服')
    parser.add_argument('--rating-only', action='store_true', help='只更新配置为评级账号的跨服')
    parser.add_argument('--only-pending-month', action='store_true', help='只更新本月还没有成功采集评级的跨服')
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        region_ids = normalize_region_ids(args.region_id)
        job = run_daily_update(
            args.job_id,
            region_ids=region_ids,
            limit=args.limit,
            dry_run=args.dry_run,
            concurrency=args.concurrency,
            only_pending_today=args.only_pending_today,
            only_pending_month=args.only_pending_month,
            rating_only=args.rating_only,
        )
        print(safe_job_status(job))
        return 0 if job['status'] == 'success' else 1
    except Exception as exc:
        job_id = args.job_id or str(uuid.uuid4())
        job = {
            'id': job_id,
            'type': 'rating-monthly-update' if args.rating_only else 'daily-update',
            'status': 'failed',
            'createdAt': now_iso(),
            'finishedAt': now_iso(),
            'message': sanitize_message(exc),
            'total': 0,
            'success': 0,
            'failed': 1,
            'skipped': 0,
            'results': [],
        }
        write_job(job_id, job)
        print(safe_job_status(job))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
