"""Collect full Jiuyou snapshots through the same core as local MuMu exports.

The backend supplies a credential-free plan file containing account IDs and
display labels. Account IDs are consumed only by this process for the login
helper; public job records contain labels, indexes, statuses, and counts only.
"""
from __future__ import annotations

import argparse
import asyncio
from concurrent.futures import ThreadPoolExecutor
from contextlib import nullcontext, contextmanager
import datetime as dt
import itertools
import json
import math
import os
import pathlib
import re
import sys
import threading
import uuid
from typing import Any, Iterator

import collect_jiuyou_admin_groups as collector
import account_pool_lock
from account_task_lock import task_lease, account_keys, AccountBusy
from login_diagnostics import sanitize_diagnostics


JOBS_DIR = collector.JOBS_DIR
MAX_CONCURRENCY = 16
PERIOD_CHECK_INTERVAL_SECONDS = 0.5
# Each weekly role reads its whole two-war-zone block (four half zones) in one
# capture; the scheduler then records every half zone it actually covered.
BLOCK_COLLECT_ENABLED = True
NETWORK_SESSION_FAILURES = frozenset({
    'network_error',
    'game_session_error',
    'game_session_expired',
})
SKIP_MESSAGES = {
    'missing_account_id': '账号库缺少账号编号，已跳过',
    'missing_account': '账号库缺少登录账号，已跳过',
    'missing_password': '账号库缺少登录密码，已跳过',
    'missing_region': '账号缺少有效跨服归属，已跳过',
    'missing_server_range': '账号缺少可用服段或角色记录，已跳过',
    'duplicate_config': '账号库编号重复，已跳过',
    'disabled': '账号已停用，已跳过',
    'missing_private_config': '账号尚未配置采集登录材料，已跳过',
    'missing_login_material': '账号没有可用的现存登录 JSON，已跳过',
    'invalid_login_material': '现存登录 JSON 无效，已跳过',
    'login_material_account_mismatch': '现存登录 JSON 与账号或区服不匹配，已跳过',
    'login_material_outside_root': '现存登录 JSON 路径超出允许目录，已跳过',
    'unavailable': '账号配置暂不可用，已跳过',
    'account_not_ready': '账号当前不可用于采集，已跳过',
    'batch_stopped_risk_control': '遇到验证码或防刷限制，已停止本批',
    'batch_stopped_network_failures': '连续网络或会话失败，已停止本批',
    'batch_stopped_period_changed': '活动月份或周次发生变化，已停止本批',
    'period_changed': '采集期间活动月份或周次发生变化，本账号结果未写入',
    'collection_lock_busy': '每日采集正在执行，本批未启动',
    'account_pool_busy': '共享账号池正在使用，本批未启动',
}


class CollectionLockBusy(RuntimeError):
    """Raised when the shared daily-collection lock is already held."""


class AccountPoolLockBusy(RuntimeError):
    """Raised when another collector is using the shared account pool."""


class ScopeMismatchError(RuntimeError):
    """The returned battlefield does not match the explicitly requested scope."""


def _runtime_root() -> pathlib.Path:
    configured = os.environ.get('XDDQ_RUNTIME_ROOT', '').strip()
    if configured:
        return pathlib.Path(configured).resolve()
    return pathlib.Path(__file__).resolve().parents[1]


def collection_lock_path() -> pathlib.Path:
    configured = os.environ.get('XDDQ_COLLECTION_LOCK_FILE', '').strip()
    if configured:
        return pathlib.Path(configured).resolve()
    return (_runtime_root() / 'locks' / 'daily-collection.lock').resolve()


@contextmanager
def collection_lock() -> Iterator[None]:
    """Acquire the same non-blocking cross-process lock as daily collection."""
    path = collection_lock_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a+b') as handle:
        handle.seek(0, os.SEEK_END)
        if handle.tell() == 0:
            handle.write(b'0')
            handle.flush()
        handle.seek(0)
        try:
            if os.name == 'nt':
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise CollectionLockBusy('Daily collection lock is busy') from error
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == 'nt':
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


@contextmanager
def shared_account_pool_lock() -> Iterator[None]:
    """Hold the legacy pool lock used by other account-pool collectors."""
    try:
        with account_pool_lock.pool_lock(collector.holy.DEFAULT_PRIVATE_CSV):
            yield
    except RuntimeError as error:
        if str(error) == 'Shared account pool is busy':
            raise AccountPoolLockBusy('Shared account pool is busy') from None
        raise


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--plan-file', type=pathlib.Path, required=True)
    parser.add_argument('--job-id', required=True)
    parser.add_argument('--concurrency', type=_parse_concurrency, default=MAX_CONCURRENCY)
    parser.add_argument('--interval-seconds', type=_parse_interval_seconds, default=0.0)
    return parser.parse_args(argv)


def _parse_concurrency(value: str) -> int:
    try:
        concurrency = int(value)
    except (TypeError, ValueError) as error:
        raise argparse.ArgumentTypeError('must be an integer from 1 to 16') from error
    if not 1 <= concurrency <= MAX_CONCURRENCY:
        raise argparse.ArgumentTypeError('must be an integer from 1 to 16')
    return concurrency


def _parse_interval_seconds(value: str) -> float:
    try:
        interval_seconds = float(value)
    except (TypeError, ValueError) as error:
        raise argparse.ArgumentTypeError('must be a finite number from 0 to 300') from error
    if not math.isfinite(interval_seconds) or not 0 <= interval_seconds <= 300:
        raise argparse.ArgumentTypeError('must be a finite number from 0 to 300')
    return interval_seconds


def _validate_batch_options(concurrency: Any, interval_seconds: Any) -> tuple[int, float]:
    if type(concurrency) is not int or not 1 <= concurrency <= MAX_CONCURRENCY:
        raise ValueError('concurrency must be an integer from 1 to 16')
    if (isinstance(interval_seconds, bool)
            or not isinstance(interval_seconds, (int, float))
            or not 0 <= interval_seconds <= 300
            or not math.isfinite(interval_seconds)):
        raise ValueError('interval_seconds must be a finite number from 0 to 300')
    return concurrency, float(interval_seconds)


def _safe_public_label(value: Any, index: int) -> str:
    label = re.sub(r'[\r\n\x00-\x1f]+', ' ', str(value or '')).strip()
    return label[:80] or f'账号 {index}'


def read_plan(plan_path: pathlib.Path, job_id: str, metadata: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    """Read the backend-owned account ID plan and remove it after parsing."""
    expected_directory = JOBS_DIR.resolve()
    resolved = plan_path.resolve()
    if resolved.parent != expected_directory:
        raise ValueError('Plan file is outside the Jiuyou jobs directory')
    if resolved.name.lower() != f'{job_id}.plan.json'.lower():
        raise ValueError('Plan file name does not match the job ID')
    try:
        root = json.loads(resolved.read_text(encoding='utf-8-sig'))
    finally:
        # The plan contains account IDs but no credentials. It is an internal
        # handoff only and should not linger beside the public job JSON.
        resolved.unlink(missing_ok=True)
    if not isinstance(root, dict) or root.get('version') != 1 or not isinstance(root.get('accounts'), list):
        raise ValueError('Invalid Jiuyou account plan')
    login_mode = root.get('loginMode', 'refresh_credentials')
    if login_mode not in ('refresh_credentials', 'existing_json'):
        raise ValueError('Invalid Jiuyou login mode')
    if 'blockMode' in root and not isinstance(root['blockMode'], bool):
        raise ValueError('Invalid Jiuyou block mode')
    if 'finalBlockMode' in root and not isinstance(root['finalBlockMode'], bool):
        raise ValueError('Invalid Jiuyou final block mode')
    if metadata is not None:
        metadata['blockMode'] = root.get('blockMode') is True
        metadata['finalBlockMode'] = root.get('finalBlockMode') is True
    allowed_fields = {'accountId', 'label', 'index', 'status', 'reasonCode', 'message', 'scopeKey'}
    scope_mode = any(isinstance(row, dict) and 'scopeKey' in row for row in root['accounts'])
    if scope_mode and len(root['accounts']) > 297:
        raise ValueError('Too many Jiuyou scopes')
    accounts: list[dict[str, Any]] = []
    seen_indices: set[int] = set()
    seen_ids: set[str] = set()
    seen_scopes: set[str] = set()
    for raw in root['accounts']:
        if not isinstance(raw, dict) or set(raw) - allowed_fields:
            raise ValueError('Invalid Jiuyou account plan row')
        account_id = str(raw.get('accountId') or '').strip()
        index = raw.get('index')
        status = raw.get('status')
        scope_key = str(raw.get('scopeKey') or '')
        if scope_mode and (not re.fullmatch(r'[1-9]\d?:(?:upper|lower|final)', scope_key) or scope_key in seen_scopes):
            raise ValueError('Invalid Jiuyou scope plan row')
        if (not account_id or len(account_id) > 128 or type(index) is not int or index < 1
                or status not in ('queued', 'skipped') or index in seen_indices or (not scope_mode and account_id in seen_ids)):
            raise ValueError('Invalid Jiuyou account plan row')
        seen_indices.add(index)
        seen_ids.add(account_id)
        seen_scopes.add(scope_key)
        reason_code = str(raw.get('reasonCode') or 'account_not_ready')
        if status == 'skipped' and reason_code not in SKIP_MESSAGES:
            reason_code = 'account_not_ready'
        accounts.append({
            'accountId': account_id,
            'index': index,
            'label': _safe_public_label(raw.get('label'), index),
            'status': status,
            'reasonCode': reason_code if status == 'skipped' else None,
            'message': SKIP_MESSAGES.get(reason_code) if status == 'skipped' else None,
            # loginMode is derived from the plan root and remains internal. It
            # is not part of the external v1 account-row schema or public job.
            'loginMode': login_mode,
            **({'scopeKey': scope_key} if scope_mode else {}),
        })
    return sorted(accounts, key=lambda row: row['index'])


def _public_account_row(account: dict[str, Any]) -> dict[str, Any]:
    result = {
        'index': account['index'],
        'label': account['label'],
        'status': account['status'],
        'sessionRefreshAttempted': False,
        'sessionRefreshRecovered': False,
        'capturedScopes': [],
        'progress': 0,
    }
    if account.get('scopeKey'):
        result['scopeKey'] = account['scopeKey']
    if account.get('message'):
        result['message'] = account['message']
    if account.get('reasonCode'):
        result['reasonCode'] = account['reasonCode']
    return result


def _initial_job(
    job_id: str,
    accounts: list[dict[str, Any]],
    created_at: str,
    concurrency: int = MAX_CONCURRENCY,
    interval_seconds: float = 0.0,
    block_mode: bool = False,
    final_block_mode: bool = False,
) -> dict[str, Any]:
    skipped = sum(account['status'] == 'skipped' for account in accounts)
    return {
        'id': job_id,
        'type': 'jiuyou-all-group-capture',
        **({'blockMode': True} if block_mode else {}),
        **({'finalBlockMode': True} if final_block_mode else {}),
        'scopeMode': bool(accounts) and all(account.get('scopeKey') for account in accounts),
        'status': 'running',
        'createdAt': created_at,
        'finishedAt': None,
        'message': '正在并发读取账号池中的九幽分组、积分与妖盟战力',
        'progress': 1,
        'concurrency': concurrency,
        'intervalSeconds': interval_seconds,
        'activeAccountCount': 0,
        'accountTotal': len(accounts),
        'accountCompleted': skipped,
        'accountSuccess': 0,
        'accountFailed': 0,
        'accountSkipped': skipped,
        'groupCount': 0,
        'addedGroupCount': 0,
        'duplicateGroupCount': 0,
        'powerCollectedCount': 0,
        'powerMissingCount': 0,
        'missingRankCount': 0,
        'warningCount': 0,
        'scoreUpdateCount': 0,
        'updatedCount': 0,
        'settledGroupCount': 0,
        'capturedScopes': [],
        'accounts': [_public_account_row(account) for account in accounts],
        'partial': False,
        'requiresAdminAttention': False,
    }


def _write_job(job_id: str, payload: dict[str, Any]) -> None:
    collector.write_job(job_id, payload, JOBS_DIR)
    if payload.get('scopeMode'):
        collector.atomic_write_json(JOBS_DIR / 'schedule-latest.json', {'id': job_id})


def _refresh_counts(job: dict[str, Any]) -> None:
    rows = job['accounts']
    job['accountSuccess'] = sum(row['status'] == 'success' for row in rows)
    job['accountFailed'] = sum(row['status'] == 'failed' for row in rows)
    job['accountSkipped'] = sum(row['status'] == 'skipped' for row in rows)
    job['accountCompleted'] = job['accountSuccess'] + job['accountFailed'] + job['accountSkipped']
    job['activeAccountCount'] = sum(row['status'] == 'running' for row in rows)
    job['capturedScopes'] = _merge_captured_scopes(
        scope
        for row in rows if row.get('status') == 'success'
        for scope in row.get('capturedScopes', [])
        if isinstance(scope, dict)
    )
    total = job['accountTotal']
    job['progress'] = 99 if total == 0 else min(99, 1 + round(97 * job['accountCompleted'] / total))
    for field in ('powerCollectedCount', 'powerMissingCount', 'missingRankCount', 'warningCount'):
        job[field] = sum(int(row.get(field) or 0) for row in rows if row['status'] == 'success')
    # A valid short group is not incomplete just because it has fewer than 12
    # alliances. Use the same power/rank completeness decision as MuMu exports.
    job['partial'] = bool(job['accountFailed'] or job['accountSkipped']
                          or any(row.get('partial') is True for row in rows))
    job['requiresAdminAttention'] = bool(job['partial'])


def _mark_unfinished_skipped(
    accounts: list[dict[str, Any]],
    public_rows: list[dict[str, Any]],
    reason_code: str,
) -> None:
    message = SKIP_MESSAGES[reason_code]
    for index, account in enumerate(accounts):
        if account['status'] not in ('queued', 'running'):
            continue
        account['status'] = 'skipped'
        account['reasonCode'] = reason_code
        account['message'] = message
        public_rows[index].update(status='skipped', reasonCode=reason_code, message=message)


def _current_period() -> tuple[str, int]:
    return collector.event_schedule(dt.datetime.now(collector.CHINA_TZ))


def _capture_period(capture: dict[str, Any]) -> tuple[str, int]:
    created_at = str(capture.get('createdAt') or '').strip()
    try:
        timestamp = dt.datetime.fromisoformat(created_at.replace('Z', '+00:00'))
    except ValueError as error:
        raise ValueError('Invalid capture timestamp') from error
    return collector.event_schedule(timestamp)


def _scope_for_group(game_type: int, group_id: int) -> dict[str, Any] | None:
    """Return a scope only for a validated concrete Jiuyou group identity."""
    try:
        collector.classify_game_type(game_type)
        location = collector.classify_group_id(group_id, game_type)
    except (TypeError, ValueError, RuntimeError):
        return None
    zone = collector.clean_int(location.get('zone'))
    detected_half = location.get('half')
    half = 'final' if game_type in (3, 4) else detected_half
    if zone < 1 or half not in ('upper', 'lower', 'final'):
        return None
    return {'zone': zone, 'half': half}


def _merge_captured_scopes(scopes: Any) -> list[dict[str, Any]]:
    """Deduplicate and sort the credential-free scopes derived from group IDs."""
    half_order = {'upper': 0, 'lower': 1, 'final': 2}
    unique: set[tuple[int, str]] = set()
    if not isinstance(scopes, (list, tuple, set)):
        try:
            scopes = list(scopes) if scopes is not None else []
        except TypeError:
            scopes = []
    for scope in scopes:
        if not isinstance(scope, dict):
            continue
        zone = scope.get('zone')
        half = scope.get('half')
        if type(zone) is int and zone >= 1 and half in half_order:
            unique.add((zone, half))
    return [
        {'zone': zone, 'half': half}
        for zone, half in sorted(unique, key=lambda value: (value[0], half_order[value[1]]))
    ]


def _account_lease_keys(account: dict[str, Any]) -> set[str]:
    """Return the OS lease identities held while this account is collecting."""
    return set(account_keys(
        account['accountId'],
        accounts_file=account.get('accountsFile') or collector.holy.DEFAULT_ACCOUNTS_FILE,
        private_csv=account.get('privateCsv') or collector.holy.DEFAULT_PRIVATE_CSV,
    ))


async def run_batch(
    job_id: str,
    accounts: list[dict[str, Any]],
    concurrency: int = MAX_CONCURRENCY,
    interval_seconds: float = 0.0,
    export_packages: bool = False,
    block_mode: bool = False,
    final_block_mode: bool = False,
) -> dict[str, Any]:
    concurrency, interval_seconds = _validate_batch_options(concurrency, interval_seconds)
    scope_mode = bool(accounts) and all(account.get('scopeKey') for account in accounts)
    if scope_mode:
        # Each configured scope starts independently; repeated accounts retain
        # one active session. Full-pool jobs keep their existing 1-16 cap.
        concurrency = max(1, len({account['accountId'] for account in accounts if account['status'] == 'queued'}))
        if concurrency > 297:
            raise ValueError('Too many Jiuyou scope accounts')
        interval_seconds = 0.0
    # This CLI owns a fresh asyncio.run() loop.  Match SDK refresh capacity to
    # the selected account-session cap rather than asyncio's CPU-derived default.
    asyncio.get_running_loop().set_default_executor(
        ThreadPoolExecutor(max_workers=concurrency, thread_name_prefix='jiuyou-login')
    )
    created_at = collector.now_iso()
    job = _initial_job(job_id, accounts, created_at, concurrency, interval_seconds, block_mode, final_block_mode)
    _write_job(job_id, job)
    public_rows = job['accounts']
    expected_period = _current_period()
    seen_batch_keys: set[tuple[str, int, int, int]] = set()
    consecutive_network_session_failures = 0
    stop_reason_code: str | None = None
    in_flight: dict[asyncio.Task[dict[str, Any]], tuple[int, threading.Event]] = {}
    batch_account_library_lock = threading.RLock()
    completion_order = itertools.count()
    loop = asyncio.get_running_loop()
    last_start_time: float | None = None
    # Block-mode plans pick one account per two-zone block from the latest
    # captures. Several block roles can belong to the same game login account
    # (shared username/player lease), so they cannot run simultaneously. Keep
    # such blocks queued until the conflicting in-flight block finishes
    # instead of getting them skipped as account_busy.
    block_lease_keys: dict[int, set[str]] = {}
    if block_mode:
        for account in accounts:
            if account.get('status') != 'queued':
                continue
            try:
                block_lease_keys[account['index']] = _account_lease_keys(account)
            except Exception:
                block_lease_keys[account['index']] = set()

    @task_lease(lambda b: account_keys(b['account']['accountId'],
        accounts_file=b['account'].get('accountsFile') or collector.holy.DEFAULT_ACCOUNTS_FILE,
        private_csv=b['account'].get('privateCsv') or collector.holy.DEFAULT_PRIVATE_CSV),
        on_busy=lambda b: {'error': AccountBusy(), 'progress': 0,
                          'completionOrder': next(completion_order)})
    async def collect_account(
        account: dict[str, Any],
        cancel_event: threading.Event,
    ) -> dict[str, Any]:
        nonlocal last_start_time
        progress = 0
        session_refresh_attempted = False
        session_refresh_recovered = False
        original_ws_failure_reason: str | None = None
        args = None
        proxy_folder = None
        last_progress_write = float('-inf')
        public_row = public_rows[accounts.index(account)]

        def update(percent: int, _message: str) -> None:
            nonlocal progress, last_progress_write
            previous_progress = progress
            try:
                progress = max(progress, min(99, max(0, int(percent))))
            except (TypeError, ValueError):
                pass
            # Never forward arbitrary protocol/error strings through telemetry.
            phase = ('正在连接并验证游戏会话' if progress < 15 else
                     '正在读取九幽分组' if progress < 40 else
                     '正在读取积分榜' if progress < 50 else
                     '正在读取妖盟战力' if progress < 96 else '正在保存采集结果')
            public_row.update(progress=progress, message=phase)
            # Keep in-memory telemetry current, but don't serialize every
            # repeated member callback for every concurrent group. Terminal
            # outcomes are always written by the scheduler below.
            if loop.time() - last_progress_write >= 0.5 and (progress != previous_progress or last_progress_write == float('-inf')):
                _write_job(job_id, job)
                last_progress_write = loop.time()

        try:
            if account.get('legacyPool'):
                from jiuyou_scope_schedule import prepare_legacy_pool_network
                root = pathlib.Path(account['accountsFile']).parent.parent
                preparing = asyncio.create_task(asyncio.to_thread(prepare_legacy_pool_network, root))
                try:
                    proxy_folder = await asyncio.shield(preparing)
                except asyncio.CancelledError:
                    # The thread cannot be cancelled during provider IO. Clean
                    # its eventual result without allowing a game connection.
                    def cleanup_preparation(task):
                        try:
                            task.result().cleanup()
                        except BaseException:
                            pass
                    preparing.add_done_callback(cleanup_preparation)
                    raise
            args = (collector.build_holy_args(account['accountId'], '',
                    str(pathlib.Path(proxy_folder.name) / 'network.json'), 'jiuyou-task')
                    if proxy_folder else collector.build_holy_args(account['accountId'], ''))
            if proxy_folder:
                args.no_probe = True
            args.existing_login_json_only = account.get('loginMode', 'refresh_credentials') == 'existing_json'
            args.groups_only = False
            args.block_collect = BLOCK_COLLECT_ENABLED
            args.final_block_collect = final_block_mode
            args.skip_group_retry = True
            args.stop_on_request_error = True
            args.async_login_refresh = True
            # A queued all-account job is authorized only by the current
            # runtime account and its exact credential row.  Keep the legacy
            # private-CSV recovery behavior for interactive/manual callers.
            args.strict_batch_runtime = not account.get('legacyPool', False)
            if account.get('privateCsv'):
                args.private_csv = account['privateCsv']
            if account.get('accountsFile'):
                args.accounts_file = account['accountsFile']
            args.account_library_lock = batch_account_library_lock
            args.login_cancel_event = cancel_event
            if account.get('scopeKey'):
                zone, half = account['scopeKey'].split(':')
                args.expected_jiuyou_scope = (expected_period[0], int(zone), half)
            # Anchor the throttle to the actual first collector invocation,
            # rather than task creation or completion. A one-shot login refresh
            # remains part of this same account start.
            last_start_time = loop.time()
            try:
                capture = await collector.collect_live(args, update)
            except collector.holy.WebSocketLoginError as error:
                # Existing-JSON jobs may refresh once after the material has
                # passed binding/validation and the WSS handshake either
                # explicitly reports expiry or reaches its bounded response
                # deadline without an acknowledgement. A no-response is not
                # proof of expiry, but leaving a stale JSON in place makes the
                # whole batch fail permanently; the one-shot gate below keeps
                # this recovery bounded and prevents refresh loops.
                # All setup, connect, cancellation and group-read failures stay
                # on their original no-fallback path.
                eligible_reasons = {'login_no_response', 'session_expired'}
                if (
                    account.get('loginMode') != 'existing_json'
                    or not args.existing_login_json_only
                    or error.reason not in eligible_reasons
                ):
                    raise
                session_refresh_attempted = True
                original_ws_failure_reason = error.reason
                if cancel_event.is_set():
                    raise asyncio.CancelledError
                args.existing_login_json_only = False
                args.force_account_login_refresh = True
                if hasattr(args, '_existing_login_material_payload'):
                    delattr(args, '_existing_login_material_payload')
                update(5, '游戏 WSS 明确返回会话失效，正在单次刷新登录材料')
                # The handshake error is raised before collect_live enters its
                # group core, so this repeats the same full capture flow with
                # fresh SDK material and cannot duplicate a group mutation.
                capture = await collector.collect_live(args, update)
                session_refresh_recovered = True
            return {
                'capture': capture,
                'progress': progress,
                'completionOrder': next(completion_order),
                'sessionRefreshAttempted': session_refresh_attempted,
                'sessionRefreshRecovered': session_refresh_recovered,
                'originalWSFailureReason': original_ws_failure_reason,
                'loginDiagnostics': sanitize_diagnostics(getattr(args, '_login_diagnostics', None)),
            }
        except asyncio.CancelledError:
            cancel_event.set()
            raise
        except Exception as error:
            return {
                'error': error,
                'progress': progress,
                'completionOrder': next(completion_order),
                'sessionRefreshAttempted': session_refresh_attempted,
                'sessionRefreshRecovered': session_refresh_recovered,
                'originalWSFailureReason': original_ws_failure_reason,
                'loginDiagnostics': sanitize_diagnostics(getattr(args, '_login_diagnostics', None)),
            }
        finally:
            cancel_event.set()
            if proxy_folder:
                proxy_folder.cleanup()

    async def process_outcome(account_index: int, outcome: dict[str, Any]) -> str | None:
        """Persist one finished account on the scheduler coroutine only."""
        nonlocal consecutive_network_session_failures
        account = accounts[account_index]
        public_row = public_rows[account_index]
        progress = int(outcome.get('progress') or 0)
        error = outcome.get('error')
        session_refresh_attempted = bool(outcome.get('sessionRefreshAttempted'))
        session_refresh_recovered = bool(outcome.get('sessionRefreshRecovered'))
        public_row.update(
            sessionRefreshAttempted=session_refresh_attempted,
            sessionRefreshRecovered=session_refresh_recovered,
        )
        if outcome.get('loginDiagnostics'):
            public_row['loginDiagnostics'] = sanitize_diagnostics(outcome['loginDiagnostics'])
        original_ws_failure_reason = outcome.get('originalWSFailureReason')
        if original_ws_failure_reason in {'login_no_response', 'session_expired'}:
            public_row['originalWSFailureReason'] = original_ws_failure_reason

        try:
            if error is not None:
                raise error
            capture = outcome.get('capture')
            if not isinstance(capture, dict):
                raise RuntimeError('Invalid Jiuyou capture response')
            actual_period = _capture_period(capture)
            stated_period = (str(capture.get('eventMonth') or ''), int(capture.get('weekIndex') or 0))
            # Validate the capture's own period.  The scheduler separately
            # stops/refuses refills when wall-clock period changes; a result
            # that finished before that transition can still be valid.
            if actual_period != expected_period or stated_period != expected_period:
                raise PeriodChangedError()

            groups = capture.get('groups')
            if not isinstance(groups, list) or not groups:
                raise RuntimeError('No Jiuyou groups returned')
            account_group_keys: set[tuple[str, int, int, int]] = set()
            unique_for_account: list[dict[str, Any]] = []
            cross_account_duplicates = 0
            for group in groups:
                if not isinstance(group, dict):
                    raise RuntimeError('Invalid Jiuyou group response')
                game_type = collector.clean_int(group.get('gameType'))
                group_id = collector.clean_int(group.get('groupId'))
                if game_type not in (1, 2, 3, 4) or group_id < 100000:
                    raise RuntimeError('Invalid Jiuyou group identity')
                key = (expected_period[0], expected_period[1], game_type, group_id)
                if key in account_group_keys:
                    continue
                account_group_keys.add(key)
                if key in seen_batch_keys:
                    cross_account_duplicates += 1
                unique_for_account.append(group)

            capture_zone = collector.clean_int(capture.get('zone'))
            if str(capture.get('half') or '') == 'final':
                # Final-bracket groupId ranges are not a stable zone mapping;
                # resolve each captured range's zone independently (a final
                # block account can hold two adjacent zones).
                captured_scopes = collector.final_capture_scopes(capture)
                if not captured_scopes and 1 <= capture_zone <= collector.JIUYOU_ZONE_COUNT:
                    captured_scopes = [{'zone': capture_zone, 'half': 'final'}]
            else:
                captured_scopes = _merge_captured_scopes(
                    scope
                    for _month, _week, game_type, group_id in account_group_keys
                    if (scope := _scope_for_group(game_type, group_id)) is not None
                )
            if account.get('scopeKey'):
                actual_key = f"{capture.get('zone')}:{capture.get('half')}"
                if actual_key != account['scopeKey']:
                    # Block collection captures every half zone of the role's
                    # two-war-zone block; the configured slot is covered when
                    # any validated group belongs to that requested scope.
                    expected_zone = collector.clean_int(account['scopeKey'].split(':', 1)[0])
                    expected_half = account['scopeKey'].split(':', 1)[-1]
                    if not any(
                        scope['zone'] == expected_zone and scope['half'] == expected_half
                        for scope in captured_scopes
                    ):
                        raise ScopeMismatchError()

            # Count duplicates, but do not discard their evidence. A later
            # account can fill a missing power/rank value from an earlier one.
            # The ordinary collector preserves review/publication/factions and
            # non-empty power values, and settles only authoritative results.
            capture_for_append = dict(capture)
            capture_for_append['groups'] = unique_for_account
            if export_packages:
                # A block capture contains up to four half zones, while the
                # downloadable local import package is strictly single-scope.
                # Export the primary scope's groups; every group is still saved.
                export_capture = capture_for_append
                primary_groups = [
                    group for group in unique_for_account
                    if collector._capture_group_scope_matches(capture_for_append, group)
                ]
                if primary_groups and len(primary_groups) < len(unique_for_account):
                    export_capture = {**capture_for_append, 'groups': primary_groups}
                export_metadata = collector.write_local_capture_package(export_capture)
            else:
                export_metadata = {}
            _created, _duplicate_id, append_summary = collector.save_capture(
                capture_for_append, detailed=True,
            )
            collection_summary = collector.capture_collection_summary(capture_for_append)

            seen_batch_keys.update(account_group_keys)
            job['groupCount'] = len(seen_batch_keys)
            job['addedGroupCount'] += int(append_summary.get('addedGroupCount') or 0)
            job['duplicateGroupCount'] += cross_account_duplicates
            for field in ('scoreUpdateCount', 'updatedCount', 'settledGroupCount'):
                job[field] += int(append_summary.get(field) or 0)
            # Settlement coverage must describe the saved rows, not just
            # whether an intermediate score request returned successfully.
            with collector._capture_store_transaction(collector.CAPTURES_FILE) as (store, _persist):
                touched = []
                for stored in store.get('captures') or []:
                    if (stored.get('eventMonth'), stored.get('weekIndex')) != expected_period:
                        continue
                    relevant = [group for group in stored.get('groups') or []
                                if (*expected_period, collector.clean_int(group.get('gameType')),
                                    collector.clean_int(group.get('groupId'))) in seen_batch_keys]
                    if relevant:
                        touched.append({**stored, 'groups': relevant})
                job.update(collector.settlement_summary(touched))
            account['status'] = 'success'
            message = (f'已读取 {len(account_group_keys)} 个分组，'
                       f"妖盟战力 {collection_summary['powerCollectedCount']} 项")
            if cross_account_duplicates:
                message += f'，其中 {cross_account_duplicates} 个与前序账号重复'
            if collection_summary['powerMissingCount']:
                message += f"，战力缺失 {collection_summary['powerMissingCount']} 项"
            if collection_summary['missingRankCount']:
                message += f"，积分/排名缺失 {collection_summary['missingRankCount']} 项"
            message += '；' + collector.settlement_status_message(append_summary)
            account['message'] = message
            public_row.update(
                status='success',
                progress=100,
                groupCount=len(account_group_keys),
                message=message,
                capturedScopes=captured_scopes,
                partial=collection_summary['partial'],
                powerCollectedCount=collection_summary['powerCollectedCount'],
                powerMissingCount=collection_summary['powerMissingCount'],
                missingRankCount=collection_summary['missingRankCount'],
                warningCount=collection_summary['warningCount'],
                updatedCount=append_summary.get('updatedCount', 0),
                settlementState=append_summary.get('settlementState', 'unsettled'),
                **export_metadata,
            )
            consecutive_network_session_failures = 0
            return None
        except collector.AccountBusy:
            account["status"] = "skipped"
            public_row.update(status="skipped", failureCode="account_busy", message=str(collector.AccountBusy()))
            return None
        except ScopeMismatchError:
            account['status'] = 'failed'
            public_row.update(status='failed', failureCode='scope_mismatch',
                              message='实际战区范围与配置不一致，未写入或导出')
            return None
        except PeriodChangedError:
            account['status'] = 'failed'
            account['failureCode'] = 'period_changed'
            account['message'] = SKIP_MESSAGES['period_changed']
            public_row.update(status='failed', failureCode='period_changed', message=account['message'])
            return 'batch_stopped_period_changed'
        except Exception as error:
            failure = collector.safe_failure_details(error, before_group_read=progress < 15)
            failure_code = failure['code']
            account['status'] = 'failed'
            account['failureCode'] = failure_code
            account['message'] = failure['message']
            public_row.update(status='failed', failureCode=failure_code, message=failure['message'])
            if failure_code in NETWORK_SESSION_FAILURES:
                consecutive_network_session_failures += 1
                if consecutive_network_session_failures >= 3:
                    return 'batch_stopped_network_failures'
            else:
                consecutive_network_session_failures = 0
            # Report the actual account failure without stopping unrelated
            # in-flight or queued accounts. No local risk-based batch halt.
            return None
        finally:
            _refresh_counts(job)
            job['message'] = f"已处理 {job['accountCompleted']}/{job['accountTotal']} 个账号"
            _write_job(job_id, job)

    def start_available() -> bool:
        """Fill free slots. This function never awaits or mutates shared stores."""
        nonlocal stop_reason_code, last_start_time
        started_any = False
        for account_index, account in enumerate(accounts):
            if len(in_flight) >= concurrency:
                break
            if account['status'] != 'queued':
                continue
            if any(accounts[index]['accountId'] == account['accountId'] for index, _event in in_flight.values()):
                continue
            if block_mode:
                keys = block_lease_keys.get(account['index']) or set()
                if keys:
                    active_keys: set[str] = set()
                    for owner_index, _event in in_flight.values():
                        active_keys.update(block_lease_keys.get(accounts[owner_index]['index']) or ())
                    if active_keys & keys:
                        waiting_block = public_rows[account_index]
                        if waiting_block.get('message') != '等待同一登录账号的区块任务完成':
                            waiting_block['message'] = '等待同一登录账号的区块任务完成'
                            _write_job(job_id, job)
                        continue
            now = loop.time()
            if (last_start_time is not None
                    and now - last_start_time < interval_seconds):
                break
            if _current_period() != expected_period:
                stop_reason_code = 'batch_stopped_period_changed'
                break
            account['status'] = 'running'
            account['message'] = '正在连接并读取九幽分组'
            public_rows[account_index].update(status='running', message=account['message'])
            cancel_event = threading.Event()
            task = asyncio.create_task(collect_account(account, cancel_event))
            in_flight[task] = (account_index, cancel_event)
            last_start_time = now
            started_any = True
        if started_any:
            _refresh_counts(job)
            job['message'] = f"正在并发读取九幽分组，活跃账号 {job['activeAccountCount']}/{concurrency}"
            _write_job(job_id, job)
        return started_any

    def admission_delay() -> float | None:
        """Time until another queued account can be admitted, or None if blocked."""
        if len(in_flight) >= concurrency or not any(account['status'] == 'queued' for account in accounts):
            return None
        if interval_seconds <= 0 or last_start_time is None:
            return 0.0
        return max(0.0, last_start_time + interval_seconds - loop.time())

    async def cancel_and_drain() -> list[tuple[int, dict[str, Any]]]:
        """Signal every login helper before cancelling and awaiting WSS tasks."""
        entries = list(in_flight.items())
        for _task, (_index, cancel_event) in entries:
            cancel_event.set()
        for task, _value in entries:
            if not task.done():
                task.cancel()
        if not entries:
            return []
        results = await asyncio.gather(*(task for task, _value in entries), return_exceptions=True)
        drained: list[tuple[int, dict[str, Any]]] = []
        for (task, (account_index, _cancel_event)), result in zip(entries, results):
            in_flight.pop(task, None)
            if isinstance(result, dict):
                drained.append((account_index, result))
        return drained

    try:
        while in_flight or any(account['status'] == 'queued' for account in accounts):
            if stop_reason_code is None and _current_period() != expected_period:
                stop_reason_code = 'batch_stopped_period_changed'
            if stop_reason_code is not None:
                # Preserve successful tasks which already returned while also
                # safely cancelling all remaining WSS/login work.
                for account_index, outcome in await cancel_and_drain():
                    triggered = await process_outcome(account_index, outcome)
                    if stop_reason_code is None:
                        stop_reason_code = triggered
                _mark_unfinished_skipped(accounts, public_rows, stop_reason_code)
                _refresh_counts(job)
                job['message'] = SKIP_MESSAGES[stop_reason_code]
                _write_job(job_id, job)
                break

            start_available()
            if stop_reason_code is not None:
                continue

            if not in_flight:
                delay = admission_delay()
                if delay is None:
                    break
                # No active account is available to complete during this
                # throttle window; wake periodically so activity changes are
                # still observed before another admission.
                await asyncio.sleep(min(PERIOD_CHECK_INTERVAL_SECONDS, delay))
                continue

            timeout = PERIOD_CHECK_INTERVAL_SECONDS
            delay = admission_delay()
            if delay is not None:
                timeout = min(timeout, delay)
            done, _pending = await asyncio.wait(
                tuple(in_flight),
                timeout=timeout,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if not done:
                continue

            finished: list[tuple[int, dict[str, Any]]] = []
            for task in done:
                account_index, _cancel_event = in_flight.pop(task)
                try:
                    outcome = task.result()
                except asyncio.CancelledError:
                    outcome = {
                        'error': RuntimeError('Jiuyou account task cancelled unexpectedly'),
                        'progress': 0,
                        'completionOrder': next(completion_order),
                    }
                finished.append((account_index, outcome))
            finished.sort(key=lambda entry: int(entry[1].get('completionOrder') or 0))

            # All tasks reported in this completed wave are already finished;
            # serialize each outcome before deciding whether to refill slots.
            for account_index, outcome in finished:
                triggered = await process_outcome(account_index, outcome)
                if stop_reason_code is None and triggered is not None:
                    stop_reason_code = triggered
            if stop_reason_code is not None:
                continue

            if _current_period() != expected_period:
                stop_reason_code = 'batch_stopped_period_changed'
                continue

            start_available()
    except BaseException:
        # Never leave SDK/login threads or WSS sessions detached from the batch.
        for _account_index, _outcome in await cancel_and_drain():
            pass
        raise

    _refresh_counts(job)
    if job['accountSuccess'] == 0:
        job['status'] = 'failed'
        only_busy = all(row.get('failureCode') == 'account_busy' for row in job['accounts'])
        job['message'] = '所有所选账号均正在执行其他任务，本次已跳过，请等待账号空闲' if only_busy else '没有账号成功读取九幽分组'
        job['requiresAdminAttention'] = True
    else:
        job['status'] = 'success'
        if job['partial']:
            job['message'] = (
                f"部分完成：成功 {job['accountSuccess']}，失败 {job['accountFailed']}，"
                f"跳过 {job['accountSkipped']}；共读取 {job['groupCount']} 个唯一分组；"
                f"战力缺失 {job['powerMissingCount']} 项，积分/排名缺失 {job['missingRankCount']} 项"
            )
        else:
            job['message'] = f"完成：已读取 {job['groupCount']} 个唯一九幽分组及妖盟战力，可在管理页审核发布"
        job['message'] += '；' + collector.settlement_status_message(job)
    if stop_reason_code:
        job['message'] += f"；{SKIP_MESSAGES[stop_reason_code]}"
    job['finishedAt'] = collector.now_iso()
    job['progress'] = 100
    _write_job(job_id, job)
    return job


class PeriodChangedError(RuntimeError):
    """Raised when an account result crosses the batch's start period."""


def _job_id(value: str) -> str:
    try:
        return str(uuid.UUID(value))
    except (ValueError, AttributeError) as error:
        raise ValueError('Invalid Jiuyou job ID') from error


def _lock_busy_job(
    job_id: str,
    accounts: list[dict[str, Any]],
    reason_code: str = 'collection_lock_busy',
    concurrency: int = MAX_CONCURRENCY,
    interval_seconds: float = 0.0,
    block_mode: bool = False,
    final_block_mode: bool = False,
) -> dict[str, Any]:
    concurrency, interval_seconds = _validate_batch_options(concurrency, interval_seconds)
    job = _initial_job(job_id, accounts, collector.now_iso(), concurrency, interval_seconds, block_mode, final_block_mode)
    _mark_unfinished_skipped(accounts, job['accounts'], reason_code)
    _refresh_counts(job)
    job.update(
        status='failed',
        progress=100,
        finishedAt=collector.now_iso(),
        message=SKIP_MESSAGES[reason_code],
        requiresAdminAttention=True,
    )
    _write_job(job_id, job)
    return job


def _interrupted_job(
    job_id: str,
    accounts: list[dict[str, Any]],
    concurrency: int | None = None,
    interval_seconds: float | None = None,
) -> dict[str, Any]:
    """Fail unfinished rows while preserving already-written batch progress."""
    failed = collector.read_json(JOBS_DIR / f'{job_id}.json', None)
    if (not isinstance(failed, dict)
            or failed.get('type') != 'jiuyou-all-group-capture'
            or not isinstance(failed.get('accounts'), list)):
        failed = _initial_job(
            job_id,
            accounts,
            collector.now_iso(),
            MAX_CONCURRENCY if concurrency is None else concurrency,
            0.0 if interval_seconds is None else interval_seconds,
        )
    if concurrency is None:
        concurrency = failed.get('concurrency', MAX_CONCURRENCY)
    if interval_seconds is None:
        interval_seconds = failed.get('intervalSeconds', 0.0)
    if failed.get('scopeMode') and isinstance(concurrency, int) and 1 <= concurrency <= 297:
        interval_seconds = 0.0
    else:
        concurrency, interval_seconds = _validate_batch_options(concurrency, interval_seconds)
    failed['concurrency'] = concurrency
    failed['intervalSeconds'] = interval_seconds
    for row in failed['accounts']:
        if isinstance(row, dict) and row.get('status') in ('queued', 'running'):
            row.update(
                status='failed',
                failureCode='collection_runtime_error',
                message='九幽批次任务中断，已获取分组保留',
            )
    _refresh_counts(failed)
    failed.update(
        status='failed',
        progress=100,
        finishedAt=collector.now_iso(),
        message='九幽批次任务启动失败，已获取分组保留',
        failureCode='collection_runtime_error',
        requiresAdminAttention=True,
    )
    _write_job(job_id, failed)
    return failed


def main(argv: list[str] | None = None) -> int:
    cli = parse_args(argv)
    plan_metadata: dict[str, Any] = {}
    try:
        job_id = _job_id(cli.job_id)
        accounts = read_plan(cli.plan_file, job_id, plan_metadata)
    except Exception:
        # Do not serialize path contents or account identifiers on plan errors.
        return 2

    try:
        job = asyncio.run(run_batch(
            job_id,
            accounts,
            concurrency=cli.concurrency,
            interval_seconds=cli.interval_seconds,
            export_packages=os.environ.get('XDDQ_JIUYOU_EXPORT_PACKAGES') == '1',
            block_mode=bool(plan_metadata.get('blockMode')),
            final_block_mode=bool(plan_metadata.get('finalBlockMode')),
        ))
    except CollectionLockBusy:
        job = _lock_busy_job(
            job_id, accounts, concurrency=cli.concurrency, interval_seconds=cli.interval_seconds,
            block_mode=bool(plan_metadata.get('blockMode')),
            final_block_mode=bool(plan_metadata.get('finalBlockMode')),
        )
    except AccountPoolLockBusy:
        job = _lock_busy_job(
            job_id,
            accounts,
            'account_pool_busy',
            concurrency=cli.concurrency,
            interval_seconds=cli.interval_seconds,
            block_mode=bool(plan_metadata.get('blockMode')),
            final_block_mode=bool(plan_metadata.get('finalBlockMode')),
        )
    except asyncio.CancelledError:
        _interrupted_job(job_id, accounts, cli.concurrency, cli.interval_seconds)
        return 1
    except Exception:
        _interrupted_job(job_id, accounts, cli.concurrency, cli.interval_seconds)
        return 1
    return 0 if job['status'] == 'success' else 1


if __name__ == '__main__':
    raise SystemExit(main())
