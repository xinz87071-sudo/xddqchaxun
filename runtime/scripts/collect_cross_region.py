#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""编排单个跨区账号的 MuMu 登录材料获取和跨区 Top 采集。"""

from __future__ import annotations

from account_task_lock import account_keys, task_lease, busy_job, lease_environment, storage_lock

import argparse
import json
import locale
import os
import pathlib
import re
import shutil
import sqlite3
import subprocess
import sys
import time
import uuid
from typing import Any

import history_db
from runtime_paths import runtime_root
from rating_quota_collection import (
    persist_quota_observations, quota_only_targets, rank_quota_observations,
    save_quota_observations, snapshot_backfill,
)
from datetime import datetime, timedelta, timezone
from server_identity import player_server_id as resolve_player_server_id
from cross_server_scope import validate_cross_server_scope
from login_diagnostics import (
    failure_details, is_explicit_session_expiry, mark_failure, mark_stage, material_ready,
    merge_account_evidence, read_diagnostics, sanitize_diagnostics, stage,
)


ROOT = runtime_root(__file__)
SECRETS_DIR = ROOT / 'secrets'
ACCOUNTS_FILE = SECRETS_DIR / 'cross_accounts.local.json'
OUTPUT_DIR = ROOT / 'outputs'
HISTORY_DB_PATH = ROOT / 'data' / 'xddq_history.sqlite3'
JOBS_DIR = OUTPUT_DIR / 'collection_jobs'
CAPTURE_SCRIPT = pathlib.Path(__file__).with_name('capture_mumu_login_material.py')
CROSS_TOP_SCRIPT = pathlib.Path(__file__).with_name('direct_cross_top_unions_ws.py')
SENSITIVE_KEYS = {'token', 'password', 'pwd', 'app_pst', 'openid', 'authorization'}
PROGRESS_MARKER = '__XDDQ_PROGRESS__'
LATEST_MEMBER_ATTRS_JSON = 'cross_top3_union_member_attrs_latest.json'
ATOMIC_WRITE_ATTEMPTS = 8
ATOMIC_WRITE_RETRY_DELAY = 0.08


def now_iso() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def read_json(path: pathlib.Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, json.JSONDecodeError):
        return fallback


def replace_file_with_retry(
    source: pathlib.Path,
    destination: pathlib.Path,
    *,
    attempts: int = ATOMIC_WRITE_ATTEMPTS,
    retry_delay: float = ATOMIC_WRITE_RETRY_DELAY,
) -> None:
    retry_count = max(1, int(attempts))
    for attempt in range(retry_count):
        try:
            os.replace(source, destination)
            return
        except PermissionError:
            if attempt + 1 >= retry_count:
                raise
            time.sleep(max(0, retry_delay))


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.tmp')
    try:
        temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
        replace_file_with_retry(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def safe_job_status(value: Any) -> str:
    def clean(item: Any) -> Any:
        if isinstance(item, dict):
            return {
                str(key): '***' if str(key).lower() in SENSITIVE_KEYS else clean(val)
                for key, val in item.items()
            }
        if isinstance(item, list):
            return [clean(child) for child in item]
        return item

    return json.dumps(clean(value), ensure_ascii=False, sort_keys=True)


def apply_job_result(
    account: dict[str, Any],
    *,
    ok: bool,
    login_path: str = '',
    player_id: int | None = None,
    token: str = '',
    error: str = '',
    expired: bool = False,
    collected: bool = True,
) -> dict[str, Any]:
    updated = dict(account)
    updated['updatedAt'] = now_iso()
    diagnostics = sanitize_diagnostics(account.get('loginDiagnostics'))
    if ok:
        if login_path and login_path != account.get('loginMaterialPath'):
            diagnostics = material_ready()
            updated['loginMaterialCapturedAt'] = now_iso()
            updated['lastVerifiedAt'] = None
        elif stage(diagnostics, 'material').get('status') != 'ready':
            diagnostics = mark_stage(diagnostics, 'material', 'ready')
        updated['tokenStatus'] = 'valid'
        updated['loginMaterialPath'] = login_path or updated.get('loginMaterialPath')
        updated['playerId'] = player_id if player_id is not None else updated.get('playerId')
        if token:
            updated['token'] = token
        verified = stage(diagnostics, 'wss_login')
        if verified.get('status') == 'passed':
            updated['lastVerifiedAt'] = verified['at']
        if collected:
            updated['lastCollectedAt'] = now_iso()
        updated['lastError'] = None
    else:
        wss_status = stage(diagnostics, 'wss_login').get('status')
        if wss_status and wss_status != 'checking':
            # Dedicated evidence from this connection wins over text from
            # optional workers/warnings printed elsewhere in the process.
            expired = wss_status == 'expired'
        if not diagnostics.get('lastFailure'):
            diagnostics = mark_failure(diagnostics, error)
        failure = diagnostics.get('lastFailure', {})
        transient = failure.get('status') in {'network_error', 'no_response'}
        authenticated = stage(diagnostics, 'wss_login').get('status') == 'passed'
        updated['tokenStatus'] = ('expired' if expired else account.get('tokenStatus', 'pending')
                                  if transient or authenticated else 'error')
        updated['lastError'] = error or '采集失败'
    updated['loginDiagnostics'] = diagnostics
    return updated


def load_accounts() -> list[dict[str, Any]]:
    data = read_json(ACCOUNTS_FILE, [])
    if not isinstance(data, list):
        raise RuntimeError('cross_accounts.local.json 必须是数组')
    return [item for item in data if isinstance(item, dict)]


def save_account(updated: dict[str, Any]) -> None:
    with storage_lock(ACCOUNTS_FILE.parent):
        accounts = load_accounts()
        next_accounts = [updated if item.get('id') == updated.get('id') else item for item in accounts]
        write_json(ACCOUNTS_FILE, next_accounts)


def load_login_token(path: pathlib.Path) -> str:
    artifact = read_json(path, {})
    for result in artifact.get('results') or []:
        parsed = result.get('parsed') or {}
        token = parsed.get('token')
        if parsed.get('ret') == 0 and token:
            return str(token)
    raise RuntimeError('登录材料文件不含有效 token')


def job_path(job_id: str) -> pathlib.Path:
    return JOBS_DIR / f'{job_id}.json'


def write_job(job_id: str, value: dict[str, Any]) -> None:
    write_json(job_path(job_id), json.loads(safe_job_status(value)))


def decode_process_output(value: bytes | None) -> str:
    if not value:
        return ''
    for encoding in ('utf-8', locale.getpreferredencoding(False) or 'utf-8'):
        try:
            return value.decode(encoding)
        except UnicodeDecodeError:
            continue
    return value.decode('utf-8', 'replace')


def process_failure_text(stdout: bytes | None, stderr: bytes | None) -> str:
    stdout_text = decode_process_output(stdout).strip()
    stderr_text = decode_process_output(stderr).strip()
    if stderr_text and stdout_text:
        return f'{stderr_text}\n{stdout_text}'
    return stderr_text or stdout_text


def run_command(args: list[str]) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(args, env=lease_environment(), cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.PIPE, check=False)


def account_top_n(account: dict[str, Any], default: int = 3) -> int:
    raw = account.get('topN', account.get('top_n', default))
    parsed = to_int(raw)
    if parsed is None:
        return default
    return max(1, min(20, parsed))


def to_int(value: Any) -> int | None:
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def account_server_range(account: dict[str, Any]) -> tuple[int, int] | None:
    for start_key, end_key in (
        ('serverStart', 'serverEnd'),
        ('bid', 'eid'),
        ('min_sid', 'max_sid'),
    ):
        start = to_int(account.get(start_key))
        end = to_int(account.get(end_key))
        if start is not None and end is not None and end >= start:
            return start, end
    return None


def player_server_id(player_id: int | str | None, expected_range: tuple[int, int] | None = None) -> int | None:
    return resolve_player_server_id(player_id, expected_range)


def target_range_text(account: dict[str, Any]) -> str:
    region_id = to_int(account.get('regionId')) or 0
    expected = account_server_range(account)
    if not expected:
        return f'目标 {region_id} 未配置服段'
    return f'目标 {region_id} {expected[0]}-{expected[1]}'


def validate_player_id_for_region(player_id: int | str | None, account: dict[str, Any]) -> None:
    expected = account_server_range(account)
    server_id = player_server_id(player_id, expected)
    if expected and server_id is None and re.fullmatch(r'\d{6,}', str(player_id or '').strip()):
        raise RuntimeError(f'当前 MuMu 登录角色源服无法按{target_range_text(account)}解析，请检查服段配置')
    if not expected or server_id is None:
        return
    start, end = expected
    if start <= server_id <= end:
        return
    raise RuntimeError(
        f'当前 MuMu 登录角色所在服 {server_id} 不在{target_range_text(account)} 内；'
        '请切回该跨服账号后再重新抓当前 MuMu'
    )


def read_snapshot_cross_servers(snapshot_path: pathlib.Path) -> list[int]:
    artifact = read_json(snapshot_path, {})
    servers = artifact.get('crossServers') if isinstance(artifact, dict) else None
    if not isinstance(servers, list):
        raise RuntimeError(f'采集结果缺少 crossServers：{snapshot_path}')
    normalized = sorted({
        server_id
        for server_id in (to_int(item) for item in servers)
        if server_id is not None
    })
    if not normalized:
        raise RuntimeError(f'采集结果 crossServers 为空：{snapshot_path}')
    return normalized


def validate_cross_servers_for_region(snapshot_path: pathlib.Path, account: dict[str, Any]) -> list[int]:
    servers = read_snapshot_cross_servers(snapshot_path)
    expected = account_server_range(account)
    source_server_id = to_int(account.get('serverId'))
    try:
        identity_range = expected or ((source_server_id, source_server_id) if source_server_id else None)
        player_source = player_server_id(account.get('playerId'), identity_range) if identity_range else None
        if source_server_id is not None and player_source is not None and source_server_id != player_source:
            raise RuntimeError('账号保存的源服与玩家 ID 不匹配')
        source_server_id = player_source or source_server_id
        artifact = read_json(snapshot_path, {})
        captured_source = to_int(artifact.get('loginServerId'))
        captured_player = artifact.get('loginPlayerId')
        if captured_player is not None:
            captured_range = ((captured_source, captured_source) if captured_source else identity_range)
            parsed_source = player_server_id(captured_player, captured_range) if captured_range else None
            if parsed_source is None or (captured_source is not None and captured_source != parsed_source):
                raise RuntimeError('本次采集的登录源服无法确认')
            if source_server_id is not None and parsed_source != source_server_id:
                raise RuntimeError('本次采集登录源服与账号不匹配')
            source_server_id = parsed_source
        validate_cross_server_scope(
            servers, *(expected or (None, None)), source_server_id=source_server_id,
        )
    except RuntimeError as exc:
        raise RuntimeError(
            f'采集结果服段 {servers[0]}-{servers[-1]} 与{target_range_text(account)} 不匹配；'
            f'{exc}，旧数据已保留'
        ) from exc
    return servers


def cross_region_output_dir(region_id: int, output_root: pathlib.Path | None = None) -> pathlib.Path:
    return (output_root or OUTPUT_DIR) / 'cross_regions' / str(region_id)


def staging_output_dir(region_id: int, job_id: str, output_root: pathlib.Path | None = None) -> pathlib.Path:
    safe_job_id = re.sub(r'[^0-9A-Za-z_.-]+', '_', str(job_id or uuid.uuid4())).strip('._-')
    safe_job_id = safe_job_id or str(uuid.uuid4())
    return (output_root or OUTPUT_DIR) / 'cross_regions' / '.staging' / f'{safe_job_id}-{region_id}'


def rating_snapshot_coverage(account, *, db_path=None, output_root=None, month=None):
    region_id = to_int(account.get('regionId'))
    if not region_id:
        return None
    root = output_root or OUTPUT_DIR
    snapshot_file = cross_region_output_dir(region_id, root) / LATEST_MEMBER_ATTRS_JSON
    try:
        validate_cross_servers_for_region(snapshot_file, account)
        return snapshot_backfill(read_json(snapshot_file, {}), region_id, db_path or HISTORY_DB_PATH, root,
                                 month or datetime.now(timezone(timedelta(hours=8))).strftime('%Y-%m'))
    except (OSError, RuntimeError, ValueError, TypeError):
        return None


def copy_file_atomic(src: pathlib.Path, dest: pathlib.Path) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    temp = dest.with_name(f'.{dest.name}.{uuid.uuid4().hex}.tmp')
    shutil.copy2(src, temp)
    temp.replace(dest)


def publish_staged_cross_region_output(
    staging_dir: pathlib.Path,
    final_dir: pathlib.Path,
    account: dict[str, Any],
) -> pathlib.Path:
    latest_json = staging_dir / LATEST_MEMBER_ATTRS_JSON
    validate_cross_servers_for_region(latest_json, account)
    files = [path for path in staging_dir.iterdir() if path.is_file()]
    if not files:
        raise RuntimeError(f'采集结果目录为空：{staging_dir}')
    final_dir.mkdir(parents=True, exist_ok=True)
    for path in files:
        copy_file_atomic(path, final_dir / path.name)
    return final_dir / LATEST_MEMBER_ATTRS_JSON


def staged_history_snapshots(staging_dir: pathlib.Path) -> list[pathlib.Path]:
    snapshots = [
        path for path in staging_dir.glob('cross_top3_union_member_attrs_*.json')
        if path.name != LATEST_MEMBER_ATTRS_JSON
    ]
    return sorted(snapshots, key=lambda path: path.name)


def import_published_snapshots_to_history(
    staging_dir: pathlib.Path,
    final_dir: pathlib.Path,
    account: dict[str, Any],
) -> list[dict[str, Any]]:
    region_id = int(account.get('regionId') or 0)
    candidates = staged_history_snapshots(staging_dir)
    imported: list[dict[str, Any]] = []
    for staged_path in candidates:
        final_path = final_dir / staged_path.name
        if not final_path.exists():
            continue
        imported.append(
            history_db.import_snapshot_file(
                final_path,
                region_id=region_id,
                db_path=HISTORY_DB_PATH,
                observe_member_merge=True,
            )
        )
    return imported


def run_cross_top_and_publish(
    account: dict[str, Any],
    login_path: str,
    job_id: str,
    *,
    command_runner: Any = None,
    output_root: pathlib.Path | None = None,
    quota_only_targets: dict[str, int] | None = None,
) -> subprocess.CompletedProcess[bytes]:
    runner = command_runner or run_command
    region_id = int(account.get('regionId') or 0)
    final_dir = cross_region_output_dir(region_id, output_root)
    stage_dir = staging_output_dir(region_id, job_id, output_root)
    if stage_dir.exists():
        shutil.rmtree(stage_dir)
    stage_dir.mkdir(parents=True, exist_ok=True)
    expected_range = account_server_range(account)
    diagnostic_file = stage_dir / 'login-diagnostics.json'
    account['loginDiagnostics'] = mark_stage(account.get('loginDiagnostics'), 'wss_connect', 'checking')
    command = build_cross_top_command(
        login_path,
        str(stage_dir),
        top_n=account_top_n(account),
        rating_region_id=region_id,
        rating_db_path=str(HISTORY_DB_PATH),
        expected_server_range=expected_range,
    )
    command.extend(['--login-diagnostics-file', str(diagnostic_file)])
    if quota_only_targets is not None:
        if not quota_only_targets:
            raise ValueError('没有待补名额妖盟')
        command.append('--quota-only')
    try:
        proc = runner(command)
    finally:
        evidence = read_diagnostics(diagnostic_file)
        if evidence['stages']:
            account.update(merge_account_evidence(account, evidence))
    if proc.returncode != 0:
        return proc
    if quota_only_targets is None:
        published = publish_staged_cross_region_output(stage_dir, final_dir, account)
        import_published_snapshots_to_history(stage_dir, final_dir, account)
    else:
        published = stage_dir / 'rating_quota_capture.json'
        validate_cross_servers_for_region(published, account)
    observed = rank_quota_observations(read_json(published, {}), region_id, quota_only_targets)
    save_quota_observations(output_root or OUTPUT_DIR, observed)
    try:
        persist_quota_observations(HISTORY_DB_PATH, observed)
    except (OSError, sqlite3.Error, ValueError, KeyError, TypeError) as exc:
        raise RuntimeError('名额已归档，数据库写入失败，可从归档回填') from exc
    return proc


def parse_capture_progress_line(line: str) -> dict[str, Any] | None:
    text = line.strip()
    if not text.startswith(f'{PROGRESS_MARKER} '):
        return None
    try:
        payload = json.loads(text.split(' ', 1)[1])
    except json.JSONDecodeError:
        return None
    if not isinstance(payload, dict):
        return None
    try:
        current = int(payload.get('current') or 0)
        total = int(payload.get('total') or 0)
        percent = int(payload.get('percent') or 0)
    except (TypeError, ValueError):
        return None
    message = str(payload.get('message') or '')
    return {
        'phase': 'capture-login-json',
        'current': current,
        'total': total,
        'percent': max(0, min(100, percent)),
        'message': message,
    }


def apply_capture_progress(job: dict[str, Any], progress: dict[str, Any] | None) -> None:
    if not progress:
        return
    job['progress'] = progress
    job['message'] = (
        f'抓取登录 JSON {progress["current"]}/{progress["total"]}：{progress["message"]}'
    )


def run_capture_command(args: list[str], job_id: str, job: dict[str, Any]) -> subprocess.CompletedProcess[bytes]:
    process = subprocess.Popen(
        args,
        cwd=ROOT,
        env=lease_environment(),
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        bufsize=0,
    )
    output = bytearray()
    assert process.stdout is not None
    while True:
        chunk = process.stdout.readline()
        if not chunk:
            break
        output.extend(chunk)
        line = decode_process_output(chunk).strip()
        progress = parse_capture_progress_line(line)
        if progress:
            apply_capture_progress(job, progress)
            write_job(job_id, job)
    returncode = process.wait()
    return subprocess.CompletedProcess(args, returncode, stdout=bytes(output), stderr=b'')


def parse_capture_result(stdout: str) -> dict[str, Any]:
    for line in reversed(stdout.splitlines()):
        try:
            value = json.loads(line)
        except json.JSONDecodeError:
            continue
        if isinstance(value, dict) and value.get('ok'):
            return value
    raise RuntimeError('登录材料采集器未返回结果')


def build_cross_top_command(
    login_path: str,
    output_dir: str,
    *,
    top_n: int = 3,
    rating_region_id: int | None = None,
    rating_db_path: str = '',
    expected_server_range: tuple[int, int] | None = None,
) -> list[str]:
    command = [
        sys.executable,
        str(CROSS_TOP_SCRIPT),
        '--login-json', login_path,
        '--output-dir', output_dir,
        '--top-n', str(max(1, min(20, int(top_n or 3)))),
        '--sleep', '0.08',
        '--member-retries', '1',
        '--member-concurrency', '1',
    ]
    if rating_region_id is not None and rating_region_id > 0:
        command.extend(['--rating-region-id', str(rating_region_id)])
        if rating_db_path:
            command.extend(['--rating-db-path', str(rating_db_path)])
        if expected_server_range is not None:
            start, end = expected_server_range
            command.extend(['--expected-server-start', str(start), '--expected-server-end', str(end)])
    return command


def find_account(account_id: str) -> tuple[dict[str, Any], int]:
    accounts = load_accounts()
    account = next((item for item in accounts if item.get('id') == account_id), None)
    if not account:
        raise RuntimeError('未找到跨区账号')
    region_id = int(account.get('regionId') or 0)
    if not region_id:
        raise RuntimeError('跨区账号缺少 regionId')
    return account, region_id


def is_expired_error(message: str) -> bool:
    return is_explicit_session_expiry(message)


@task_lease(lambda b: account_keys(b["account_id"], accounts_file=ACCOUNTS_FILE),
            on_busy=lambda b: busy_job(b, jobs_dir=JOBS_DIR))
def collect_existing_login_material(account_id: str, job_id: str = '', *, rating_update: bool = False) -> dict[str, Any]:
    account, region_id = find_account(account_id)
    job_id = job_id or str(uuid.uuid4())
    login_path = pathlib.Path(str(account.get('loginMaterialPath') or '').strip())
    job = {
        'id': job_id,
        'accountId': account_id,
        'regionId': region_id,
        'status': 'running',
        'createdAt': now_iso(),
        'finishedAt': None,
        'message': '正在使用已有登录 JSON 采集跨区 Top',
        'progress': {
            'phase': 'cross-top-existing-login',
            'current': 1,
            'total': 2,
            'percent': 50,
            'message': '正在使用已有登录 JSON',
        },
    }
    write_job(job_id, job)
    try:
        if not str(login_path):
            raise RuntimeError('该账号没有登录 JSON')
        if not login_path.exists():
            raise RuntimeError(f'登录 JSON 文件不存在：{login_path}')
        token = load_login_token(login_path)
        quota_targets = quota_only_targets(rating_snapshot_coverage(account)) if rating_update else None
        cross_top = run_cross_top_and_publish(account, str(login_path), job_id,
                                             **({'quota_only_targets': quota_targets} if quota_targets else {}))
        if cross_top.returncode != 0:
            raise RuntimeError(process_failure_text(cross_top.stdout, cross_top.stderr) or '跨区 Top 采集失败')

        coverage = rating_snapshot_coverage(account) if rating_update else None
        pending = rating_update and (not coverage or any(reason != 'complete' for _, reason in coverage.values()))
        updated = apply_job_result(account, ok=True, login_path=str(login_path), token=token, collected=not quota_targets)
        save_account(updated)
        job['loginDiagnostics'] = updated['loginDiagnostics']
        job.update({
            'status': 'failed' if pending else 'success',
            'finishedAt': now_iso(),
            'message': '待评级补全：成员评级或妖盟名额尚未齐' if pending else
                       '成员评级及妖盟名额已齐' if rating_update else '已用登录 JSON 完成跨区 Top 采集',
            'progress': {
                'phase': 'cross-top-existing-login',
                'current': 2,
                'total': 2,
                'percent': 100,
                'message': '跨区 Top 采集完成',
            },
        })
        write_job(job_id, job)
        return job
    except Exception as exc:
        message = str(exc).replace('\n', ' ')[:240]
        updated = apply_job_result(account, ok=False, error=message, expired=is_expired_error(message))
        save_account(updated)
        job['loginDiagnostics'] = updated['loginDiagnostics']
        job.update({'status': 'failed', 'finishedAt': now_iso(), 'message': message})
        write_job(job_id, job)
        return job


@task_lease(lambda b: account_keys(b["account_id"], accounts_file=ACCOUNTS_FILE),
            on_busy=lambda b: busy_job(b, jobs_dir=JOBS_DIR))
def collect(account_id: str, job_id: str = '') -> dict[str, Any]:
    account, region_id = find_account(account_id)

    job_id = job_id or str(uuid.uuid4())
    job = {
        'id': job_id,
        'accountId': account_id,
        'regionId': region_id,
        'status': 'running',
        'createdAt': now_iso(),
        'finishedAt': None,
        'message': '正在从当前 MuMu 登录采集材料',
    }
    write_job(job_id, job)
    latest_account = account
    try:
        capture = run_capture_command(
            [sys.executable, str(CAPTURE_SCRIPT), '--region-id', str(region_id)],
            job_id,
            job,
        )
        capture_stdout = decode_process_output(capture.stdout)
        capture_stderr = decode_process_output(capture.stderr)
        if capture.returncode != 0:
            raise RuntimeError(capture_stderr.strip() or capture_stdout.strip() or '登录材料采集失败')
        capture_result = parse_capture_result(capture_stdout)
        login_path = pathlib.Path(str(capture_result['loginMaterialPath']))
        captured_player_id = int(capture_result['playerId'])
        validate_player_id_for_region(captured_player_id, account)
        job.update({
            'message': '登录 JSON 已生成，正在校验 token',
            'progress': {
                'phase': 'capture-login-json',
                'current': 8,
                'total': 8,
                'percent': 100,
                'message': '登录 JSON 已生成',
            },
        })
        write_job(job_id, job)
        token = load_login_token(login_path)
        latest_account = apply_job_result(
            account,
            ok=True,
            login_path=str(login_path),
            player_id=captured_player_id,
            token=token,
            collected=False,
        )
        save_account(latest_account)
        job.update({
            'message': '登录 JSON 已保存，正在验证游戏 WSS 并采集跨区 Top',
            'progress': {
                'phase': 'cross-top',
                'current': 1,
                'total': 2,
                'percent': 50,
                'message': '正在采集跨区 Top',
            },
        })
        write_job(job_id, job)
        cross_top = run_cross_top_and_publish(latest_account, str(login_path), job_id)
        if cross_top.returncode != 0:
            raise RuntimeError(process_failure_text(cross_top.stdout, cross_top.stderr) or '跨区 Top 采集失败')

        updated = apply_job_result(
            latest_account,
            ok=True,
            login_path=str(login_path),
            player_id=captured_player_id,
            token=token,
        )
        save_account(updated)
        job['loginDiagnostics'] = updated['loginDiagnostics']
        job.update({
            'status': 'success',
            'finishedAt': now_iso(),
            'message': '跨区 Top 采集完成',
            'progress': {
                'phase': 'cross-top',
                'current': 2,
                'total': 2,
                'percent': 100,
                'message': '跨区 Top 采集完成',
            },
        })
        write_job(job_id, job)
        return job
    except Exception as exc:
        message = str(exc).replace('\n', ' ')[:240]
        updated = apply_job_result(latest_account, ok=False, error=message, expired=is_expired_error(message))
        save_account(updated)
        job['loginDiagnostics'] = updated['loginDiagnostics']
        job.update({'status': 'failed', 'finishedAt': now_iso(), 'message': message})
        write_job(job_id, job)
        return job


@task_lease(lambda b: account_keys(b["account_id"], accounts_file=ACCOUNTS_FILE),
            on_busy=lambda b: busy_job(b, jobs_dir=JOBS_DIR))
def capture_login_material_only(account_id: str, job_id: str = '') -> dict[str, Any]:
    account, region_id = find_account(account_id)
    job_id = job_id or str(uuid.uuid4())
    job = {
        'id': job_id,
        'type': 'mumu-login-material',
        'accountId': account_id,
        'regionId': region_id,
        'status': 'running',
        'createdAt': now_iso(),
        'finishedAt': None,
        'message': '正在从当前 MuMu 获取登录 JSON',
    }
    write_job(job_id, job)
    latest_account = account
    try:
        capture = run_capture_command(
            [sys.executable, str(CAPTURE_SCRIPT), '--region-id', str(region_id)],
            job_id,
            job,
        )
        capture_stdout = decode_process_output(capture.stdout)
        capture_stderr = decode_process_output(capture.stderr)
        if capture.returncode != 0:
            raise RuntimeError(capture_stderr.strip() or capture_stdout.strip() or '登录材料采集失败')
        capture_result = parse_capture_result(capture_stdout)
        login_path = pathlib.Path(str(capture_result['loginMaterialPath']))
        captured_player_id = int(capture_result['playerId'])
        validate_player_id_for_region(captured_player_id, account)
        token = load_login_token(login_path)
        latest_account = apply_job_result(
            account,
            ok=True,
            login_path=str(login_path),
            player_id=captured_player_id,
            token=token,
            collected=False,
        )
        save_account(latest_account)
        job['loginDiagnostics'] = latest_account['loginDiagnostics']
        job.update({
            'status': 'success',
            'finishedAt': now_iso(),
            'message': '当前 MuMu 登录 JSON 已保存',
            'progress': {
                'phase': 'capture-login-json',
                'current': 8,
                'total': 8,
                'percent': 100,
                'message': '登录 JSON 已保存，游戏 WSS 尚未验证',
            },
        })
        write_job(job_id, job)
        return job
    except Exception as exc:
        message = str(exc).replace('\n', ' ')[:240]
        save_account(apply_job_result(
            latest_account,
            ok=False,
            error=message,
            expired=is_expired_error(message),
            collected=False,
        ))
        job.update({'status': 'failed', 'finishedAt': now_iso(), 'message': message})
        write_job(job_id, job)
        return job


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Collect one cross-region account')
    parser.add_argument('--account-id', required=True)
    parser.add_argument('--job-id', default='')
    parser.add_argument('--use-existing-login', action='store_true')
    parser.add_argument('--rating-update', action='store_true')
    parser.add_argument('--capture-login-only', action='store_true')
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    if args.capture_login_only:
        job = capture_login_material_only(args.account_id, args.job_id)
    elif args.use_existing_login:
        job = collect_existing_login_material(args.account_id, args.job_id, rating_update=args.rating_update)
    else:
        job = collect(args.account_id, args.job_id)
    print(safe_job_status(job))
    return 0 if job['status'] == 'success' else 1


if __name__ == '__main__':
    raise SystemExit(main())
