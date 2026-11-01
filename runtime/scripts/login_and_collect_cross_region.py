#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Compatibility web entry: gateway credential refresh, then existing-JSON collection.

This task never operates MuMu, types a password, or captures another session.
Current-MuMu capture remains available through its separate explicit entry.
"""
from __future__ import annotations

from account_task_lock import account_keys, task_lease, busy_job

import argparse
import json
import re
import uuid
from typing import Any

import collect_cross_region
from login_gateway import refresh_pool
from login_diagnostics import sanitize_diagnostics

SENSITIVE_KEYS = {"password","pwd","token","app_pst","openid","authorization","data",
                  "ticket","randstr","img_ticket","img_randstr","cookie"}


def redact(value: Any) -> str:
    def clean(item):
        if isinstance(item,dict):
            return {str(k):"***" if str(k).lower() in SENSITIVE_KEYS else clean(v) for k,v in item.items()}
        if isinstance(item,list):
            return [clean(v) for v in item]
        return item
    return json.dumps(clean(value),ensure_ascii=False,sort_keys=True)


@task_lease(lambda b: account_keys(b["account_id"], accounts_file=collect_cross_region.ACCOUNTS_FILE),
            on_busy=lambda b: busy_job(b, jobs_dir=collect_cross_region.JOBS_DIR))
def login_and_collect(account_id: str, job_id: str = "", adb_path="", serial="", server_id: int | None = None):
    # adb/serial are accepted only for old CLI compatibility and are never used.
    job_id=job_id or str(uuid.uuid4())
    if not re.fullmatch(r"[A-Za-z0-9_-]{1,128}",job_id):
        raise ValueError("Invalid job id")
    job={"id":job_id,"accountId":account_id,"regionId":0,"status":"running",
         "createdAt":collect_cross_region.now_iso(),"finishedAt":None,
         "message":"正在通过统一登录网关刷新登录材料"}
    try:
        _,region_id=collect_cross_region.find_account(account_id)
        job["regionId"]=region_id
        collect_cross_region.write_job(job_id,job)
        # A separate child job prevents its intermediate login-success record
        # from prematurely completing the parent collection in website polling.
        if server_id is not None and (type(server_id) is not int or not 100000<=server_id<=9999999):
            raise ValueError("Invalid explicit server")
        refreshed=refresh_pool(account_id,job_id="auto-refresh-"+uuid.uuid4().hex,
                               allow_mumu_context=False,explicit_server_id=server_id)
        if not isinstance(refreshed,dict) or refreshed.get("ok") is not True:
            job["loginDiagnostics"]=sanitize_diagnostics(
                refreshed.get("loginDiagnostics") if isinstance(refreshed,dict) else None)
            if isinstance(refreshed,dict) and refreshed.get("errorCode")=="server_selection_required":
                job["errorCode"]="server_selection_required"
                candidates=refreshed.get("serverCandidates",[])
                job["serverCandidates"]=[v for v in candidates[:256] if type(v) is int and 100000<=v<=9999999] \
                    if isinstance(candidates,list) else []
                job["message"]="需要明确选择角色区服，未继续采集"
            else:
                job["message"]="自动登录材料刷新未完成，未继续采集"
            job.update(status="failed",finishedAt=collect_cross_region.now_iso())
            collect_cross_region.write_job(job_id,job)
            return job
        job["message"]="登录材料已刷新，正在使用本账号 JSON 采集跨服数据"
        job["loginDiagnostics"]=sanitize_diagnostics(refreshed.get("loginDiagnostics"))
        collect_cross_region.write_job(job_id,job)
        return collect_cross_region.collect_existing_login_material(account_id,job_id)
    except Exception:
        # Never put provider/SDK/credential exceptions into the public job.
        job.update(status="failed",finishedAt=collect_cross_region.now_iso(),
                   message="自动登录采集未完成，已停止")
        collect_cross_region.write_job(job_id,job)
        return job


def parse_args():
    parser=argparse.ArgumentParser(description="Unified automatic login and existing-JSON cross-region collection")
    parser.add_argument("--account-id",required=True)
    parser.add_argument("--job-id",default="")
    parser.add_argument("--server-id",type=int,default=None)
    parser.add_argument("--adb",default="",help=argparse.SUPPRESS)
    parser.add_argument("--serial",default="",help=argparse.SUPPRESS)
    return parser.parse_args()


def main():
    args=parse_args()
    job=login_and_collect(args.account_id,args.job_id,args.adb,args.serial,args.server_id)
    print(redact(job))
    return 0 if job.get("status")=="success" else 1


if __name__=="__main__":
    raise SystemExit(main())
