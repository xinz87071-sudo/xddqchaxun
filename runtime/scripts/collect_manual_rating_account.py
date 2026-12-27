#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Refresh one account and collect only its persisted manual rating scope."""

from __future__ import annotations

from account_task_lock import account_keys, task_lease, busy_job, lease_environment

import argparse
import json
import os
import pathlib
import subprocess
import sys
import time
import uuid
from typing import Any, Mapping, Sequence
from login_diagnostics import sanitize_diagnostics


ROOT = pathlib.Path(__file__).resolve().parents[1]
REFRESH_SCRIPT = pathlib.Path(__file__).with_name('refresh_login_material_from_credentials.py')
MANUAL_COLLECT_SCRIPT = pathlib.Path(__file__).with_name('collect_manual_rating_backfill.py')
JOBS_DIR = ROOT / 'outputs' / 'collection_jobs'
ACCOUNTS_FILE = ROOT / 'secrets' / 'cross_accounts.local.json'
DB_PATH = ROOT / 'data' / 'xddq_history.sqlite3'
OUTPUT_ROOT = ROOT / 'outputs' / 'manual_rating_backfill'
STATE_FILE = ROOT / 'data' / 'manual_rating_backfill_state.json'


def now_iso() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def read_json(path: pathlib.Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding='utf-8-sig'))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return fallback


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.tmp')
    try:
        temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def collection_job_path(job_id: str, jobs_dir: pathlib.Path) -> pathlib.Path:
    return pathlib.Path(jobs_dir) / f'{job_id}.json'


def positive_int(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def non_negative_int(value: Any) -> int:
    return value if isinstance(value, int) and not isinstance(value, bool) and value >= 0 else 0


def safe_ranges(value: Any) -> list[dict[str, int]]:
    if not isinstance(value, list):
        return []
    result: list[dict[str, int]] = []
    for row in value:
        if not isinstance(row, Mapping):
            continue
        min_sid = positive_int(row.get('minSid'))
        max_sid = positive_int(row.get('maxSid'))
        if min_sid is not None and max_sid is not None and min_sid <= max_sid:
            result.append({'minSid': min_sid, 'maxSid': max_sid})
    return result


def public_job(
    *,
    job_id: str,
    account_id: str,
    started_at: str,
    status: str,
    phase: str,
    current: int,
    message: str,
    min_sid: int,
    max_sid: int,
    result: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    summary = result if isinstance(result, Mapping) else {}
    evidence = summary.get('loginDiagnostics')
    for row in summary.get('loginDiagnosticsByAccount', []) if isinstance(summary.get('loginDiagnosticsByAccount'), list) else []:
        if isinstance(row, Mapping) and row.get('accountId') == account_id:
            evidence = row.get('loginDiagnostics')
            break
    return {
        'id': job_id,
        'type': 'manual-rating-account-update',
        'accountId': account_id,
        'regionId': 0,
        'status': status,
        'createdAt': started_at,
        'finishedAt': None if status == 'running' else now_iso(),
        'message': str(message).replace('\n', ' ')[:500],
        'requiresAdminAttention': status == 'failed',
        **({'loginDiagnostics': sanitize_diagnostics(evidence)} if evidence else {}),
        'requestedMinSid': min_sid,
        'requestedMaxSid': max_sid,
        'targetUnionTotal': non_negative_int(summary.get('targetUnionTotal')),
        'targetUnionCompleted': non_negative_int(summary.get('targetUnionCompleted')),
        'targetUnionSuccess': non_negative_int(summary.get('targetUnionSuccess')),
        'targetUnionFailed': non_negative_int(summary.get('targetUnionFailed')),
        'persistedMemberRatingCount': non_negative_int(summary.get('persistedMemberRatingCount')),
        'completeMissingMountainRanges': safe_ranges(summary.get('completeMissingMountainRanges')),
        'noTargetMountainRanges': safe_ranges(summary.get('noTargetMountainRanges')),
        'progress': {
            'phase': phase,
            'current': current,
            'total': 2,
            'percent': max(0, min(100, current * 50)),
            'message': str(message).replace('\n', ' ')[:500],
        },
    }


def run_child(command: list[str]) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        command,
        cwd=ROOT,
        env=lease_environment(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )


def child_failure(job_id: str, jobs_dir: pathlib.Path, fallback: str) -> str:
    child_job = read_json(collection_job_path(job_id, jobs_dir), {})
    message = str(child_job.get('message') or '').strip() if isinstance(child_job, Mapping) else ''
    return (message or fallback).replace('\n', ' ')[:300]


@task_lease(lambda b: account_keys(b["account_id"], accounts_file=b["accounts_file"]),
            on_busy=lambda b: busy_job(b, jobs_dir=b["jobs_dir"]))
def collect_manual_rating_account(
    *,
    account_id: str,
    job_id: str,
    target_snapshot: pathlib.Path,
    accounts_file: pathlib.Path = ACCOUNTS_FILE,
    db_path: pathlib.Path = DB_PATH,
    output_root: pathlib.Path = OUTPUT_ROOT,
    state_file: pathlib.Path = STATE_FILE,
    jobs_dir: pathlib.Path = JOBS_DIR,
    max_account_concurrency: int = 1,
    request_timeout: float = 15.0,
    request_sleep: float = 8.0,
    ignore_account_scope: bool = False,
) -> dict[str, Any]:
    snapshot = read_json(pathlib.Path(target_snapshot), {})
    min_sid = positive_int(snapshot.get('requestedMinSid')) if isinstance(snapshot, Mapping) else None
    max_sid = positive_int(snapshot.get('requestedMaxSid')) if isinstance(snapshot, Mapping) else None
    if (
        not account_id
        or not job_id
        or not isinstance(snapshot, Mapping)
        or str(snapshot.get('jobId') or '') != job_id
        or min_sid is None
        or max_sid is None
        or min_sid > max_sid
        or max_account_concurrency < 1
        or request_timeout <= 0
        or request_sleep < 0
    ):
        raise ValueError('single-account manual rating inputs are invalid')

    started_at = now_iso()
    destination = collection_job_path(job_id, pathlib.Path(jobs_dir))

    def publish(
        *,
        status: str,
        phase: str,
        current: int,
        message: str,
        result: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        payload = public_job(
            job_id=job_id,
            account_id=account_id,
            started_at=started_at,
            status=status,
            phase=phase,
            current=current,
            message=message,
            min_sid=min_sid,
            max_sid=max_sid,
            result=result,
        )
        write_json(destination, payload)
        return payload

    publish(
        status='running',
        phase='refresh-login',
        current=0,
        message=f'正在刷新登录 JSON，随后采集山头 {min_sid}–{max_sid}',
    )
    refresh_job_id = f'{job_id}-refresh'
    current_step = 0
    manual_job: Mapping[str, Any] = {}
    try:
        refreshed = run_child([
            sys.executable,
            str(REFRESH_SCRIPT),
            '--account-id', account_id,
            '--job-id', refresh_job_id,
            '--accounts-file', str(accounts_file),
            '--jobs-dir', str(jobs_dir),
        ])
        if refreshed.returncode != 0:
            raise RuntimeError(child_failure(refresh_job_id, pathlib.Path(jobs_dir), '登录 JSON 刷新失败'))

        current_step = 1
        publish(
            status='running',
            phase='collect-rating',
            current=1,
            message=f'登录 JSON 已刷新，正在采集山头 {min_sid}–{max_sid} 的评级',
        )
        collect_command = [
            sys.executable,
            str(MANUAL_COLLECT_SCRIPT),
            '--job-id', job_id,
            '--target-snapshot', str(target_snapshot),
            '--accounts-file', str(accounts_file),
            '--db', str(db_path),
            '--output-root', str(output_root),
            '--state-file', str(state_file),
            '--max-account-concurrency', str(max_account_concurrency),
            '--request-timeout', str(request_timeout),
            '--request-sleep', str(request_sleep),
            '--account-id', account_id,
        ]
        if ignore_account_scope:
            collect_command.append('--ignore-account-scope')
        collected = run_child(collect_command)
        manual_job_path = pathlib.Path(output_root) / job_id / 'job.json'
        manual_job = read_json(manual_job_path, {})
        if collected.returncode != 0 or not isinstance(manual_job, Mapping):
            raise RuntimeError('保存范围内的评级采集失败')
        if manual_job.get('status') not in {'completed', 'completed_with_failures'}:
            message = str(manual_job.get('message') or '保存范围内的评级采集未正常完成')
            raise RuntimeError(message)
        if manual_job.get('quotaDatabaseWriteFailed') is True:
            raise RuntimeError(str(manual_job.get('message') or '名额已归档，数据库写入失败，可从归档回填'))

        success = non_negative_int(manual_job.get('targetUnionSuccess'))
        failed = non_negative_int(manual_job.get('targetUnionFailed'))
        persisted = non_negative_int(manual_job.get('persistedMemberRatingCount'))
        return publish(
            status='success',
            phase='complete',
            current=2,
            message=(
                f'山头 {min_sid}–{max_sid} 采集完成：'
                f'成功妖盟 {success}，失败妖盟 {failed}，已入库评级 {persisted}'
            ),
            result=manual_job,
        )
    except Exception as error:
        message = str(error).replace('\n', ' ')[:300] or '单账号手动补评级失败'
        return publish(
            status='failed',
            phase='refresh-login' if current_step == 0 else 'collect-rating',
            current=current_step,
            message=message,
            result=(read_json(collection_job_path(refresh_job_id, pathlib.Path(jobs_dir)), {})
                    if current_step == 0 else manual_job),
        )


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description='刷新单账号登录 JSON 并采集已保存山头范围的评级')
    parser.add_argument('--account-id', required=True)
    parser.add_argument('--job-id', required=True)
    parser.add_argument('--target-snapshot', type=pathlib.Path, required=True)
    parser.add_argument('--accounts-file', type=pathlib.Path, default=ACCOUNTS_FILE)
    parser.add_argument('--db', type=pathlib.Path, default=DB_PATH)
    parser.add_argument('--output-root', type=pathlib.Path, default=OUTPUT_ROOT)
    parser.add_argument('--state-file', type=pathlib.Path, default=STATE_FILE)
    parser.add_argument('--jobs-dir', type=pathlib.Path, default=JOBS_DIR)
    parser.add_argument('--max-account-concurrency', type=int, default=1)
    parser.add_argument('--request-timeout', type=float, default=15.0)
    parser.add_argument('--request-sleep', type=float, default=0.0)
    parser.add_argument(
        '--ignore-account-scope',
        action='store_true',
        help='以 --target-snapshot 的范围作为显式账号责任范围（区块启动器使用，不改写账号保存范围）',
    )
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    try:
        result = collect_manual_rating_account(
            account_id=args.account_id,
            job_id=args.job_id,
            target_snapshot=args.target_snapshot,
            accounts_file=args.accounts_file,
            db_path=args.db,
            output_root=args.output_root,
            state_file=args.state_file,
            jobs_dir=args.jobs_dir,
            max_account_concurrency=args.max_account_concurrency,
            request_timeout=args.request_timeout,
            request_sleep=args.request_sleep,
            ignore_account_scope=args.ignore_account_scope,
        )
    except (KeyboardInterrupt, SystemExit):
        raise
    except Exception as error:
        print(json.dumps({'ok': False, 'status': 'failed', 'message': str(error)[:300]}, ensure_ascii=False), file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get('status') == 'success' else 1


if __name__ == '__main__':
    raise SystemExit(main())
