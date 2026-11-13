#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Refresh one rating account, then run the existing cross-region collector."""

from __future__ import annotations

from account_task_lock import account_keys, task_lease, busy_job, lease_environment, storage_transaction

import argparse
import json
import os
import pathlib
import subprocess
import sys
import time
import uuid
from typing import Any
from login_diagnostics import sanitize_diagnostics
from runtime_paths import runtime_root


ROOT = runtime_root(__file__)
JOBS_DIR = ROOT / "outputs" / "collection_jobs"
ACCOUNTS_FILE = ROOT / "secrets" / "cross_accounts.local.json"
REFRESH_SCRIPT = pathlib.Path(__file__).with_name("refresh_login_material_from_credentials.py")
COLLECT_SCRIPT = pathlib.Path(__file__).with_name("collect_cross_region.py")
ATOMIC_WRITE_ATTEMPTS = 8
ATOMIC_WRITE_RETRY_DELAY = 0.08


def now_iso() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


def read_json(path: pathlib.Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (FileNotFoundError, json.JSONDecodeError):
        return fallback


def replace_file_with_retry(source: pathlib.Path, destination: pathlib.Path) -> None:
    for attempt in range(ATOMIC_WRITE_ATTEMPTS):
        try:
            os.replace(source, destination)
            return
        except PermissionError:
            if attempt + 1 >= ATOMIC_WRITE_ATTEMPTS:
                raise
            time.sleep(ATOMIC_WRITE_RETRY_DELAY)


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")
        replace_file_with_retry(temp, path)
    finally:
        temp.unlink(missing_ok=True)


def job_path(job_id: str) -> pathlib.Path:
    return JOBS_DIR / f"{job_id}.json"


def write_job(
    job_id: str,
    account_id: str,
    *,
    status: str,
    message: str,
    current: int,
    started_at: str,
    region_id: int = 0,
) -> dict[str, Any]:
    payload = {
        "id": job_id,
        "type": "rating-account-update",
        "accountId": account_id,
        "regionId": region_id,
        "status": status,
        "createdAt": started_at,
        "finishedAt": None if status == "running" else now_iso(),
        "message": message,
        "requiresAdminAttention": status == "failed",
        "progress": {
            "phase": "refresh-login" if current == 0 else "collect-rating" if current == 1 else "complete",
            "current": current,
            "total": 2,
            "percent": current * 50,
            "message": message,
        },
    }
    previous = read_json(job_path(job_id), {})
    if isinstance(previous, dict) and previous.get('loginDiagnostics'):
        payload['loginDiagnostics'] = sanitize_diagnostics(previous['loginDiagnostics'])
    write_json(job_path(job_id), payload)
    return payload


def account_region_id(account_id: str) -> int:
    accounts = read_json(ACCOUNTS_FILE, [])
    for account in accounts if isinstance(accounts, list) else []:
        if isinstance(account, dict) and account.get("id") == account_id:
            try:
                return int(account.get("regionId") or 0)
            except (TypeError, ValueError):
                return 0
    return 0


@storage_transaction(lambda b: ACCOUNTS_FILE.parent)
def record_account_failure(account_id: str, message: str) -> None:
    accounts = read_json(ACCOUNTS_FILE, [])
    if not isinstance(accounts, list):
        return
    changed = False
    updated_rows: list[Any] = []
    for account in accounts:
        if isinstance(account, dict) and account.get("id") == account_id:
            account = {
                **account,
                "lastError": message[:300],
                "updatedAt": now_iso(),
            }
            # A failed business task does not invalidate an authenticated WSS
            # session or prove the saved material expired. The child owns the
            # precise stage/token transition; this wrapper only keeps its error.
            if not account.get('loginMaterialPath'):
                account['tokenStatus'] = 'error'
            changed = True
        updated_rows.append(account)
    if changed:
        write_json(ACCOUNTS_FILE, updated_rows)


def child_failure(job_id: str, fallback: str) -> str:
    child_job = read_json(job_path(job_id), {})
    message = (
        str(child_job.get("message") or "").strip()
        if isinstance(child_job, dict) and child_job.get("status") == "failed"
        else ""
    )
    return (message or fallback).replace("\n", " ")[:300]


def run_child(command: list[str]) -> subprocess.CompletedProcess[bytes]:
    return subprocess.run(
        command,
        cwd=ROOT,
        env=lease_environment(),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )


@task_lease(lambda b: account_keys(b["account_id"], accounts_file=ACCOUNTS_FILE),
            on_busy=lambda b: busy_job(b, jobs_dir=JOBS_DIR))
def collect_rating(account_id: str, job_id: str = "") -> dict[str, Any]:
    job_id = job_id or str(uuid.uuid4())
    started_at = now_iso()
    region_id = account_region_id(account_id)
    write_job(
        job_id,
        account_id,
        status="running",
        message="正在刷新评级账号登录材料",
        current=0,
        started_at=started_at,
        region_id=region_id,
    )
    current_step = 0
    try:
        refreshed = run_child([
            sys.executable,
            str(REFRESH_SCRIPT),
            "--account-id",
            account_id,
            "--job-id",
            job_id,
        ])
        if refreshed.returncode != 0:
            raise RuntimeError(child_failure(job_id, "评级账号登录材料刷新失败"))

        current_step = 1
        write_job(
            job_id,
            account_id,
            status="running",
            message="登录材料已刷新，正在采集本跨服评级",
            current=1,
            started_at=started_at,
            region_id=region_id,
        )
        collected = run_child([
            sys.executable,
            str(COLLECT_SCRIPT),
            "--account-id",
            account_id,
            "--job-id",
            job_id,
            "--use-existing-login",
            "--rating-update",
        ])
        if collected.returncode != 0:
            raise RuntimeError(child_failure(job_id, "本跨服评级采集失败"))

        current_step = 2
        return write_job(
            job_id,
            account_id,
            status="success",
            message="评级账号登录材料已刷新，目标妖盟成员评级及名额已齐",
            current=current_step,
            started_at=started_at,
            region_id=region_id,
        )
    except Exception as exc:
        message = str(exc).replace("\n", " ")[:300] or "评级采集失败"
        record_account_failure(account_id, message)
        return write_job(
            job_id,
            account_id,
            status="failed",
            message=message,
            current=current_step,
            started_at=started_at,
            region_id=region_id,
        )


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Refresh and collect one cross-region rating account")
    parser.add_argument("--account-id", required=True)
    parser.add_argument("--job-id", default="")
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    result = collect_rating(args.account_id, args.job_id)
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result["status"] == "success" else 1


if __name__ == "__main__":
    raise SystemExit(main())
