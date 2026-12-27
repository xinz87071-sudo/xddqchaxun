#!/usr/bin/env python3
"""Collect every known union member and keep daily power plus latest attributes."""

from __future__ import annotations

import argparse
import asyncio
import datetime as dt
import gzip
import json
import os
import pathlib
import shutil
import sqlite3
import time
from datetime import timedelta
from contextlib import closing, nullcontext
from typing import Any

import collect_full_union_pool as pool
import collection_control
from rating_quota_collection import detail_quota_observation, persist_quota_observations, quota_coverage


ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
RUNTIME_ROOT = pathlib.Path(os.environ.get("XDDQ_RUNTIME_ROOT") or ROOT)
DEFAULT_OUTPUT_DIR = RUNTIME_ROOT / "outputs" / "full_member_pool"
DEFAULT_DB_PATH = RUNTIME_ROOT / "data" / "xddq_history.sqlite3"
JOBS_DIR = pathlib.Path(os.environ.get("XDDQ_OUTPUTS_ROOT") or RUNTIME_ROOT / "outputs") / "collection_jobs"

attrs = pool.load_module("full_member_pool_attrs", SCRIPT_DIR / "direct_member_attrs_ws.py")
history_db = pool.load_module("full_member_pool_history", SCRIPT_DIR / "history_db.py")

ATTR_COLUMNS = {
    "增伤": "damage_buff",
    "减伤": "damage_reduction",
    "强疗": "strong_heal",
    "弱疗": "weak_heal",
    "强灵": "strong_spirit",
    "弱灵": "weak_spirit",
    "格挡": "parry",
    "抗格挡": "reduce_parry",
    "破甲": "breaking_armor",
    "抗破甲": "reduce_breaking_armor",
}

LEVEL_OBSERVATION_KEYS = (
    "detailResponseSuccess",
    "detailResponseFailed",
    "field20Present",
    "field24ListPresent",
    "spinalMappingHit",
    "field24ListWithoutSpinalMapping",
    "universeReturned",
    "universeMissing",
    "divineSpinalReturned",
    "divineSpinalMissing",
)

CHINA_TZ = dt.timezone(dt.timedelta(hours=8))


class CollectionDayExpired(RuntimeError):
    """Raised when a daily collection reaches the next China calendar day."""


def assert_collection_day(expected_day: str) -> None:
    current_day = now_iso()[:10]
    if current_day != expected_day:
        raise CollectionDayExpired(
            f"采集跨越中国日期边界（{expected_day} -> {current_day}），已停止"
        )


def seconds_until_next_day() -> float:
    now = dt.datetime.now(CHINA_TZ)
    next_day = dt.datetime.combine(
        now.date() + dt.timedelta(days=1),
        dt.time.min,
        tzinfo=CHINA_TZ,
    )
    return max(0.0, (next_day - now).total_seconds())


def now_iso() -> str:
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec="seconds")


def empty_level_observation() -> dict[str, int]:
    return {key: 0 for key in LEVEL_OBSERVATION_KEYS}


def level_observation_from_response(response: dict[str, Any] | None) -> dict[str, int]:
    observation = empty_level_observation()
    if response is None or response.get("ret") != 0:
        observation["detailResponseFailed"] = 1
        return observation

    observation["detailResponseSuccess"] = 1
    detail = response.get("playerDetailDataMsg") or {}
    diagnostics = detail.get("levelDiagnostics") or {}
    field20_present = (
        diagnostics.get("field20Present") is True
        if "field20Present" in diagnostics
        else detail.get("universe_level") is not None
    )
    spinal_mapping_hit = (
        diagnostics.get("spinalMappingHit") is True
        if "spinalMappingHit" in diagnostics
        else detail.get("divine_spinal_level") is not None
    )
    field24_present = (
        diagnostics.get("field24ListPresent") is True
        if "field24ListPresent" in diagnostics
        else spinal_mapping_hit
    )
    observation["field20Present"] = int(field20_present)
    observation["field24ListPresent"] = int(field24_present)
    observation["spinalMappingHit"] = int(spinal_mapping_hit)
    observation["field24ListWithoutSpinalMapping"] = int(
        field24_present and not spinal_mapping_hit
    )
    universe_returned = detail.get("universe_level") is not None
    spinal_returned = detail.get("divine_spinal_level") is not None
    observation["universeReturned"] = int(universe_returned)
    observation["universeMissing"] = int(not universe_returned)
    observation["divineSpinalReturned"] = int(spinal_returned)
    observation["divineSpinalMissing"] = int(not spinal_returned)
    return observation


def merge_level_observation(
    summary: dict[str, int],
    observation: dict[str, Any] | None,
) -> None:
    values = observation or {}
    for key in LEVEL_OBSERVATION_KEYS:
        summary[key] = int(summary.get(key) or 0) + int(values.get(key) or 0)


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def write_job(job_id: str, value: dict[str, Any]) -> None:
    if job_id:
        collection_control.atomic_job_write(JOBS_DIR / f"{job_id}.json", value)


def write_gzip_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8", compresslevel=6) as stream:
        json.dump(value, stream, ensure_ascii=False, separators=(",", ":"))


class HistoryWriter:
    """Keep one SQLite connection open while preserving per-union commits."""

    def __init__(self, db_path: pathlib.Path) -> None:
        self.db_path = db_path
        self.connection = history_db.connect_db(db_path, check_same_thread=False)

    def persist(
        self,
        members: list[dict[str, Any]],
        *,
        recorded_at: str,
        update_membership: bool,
        exact_evidence: dict[str, Any] | None = None,
    ) -> dict[str, Any]:
        return persist_completed_union(
            members,
            recorded_at=recorded_at,
            db_path=self.db_path,
            update_membership=update_membership,
            connection=self.connection,
            exact_evidence=exact_evidence,
        )

    def close(self) -> None:
        self.connection.close()


PROOF_MEMBER_KEYS = ("recorded_at", "player_id", "fight_power", "region_id", "union_id", "server_id")


def proof_member_row(member: dict[str, Any]) -> dict[str, Any] | None:
    if not member.get("recorded_at"):
        return None
    return {key: member.get(key) for key in PROOF_MEMBER_KEYS}


def write_proof_artifact(
    output_path: pathlib.Path,
    metadata: dict[str, Any],
    members: Any,
) -> None:
    """Write a compact daily proof artifact readable under planner size limits."""
    output_path.parent.mkdir(parents=True, exist_ok=True)
    summary = {
        key: metadata.get(key)
        for key in ("status", "mode", "startedAt", "completedAt")
        if metadata.get(key) is not None
    }
    with gzip.open(output_path, "wt", encoding="utf-8", compresslevel=6) as stream:
        stream.write("{")
        first = True
        for key, value in summary.items():
            if not first:
                stream.write(",")
            json.dump(key, stream, ensure_ascii=False)
            stream.write(":")
            json.dump(value, stream, ensure_ascii=False, separators=(",", ":"))
            first = False
        if not first:
            stream.write(",")
        stream.write('"members":[')
        first_member = True
        for member in members:
            row = proof_member_row(member)
            if row is None:
                continue
            if not first_member:
                stream.write(",")
            json.dump(row, stream, ensure_ascii=False, separators=(",", ":"))
            first_member = False
        stream.write("]}")


class MemberArtifactSpool:
    """Append deduplicated members to disk so normal runs stay memory-bounded."""

    def __init__(self, path: pathlib.Path) -> None:
        self.path = path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.handle = path.open("w", encoding="utf-8")
        self.seen: set[tuple[int, str, str]] = set()
        self.count = 0

    def extend(self, members: list[dict[str, Any]]) -> None:
        for member in members:
            key = member_key(member)
            if key in self.seen:
                continue
            self.seen.add(key)
            self.handle.write(json.dumps(member, ensure_ascii=False, separators=(",", ":")))
            self.handle.write("\n")
            self.count += 1
        self.handle.flush()

    def __len__(self) -> int:
        return self.count

    def __iter__(self):
        if not self.handle.closed:
            self.handle.flush()
        with self.path.open("r", encoding="utf-8") as stream:
            for line in stream:
                if line.strip():
                    yield json.loads(line)

    def finalize(self, metadata: dict[str, Any], output_path: pathlib.Path,
                 proof_output_path: pathlib.Path | None = None) -> None:
        self.handle.flush()
        self.handle.close()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        with gzip.open(output_path, "wt", encoding="utf-8", compresslevel=6) as stream:
            stream.write("{")
            first = True
            for key, value in metadata.items():
                if not first:
                    stream.write(",")
                json.dump(key, stream, ensure_ascii=False)
                stream.write(":")
                json.dump(value, stream, ensure_ascii=False, separators=(",", ":"))
                first = False
            if not first:
                stream.write(",")
            stream.write('"members":[')
            first_member = True
            for member in self:
                if not first_member:
                    stream.write(",")
                json.dump(member, stream, ensure_ascii=False, separators=(",", ":"))
                first_member = False
            stream.write("]}")
        if proof_output_path is not None:
            write_proof_artifact(proof_output_path, metadata, self)
        self.path.unlink(missing_ok=True)


def load_pending_today_plan(
    sources: list[dict[str, Any]],
    db_path: pathlib.Path,
    today: str,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    """Return unions and members whose daily collection is still incomplete."""
    day_start = f"{today} 00:00:00"
    day_end = (
        dt.datetime.strptime(today, "%Y-%m-%d") + timedelta(days=1)
    ).strftime("%Y-%m-%d 00:00:00")
    source_keys = {
        (pool.to_int(source.get("region_id")), str(source.get("union_id") or ""))
        for source in sources
    }
    with closing(history_db.connect_db(db_path)) as conn:
        successful_today = {
            (pool.to_int(row["region_id"]), str(row["union_id"]))
            for row in conn.execute(
                """
                select distinct region_id, union_id
                from member_union_collection_runs
                where recorded_at >= ? and recorded_at < ?
                """,
                (day_start, day_end),
            ).fetchall()
        }
        attribute_rows = conn.execute(
            """
            select status.region_id, status.union_id, status.player_id,
                   status.server_id, status.player_name, status.union_name,
                   status.last_power, status.realm_id, status.position, status.rate
            from member_union_status as status
            left join member_latest_attributes as attrs
              on attrs.player_id = status.player_id
            where status.departed_at is null
              and (attrs.updated_at is null or attrs.updated_at < ? or attrs.updated_at >= ?)
              and exists (
                select 1 from member_union_collection_runs as runs
                where runs.region_id = status.region_id
                  and runs.union_id = status.union_id
                   and runs.recorded_at >= ? and runs.recorded_at < ?
              )
            """,
            (day_start, day_end, day_start, day_end),
        ).fetchall()

    pending_sources = [
        source
        for source in sources
        if (pool.to_int(source.get("region_id")), str(source.get("union_id") or ""))
        not in successful_today
    ]
    pending_attributes = [
        {
            "region_id": pool.to_int(row["region_id"]),
            "region_label": "",
            "union_id": str(row["union_id"]),
            "union_name": str(row["union_name"] or ""),
            "player_id": str(row["player_id"]),
            "server_id": pool.to_int(row["server_id"]),
            "player_name": str(row["player_name"] or ""),
            "fight_power": str(row["last_power"] or "0"),
            "realm_id": pool.to_int(row["realm_id"]),
            "position": pool.to_int(row["position"]),
            "rate": pool.to_int(row["rate"]),
            "attrs_ok": False,
            "attr_error": "not queried",
        }
        for row in attribute_rows
        if (pool.to_int(row["region_id"]), str(row["union_id"])) in source_keys
    ]
    successful_sources = [
        source
        for source in sources
        if (pool.to_int(source.get("region_id")), str(source.get("union_id") or ""))
        in successful_today
    ]
    pending_by_member = {
        member_key(member): member
        for member in pending_attributes
    }
    for member in load_pending_level_plan(successful_sources, db_path, today):
        pending_by_member[member_key(member)] = member
    return pending_sources, sorted(pending_by_member.values(), key=member_key)


def load_pending_level_plan(
    sources: list[dict[str, Any]],
    db_path: pathlib.Path,
    today: str,
) -> list[dict[str, Any]]:
    """Return today's active members whose world or spinal level is still NULL.

    Explicit zero is a collected value.  A row is placed in this one-shot plan
    once per process; a successful response that still omits a level is not
    re-queued during the same run.
    """
    source_keys = {
        (pool.to_int(source.get("region_id")), str(source.get("union_id") or ""))
        for source in sources
    }
    with closing(history_db.connect_db(db_path)) as conn:
        rows = conn.execute(
            """
            select status.region_id, status.union_id, status.player_id,
                   status.server_id, status.player_name, status.union_name,
                   daily.fight_power, daily.realm_id, daily.position,
                   coalesce(daily.rate, status.rate) as effective_rate,
                   daily.universe_level, daily.universe_puzzle_level,
                   daily.divine_spinal_level
            from member_union_status as status
            inner join member_daily_history as daily
              on daily.region_id = status.region_id
             and daily.union_id = status.union_id
             and daily.player_id = status.player_id
             and daily.recorded_day = ?
            where status.departed_at is null
              and (daily.universe_level is null or daily.divine_spinal_level is null)
            order by status.region_id, status.union_id, status.player_id
            """,
            (today,),
        ).fetchall()

    return [
        {
            "region_id": pool.to_int(row["region_id"]),
            "region_label": "",
            "union_id": str(row["union_id"]),
            "union_name": str(row["union_name"] or ""),
            "player_id": str(row["player_id"]),
            "server_id": pool.to_int(row["server_id"]),
            "player_name": str(row["player_name"] or ""),
            "fight_power": str(row["fight_power"] or "0"),
            "realm_id": pool.to_int(row["realm_id"]),
            "position": pool.to_int(row["position"]),
            "rate": valid_game_rate(row["effective_rate"]),
            "universe_level": row["universe_level"],
            "universe_puzzle_level": row["universe_puzzle_level"],
            "divine_spinal_level": row["divine_spinal_level"],
            "attrs_ok": False,
            "attr_error": "level retry pending",
        }
        for row in rows
        if (pool.to_int(row["region_id"]), str(row["union_id"])) in source_keys
    ]


def valid_game_rate(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        rate = value
    elif isinstance(value, str) and value.strip() in {"0", "1", "2", "3", "4"}:
        rate = int(value.strip())
    else:
        return None
    return rate if 0 <= rate <= 4 else None


def rate_source(value: Any, rate: int | None) -> str:
    if rate is not None:
        return "game"
    if value is None or (isinstance(value, str) and not value.strip()):
        return "missing"
    return "invalid"


def member_key(member: dict[str, Any]) -> tuple[int, str, str]:
    return (
        pool.to_int(member.get("region_id")),
        str(member.get("union_id") or ""),
        str(member.get("player_id") or ""),
    )


def load_historical_rate_keys(db_path: pathlib.Path) -> set[tuple[int, str, str]]:
    if not db_path.exists():
        return set()
    with closing(history_db.connect_db(db_path)) as conn:
        rows = conn.execute(
            """
            select region_id, union_id, player_id
            from member_union_status
            where departed_at is null
              and rate is not null
              and trim(cast(rate as text)) <> ''
            """
        ).fetchall()
    return {
        (pool.to_int(row["region_id"]), str(row["union_id"]), str(row["player_id"]))
        for row in rows
    }


def summarize_rate_observation(
    members: list[dict[str, Any]],
    historical_rate_keys: set[tuple[int, str, str]],
) -> dict[str, int]:
    game_rate_valid = sum(member.get("rate_source") == "game" for member in members)
    game_rate_missing = sum(member.get("rate_source") == "missing" for member in members)
    game_rate_invalid = sum(member.get("rate_source") == "invalid" for member in members)
    historical_rate_retained = sum(
        member.get("rate_source") != "game" and member_key(member) in historical_rate_keys
        for member in members
    )
    return {
        "memberTotal": len(members),
        "gameRateValid": game_rate_valid,
        "gameRateMissing": game_rate_missing,
        "gameRateInvalid": game_rate_invalid,
        "historicalRateRetained": historical_rate_retained,
        "rateUnavailable": len(members) - game_rate_valid - historical_rate_retained,
    }


def rating_probe_pool_size(limit_unions: int) -> int:
    if not 1 <= limit_unions <= 3:
        raise ValueError("rating probe requires --limit-unions from 1 to 3")
    return limit_unions


def rating_probe_candidates(candidates: list[Any], limit_unions: int) -> list[Any]:
    return candidates[:rating_probe_pool_size(limit_unions)]


def normalized_attribute_window(value: Any) -> int:
    try:
        requested = int(value)
    except (TypeError, ValueError):
        requested = 3
    return max(1, min(4, requested))


def normalize_member(source: dict[str, Any], raw: dict[str, Any]) -> dict[str, Any] | None:
    player = raw.get("playerData") or {}
    player_id = pool.to_int(player.get("playerId"))
    server_id = pool.to_int(player.get("serverId"))
    if not player_id or not server_id:
        return None
    raw_rate = raw.get("rate")
    rate = valid_game_rate(raw_rate)
    return {
        "region_id": pool.to_int(source.get("region_id")),
        "region_label": str(source.get("region_label") or ""),
        "union_id": str(source.get("union_id") or ""),
        "union_name": str(source.get("alliance_name") or ""),
        "player_id": str(player_id),
        "server_id": server_id,
        "player_name": str(player.get("nickName") or ""),
        "fight_power": str(player.get("fightValue") or "0"),
        "realm_id": pool.to_int(player.get("realmsId")),
        "position": pool.to_int(raw.get("position")),
        "rate": rate,
        "rate_source": rate_source(raw_rate, rate),
        "attrs_ok": False,
        "attr_error": "not queried",
    }


def annotate_query_account(members: list[dict[str, Any]], session: pool.Session) -> None:
    for member in members:
        member["queryAccountId"] = session.candidate.account_id


def record_session_diagnostics(
    session: pool.Session,
    phase: str,
    status: str,
    *,
    code: Any = None,
    http_status: int | None = None,
    persist: bool = False,
) -> None:
    """Keep per-request evidence in memory; persist at connection/task boundaries.

    A member batch can contain thousands of responses. Never rewrite the whole
    account library once per member merely to update diagnostic timestamps.
    """
    owner = getattr(session, "diagnostic_owner", None)
    if owner is None:
        return
    pool.login_diagnostics.record_runtime_stage(
        owner, phase, status, code=code, http_status=http_status
    )
    session.loginDiagnostics = pool.login_diagnostics.sanitize_diagnostics(
        getattr(owner, "_login_diagnostics", None)
    )
    if persist:
        pool.login_diagnostics.persist_account_evidence(owner)


def record_business_exception(session: pool.Session, exc: BaseException) -> None:
    owner = getattr(session, "diagnostic_owner", None)
    if owner is None:
        return
    details = pool.login_diagnostics.failure_details(exc, "business")
    record_session_diagnostics(
        session,
        details["phase"],
        details["status"],
        code=details.get("code"),
        http_status=details.get("httpStatus"),
    )


def record_business_response(session: pool.Session, response: Any) -> None:
    if not isinstance(response, dict):
        record_session_diagnostics(session, "business", "invalid_response")
        return
    ret = response.get("ret")
    if type(ret) is int and ret == 0:
        record_session_diagnostics(session, "business", "passed", code=0)
    elif type(ret) is int:
        # A business ret=30 is evidence about this operation only, not the
        # authenticated login session and never an SDK-refresh trigger.
        record_session_diagnostics(session, "business", "failed", code=ret)
    else:
        record_session_diagnostics(session, "business", "invalid_response")


async def query_union_members(
    session: pool.Session,
    source: dict[str, Any],
    timeout: float,
    *,
    exact_evidence: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], str]:
    union_id = pool.to_int(source.get("union_id"))
    server_id = pool.to_int(source.get("server_id")) or pool.server_id_from_union_id(union_id)
    record_session_diagnostics(session, "business", "checking", persist=False)
    try:
        await session.websocket.send(
            pool.base.build_packet(
                pool.base.S_UNION_DETAIL,
                session.candidate.player_id,
                pool.base.payload_union_detail(union_id, server_id),
            )
        )
        msg_id, payload, seen = await pool.base.recv_until(
            session.websocket, [pool.base.R_UNION_DETAIL], timeout, []
        )
        if msg_id != pool.base.R_UNION_DETAIL or payload is None:
            raise pool.login_diagnostics.LoginStageError(
                "business", "no_response", message="妖盟详情业务响应缺失"
            )
        decoded = pool.base.decode_rsp_union_detail(payload)
    except Exception as exc:
        record_business_exception(session, exc)
        raise
    record_business_response(session, decoded)
    if pool.to_int(decoded.get("ret"), -1) != 0:
        return [], f"union detail ret={decoded.get('ret')}"
    raw_members = decoded.get("memberList") or []
    if exact_evidence is not None:
        detail = decoded.get("otherUnionData") or {}
        base_data = detail.get("baseData") or {}
        if (type(decoded.get("ret")) is not int
                or str(base_data.get("unionId")) != str(union_id)
                or type(base_data.get("serverId")) is not int
                or base_data.get("serverId") != server_id):
            return [], "union detail identity mismatch"
        expected_members = base_data.get("memberNum", detail.get("amount"))
        if type(expected_members) is not int or expected_members <= 0 or expected_members != len(raw_members):
            return [], "union detail roster incomplete"
    detail_name = str(decoded.get("allianceName") or "").strip() \
        or pool.base.union_name_from_members(raw_members)
    if detail_name and not str(source.get("alliance_name") or "").strip():
        source = {**source, "alliance_name": detail_name}
    members = [
        member
        for raw in raw_members
        if (member := normalize_member(source, raw)) is not None
    ]
    observed_at = now_iso()
    for member in members:
        # Evidence timestamp for this roster/power observation.  The planner
        # treats rows without it as unproven even when the daily table matches.
        member["recorded_at"] = observed_at
    if exact_evidence is not None:
        if (len(members) != len(raw_members) or len({member["player_id"] for member in members}) != len(members)
                or any(pool.to_int(member["player_id"]) <= 0 or member["server_id"] <= 0 for member in members)):
            return [], "union detail roster incomplete or duplicate"
        region_id = pool.to_int(source.get("region_id"))
        exact_evidence.update(
            observedAt=observed_at,
            quota=detail_quota_observation(decoded, region_id, str(union_id), server_id, observed_at),
        )
    annotate_query_account(members, session)
    return members, "" if members else "union detail returned no members"


async def reconnect_session(
    session: pool.Session,
    timeout: float,
    coordinator: pool.RefreshCoordinator,
) -> pool.Session | None:
    await pool.close_session(session)
    try:
        session.recovery_error = None
        return await pool.open_session_with_login_retry(session.candidate, timeout)
    except Exception as reconnect_error:
        record_business_exception(session, reconnect_error)
        if not pool.is_recoverable_wss_login(reconnect_error):
            session.recovery_error = pool.safe_recovery_message(
                session.candidate,
                f"reconnect failed without refresh eligibility: "
                f"{pool.safe_recovery_message(session.candidate, reconnect_error)}; "
                "typed WSS expiry or repeated typed WSS no_response required",
            )
            return None
        try:
            refreshed, reason = await coordinator.refresh(
                session.candidate, cause=reconnect_error
            )
            if refreshed is None:
                session.recovery_error = pool.safe_recovery_message(
                    session.candidate, reason or "automatic login JSON refresh failed"
                )
            return refreshed
        except Exception as exc:
            session.recovery_error = pool.safe_recovery_message(
                session.candidate,
                f"automatic login JSON refresh failed: "
                f"{pool.safe_recovery_message(session.candidate, exc)}",
            )
            return None


class CollectionProgress:
    def __init__(self, job_id: str, started_at: str, union_total: int, union_report: int, member_report: int, mode: str = "all-existing") -> None:
        self.job_id = job_id
        self.started_at = started_at
        self.union_total = union_total
        self.union_report = max(1, union_report)
        self.member_report = max(1, member_report)
        self.mode = mode
        self.union_done = 0
        self.union_success = 0
        self.union_failed = 0
        self.member_total = 0
        self.member_done = 0
        self.attr_success = 0
        self.attr_failed = 0
        self.persisted_unions = 0
        self.persisted_members = 0
        self.exact_evidence = {
            "persistedTodayPowerCount": 0, "persistedRatingCount": 0, "ratingQuotasUpdated": False,
        }
        self.database = {
            "ok": True,
            "recordedAt": "",
            "recordedDay": started_at[:10],
            "dailyRows": 0,
            "latestAttributeRows": 0,
            "attributeFailures": 0,
            "membershipUnions": 0,
            "joinedEvents": 0,
            "departedEvents": 0,
        }
        self.level_observation = empty_level_observation()
        self.accounts: list[dict[str, Any]] = []
        self.accounts_by_id: dict[str, dict[str, Any]] = {}
        self.lock = asyncio.Lock()

    def configure_accounts(
        self,
        sessions: list[pool.Session],
        assignments: list[list[dict[str, Any]]],
    ) -> None:
        self.accounts = []
        self.accounts_by_id = {}
        for index, (session, assigned) in enumerate(zip(sessions, assignments)):
            account_id = session.candidate.account_id
            item = {
                "slot": index + 1,
                "accountId": account_id,
                "regionId": session.candidate.region_id,
                "sessionSource": getattr(session, "session_source", "existing"),
                "assignedUnionCount": len(assigned),
                "completedUnionCount": 0,
                "successfulUnionCount": 0,
                "failedUnionCount": 0,
                "persistedUnionCount": 0,
                "persistedMemberCount": 0,
                "loginDiagnostics": pool.login_diagnostics.sanitize_diagnostics(
                    getattr(session, "loginDiagnostics", None)
                    or getattr(getattr(session, "diagnostic_owner", None), "_login_diagnostics", None)
                ),
            }
            self.accounts.append(item)
            self.accounts_by_id[account_id] = item

    def _account(self, session: pool.Session) -> dict[str, Any] | None:
        account = self.accounts_by_id.get(session.candidate.account_id)
        if account and getattr(session, "session_source", "existing") == "refreshed":
            account["sessionSource"] = "refreshed"
        recovery_error = getattr(session, "recovery_error", None)
        if account and recovery_error:
            account["recoveryError"] = str(recovery_error)[:300]
        if account:
            owner = getattr(session, "diagnostic_owner", None)
            diagnostics = getattr(owner, "_login_diagnostics", None) if owner is not None else None
            if diagnostics is None:
                diagnostics = getattr(session, "loginDiagnostics", None)
            account["loginDiagnostics"] = pool.login_diagnostics.sanitize_diagnostics(diagnostics)
        return account

    def capture_session_diagnostics(self, sessions: list[pool.Session]) -> None:
        for session in sessions:
            self._account(session)

    def payload(self, phase: str, message: str, status: str = "running") -> dict[str, Any]:
        return {
            "id": self.job_id,
            "type": "full-member-update",
            "mode": self.mode,
            "status": status,
            "phase": phase,
            "createdAt": self.started_at,
            "finishedAt": None if status == "running" else now_iso(),
            "message": message,
            "unionTotal": self.union_total,
            "unionCompleted": self.union_done,
            "unionSuccess": self.union_success,
            "unionFailed": self.union_failed,
            "memberTotal": self.member_total,
            "memberCompleted": self.member_done,
            "attributeSuccess": self.attr_success,
            "attributeFailed": self.attr_failed,
            "levelObservation": dict(self.level_observation),
            "poolSize": len(self.accounts),
            "participatingAccountCount": len(self.accounts),
            "participatingAccounts": [dict(item) for item in self.accounts],
            "persistedUnionCount": self.persisted_unions,
            "persistedMemberCount": self.persisted_members,
            **(self.exact_evidence if self.mode == "exact-union" else {}),
        }

    def database_summary(self) -> dict[str, Any]:
        return dict(self.database)

    async def discovered_members(self, count: int) -> None:
        async with self.lock:
            self.member_total += count

    def initialize_pending_members(self, groups: list[list[dict[str, Any]]]) -> None:
        self.member_total = sum(len(group) for group in groups)

    def assigned_pending_union(self, session: pool.Session) -> None:
        account = self._account(session)
        if account:
            account["assignedUnionCount"] += 1

    async def union(self, session: pool.Session, success: bool) -> None:
        async with self.lock:
            self.union_done += 1
            self.union_success += int(success)
            self.union_failed += int(not success)
            account = self._account(session)
            if account:
                account["completedUnionCount"] += 1
                account["successfulUnionCount"] += int(success)
                account["failedUnionCount"] += int(not success)
            if self.union_done % self.union_report == 0 or self.union_done == self.union_total:
                message = f"成员清单 {self.union_done}/{self.union_total} 个妖盟"
                print(f"[progress] {message}", flush=True)
                write_job(self.job_id, self.payload("members", message))

    async def member(
        self,
        session: pool.Session,
        success: bool,
        level_observation: dict[str, Any] | None = None,
    ) -> None:
        async with self.lock:
            self.member_done += 1
            self.attr_success += int(success)
            self.attr_failed += int(not success)
            merge_level_observation(self.level_observation, level_observation)
            self._account(session)
            if self.member_done % self.member_report == 0 or self.member_done == self.member_total:
                label = "小世界/神脊补采" if self.mode == "only-pending-levels" else "六维属性"
                message = f"{label} {self.member_done}/{self.member_total} 名成员"
                print(f"[progress] {message}", flush=True)
                write_job(self.job_id, self.payload("attributes", message))

    async def persisted(
        self,
        session: pool.Session,
        result: dict[str, Any],
        *,
        count_completed_union: bool = False,
    ) -> None:
        async with self.lock:
            persisted_unions = pool.to_int(result.get("persistedUnionCount"))
            persisted_members = pool.to_int(result.get("persistedMemberCount"))
            self.persisted_unions += persisted_unions
            self.persisted_members += persisted_members
            if self.mode == "exact-union":
                self.exact_evidence["persistedTodayPowerCount"] += pool.to_int(result.get("persistedTodayPowerCount"))
                self.exact_evidence["persistedRatingCount"] += pool.to_int(result.get("persistedRatingCount"))
                self.exact_evidence["ratingQuotasUpdated"] |= result.get("ratingQuotasUpdated") is True
            account = self._account(session)
            if account:
                account["persistedUnionCount"] += persisted_unions
                account["persistedMemberCount"] += persisted_members
                if count_completed_union:
                    account["completedUnionCount"] += persisted_unions
                    account["successfulUnionCount"] += persisted_unions
            for key in (
                "dailyRows", "latestAttributeRows", "attributeFailures",
                "membershipUnions", "joinedEvents", "departedEvents",
            ):
                self.database[key] += pool.to_int(result.get(key))
            self.database["recordedAt"] = str(result.get("recordedAt") or self.database["recordedAt"])
            message = (
                f"已入库 {self.persisted_unions} 个妖盟、"
                f"{self.persisted_members} 名成员"
            )
            print(f"[progress] {message}", flush=True)
            write_job(self.job_id, self.payload("attributes", message))


def completed_union_keys(members: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [
        {"region_id": region_id, "union_id": union_id}
        for region_id, union_id in sorted({
            (pool.to_int(member.get("region_id")), str(member.get("union_id") or ""))
            for member in members
            if pool.to_int(member.get("region_id")) and str(member.get("union_id") or "")
        })
    ]


def persist_completed_union(
    members: list[dict[str, Any]],
    *,
    recorded_at: str,
    db_path: pathlib.Path,
    update_membership: bool = True,
    connection: Any | None = None,
    exact_evidence: dict[str, Any] | None = None,
) -> dict[str, Any]:
    completed_unions = completed_union_keys(members)
    successful_unions = completed_unions if update_membership else []
    if exact_evidence is not None:
        if (len(completed_unions) != 1
                or len({member_key(row) for row in members}) != len(members)
                or exact_evidence.get("observedAt") != recorded_at):
            raise ValueError("invalid exact member evidence")
    result = history_db.import_full_member_rows(
        members,
        recorded_at=recorded_at,
        successful_unions=successful_unions,
        db_path=db_path,
        prefer_latest_union_names=False,
        connection=connection,
        observe_member_merge=update_membership and exact_evidence is None,
        count_exact_evidence=exact_evidence is not None,
    )
    return {
        **result,
        **({"ratingQuotasUpdated": persist_exact_quota(
            exact_evidence.get("quota"), completed_unions[0], db_path, connection=connection,
        )} if exact_evidence is not None else {}),
        "persistedUnionCount": (
            pool.to_int(result.get("membershipUnions")) if exact_evidence is not None else len(completed_unions)
        ),
        "persistedMemberCount": pool.to_int(result.get(
            "persistedRosterCount" if exact_evidence is not None else "dailyRows"
        )),
    }


def persist_exact_quota(
    quota: dict[str, Any] | None,
    target: dict[str, Any],
    db_path: pathlib.Path,
    *,
    connection: Any | None = None,
) -> bool:
    if (not quota or quota.get("quota_error") or quota.get("union_id") != target["union_id"]
            or quota.get("source_region_id") != target["region_id"]):
        return False
    try:
        db_context = closing(history_db.connect_db(db_path)) if connection is None else nullcontext(connection)
        with db_context as conn:
            changed = persist_quota_observations(db_path, [quota], connection=conn)
            conn.commit()
            if not changed:
                return False
            uid, server, region = quota["union_id"], quota["server_id"], quota["source_region_id"]
            selected = quota_coverage(conn, None, quota["queried_at"][:7], [{
                "unionId": uid, "homeServerId": server, "sourceRegionIds": [region],
            }])[uid]
            return selected["state"] == "complete" and selected["observedAt"] == quota["queried_at"]
    except (OSError, ValueError, TypeError, sqlite3.Error) as error:
        if connection is not None:
            connection.rollback()
        print(f"[history] exact union quota unavailable: {type(error).__name__}", flush=True)
        return False


async def collect_union_members(
    current: pool.Session,
    source: dict[str, Any],
    timeout: float,
    coordinator: pool.RefreshCoordinator,
    collection_day: str,
    *,
    exact_evidence: dict[str, Any] | None = None,
) -> tuple[list[dict[str, Any]], str, pool.Session]:
    assert_collection_day(collection_day)
    members: list[dict[str, Any]] = []
    error = ""
    for attempt in range(2):
        try:
            members, error = await query_union_members(current, source, timeout, **(
                {"exact_evidence": exact_evidence} if exact_evidence is not None else {}))
            if members or error.startswith(("union detail ret=", "union detail identity", "union detail roster")):
                break
        except Exception as exc:
            error = f"{type(exc).__name__}: {exc}"
        if attempt == 0:
            replacement = await reconnect_session(current, timeout, coordinator)
            if replacement is not None:
                current = replacement
            elif current.recovery_error:
                error = f"{error}; recovery={current.recovery_error}"
    return members, error, current


async def collect_union_shard(
    worker_index: int,
    sessions: list[pool.Session],
    shard: list[dict[str, Any]],
    progress: CollectionProgress,
    timeout: float,
    coordinator: pool.RefreshCoordinator,
    members_out: list[dict[str, Any]],
    failures_out: list[dict[str, Any]],
    collection_day: str,
) -> None:
    current = sessions[worker_index]
    for source in shard:
        members, error, current = await collect_union_members(
            current, source, timeout, coordinator, collection_day,
        )
        sessions[worker_index] = current
        if members:
            members_out.extend(members)
        else:
            failures_out.append({
                "union_id": str(source.get("union_id") or ""),
                "region_id": source.get("region_id"),
                "error": error or "member list failed",
            })
        await progress.union(current, bool(members))
    sessions[worker_index] = current


def apply_attribute_response(member: dict[str, Any], response: dict[str, Any] | None, error: str = "") -> bool:
    member["_level_observation"] = level_observation_from_response(response)
    member.pop("extra_attributes", None)
    if response is None or response.get("ret") != 0:
        member["universe_level"] = None
        member["universe_puzzle_level"] = None
        member["divine_spinal_level"] = None
        member["attrs_ok"] = False
        member["attr_error"] = error or f"ret={(response or {}).get('ret')}"
        return False
    detail = response.get("playerDetailDataMsg") or {}
    member["universe_level"] = detail.get("universe_level")
    member["universe_puzzle_level"] = detail.get("universe_puzzle_level")
    member["divine_spinal_level"] = detail.get("divine_spinal_level")
    values = attrs.attr_map(detail.get("playerAttributeDataList") or [])
    missing: list[str] = []
    for label, column in ATTR_COLUMNS.items():
        attr_type = attrs.DEFAULT_SELECTED_TYPES[label]
        value = (
            values.get(attr_type)
            if attr_type in attrs.RAW_VALUE_TYPES
            else values.get(attr_type, "")
        )
        if attr_type in attrs.RAW_VALUE_TYPES and value == "":
            value = None
        member[column] = value
        # 35–38 尚未在线核实；新属性缺省不应影响旧六项的成功门槛，
        # 否则会把一次成功的 20109 响应误判为失败并触发补采。
        if attr_type in attrs.CORE_REQUIRED_TYPES and value == "":
            missing.append(label)
    if not missing:
        extra = history_db.member_extra_attributes_json({"selectedRaw": {
            label: values[attr_type] for label, attr_type in attrs.DEFAULT_SELECTED_TYPES.items()
            if label not in ATTR_COLUMNS and attr_type in values
        }})
        if extra:
            member["extra_attributes"] = extra
    member["attrs_ok"] = not missing
    member["attr_error"] = "" if not missing else f"missing: {','.join(missing)}"
    return not missing


async def request_attribute_batch(
    session: pool.Session,
    batch: list[dict[str, Any]],
    timeout: float,
) -> list[tuple[dict[str, Any] | None, str]]:
    record_session_diagnostics(session, "business", "checking", persist=False)
    try:
        for member in batch:
            payload = attrs.payload_get_player_detail(int(member["player_id"]), int(member["server_id"]))
            await session.websocket.send(
                pool.base.build_packet(attrs.S_GET_PLAYER_DETAIL_DATA, session.candidate.player_id, payload)
            )
    except Exception as exc:
        record_business_exception(session, exc)
        raise
    responses: list[dict[str, Any]] = []
    errors: list[str] = []
    for _ in batch:
        try:
            msg_id, payload, seen = await pool.base.recv_until(
                session.websocket, [attrs.R_GET_PLAYER_DETAIL_DATA], timeout, []
            )
            if msg_id != attrs.R_GET_PLAYER_DETAIL_DATA or payload is None:
                errors.append(f"response missing; seen={seen[-10:]}")
            else:
                responses.append(attrs.decode_get_player_detail_resp(payload))
        except Exception as exc:
            errors.append(f"{type(exc).__name__}: {exc}")

    by_player: dict[str, dict[str, Any]] = {}
    unassigned: list[dict[str, Any]] = []
    for response in responses:
        base_data = ((response.get("playerDetailDataMsg") or {}).get("playerBaseDataMsg") or {})
        player_id = str(base_data.get("playerId") or "")
        if player_id:
            by_player[player_id] = response
        else:
            unassigned.append(response)
    results: list[tuple[dict[str, Any] | None, str]] = []
    for member in batch:
        response = by_player.get(member["player_id"])
        if response is not None:
            results.append((response, ""))
        elif unassigned:
            results.append((unassigned.pop(0), ""))
        else:
            results.append((None, errors.pop(0) if errors else "response unmatched"))
    ret_codes = [response.get("ret") for response in responses]
    numeric_codes = [code for code in ret_codes if type(code) is int]
    if any(code != 0 for code in numeric_codes):
        record_session_diagnostics(
            session, "business", "failed", code=next(code for code in numeric_codes if code != 0)
        )
    elif errors or len(responses) < len(batch):
        if errors and "response missing" in errors[0].lower():
            record_session_diagnostics(session, "business", "no_response")
        elif errors:
            record_business_exception(session, RuntimeError(errors[0]))
        else:
            record_session_diagnostics(session, "business", "no_response")
    elif len(numeric_codes) == len(batch):
        record_session_diagnostics(session, "business", "passed", code=0)
    else:
        record_session_diagnostics(session, "business", "invalid_response")
    return results


async def retry_attribute_member(
    current: pool.Session,
    member: dict[str, Any],
    timeout: float,
    coordinator: pool.RefreshCoordinator,
) -> tuple[bool, pool.Session]:
    target = {"playerId": member["player_id"], "serverId": member["server_id"]}
    reconnect_needed = False
    record_session_diagnostics(current, "business", "checking", persist=False)
    try:
        response, seen = await attrs.request_detail(
            current.websocket,
            current.candidate.player_id,
            target,
            timeout,
            [],
        )
        success = apply_attribute_response(
            member,
            response,
            "" if response is not None else f"retry timeout; seen={seen[-10:]}",
        )
        if response is None:
            record_session_diagnostics(current, "business", "no_response")
        else:
            record_business_response(current, response)
        if success or response is not None:
            return success, current
        reconnect_needed = True
    except Exception as exc:
        record_business_exception(current, exc)
        member["attrs_ok"] = False
        member["attr_error"] = f"{type(exc).__name__}: {exc}"
        reconnect_needed = True

    if not reconnect_needed:
        return False, current
    replacement = await reconnect_session(current, timeout, coordinator)
    if replacement is None:
        if current.recovery_error:
            member["attr_error"] = f"{member.get('attr_error') or 'attribute retry failed'}; recovery={current.recovery_error}"
        return False, current
    current = replacement
    try:
        record_session_diagnostics(current, "business", "checking", persist=False)
        response, seen = await attrs.request_detail(
            current.websocket,
            current.candidate.player_id,
            target,
            timeout,
            [],
        )
        if response is None:
            record_session_diagnostics(current, "business", "no_response")
        else:
            record_business_response(current, response)
        return apply_attribute_response(
            member,
            response,
            "" if response is not None else f"reconnect retry timeout; seen={seen[-10:]}",
        ), current
    except Exception as exc:
        record_business_exception(current, exc)
        member["attrs_ok"] = False
        member["attr_error"] = f"reconnect retry {type(exc).__name__}: {exc}"
        return False, current


async def collect_attribute_shard(
    worker_index: int,
    sessions: list[pool.Session],
    shard: list[dict[str, Any]],
    progress: CollectionProgress,
    timeout: float,
    batch_size: int,
    batch_sleep: float,
    retry_sleep: float,
    coordinator: pool.RefreshCoordinator,
    collection_day: str,
) -> None:
    current = sessions[worker_index]
    for start in range(0, len(shard), batch_size):
        assert_collection_day(collection_day)
        batch = shard[start:start + batch_size]
        try:
            batch_results = await request_attribute_batch(current, batch, timeout)
        except Exception as exc:
            batch_results = [(None, f"{type(exc).__name__}: {exc}") for _ in batch]
            replacement = await reconnect_session(current, timeout, coordinator)
            if replacement is not None:
                current = replacement
                sessions[worker_index] = replacement
            elif current.recovery_error:
                batch_results = [
                    (None, f"{error}; recovery={current.recovery_error}")
                    for _response, error in batch_results
                ]

        for member, (response, error) in zip(batch, batch_results):
            success = apply_attribute_response(member, response, error)
            if not success:
                if retry_sleep > 0:
                    await asyncio.sleep(retry_sleep)
                success, current = await retry_attribute_member(
                    current,
                    member,
                    timeout,
                    coordinator,
                )
                sessions[worker_index] = current
            await progress.member(
                current,
                success,
                member.pop("_level_observation", None),
            )
        if batch_sleep > 0:
            await asyncio.sleep(batch_sleep)
    sessions[worker_index] = current


async def persist_members(
    members: list[dict[str, Any]],
    *,
    recorded_at: str,
    db_path: pathlib.Path,
    db_write_lock: asyncio.Lock,
    update_membership: bool,
    history_writer: HistoryWriter | None = None,
    exact_evidence: dict[str, Any] | None = None,
) -> dict[str, Any]:
    async with db_write_lock:
        return await asyncio.to_thread(
            (history_writer.persist if history_writer is not None else persist_completed_union),
            members,
            recorded_at=recorded_at,
            **({"exact_evidence": exact_evidence} if exact_evidence is not None else {}),
            **({"update_membership": update_membership} if history_writer is not None else {
                "db_path": db_path,
                "update_membership": update_membership,
            }),
        )


def group_members_by_union(members: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    grouped: dict[tuple[int, str], list[dict[str, Any]]] = {}
    for member in members:
        region_id = pool.to_int(member.get("region_id"))
        union_id = str(member.get("union_id") or "")
        if not region_id or not union_id:
            continue
        grouped.setdefault((region_id, union_id), []).append(member)
    return [grouped[key] for key in sorted(grouped)]


def collection_mode(args: argparse.Namespace) -> str:
    if getattr(args, "exact_union_id", None):
        return "exact-union"
    if getattr(args, "rating_probe", False):
        return "rating-probe"
    if getattr(args, "only_pending_levels", False):
        return "only-pending-levels"
    if getattr(args, "only_pending_today", False):
        return "only-pending-today"
    return "all-existing"


async def collect_and_persist_union_shard(
    worker_index: int,
    sessions: list[pool.Session],
    shard: list[dict[str, Any]],
    progress: CollectionProgress,
    *,
    union_timeout: float,
    attribute_timeout: float,
    batch_size: int,
    batch_sleep: float,
    retry_sleep: float,
    coordinator: pool.RefreshCoordinator,
    db_path: pathlib.Path,
    db_write_lock: asyncio.Lock,
    history_writer: HistoryWriter,
    members_out: list[dict[str, Any]],
    failures_out: list[dict[str, Any]],
    collection_day: str,
) -> None:
    current = sessions[worker_index]
    for source in shard:
        exact_evidence = {} if progress.mode == "exact-union" else None
        members, error, current = await collect_union_members(
            current, source, union_timeout, coordinator, collection_day,
            **({"exact_evidence": exact_evidence} if exact_evidence is not None else {}),
        )
        sessions[worker_index] = current
        if not members:
            failures_out.append({
                "union_id": str(source.get("union_id") or ""),
                "region_id": source.get("region_id"),
                "error": error or "member list failed",
            })
            await progress.union(current, False)
            continue

        await progress.discovered_members(len(members))
        await collect_attribute_shard(
            worker_index,
            sessions,
            members,
            progress,
            attribute_timeout,
            batch_size,
            batch_sleep,
            retry_sleep,
            coordinator,
            collection_day,
        )
        current = sessions[worker_index]
        assert_collection_day(collection_day)
        result = await persist_members(
            members,
            recorded_at=exact_evidence["observedAt"] if exact_evidence is not None else now_iso(),
            db_path=db_path,
            db_write_lock=db_write_lock,
            history_writer=history_writer,
            update_membership=True,
            **({"exact_evidence": exact_evidence} if exact_evidence is not None else {}),
        )
        await progress.persisted(current, result)
        members_out.extend(members)
        await progress.union(current, True)
    sessions[worker_index] = current


async def collect_and_persist_pending_attribute_queue(
    sessions: list[pool.Session],
    groups: list[list[dict[str, Any]]],
    progress: CollectionProgress,
    *,
    attribute_timeout: float,
    batch_size: int,
    batch_sleep: float,
    retry_sleep: float,
    coordinator: pool.RefreshCoordinator,
    db_path: pathlib.Path,
    db_write_lock: asyncio.Lock,
    history_writer: HistoryWriter,
    members_out: list[dict[str, Any]],
    collection_day: str,
) -> None:
    queue: asyncio.Queue[list[dict[str, Any]]] = asyncio.Queue()
    for members in groups:
        queue.put_nowait(members)

    async def worker(worker_index: int) -> None:
        while True:
            try:
                members = queue.get_nowait()
            except asyncio.QueueEmpty:
                return
            current = sessions[worker_index]
            progress.assigned_pending_union(current)
            try:
                await collect_attribute_shard(
                    worker_index,
                    sessions,
                    members,
                    progress,
                    attribute_timeout,
                    batch_size,
                    batch_sleep,
                    retry_sleep,
                    coordinator,
                    collection_day,
                )
                current = sessions[worker_index]
                assert_collection_day(collection_day)
                result = await persist_members(
                    members,
                    recorded_at=now_iso(),
                    db_path=db_path,
                    db_write_lock=db_write_lock,
                    history_writer=history_writer,
                    update_membership=False,
                )
                await progress.persisted(current, result, count_completed_union=True)
                members_out.extend(members)
            finally:
                queue.task_done()

    await asyncio.gather(*(worker(index) for index in range(len(sessions))))


async def run(args: argparse.Namespace) -> int:
    started_at = now_iso()
    exact_union_id = getattr(args, "exact_union_id", None)
    enabled_modes = sum(bool(value) for value in (
        exact_union_id,
        getattr(args, "rating_probe", False),
        getattr(args, "only_pending_today", False),
        getattr(args, "only_pending_levels", False),
    ))
    if enabled_modes > 1:
        raise ValueError("exact union, rating probe and pending modes are mutually exclusive")
    if args.rating_probe:
        probe_pool_size = rating_probe_pool_size(args.limit_unions)
        args.pool_size = probe_pool_size
        args.validation_concurrency = probe_pool_size
        args.auto_refresh = False
    mode = collection_mode(args)
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    output_dir = pathlib.Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    all_sources = pool.load_union_rows(
        pathlib.Path(args.index_json),
        args.limit_unions,
        pathlib.Path(args.management_db) if args.management_db else None,
        exact_union_id=exact_union_id,
    )
    if not all_sources:
        raise RuntimeError("no unions to collect")
    assert_collection_day(started_at[:10])
    if args.only_pending_levels:
        sources = []
        pending_attribute_members = load_pending_level_plan(
            all_sources,
            pathlib.Path(args.db_path),
            started_at[:10],
        )
    elif args.only_pending_today:
        sources, pending_attribute_members = load_pending_today_plan(
            all_sources,
            pathlib.Path(args.db_path),
            started_at[:10],
        )
    else:
        sources = all_sources
        pending_attribute_members = []
    if not sources and not pending_attribute_members:
        progress = CollectionProgress(
            args.job_id, started_at, 0, args.report_every_unions,
            args.report_every_members, mode,
        )
        write_job(
            args.job_id,
            progress.payload(
                "complete",
                (
                    "今天小世界与神脊缺失成员已补采完成，无需重复查询"
                    if args.only_pending_levels
                    else "今天所有妖盟成员清单与六维均已成功更新，无需重复查询"
                ),
                "success",
            ),
        )
        print("[done] nothing pending today", flush=True)
        return 0
    candidates, _ = pool.apply_pool_order(
        pool.load_candidates(pathlib.Path(args.accounts_json), include_unready=args.auto_refresh,
                             account_id=getattr(args, 'account_id', '')),
        pathlib.Path(args.pool_config),
    )
    if args.rating_probe:
        candidates = rating_probe_candidates(candidates, args.limit_unions)
    if not candidates:
        raise RuntimeError("no login material candidates")

    progress = CollectionProgress(
        args.job_id,
        started_at,
        len(sources),
        args.report_every_unions,
        args.report_every_members,
        mode,
    )
    write_job(args.job_id, progress.payload("sessions", "正在验证成员采集账号池"))
    validation_progress: dict[str, Any] = {}
    should_publish = pool.validation_progress_publisher()

    def on_validation_progress(snapshot: dict[str, Any]) -> None:
        validation_progress.clear()
        validation_progress.update(snapshot)
        if not should_publish(snapshot):
            return
        write_job(
            args.job_id,
            {
                **progress.payload(
                    "sessions",
                    (
                        f"正在验证账号池：已检查 {snapshot['checked']}/{len(candidates)}，"
                        f"已接受 {snapshot['accepted']}/{min(args.pool_size, len(candidates))}"
                    ),
                ),
                "validation": dict(snapshot),
            },
        )

    coordinator = pool.RefreshCoordinator(
        args.auto_refresh,
        args.refresh_timeout,
        max_attempts=args.max_refresh_attempts,
    )
    try:
        sessions, rejected = await asyncio.wait_for(
            pool.select_pool(
                candidates,
                min(args.pool_size, len(candidates)),
                args.validation_concurrency,
                args.login_timeout,
                coordinator,
                on_validation_progress,
            ),
            timeout=seconds_until_next_day(),
        )
    except asyncio.TimeoutError as exc:
        raise CollectionDayExpired(
            "账号池验证已到中国日期边界，已停止"
        ) from exc
    assert_collection_day(started_at[:10])
    if not sessions:
        raise pool.NoUsableSessionError(validation_progress)
    print(f"[pool] sessions={len(sessions)} rejected={len(rejected)}", flush=True)

    # Daily full-member collection is a separate production path from the old
    # cross/top-N collector. Confirm each logged-in account's own actual scope
    # before member writes; target unions may belong to a different region.
    topology_results = []
    to_prepare = sessions if not exact_union_id else []

    def report_preparation(done: int) -> None:
        write_job(args.job_id, {
            **progress.payload("sessions", f"校验结束，可用账号 {len(sessions)} 个"),
            "poolSize": len(sessions),
            "preparation": {"completed": done, "total": len(to_prepare)},
        })

    if to_prepare:
        report_preparation(0)
    for session in to_prepare:
        topology_results.append(await pool.record_session_rating_topology(
            session, db_path=pathlib.Path(args.db_path), timeout=args.union_timeout,
            source_path='full-member-pool#201651',
        ))
        report_preparation(len(topology_results))
    print(
        f"[rating-topology] attempted={len(topology_results)} "
        f"confirmed={sum(row.get('confirmed') is True for row in topology_results)} "
        f"recorded={sum(row.get('recorded') is True for row in topology_results)}",
        flush=True,
    )

    union_shards = pool.assign_rows(sources, sessions)
    pending_attribute_groups = group_members_by_union(pending_attribute_members)
    progress.initialize_pending_members(pending_attribute_groups)
    progress.configure_accounts(
        sessions,
        union_shards,
    )
    write_job(
        args.job_id,
        progress.payload(
            "sessions",
            f"成员采集账号池已就绪：{len(sessions)} 个账号参与",
        ),
    )
    historical_rate_keys = load_historical_rate_keys(pathlib.Path(args.db_path))
    member_spool = None if args.rating_probe else MemberArtifactSpool(
        output_dir / f"full_member_data_{stamp}.jsonl"
    )
    all_members: Any = [] if args.rating_probe else member_spool
    union_failures: list[dict[str, Any]] = []
    if args.rating_probe:
        await asyncio.gather(*(
            collect_union_shard(
                index,
                sessions,
                shard,
                progress,
                args.union_timeout,
                coordinator,
                all_members,
                union_failures,
                started_at[:10],
            )
            for index, shard in enumerate(union_shards)
        ))
    else:
        db_write_lock = asyncio.Lock()
        history_writer = HistoryWriter(pathlib.Path(args.db_path))
        attribute_batch_size = normalized_attribute_window(args.attribute_window)
        try:
            await asyncio.gather(*(
                collect_and_persist_union_shard(
                    index,
                    sessions,
                    shard,
                    progress,
                    union_timeout=args.union_timeout,
                    attribute_timeout=args.attribute_timeout,
                    batch_size=attribute_batch_size,
                    batch_sleep=args.batch_sleep,
                    retry_sleep=args.retry_sleep,
                    coordinator=coordinator,
                    db_path=pathlib.Path(args.db_path),
                    db_write_lock=db_write_lock,
                    history_writer=history_writer,
                    members_out=all_members,
                    failures_out=union_failures,
                    collection_day=started_at[:10],
                )
                for index, shard in enumerate(union_shards)
            ))
            if pending_attribute_groups:
                await collect_and_persist_pending_attribute_queue(
                    sessions,
                    pending_attribute_groups,
                    progress,
                    attribute_timeout=args.attribute_timeout,
                    batch_size=attribute_batch_size,
                    batch_sleep=args.batch_sleep,
                    retry_sleep=args.retry_sleep,
                    coordinator=coordinator,
                    db_path=pathlib.Path(args.db_path),
                    db_write_lock=db_write_lock,
                    history_writer=history_writer,
                    members_out=all_members,
                    collection_day=started_at[:10],
                )
        finally:
            history_writer.close()
    assert_collection_day(started_at[:10])

    rate_observation = summarize_rate_observation(
        all_members,
        historical_rate_keys,
    )

    if args.rating_probe:
        for session in sessions:
            await pool.close_session(session)
        progress.capture_session_diagnostics(sessions)
        completed_at = now_iso()
        probe = {
            "status": "complete" if not union_failures else "partial",
            "mode": mode,
            "startedAt": started_at,
            "completedAt": completed_at,
            "poolSize": len(sessions),
            "participatingAccountCount": len(progress.accounts),
            "participatingAccounts": [dict(account) for account in progress.accounts],
            "unionTotal": len(sources),
            "unionSuccess": progress.union_success,
            "unionFailed": progress.union_failed,
            "memberTotal": len(all_members),
            "unionFailures": union_failures,
            "rateObservation": rate_observation,
        }
        probe_path = output_dir / f"rating_probe_summary_{stamp}.json"
        write_json(probe_path, probe)
        message = (
            "评级探针完成："
            f"原始有效 {rate_observation['gameRateValid']}/{rate_observation['memberTotal']}，"
            f"历史保留 {rate_observation['historicalRateRetained']}，"
            f"不可用 {rate_observation['rateUnavailable']}"
        )
        write_job(args.job_id, {
            **progress.payload("complete", message, "failed" if union_failures else "success"),
            "rateObservation": rate_observation,
            "artifact": str(probe_path),
        })
        print(f"[done] {message}", flush=True)
        print(f"[done] artifact={probe_path}", flush=True)
        return 2 if union_failures else 0

    if args.rating_probe:
        by_player = {
            str(member.get("player_id") or ""): member
            for member in all_members
            if str(member.get("player_id") or "")
        }
        members = list(by_player.values())
    else:
        members = member_spool
    for session in sessions:
        await pool.close_session(session)
    progress.capture_session_diagnostics(sessions)

    completed_at = now_iso()
    db_result = progress.database_summary()
    artifact = {
        "status": "complete" if not union_failures and progress.attr_failed == 0 else "partial",
        "mode": mode,
        "startedAt": started_at,
        "completedAt": completed_at,
        "poolSize": len(sessions),
        "participatingAccountCount": len(progress.accounts),
        "participatingAccounts": [dict(account) for account in progress.accounts],
        "persistedUnionCount": progress.persisted_unions,
        "persistedMemberCount": progress.persisted_members,
        **(progress.exact_evidence if exact_union_id else {}),
        "unionTotal": len(sources),
        "knownUnionTotal": len(all_sources),
        "unionSuccess": progress.union_success,
        "unionFailed": progress.union_failed,
        "memberTotal": len(members),
        "attributeSuccess": progress.attr_success,
        "attributeFailed": progress.attr_failed,
        "levelObservation": dict(progress.level_observation),
        "rateObservation": rate_observation,
        "unionFailures": union_failures,
        "database": db_result,
    }
    artifact_path = output_dir / f"full_member_data_{stamp}.json.gz"
    proof_artifact_path = output_dir / f"full_member_proof_{stamp}.json.gz"
    if member_spool is not None:
        member_spool.finalize(artifact, artifact_path, proof_artifact_path)
    else:
        artifact["members"] = members
        write_gzip_json(artifact_path, artifact)
        write_proof_artifact(proof_artifact_path, artifact, members)
    if not args.only_pending_today and not args.only_pending_levels:
        shutil.copyfile(artifact_path, output_dir / "full_member_data_latest.json.gz")
        shutil.copyfile(proof_artifact_path, output_dir / "full_member_proof_latest.json.gz")
    summary = {key: value for key, value in artifact.items() if key != "members"}
    summary_path = output_dir / f"full_member_summary_{stamp}.json"
    write_json(summary_path, summary)
    if not args.only_pending_today and not args.only_pending_levels:
        shutil.copyfile(summary_path, output_dir / "full_member_summary_latest.json")

    failed = bool(union_failures or progress.attr_failed)
    message = (
        (
            f"小世界/神脊缺失补采完成：属性响应 {progress.attr_success}/{len(members)}，"
            if args.only_pending_levels
            else (
                f"成员更新完成：妖盟 {progress.union_success}/{len(sources)}，"
                f"六维 {progress.attr_success}/{len(members)}，"
            )
        )
        + f"已入库 {progress.persisted_unions} 个妖盟、{progress.persisted_members} 名成员"
    )
    write_job(
        args.job_id,
        {
            **progress.payload("complete", message, "failed" if failed else "success"),
            "artifact": str(artifact_path),
            "database": db_result,
        },
    )
    print(f"[done] {message}", flush=True)
    print(f"[done] artifact={artifact_path}", flush=True)
    return 2 if failed else 0


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--index-json")
    parser.add_argument("--accounts-json", default=str(pool.DEFAULT_ACCOUNTS))
    parser.add_argument("--account-id", default="", help="只使用指定账号；不切换账号，用于受控验收")
    parser.add_argument("--pool-config", default=str(pool.DEFAULT_POOL_CONFIG))
    parser.add_argument("--output-dir")
    parser.add_argument("--db-path", default=str(DEFAULT_DB_PATH))
    parser.add_argument("--management-db", default=str(pool.DEFAULT_MANAGEMENT_DB))
    parser.add_argument("--pool-size", type=int, default=24)
    parser.add_argument("--validation-concurrency", type=int, default=12)
    parser.add_argument("--attribute-window", type=int, default=3)
    parser.add_argument("--batch-sleep", type=float, default=0.04)
    parser.add_argument("--retry-sleep", type=float, default=0.15)
    parser.add_argument("--login-timeout", type=float, default=12)
    parser.add_argument("--union-timeout", type=float, default=10)
    parser.add_argument("--attribute-timeout", type=float, default=10)
    parser.add_argument("--refresh-timeout", type=float, default=20)
    parser.add_argument("--max-refresh-attempts", type=int, default=2)
    parser.add_argument("--report-every-unions", type=int, default=200)
    parser.add_argument("--report-every-members", type=int, default=1000)
    parser.add_argument("--limit-unions", type=int, default=0)
    mode_group = parser.add_mutually_exclusive_group()
    mode_group.add_argument(
        "--exact-union-id", help="仅更新隔离索引中与此编号精确匹配的一个妖盟",
    )
    mode_group.add_argument(
        "--rating-probe",
        action="store_true",
        help="仅验证 1-3 个妖盟的成员评级响应；不查询六维、不写入数据库",
    )
    parser.add_argument("--job-id", default="")
    parser.add_argument("--stop-file", default="", help="由任务管理器创建的本任务停止标记")
    mode_group.add_argument(
        "--only-pending-today",
        action="store_true",
        help="只补采今天失败的妖盟名单和六维属性",
    )
    mode_group.add_argument(
        "--only-pending-levels",
        action="store_true",
        help="只补采今天小世界或神脊仍为空的成员；每名成员本轮只入队一次",
    )
    parser.add_argument("--auto-refresh", action="store_true", default=True)
    parser.add_argument("--no-auto-refresh", dest="auto_refresh", action="store_false")
    args = parser.parse_args()
    pool.validate_exact_union_paths(parser, args, DEFAULT_OUTPUT_DIR)
    return args


def main() -> int:
    args = parse_args()
    try:
        return asyncio.run(collection_control.run_stoppable(lambda: run(args), args.stop_file))
    except collection_control.CollectionStopped:
        print('[stopped] 已停止；已入库数据保留', flush=True)
        return 130
    except CollectionDayExpired as exc:
        message = str(exc)
        print(f"[stopped] {message}", flush=True)
        job_path = JOBS_DIR / f"{args.job_id}.json"
        try:
            value = json.loads(job_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            value = {
                "id": args.job_id,
                "type": "full-member-update",
                "mode": collection_mode(args),
                "unionTotal": 0,
                "unionCompleted": 0,
                "unionSuccess": 0,
                "unionFailed": 0,
                "memberTotal": 0,
                "memberCompleted": 0,
                "attributeSuccess": 0,
                "attributeFailed": 0,
            }
        value.update({
            "status": "stopped",
            "phase": "stopped",
            "finishedAt": now_iso(),
            "message": message,
        })
        write_job(args.job_id, value)
        return 3
    except KeyboardInterrupt:
        return 130
    except Exception as exc:
        message = f"{type(exc).__name__}: {exc}"
        print(f"[fatal] {message}", flush=True)
        write_job(args.job_id, {
            "id": args.job_id,
            "type": "full-member-update",
            "mode": collection_mode(args),
            "status": "failed",
            "phase": "failed",
            "createdAt": now_iso(),
            "finishedAt": now_iso(),
            "message": message,
            "unionTotal": 0,
            "unionCompleted": 0,
            "unionSuccess": 0,
            "unionFailed": 1,
            "memberTotal": 0,
            "memberCompleted": 0,
            "attributeSuccess": 0,
            "attributeFailed": 0,
            **({'validation': exc.validation} if isinstance(exc, pool.NoUsableSessionError) else {}),
        })
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
