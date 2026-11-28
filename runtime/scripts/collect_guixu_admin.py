# -*- coding: utf-8 -*-
"""Single-group, serial Guixu WarSeason collector for the local admin API."""
from __future__ import annotations

from account_task_lock import AccountBusy, AccountLease, account_lease

import argparse
import asyncio
import datetime as dt
import inspect
import json
import os
import pathlib
import re
import sys
import time
import uuid
from types import SimpleNamespace
from typing import Any, Callable

import direct_guixu_ws as guixu
import guixu_workbook
from guixu_levels import infer_guixu_level
from runtime_paths import runtime_root as configured_runtime_root


PROJECT_RUNTIME = pathlib.Path(__file__).resolve().parents[1]
JOB_FIELDS = (
    "id", "type", "source", "status", "createdAt", "updatedAt", "message", "stage", "progress",
    "groupId", "allianceCount", "collectedAllianceCount", "memberCount", "optionalFailedCount",
    "workbookReady", "allianceSummaries", "loginDiagnostics",
)


def resolve_roots() -> tuple[pathlib.Path, pathlib.Path]:
    configured = os.environ.get("XDDQ_RUNTIME_ROOT", "").strip()
    runtime = pathlib.Path(configured).expanduser() if configured else pathlib.Path(configured_runtime_root(__file__))
    outputs_value = os.environ.get("XDDQ_OUTPUTS_ROOT", "").strip()
    outputs = pathlib.Path(outputs_value).expanduser() if outputs_value else runtime / "outputs"
    return runtime, outputs


def _now() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _atomic_json(path: pathlib.Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(path.name + ".tmp")
    temp.write_text(json.dumps(value, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    retry_delays = (0.02, 0.05)
    for attempt in range(len(retry_delays) + 1):
        try:
            os.replace(temp, path)
            return
        except PermissionError:
            if attempt >= len(retry_delays):
                raise
            time.sleep(retry_delays[attempt])


def _bounded_progress(current: int, total: int) -> dict[str, int]:
    safe_total = max(1, int(total))
    safe_current = min(max(0, int(current)), safe_total)
    return {
        "current": safe_current,
        "total": safe_total,
        "percent": round(safe_current * 100 / safe_total),
    }


def _new_job(job_id: str, source: str) -> dict[str, Any]:
    created = _now()
    return {
        "id": job_id,
        "type": "guixu-collection",
        "source": source,
        "status": "running",
        "createdAt": created,
        "updatedAt": created,
        "message": "任务已排队",
        "stage": "queued",
        "progress": _bounded_progress(0, 1),
        "groupId": None,
        "allianceCount": 0,
        "collectedAllianceCount": 0,
        "memberCount": 0,
        "optionalFailedCount": 0,
        "workbookReady": False,
        "allianceSummaries": [],
        "loginDiagnostics": guixu.diagnostics.sanitize_diagnostics(None),
    }


def _write_job(job_path: pathlib.Path, job: dict[str, Any]) -> None:
    job["updatedAt"] = _now()
    sanitized = {key: job[key] for key in JOB_FIELDS}
    _atomic_json(job_path, sanitized)


def _capture_template(source: str, job_id: str) -> dict[str, Any]:
    return {
        "schemaVersion": 1,
        "jobId": job_id,
        "source": source,
        "createdAt": _now(),
        "completedAt": None,
        "groupId": None,
        "joined": None,
        "levelModel": None,
        "discovery": {"enterAllianceCount": 0, "mapAllianceCount": 0},
        "alliances": [],
        "optionalFailedCount": 0,
    }


def _capture_member(member: dict[str, Any], level_model: int | None) -> dict[str, Any]:
    # Explicit schema whitelist: never copy arbitrary decoded player fields,
    # login paths, WSS values, headers, request bytes, or raw payloads.
    result = {
        "playerId": str(member["playerId"]),
        "nickName": str(member["nickName"]),
        "fightValue": str(member["fightValue"]),
        "exp": member.get("exp"),
        "guixuLevel": infer_guixu_level(member.get("exp"), level_model),
        "exploit": member.get("exploit"),
        "position": member.get("position"),
        "isCommander": member.get("isCommander"),
        "serverId": str(member["serverId"]) if member.get("serverId") is not None else None,
        "region": member.get("region"),
        "reviveItemNum": member.get("reviveItemNum"),
        "reviveCount": member.get("reviveCount"),
        "freeReviveCount": member.get("freeReviveCount"),
        "petLv": member.get("petLv"),
        "seasonExp": member.get("seasonExp"),
        "bodyFightValues": [str(value) for value in member.get("bodyFightValues", [])],
    }
    return result


def _job_summaries(alliances: list[dict[str, Any]]) -> list[dict[str, Any]]:
    summaries = []
    for alliance in alliances:
        members = alliance.get("members") or []
        if not members:
            continue
        total_power = sum(int(member["fightValue"]) for member in members)
        summaries.append({
            "unionId": int(alliance["unionId"]),
            "name": str(alliance["name"]),
            "memberCount": len(members),
            "totalPower": total_power,
        })
    summaries.sort(key=lambda item: (-item["totalPower"], item["unionId"]))
    return [
        {
            "rank": rank,
            "unionId": str(item["unionId"]),
            "name": item["name"],
            "memberCount": item["memberCount"],
            "totalPower": str(item["totalPower"]),
        }
        for rank, item in enumerate(summaries, 1)
    ]


def _incomplete_optional(member: dict[str, Any]) -> bool:
    return any(
        member.get(key) is None
        for key in ("reviveItemNum", "reviveCount", "freeReviveCount", "seasonExp")
    ) or not member.get("bodyFightValues")


def _safe_terminal(job: dict[str, Any], status: str, message: str) -> None:
    job["status"] = status
    job["stage"] = "done" if status == "partial" else ("done" if status == "success" else "error")
    job["message"] = message[:160]
    job["progress"] = _bounded_progress(1, 1)


def _validate_job_id(job_id: str) -> str:
    try:
        return str(uuid.UUID(str(job_id)))
    except (ValueError, AttributeError, TypeError):
        raise ValueError("job-id 必须是 UUID") from None


def _member_count(alliances: list[dict[str, Any]]) -> int:
    return sum(len(alliance.get("members") or []) for alliance in alliances)


def _accepts_keyword(factory: Callable[..., Any], name: str) -> bool:
    try:
        parameters = inspect.signature(factory).parameters.values()
    except (TypeError, ValueError):
        return False
    return any(
        parameter.name == name or parameter.kind is inspect.Parameter.VAR_KEYWORD
        for parameter in parameters
    )


async def collect_job(
    *,
    job_id: str,
    source: str,
    account_id: str = "",
    login_resolver: Callable[[str, str], Any] | None = None,
    client_factory: Callable[..., Any] | None = None,
    workbook_builder: Callable[..., list[dict[str, Any]]] | None = None,
) -> dict[str, Any]:
    """Run one serial collection job and return its whitelisted job manifest."""
    job_id = _validate_job_id(job_id)
    source = str(source or "").strip().lower()
    if source not in {"pool", "mumu"}:
        raise ValueError("source 必须为 pool 或 mumu")
    if source == "pool" and not str(account_id or "").strip():
        raise ValueError("pool 来源需要 account-id")
    if source == "mumu" and account_id:
        raise ValueError("mumu 来源不能指定 account-id")

    runtime, outputs = resolve_roots()
    job_dir = outputs / "guixu_jobs" / job_id
    job_path = job_dir / "job.json"
    capture_path = job_dir / "capture.json"
    workbook_path = job_dir / "result.xlsx"
    if capture_path.exists() or workbook_path.exists():
        raise ValueError("job-id 已有采集产物，拒绝复用目录")
    job_dir.mkdir(parents=True, exist_ok=True)
    job = _new_job(job_id, source)
    capture = _capture_template(source, job_id)
    _write_job(job_path, job)

    resolver = login_resolver or guixu.resolve_login_material
    factory = client_factory or guixu.WarSeasonClient
    builder = workbook_builder or guixu_workbook.build_workbook
    diagnostics_owner = SimpleNamespace(
        _login_diagnostics=guixu.diagnostics.sanitize_diagnostics(None),
        login_diagnostics_file="",
        record_account_diagnostics=(source == "pool"),
        account_id=str(account_id or "") if source == "pool" else "",
        accounts_file=str(runtime / "secrets" / "cross_accounts.local.json") if source == "pool" else "",
        _resolved_login_material_path="",
    )
    client: Any = None
    alliances: list[dict[str, Any]] = []
    level_model: int | None = None
    caught_error: BaseException | None = None
    terminal_status = "error"
    terminal_message = "采集失败；敏感细节已隐藏"

    def stage(name: str, current: int, total: int, message: str) -> None:
        job["stage"] = name
        job["progress"] = _bounded_progress(current, total)
        job["message"] = message
        job["loginDiagnostics"] = guixu.diagnostics.sanitize_diagnostics(
            diagnostics_owner._login_diagnostics
        )
        _write_job(job_path, job)

    def record_stage(phase: str, status: str, *, code: Any = None, http_status: int | None = None) -> None:
        guixu.diagnostics.record_runtime_stage(
            diagnostics_owner, phase, status, code=code, http_status=http_status
        )

    lease = account_lease(account_id, accounts_file=runtime / "secrets" / "cross_accounts.local.json") if source == "pool" else AccountLease(["device:mumu"])
    lease_entered = False
    try:
        lease.__enter__()
        lease_entered = True
        stage("login", 0, 1, "准备登录会话")
        # login_resolver's result is never added to job/capture/workbook.
        login = await asyncio.to_thread(resolver, source, str(account_id or ""))
        diagnostics_owner._resolved_login_material_path = str(
            getattr(login, "_material_path", "") or ""
        )
        material_evidence = guixu.diagnostics.sanitize_diagnostics(
            getattr(login, "_diagnostics", None)
        )
        if not material_evidence.get("stages", {}).get("material"):
            material_evidence = guixu.diagnostics.mark_stage(material_evidence, "material", "ready")
        diagnostics_owner._login_diagnostics = material_evidence
        job["loginDiagnostics"] = guixu.diagnostics.sanitize_diagnostics(
            diagnostics_owner._login_diagnostics
        )
        if _accepts_keyword(factory, "diagnostics_owner"):
            client = factory(login, diagnostics_owner=diagnostics_owner)
        else:
            client = factory(login)
        await client.connect()
        group = client.group
        if group is None:
            raise guixu.ProtocolError("缺少实时归墟分组")
        capture["groupId"] = str(group.group_id)
        capture["joined"] = bool(group.joined)
        job["groupId"] = str(group.group_id)
        stage("discover", 0, 2, "已确认参赛分组，发现妖盟名单")

        try:
            discovered = await client.discover()
        except Exception:
            capture["discovery"] = {
                "enterAllianceCount": len(getattr(client, "enter_names", []) or []),
                "mapAllianceCount": len(getattr(client, "discovered_alliances", []) or []),
            }
            job["allianceCount"] = len(getattr(client, "discovered_alliances", []) or [])
            raise
        reported_model = getattr(client, "level_model", None)
        level_model = reported_model if type(reported_model) is int or reported_model is None else -1
        capture["levelModel"] = level_model
        capture["discovery"] = {
            "enterAllianceCount": len(getattr(client, "enter_names", []) or []),
            "mapAllianceCount": len(discovered),
        }
        job["allianceCount"] = len(discovered)
        if len(discovered) != 16:
            raise guixu.PartialCollectionError("发现的妖盟数量不足完整 16 盟")
        stage("discover", 2, 2, "已确认 16 个妖盟，开始串行读取成员")
        capture["alliances"] = [
            {"unionId": str(item["unionId"]), "name": str(item["name"]), "members": []}
            for item in discovered
        ]

        for index, discovered_alliance in enumerate(discovered, 1):
            stage("members", index - 1, len(discovered), "正在读取妖盟成员列表")
            member_rows = await client.fetch_members(int(discovered_alliance["unionId"]))
            if not member_rows:
                raise guixu.PartialCollectionError("妖盟成员列表为空")
            record = {
                "unionId": int(discovered_alliance["unionId"]),
                "name": str(discovered_alliance["name"]),
                "members": member_rows,
            }
            alliances.append(record)
            capture["alliances"][index - 1]["members"] = [
                _capture_member(member, level_model) for member in member_rows
            ]
            job["collectedAllianceCount"] = len(alliances)
            job["memberCount"] = _member_count(alliances)
            job["allianceSummaries"] = _job_summaries(alliances)
            stage("members", index, len(discovered), "妖盟成员列表已校验")

        all_player_ids = [int(member["playerId"]) for a in alliances for member in a["members"]]
        if len(all_player_ids) != len(set(all_player_ids)):
            raise guixu.PartialCollectionError("成员 playerId 跨妖盟重复，拒绝生成工作簿")

        optional_total = _member_count(alliances)
        optional_current = 0
        optional_stop = False
        for alliance in alliances:
            for member in alliance["members"]:
                member.update({
                    "reviveItemNum": None,
                    "reviveCount": None,
                    "freeReviveCount": None,
                    "petLv": None,
                    "seasonExp": None,
                    "bodyFightValues": [],
                })
                if optional_stop:
                    optional_current += 1
                    continue
                stage("revive", optional_current, optional_total, "正在补充复活与分身信息")
                try:
                    optional = await client.fetch_simple_body(int(member["playerId"]))
                    member.update(optional)
                except guixu.ResponseRejected:
                    # A nonzero optional response means the optional operation
                    # is not accepted. Stop issuing more such requests, retain
                    # blanks, and never fall back to cross-alliance 217529.
                    optional_stop = True
                except guixu.TransportError:
                    # Stop after bounded no-progress retries and keep the
                    # required 217575 data usable. Protocol/identity failures
                    # are not optional omissions and must reject the workbook.
                    optional_stop = True
                optional_current += 1
                if optional_current % 20 == 0 or optional_current == optional_total:
                    job["optionalFailedCount"] = sum(
                        _incomplete_optional(row) for team in alliances for row in team["members"]
                    )
                    stage("revive", optional_current, optional_total, "复活与分身信息采集中")

        job["optionalFailedCount"] = sum(
            _incomplete_optional(member) for alliance in alliances for member in alliance["members"]
        )
        capture["alliances"] = [
            {
                "unionId": str(alliance["unionId"]),
                "name": str(alliance["name"]),
                "members": [_capture_member(member, level_model) for member in alliance["members"]],
            }
            for alliance in alliances
        ]
        capture["optionalFailedCount"] = job["optionalFailedCount"]
        stage("export", 0, 1, "正在生成本次分组工作簿")
        if _accepts_keyword(builder, "level_model"):
            final_summaries = builder(workbook_path, alliances, level_model=level_model)
        else:
            final_summaries = builder(workbook_path, alliances)
        if not workbook_path.is_file():
            raise RuntimeError("workbook artifact was not written")
        job["allianceSummaries"] = final_summaries
        job["workbookReady"] = workbook_path.is_file()
        if job["optionalFailedCount"]:
            terminal_status = "success"
            terminal_message = "16 盟成员与工作簿已完成；部分可选复活/分身字段缺失"
        else:
            terminal_status = "success"
            terminal_message = "16 盟成员与工作簿采集完成"
        stage("export", 1, 1, "工作簿生成完成")
    except AccountBusy:
        terminal_status = "error"
        terminal_message = str(AccountBusy())
    except guixu.diagnostics.LoginStageError as exc:
        caught_error = exc
        terminal_status = "error"
        terminal_message = "登录材料或认证阶段失败；敏感细节已隐藏"
        if not diagnostics_owner._login_diagnostics.get("lastFailure"):
            record_stage(
                exc.phase,
                exc.status,
                code=exc.numeric_code,
                http_status=exc.http_status,
            )
    except guixu.PartialCollectionError:
        caught_error = sys.exc_info()[1]
        terminal_status = "partial"
        terminal_message = "名单或成员数据不完整；已拒绝生成完整 16 盟工作簿"
        if guixu.diagnostics.stage(diagnostics_owner._login_diagnostics, "wss_login").get("status") == "passed":
            details = guixu.diagnostics.failure_details(caught_error, "business")
            record_stage(
                "business", details["status"], code=details.get("code"),
                http_status=details.get("httpStatus"),
            )
    except guixu.LoginMaterialError as exc:
        caught_error = exc
        terminal_status = "error"
        terminal_message = "登录材料准备失败；敏感细节已隐藏"
        if not diagnostics_owner._login_diagnostics.get("lastFailure"):
            details = guixu.diagnostics.failure_details(exc, "material")
            record_stage(
                "material", details["status"], code=details.get("code"),
                http_status=details.get("httpStatus"),
            )
    except guixu.NonParticipantError:
        caught_error = sys.exc_info()[1]
        terminal_status = "error"
        terminal_message = "当前会话未加入归墟战场，采集已拒绝"
        if not diagnostics_owner._login_diagnostics.get("lastFailure"):
            record_stage("business", "failed")
    except guixu.GuixuError:
        caught_error = sys.exc_info()[1]
        terminal_status = "error"
        terminal_message = "归墟协议或响应校验失败；敏感细节已隐藏"
        if not diagnostics_owner._login_diagnostics.get("lastFailure"):
            details = guixu.diagnostics.failure_details(caught_error, "business")
            record_stage(
                details["phase"], details["status"],
                code=details.get("code"), http_status=details.get("httpStatus"),
            )
    except guixu_workbook.WorkbookDataError:
        caught_error = sys.exc_info()[1]
        terminal_status = "partial"
        terminal_message = "成员数据存在非法或重复字段；已拒绝生成完整工作簿"
        if guixu.diagnostics.stage(diagnostics_owner._login_diagnostics, "wss_login").get("status") == "passed":
            record_stage("business", "failed")
    except Exception as exc:
        caught_error = exc
        # Exception strings are deliberately never copied into stdout or files.
        terminal_status = "error"
        terminal_message = "采集失败；敏感细节已隐藏"
        if not diagnostics_owner._login_diagnostics.get("lastFailure"):
            default_phase = "business" if client is not None else "material"
            details = guixu.diagnostics.failure_details(exc, default_phase)
            record_stage(
                details["phase"], details["status"],
                code=details.get("code"), http_status=details.get("httpStatus"),
            )
    finally:
        group = getattr(client, "group", None) if client is not None else None
        if capture["groupId"] is None and group is not None:
            capture["groupId"] = str(group.group_id)
            capture["joined"] = bool(group.joined)
            job["groupId"] = str(group.group_id)
        if client is not None:
            try:
                await client.close()
            except Exception:
                pass
            # The concrete client records this itself. For compatible injected
            # clients, preserve the collector's terminal connection evidence.
            if guixu.diagnostics.stage(diagnostics_owner._login_diagnostics, "connection").get("status") != "closed":
                record_stage("connection", "closed")
        if lease_entered:
            lease.__exit__(None, None, None)
        # Write the final sanitized evidence once per task instead of taking a
        # repeated account-library read/write lock for every request response.
        try:
            guixu.diagnostics.persist_account_evidence(diagnostics_owner)
        except Exception:
            pass
        if not capture["alliances"] and alliances:
            capture["alliances"] = [
                {
                    "unionId": str(alliance["unionId"]),
                    "name": str(alliance["name"]),
                    "members": [_capture_member(member, level_model) for member in alliance["members"]],
                }
                for alliance in alliances
            ]
        capture["optionalFailedCount"] = int(job["optionalFailedCount"])
        capture["completedAt"] = _now()
        _atomic_json(capture_path, capture)
        job["allianceCount"] = max(int(job["allianceCount"]), len(capture.get("alliances") or []))
        job["memberCount"] = _member_count(alliances)
        if not job["allianceSummaries"]:
            job["allianceSummaries"] = _job_summaries(alliances)
        if terminal_status == "partial" and job["stage"] != "export":
            job["stage"] = "done"
        elif terminal_status == "success":
            job["stage"] = "done"
        elif terminal_status == "error":
            job["stage"] = "error"
        job["status"] = terminal_status
        job["message"] = terminal_message
        job["progress"] = _bounded_progress(1, 1)
        job["loginDiagnostics"] = guixu.diagnostics.sanitize_diagnostics(
            diagnostics_owner._login_diagnostics
        )
        _write_job(job_path, job)

    return {key: job[key] for key in JOB_FIELDS}


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Collect one live Guixu WarSeason group")
    parser.add_argument("--job-id", required=True)
    parser.add_argument("--source", required=True, choices=("pool", "mumu"))
    parser.add_argument("--account-id", default="")
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    try:
        job = asyncio.run(collect_job(job_id=args.job_id, source=args.source, account_id=args.account_id))
    except ValueError:
        print("[ERR] invalid collector arguments", file=sys.stderr)
        return 2
    diagnostic_suffix = ""
    safe_diagnostics = guixu.diagnostics.sanitize_diagnostics(job.get("loginDiagnostics"))
    failure = safe_diagnostics.get("lastFailure")
    if failure:
        diagnostic_suffix = f" stage={failure['phase']}:{failure['status']}"
        if "code" in failure:
            diagnostic_suffix += f" ret={failure['code']}"
        if "httpStatus" in failure:
            diagnostic_suffix += f" http={failure['httpStatus']}"
    print(
        f"[{job['status']}] Guixu collection; alliances={job['allianceCount']} "
        f"collected={job['collectedAllianceCount']} members={job['memberCount']} "
        f"optionalMissing={job['optionalFailedCount']} workbookReady={str(job['workbookReady']).lower()}"
        f"{diagnostic_suffix}"
    )
    return 0 if job["status"] in {"success", "partial"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
