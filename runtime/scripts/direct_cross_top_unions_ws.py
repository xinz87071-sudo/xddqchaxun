# -*- coding: utf-8 -*-
"""
直连 WSS 获取“常规跨区妖盟总战力/妖力榜”前三妖盟，并拉取内部成员属性。

流程：
  1) S_UNION_GET_CROSS_SERVER=201651 -> 当前跨区 serverList
  2) S_UNION_LIST=22103 -> 常规妖盟榜 RspUnionList.unionList
  3) S_UNION_DETAIL_IN_GROUP=201604 -> 跨组妖盟详情/成员
  4) S_GET_PLAYER_DETAIL_DATA=20109 -> 成员属性

默认输出：
  outputs/cross_top3_union_member_attrs_YYYYMMDD_HHMMSS.json/csv
  outputs/cross_top3_union_member_attrs_latest.json/csv
  outputs/cross_top3_unions_latest.csv

注意：不在 stdout 打印 token。
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import importlib.util
import json
import pathlib
import re
import sqlite3
import sys
import time
from datetime import datetime
from typing import Any, Awaitable, Callable, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo
from urllib.parse import urlsplit

from rating_merge_epochs import init_rating_merge_schema, record_cross_region_observation
from login_diagnostics import LoginStageError, failure_details, record_runtime_stage
from game_ws_session import open_authenticated_websocket, load_game_login_material
from account_task_lock import cli_account_lease
from cross_server_scope import validate_cross_server_scope
from server_identity import player_server_id

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "outputs"
BEIJING_TZ = ZoneInfo("Asia/Shanghai")


def beijing_timestamp(value: datetime | None = None) -> str:
    """Return the history DB's canonical Beijing wall-clock timestamp.

    Supplying an aware value is useful for deterministic tests and callers;
    naive values are interpreted as already being Beijing wall time. Runtime
    calls always obtain an aware datetime with the explicit zone, independent
    of the service process's host timezone.
    """
    current = value if value is not None else datetime.now(BEIJING_TZ)
    if current.tzinfo is None:
        current = current.replace(tzinfo=BEIJING_TZ)
    return current.astimezone(BEIJING_TZ).strftime("%Y-%m-%d %H:%M:%S")

BASE_SCRIPT = pathlib.Path(__file__).resolve().with_name("direct_union_detail_ws.py")
ATTR_SCRIPT = pathlib.Path(__file__).resolve().with_name("direct_member_attrs_ws.py")


def resolve_output_dir(value: str = "") -> pathlib.Path:
    return pathlib.Path(value) if value else OUT_DIR


def console_text(value: object, encoding: str | None = None) -> str:
    target = encoding or getattr(sys.stdout, "encoding", None) or "utf-8"
    return str(value).encode(target, errors="backslashreplace").decode(target, errors="replace")


def console_print(value: object, *, file: Any = None) -> None:
    stream = file or sys.stdout
    print(console_text(value, getattr(stream, "encoding", None)), file=stream)

spec = importlib.util.spec_from_file_location("direct_union_detail_ws_base", BASE_SCRIPT)
base = importlib.util.module_from_spec(spec)
assert spec and spec.loader
sys.modules[spec.name] = base
spec.loader.exec_module(base)

spec2 = importlib.util.spec_from_file_location("direct_member_attrs_ws_mod", ATTR_SCRIPT)
attrs_mod = importlib.util.module_from_spec(spec2)
assert spec2 and spec2.loader
sys.modules[spec2.name] = attrs_mod
spec2.loader.exec_module(attrs_mod)

S_UNION_LIST = 22103
R_UNION_LIST = 2103
S_UNION_DETAIL_IN_GROUP = 201604
R_UNION_DETAIL_IN_GROUP = 1604
S_UNION_GET_CROSS_SERVER = 201651
R_UNION_GET_CROSS_SERVER = 1651

ATTR_KEYS = list(attrs_mod.DEFAULT_SELECTED_TYPES)


def fight_to_int(v: Any) -> int:
    try:
        return int(str(v or "0"))
    except Exception:
        return 0


def decode_cross_servers(buf: bytes) -> Dict[str, Any]:
    # The live 1651 success response omits the scalar default ret=0.
    # Validation still rejects empty scopes and any explicit nonzero ret.
    out: Dict[str, Any] = {"ret": 0, "serverList": []}
    for f in base.read_fields(buf):
        if f.no == 1:
            if f.wire != 0:
                raise base.ProtoError("invalid cross-server ret wire type")
            out["ret"] = int(f.value)
        elif f.no == 2 and f.wire == 0:
            out["serverList"].append(int(f.value))
    return out


def validate_cross_servers_response(response: Dict[str, Any]) -> Dict[str, Any]:
    """Accept only a successful, nonempty exact set of real server IDs."""
    ret = response.get("ret")
    if isinstance(ret, bool) or not isinstance(ret, int) or ret != 0:
        raise RuntimeError(f"跨区服务器列表失败；ret={ret}")
    raw_server_ids = response.get("serverList")
    if not isinstance(raw_server_ids, list) or not raw_server_ids:
        raise RuntimeError("跨区服务器列表为空")
    server_ids: set[int] = set()
    for raw in raw_server_ids:
        if isinstance(raw, bool):
            raise RuntimeError("跨区服务器列表包含无效区服 ID")
        if isinstance(raw, int):
            text = str(raw)
        elif isinstance(raw, str):
            text = raw.strip()
        else:
            raise RuntimeError("跨区服务器列表包含无效区服 ID")
        if not text.isascii() or not text.isdigit() or not 6 <= len(text) <= 7 or int(text) <= 0:
            raise RuntimeError("跨区服务器列表包含无效区服 ID")
        server_ids.add(int(text))
    if not server_ids:
        raise RuntimeError("跨区服务器列表为空")
    return {**response, "ret": 0, "serverList": sorted(server_ids)}


def validate_expected_server_range(
    server_ids: List[int], start: Any, end: Any, *, source_server_id: int | None = None,
) -> None:
    """Bind the observation to its account, without assuming a 32-server merge."""
    validate_cross_server_scope(server_ids, start, end, source_server_id=source_server_id)


def authenticated_player_source(
    args: argparse.Namespace, login_player_id: int, route_server_id: int | None = None,
) -> int | None:
    start = getattr(args, "expected_server_start", None)
    end = getattr(args, "expected_server_end", None)
    identity_range = (start, end) if start and end else (
        (route_server_id, route_server_id) if route_server_id else None
    )
    # A merged server's WSS route may point to a representative. Its width is
    # useful here; its numeric ID is not the player's original home server.
    return player_server_id(login_player_id, identity_range) if identity_range else None


def record_rating_cross_servers_if_enabled(
    args: argparse.Namespace,
    cross_servers: Dict[str, Any],
    *,
    login_player_id: int | None = None,
    route_server_id: int | None = None,
) -> Dict[str, Any] | None:
    """Persist confirmed topology only for an explicitly configured wrapper call."""
    region_id = getattr(args, "rating_region_id", None)
    db_path = getattr(args, "rating_db_path", None)
    if region_id in (None, "", 0, "0") and not db_path:
        return None
    if isinstance(region_id, bool):
        raise RuntimeError("评级跨区 ledger region_id 无效")
    try:
        normalized_region_id = int(region_id or 0)
    except (TypeError, ValueError):
        raise RuntimeError("评级跨区 ledger region_id 无效")
    if normalized_region_id <= 0:
        if db_path:
            raise RuntimeError("评级跨区 ledger 缺少有效 region_id")
        return None
    if not db_path:
        raise RuntimeError("评级跨区 ledger 缺少数据库路径")

    validated = validate_cross_servers_response(cross_servers)
    server_ids = validated["serverList"]
    start = getattr(args, "expected_server_start", None)
    end = getattr(args, "expected_server_end", None)
    source_server_id = None
    if login_player_id is not None:
        source_server_id = authenticated_player_source(args, login_player_id, route_server_id)
        if source_server_id is None:
            raise RuntimeError("缺少可靠的当前登录源服，无法校验合区范围")
    validate_expected_server_range(
        server_ids, start, end, source_server_id=source_server_id,
    )
    # Persist the direct topology observation in the same explicit Beijing
    # wall-clock convention as the history DB, regardless of host TZ.
    recorded_at = beijing_timestamp()
    conn = sqlite3.connect(str(db_path), timeout=30)
    try:
        conn.execute("begin immediate")
        init_rating_merge_schema(conn)
        result = record_cross_region_observation(
            conn,
            region_id=normalized_region_id,
            server_ids=server_ids,
            recorded_at=recorded_at,
            response_ret=validated["ret"],
            source_path=str(getattr(args, "output_dir", "") or ""),
            invalidate_ratings=False,
        )
        conn.commit()
        return result
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


def decode_union_base(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["unionId"] = int(f.value)
        elif f.no == 2 and f.wire == 0:
            out["exp"] = int(f.value)
        elif f.no == 3 and f.wire == 0:
            out["flag"] = int(f.value)
        elif f.no == 4 and f.wire == 2:
            out["name"] = base.as_utf8(f.value)
        elif f.no == 5 and f.wire == 0:
            out["isFreedom"] = bool(f.value)
        elif f.no == 6 and f.wire == 0:
            out["limitRealmsId"] = int(f.value)
        elif f.no == 7 and f.wire == 0:
            out["serverId"] = int(f.value)
        elif f.no == 8 and f.wire == 0:
            out["memberNum"] = int(f.value)
        elif f.no == 9 and f.wire == 0:
            out["dan"] = int(f.value)
        elif f.no == 10 and f.wire == 0:
            out["danStar"] = int(f.value)
        elif f.no == 11 and f.wire == 0:
            out["cross"] = bool(f.value)
        elif f.no == 12 and f.wire == 0:
            out["unionNameTitleId"] = int(f.value)
        elif f.no == 13 and f.wire == 0:
            out["elixirStarLv"] = int(f.value)
        elif f.no == 14 and f.wire == 0:
            out["elixirBattleLv"] = int(f.value)
        elif f.no == 15 and f.wire == 2:
            out["peakTitleData_raw_len"] = len(f.value)
    return out


def decode_union_grade(buf: bytes) -> Dict[str, Any]:
    """Decode one game-provided guild rating record.

    `OtherUnionData.gradeList` is the authoritative game value for the rating
    seat count.  The member list can exceed it after a member is promoted, so
    it must never be reconstructed from the current member counts.
    """
    out: Dict[str, Any] = {}
    for f in base.read_fields(buf):
        if f.wire != 0:
            continue
        if f.no == 1:
            out["rate"] = int(f.value)
        elif f.no == 2:
            out["current"] = int(f.value)
        elif f.no == 3:
            out["limit"] = int(f.value)
    return out


def decode_other_union(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"gradeList": []}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 2:
            out["baseData"] = decode_union_base(f.value)
        elif f.no == 2 and f.wire == 2:
            out["leaderName"] = base.as_utf8(f.value)
        elif f.no == 3 and f.wire == 0:
            out["amount"] = int(f.value)
        elif f.no == 4 and f.wire == 2:
            out["fightValue"] = base.as_utf8(f.value)
        elif f.no == 5 and f.wire == 2:
            out["gradeList"].append(decode_union_grade(f.value))
        elif f.no == 6 and f.wire == 2:
            out["unionBuildDatas_raw_len"] = len(f.value)
        elif f.no == 7 and f.wire == 2:
            out["unionHallData_raw_len"] = len(f.value)
        elif f.no == 8 and f.wire == 0:
            out["flyTime"] = int(f.value)
        elif f.no == 9 and f.wire == 0:
            out["useUnionHonorHallTrophyId"] = int(f.value)
    return out


def decode_rsp_union_list(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ret": None, "unionList": [], "unionIdList": [], "myRank": None}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["ret"] = int(f.value)
        elif f.no == 2 and f.wire == 2:
            out["unionList"].append(decode_other_union(f.value))
        elif f.no == 3 and f.wire == 0:
            out["unionIdList"].append(int(f.value))
        elif f.no == 4 and f.wire == 0:
            out["myRank"] = int(f.value)
    return out


def normalize_union_rank(item: Dict[str, Any], rank: int, server_map: Dict[int, str]) -> Dict[str, Any]:
    b = item.get("baseData") or {}
    sid = b.get("serverId")
    fight_raw = item.get("fightValue", "")
    fight_value = fight_to_int(fight_raw)
    return {
        "union_rank": rank,
        "union_name": b.get("name", ""),
        "unionId": b.get("unionId", ""),
        "serverId": sid if sid is not None else "",
        "server_text": server_map.get(int(sid), "") if sid is not None else "",
        "union_fight_raw": fight_raw,
        "union_fight_value": fight_value,
        "union_fight_text": base.fmt_fight(fight_value),
        "amount": item.get("amount", b.get("memberNum", "")),
        "leaderName": item.get("leaderName", ""),
        "cross": b.get("cross", ""),
        "gradeList": item.get("gradeList") or [],
        "baseData": b,
    }


def attach_attr(member: Dict[str, Any], selected_types: Dict[str, int], rsp: Optional[Dict[str, Any]], error: str = "") -> Dict[str, Any]:
    if rsp is None:
        selected, selected_raw = attrs_mod.select_attribute_values([], selected_types)
        return {
            "ok": False,
            "ret": "",
            "error": error,
            "member": member,
            "base": {},
            "attrs": [],
            "selected": selected,
            "selectedRaw": selected_raw,
            "universe_level": None,
            "universe_puzzle_level": None,
            "divine_spinal_level": None,
        }
    detail = rsp.get("playerDetailDataMsg") or {}
    attr_list = detail.get("playerAttributeDataList") or []
    selected, selected_raw = attrs_mod.select_attribute_values(attr_list, selected_types)
    return {
        "ok": rsp.get("ret") == 0,
        "ret": rsp.get("ret"),
        "member": member,
        "base": detail.get("playerBaseDataMsg") or {},
        "attrs": attr_list,
        "selected": selected,
        "selectedRaw": selected_raw,
        "universe_level": detail.get("universe_level"),
        "universe_puzzle_level": detail.get("universe_puzzle_level"),
        "divine_spinal_level": detail.get("divine_spinal_level"),
        "rawFieldLens": detail.get("rawFieldLens") or {},
    }


def flatten_result(unions: List[Dict[str, Any]], selected_types: Dict[str, int]) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for u in unions:
        meta = u.get("union") or {}
        for r in u.get("memberResults") or []:
            m = r.get("member") or {}
            selected = r.get("selected") or {}
            row = {
                "union_rank": meta.get("union_rank", ""),
                "union_name": meta.get("union_name", ""),
                "unionId": meta.get("unionId", ""),
                "union_serverId": meta.get("serverId", ""),
                "union_server_text": meta.get("server_text", ""),
                "union_fight_text": meta.get("union_fight_text", ""),
                "union_fight_raw": meta.get("union_fight_raw", ""),
                "leaderName": meta.get("leaderName", ""),
                "member_rank": m.get("rank_by_fight", ""),
                "name": m.get("name", ""),
                "server_text": m.get("server_text", ""),
                "serverId": m.get("serverId", ""),
                "fight_text": m.get("fight_text", ""),
                "fight_raw": m.get("fight_raw", ""),
                "fight_value": m.get("fight_value", ""),
                "playerId": m.get("playerId", ""),
                "position": m.get("position", ""),
                "ok": r.get("ok", False),
                "ret": r.get("ret", ""),
                "error": r.get("error", ""),
            }
            for k in selected_types:
                row[k] = selected.get(k, "")
            rows.append(row)
    return rows


def member_attr_completion_error(artifact: Dict[str, Any]) -> str:
    """返回成员属性不完整的错误摘要；完整时返回空字符串。"""
    problems: List[str] = []
    for idx, item in enumerate(artifact.get("unions") or [], 1):
        union = item.get("union") or {}
        union_name = str(union.get("union_name") or f"#{union.get('union_rank') or idx}")
        member_results = item.get("memberResults") or []
        member_count = int(item.get("memberCount") or len(member_results) or 0)
        ok_count = int(item.get("okCount") or 0)
        if member_count <= 0 or ok_count >= member_count:
            continue
        error_counts: Dict[str, int] = {}
        for row in member_results:
            if row.get("ok"):
                continue
            error = str(row.get("error") or f"ret={row.get('ret')}")
            error_counts[error] = error_counts.get(error, 0) + 1
        main_error = ""
        if error_counts:
            main_error = max(error_counts.items(), key=lambda pair: pair[1])[0]
        problems.append(f"{union_name} {ok_count}/{member_count} 成功；主要错误：{main_error}")
    if not problems:
        return ""
    total_ok = int(artifact.get("okCount") or 0)
    total = int(artifact.get("memberCount") or 0)
    return "成员属性不完整，拒绝发布半残快照：" + "；".join(problems) + f"；总计 {total_ok}/{total}"


async def ws_connect_and_login(
    args: argparse.Namespace,
    send_ping: Optional[bool] = None,
) -> Tuple[Any, int, str, Dict[str, Any], List[Dict[str, Any]]]:
    login = load_game_login_material(base, args, pathlib.Path(args.login_json))
    player_id = int(args.login_player_id or login["playerId"])
    token = str(args.token or login["token"])
    ws_url = str(args.ws_url or login["wsAddress"])
    connect_kwargs: Dict[str, Any] = {"max_size": None, "ping_interval": None, "close_timeout": 2}
    ws, login_rsp, raw_frames = await open_authenticated_websocket(
        base, args, ws_url=ws_url, player_id=player_id, token=token, language=args.language,
        login_timeout=args.login_timeout, ping=args.send_ping if send_ping is None else send_ping,
        ping_wait=getattr(args, 'ping_wait', 1), connect_kwargs=connect_kwargs,
    )
    return ws, player_id, ws_url, login_rsp, raw_frames


async def request_cross_servers(ws: Any, login_player_id: int, timeout: float, raw_frames: List[Dict[str, Any]]) -> Dict[str, Any]:
    await ws.send(base.build_packet(S_UNION_GET_CROSS_SERVER, login_player_id, b""))
    msg_id, payload, seen = await base.recv_until(ws, [R_UNION_GET_CROSS_SERVER], timeout, raw_frames)
    if msg_id != R_UNION_GET_CROSS_SERVER or payload is None:
        raise RuntimeError(f"跨区服务器列表超时；seen={seen[-20:]}")
    return validate_cross_servers_response(decode_cross_servers(payload))


async def request_union_list(ws: Any, login_player_id: int, timeout: float, raw_frames: List[Dict[str, Any]]) -> Dict[str, Any]:
    await ws.send(base.build_packet(S_UNION_LIST, login_player_id, b""))
    msg_id, payload, seen = await base.recv_until(ws, [R_UNION_LIST], timeout, raw_frames)
    if msg_id != R_UNION_LIST or payload is None:
        raise RuntimeError(f"妖盟榜超时；seen={seen[-20:]}")
    return decode_rsp_union_list(payload)


async def request_union_detail_in_group(
    ws: Any,
    login_player_id: int,
    union_id: int,
    server_id: int,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Dict[str, Any]:
    await ws.send(base.build_packet(S_UNION_DETAIL_IN_GROUP, login_player_id, base.payload_union_detail(union_id, server_id)))
    msg_id, payload, seen = await base.recv_until(ws, [R_UNION_DETAIL_IN_GROUP], timeout, raw_frames)
    if msg_id != R_UNION_DETAIL_IN_GROUP or payload is None:
        raise RuntimeError(f"跨组妖盟详情超时 unionId={union_id} serverId={server_id}；seen={seen[-20:]}")
    return base.decode_rsp_union_detail(payload)


async def request_union_detail_cross(
    ws: Any,
    login_player_id: int,
    union_id: int,
    server_id: int,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Request a union detail through the cross-region-capable 22106 route."""

    await ws.send(base.build_packet(
        base.S_UNION_DETAIL,
        login_player_id,
        base.payload_union_detail(union_id, server_id),
    ))
    msg_id, payload, seen = await base.recv_until(
        ws,
        [base.R_UNION_DETAIL],
        timeout,
        raw_frames,
    )
    if msg_id != base.R_UNION_DETAIL or payload is None:
        raise RuntimeError(
            f"跨服妖盟详情超时 unionId={union_id} serverId={server_id}；seen={seen[-20:]}"
        )
    return base.decode_rsp_union_detail(payload)


async def request_member_attr(
    ws: Any,
    login_player_id: int,
    member: Dict[str, Any],
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Tuple[Optional[Dict[str, Any]], str]:
    try:
        rsp, seen = await attrs_mod.request_detail(ws, login_player_id, member, timeout, raw_frames)
        if rsp is None:
            return None, f"timeout seen={seen[-10:]}"
        return rsp, ""
    except Exception as e:
        return None, f"{type(e).__name__}: {e}"


MemberAttrRequester = Callable[
    [Any, int, Dict[str, Any], float, List[Dict[str, Any]]],
    Awaitable[Tuple[Optional[Dict[str, Any]], str]],
]
MemberAttrPoolRequester = Callable[[Dict[str, Any]], Awaitable[Tuple[Optional[Dict[str, Any]], str, int]]]
MemberAttrProgress = Callable[[int, int, Dict[str, Any], Dict[str, Any], int, int], None]


async def request_member_attr_with_retries(
    ws: Any,
    login_player_id: int,
    member: Dict[str, Any],
    timeout: float,
    raw_frames: List[Dict[str, Any]],
    *,
    retries: int,
    retry_sleep: float,
    requester: MemberAttrRequester = request_member_attr,
) -> Tuple[Optional[Dict[str, Any]], str, int]:
    max_attempts = max(1, int(retries) + 1)
    last_rsp: Optional[Dict[str, Any]] = None
    last_err = ""
    for attempt in range(1, max_attempts + 1):
        rsp, err = await requester(ws, login_player_id, member, timeout, raw_frames)
        last_rsp, last_err = rsp, err
        if rsp is not None and rsp.get("ret") == 0:
            return rsp, err, attempt
        if attempt < max_attempts and retry_sleep > 0:
            await asyncio.sleep(retry_sleep)
    return last_rsp, last_err, max_attempts


async def collect_member_attrs_with_worker_pool(
    members: List[Dict[str, Any]],
    selected_types: Dict[str, int],
    *,
    requesters: List[MemberAttrPoolRequester],
    sleep: float = 0,
    progress: Optional[MemberAttrProgress] = None,
) -> List[Dict[str, Any]]:
    if not members:
        return []
    if not requesters:
        raise ValueError("requesters 不能为空")

    queue: asyncio.Queue[Tuple[int, Dict[str, Any]]] = asyncio.Queue()
    for idx, member in enumerate(members):
        queue.put_nowait((idx, member))

    results: List[Optional[Dict[str, Any]]] = [None] * len(members)

    async def worker(worker_index: int, requester: MemberAttrPoolRequester) -> None:
        while True:
            try:
                idx, member = queue.get_nowait()
            except asyncio.QueueEmpty:
                return
            attempts = 1
            try:
                rsp, err, attempts = await requester(member)
                row = attach_attr(member, selected_types, rsp, err)
            except Exception as exc:
                row = attach_attr(member, selected_types, None, f"{type(exc).__name__}: {exc}")
            results[idx] = row
            if progress:
                progress(idx + 1, len(members), member, row, attempts, worker_index)
            if sleep > 0:
                await asyncio.sleep(sleep)
            queue.task_done()

    await asyncio.gather(*(worker(idx, requester) for idx, requester in enumerate(requesters)))
    return [
        row if row is not None else attach_attr(member, selected_types, None, "worker 未返回结果")
        for row, member in zip(results, members)
    ]


def make_member_attr_pool_requester(
    ws: Any,
    login_player_id: int,
    raw_frames: List[Dict[str, Any]],
    args: argparse.Namespace,
) -> MemberAttrPoolRequester:
    async def requester(member: Dict[str, Any]) -> Tuple[Optional[Dict[str, Any]], str, int]:
        return await request_member_attr_with_retries(
            ws,
            login_player_id,
            member,
            args.detail_timeout,
            raw_frames,
            retries=args.member_retries,
            retry_sleep=args.retry_sleep,
        )

    return requester


async def build_member_attr_requesters(
    args: argparse.Namespace,
    main_ws: Any,
    login_player_id: int,
    main_raw_frames: List[Dict[str, Any]],
) -> Tuple[List[MemberAttrPoolRequester], List[Any]]:
    concurrency = max(1, int(getattr(args, "member_concurrency", 1) or 1))
    if concurrency <= 1:
        return [make_member_attr_pool_requester(main_ws, login_player_id, main_raw_frames, args)], []

    worker_sockets: List[Any] = []
    requesters: List[MemberAttrPoolRequester] = []
    try:
        for _ in range(concurrency):
            worker_args = argparse.Namespace(**vars(args))
            worker_args._quiet_login_diagnostics = True
            worker_ws, worker_player_id, _, _, worker_raw_frames = await ws_connect_and_login(worker_args, send_ping=False)
            worker_sockets.append(worker_ws)
            requesters.append(make_member_attr_pool_requester(worker_ws, worker_player_id, worker_raw_frames, args))
        return requesters, worker_sockets
    except Exception as exc:
        for worker_ws in worker_sockets:
            try:
                await worker_ws.close()
            except Exception:
                pass
        console_print(f"[WARN] 成员属性并发 worker 启动失败，回退单连接串行：{type(exc).__name__}: {exc}")
        return [make_member_attr_pool_requester(main_ws, login_player_id, main_raw_frames, args)], []


async def run(args: argparse.Namespace) -> int:
    selected_types = attrs_mod.parse_selected_types(args.selected_types)
    server_map = base.load_server_name_map()
    console_print(f"[1/6] 准备获取跨区常规妖盟榜 topN={args.top_n}；selected={selected_types}")
    ws, login_player_id, ws_url, login_rsp, raw_frames = await ws_connect_and_login(args)
    ws_source = re.fullmatch(r'/s([0-9]{6,7})_ws/?', urlsplit(ws_url).path)
    route_server_id = int(ws_source.group(1)) if ws_source else None
    login_server_id = authenticated_player_source(args, login_player_id, route_server_id)
    console_print(f"[2/6] WSS 登录已验证：ret={login_rsp.get('ret')}（非持续在线状态）")

    unions_result: List[Dict[str, Any]] = []
    cross_servers: Dict[str, Any] = {}
    union_list_rsp: Dict[str, Any] = {}
    top_unions: List[Dict[str, Any]] = []
    member_worker_sockets: List[Any] = []
    try:
        cross_servers = await request_cross_servers(ws, login_player_id, args.union_timeout, raw_frames)
        console_print(f"[3/6] 跨区服务器 OK：ret={cross_servers.get('ret')} count={len(cross_servers.get('serverList') or [])}")

        # Topology is authoritative as soon as the direct crossServers response
        # is validated. Commit it before union/member requests so later partial
        # collection failures cannot lose a confirmed merge epoch.
        record_rating_cross_servers_if_enabled(
            args, cross_servers, login_player_id=login_player_id, route_server_id=route_server_id,
        )

        union_list_rsp = await request_union_list(ws, login_player_id, args.union_timeout, raw_frames)
        ranked = [normalize_union_rank(x, 0, server_map) for x in union_list_rsp.get("unionList") or []]
        ranked.sort(key=lambda x: fight_to_int(x.get("union_fight_raw")), reverse=True)
        for idx, item in enumerate(ranked, 1):
            item["union_rank"] = idx
        top_unions = ranked[: args.top_n]
        if getattr(args, 'quota_only', False):
            # Reuse the already requested ranking. No member or attribute
            # requests, and no replacement of the normal member snapshot.
            output_dir = resolve_output_dir(args.output_dir)
            output_dir.mkdir(parents=True, exist_ok=True)
            (output_dir / 'rating_quota_capture.json').write_text(json.dumps({
                'createdAt': beijing_timestamp(), 'crossServers': cross_servers.get('serverList') or [],
                'loginServerId': login_server_id, 'loginPlayerId': login_player_id,
                'unionListRet': union_list_rsp.get('ret'), 'topUnions': ranked,
            }, ensure_ascii=False), encoding='utf-8')
            return 0
        console_print(f"[4/6] 妖盟榜 OK：ret={union_list_rsp.get('ret')} unionCount={len(ranked)} myRank={union_list_rsp.get('myRank')}")
        for u in top_unions:
            console_print(f"      #{u['union_rank']} {u['union_name']} {u['server_text'] or u['serverId']} {u['union_fight_text']} unionId={u['unionId']}")

        console_print("[5/6] 开始获取前三妖盟成员与属性...")
        union_batches: List[Dict[str, Any]] = []
        for uidx, u in enumerate(top_unions, 1):
            union_id = int(u["unionId"])
            server_id = int(u["serverId"])
            detail = await request_union_detail_in_group(ws, login_player_id, union_id, server_id, args.union_timeout, raw_frames)
            members = base.normalize_rows(detail.get("memberList") or [], server_map)
            if args.limit_members_per_union:
                members = members[: args.limit_members_per_union]
            console_print(f"      [{uidx}/{len(top_unions)}] #{u['union_rank']} {u['union_name']} 成员={len(members)} ret={detail.get('ret')}")
            union_batches.append({"union": u, "detail": detail, "members": members})

        requesters, member_worker_sockets = await build_member_attr_requesters(args, ws, login_player_id, raw_frames)
        console_print(f"      成员属性 worker={len(requesters)}；sleep={args.sleep}s；retry={args.member_retries}")

        for batch in union_batches:
            u = batch["union"]
            detail = batch["detail"]
            members = batch["members"]

            def log_member_progress(
                midx: int,
                total: int,
                member: Dict[str, Any],
                row: Dict[str, Any],
                attempts: int,
                worker_index: int,
            ) -> None:
                retry_text = f" attempts={attempts}" if attempts > 1 else ""
                console_print(
                    f"          {midx}/{total} W{worker_index + 1} {member.get('name','')} "
                    f"ok={row.get('ok')}{retry_text}"
                )

            member_results = await collect_member_attrs_with_worker_pool(
                members,
                selected_types,
                requesters=requesters,
                sleep=args.sleep,
                progress=log_member_progress,
            )
            unions_result.append({
                "union": u,
                "detailRet": detail.get("ret"),
                "memberCount": len(member_results),
                "okCount": sum(1 for r in member_results if r.get("ok")),
                "memberResults": member_results,
            })
    except Exception as exc:
        details = failure_details(exc, 'business')
        record_runtime_stage(args, details['phase'], details['status'], code=details['code'])
        raise
    finally:
        for worker_ws in member_worker_sockets:
            try:
                await worker_ws.close()
            except Exception:
                pass
        await ws.close()

        record_runtime_stage(args, 'connection', 'closed')

    flat_rows = flatten_result(unions_result, selected_types)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    output_dir = resolve_output_dir(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    out_json = output_dir / f"cross_top3_union_member_attrs_{stamp}.json"
    out_csv = output_dir / f"cross_top3_union_member_attrs_{stamp}.csv"
    stable_json = output_dir / "cross_top3_union_member_attrs_latest.json"
    stable_csv = output_dir / "cross_top3_union_member_attrs_latest.csv"
    stable_union_csv = output_dir / "cross_top3_unions_latest.csv"

    artifact = {
        "createdAt": beijing_timestamp(),
        "wsAddress": ws_url,
        "loginPlayerId": login_player_id,
        "loginServerId": login_server_id,
        "crossServers": cross_servers.get("serverList") or [],
        "crossServerCount": len(cross_servers.get("serverList") or []),
        "crossServersRet": cross_servers.get("ret"),
        "unionListRet": union_list_rsp.get("ret"),
        "unionCount": len(union_list_rsp.get("unionList") or []),
        "myUnionRank": union_list_rsp.get("myRank"),
        "topN": args.top_n,
        "selectedTypes": selected_types,
        "topUnions": top_unions,
        "unions": unions_result,
        "flatRows": flat_rows,
        "memberCount": len(flat_rows),
        "okCount": sum(1 for r in flat_rows if r.get("ok")),
    }
    text = json.dumps(artifact, ensure_ascii=False, indent=2)
    out_json.write_text(text, encoding="utf-8")
    stable_json.write_text(text, encoding="utf-8")

    fieldnames = [
        "union_rank", "union_name", "unionId", "union_serverId", "union_server_text", "union_fight_text", "union_fight_raw", "leaderName",
        "member_rank", "name", "server_text", "serverId", "fight_text", "fight_raw", "fight_value", "playerId", "position",
        "ok", "ret", "error",
    ] + list(selected_types.keys())
    with out_csv.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        for r in flat_rows:
            w.writerow({k: r.get(k, "") for k in fieldnames})
    stable_csv.write_bytes(out_csv.read_bytes())

    union_fields = ["union_rank", "union_name", "unionId", "serverId", "server_text", "union_fight_text", "union_fight_raw", "amount", "leaderName", "cross"]
    with stable_union_csv.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=union_fields)
        w.writeheader()
        for u in top_unions:
            w.writerow({k: u.get(k, "") for k in union_fields})

    console_print(f"[6/6] 输出 JSON: {out_json}")
    console_print(f"[6/6] 输出 CSV : {out_csv}")
    console_print(f"[6/6] 稳定 JSON: {stable_json}")
    console_print(f"[6/6] 稳定 CSV : {stable_csv}")
    completion_error = member_attr_completion_error(artifact)
    if completion_error and not args.allow_partial_attrs:
        record_runtime_stage(args, 'business', 'failed')
        console_print(f"[ERROR] {completion_error}", file=sys.stderr)
        return 2

    record_runtime_stage(args, 'business', 'passed')
    console_print(f"[OK] unions={len(unions_result)} members={artifact['memberCount']} ok={artifact['okCount']}")
    if completion_error:
        console_print(f"[WARN] {completion_error}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--login-json", default=str(OUT_DIR / "player_login_variant_probe_20260720.secrets.json"))
    ap.add_argument("--ws-url", default="")
    ap.add_argument("--login-player-id", type=int, default=0)
    ap.add_argument("--token", default="")
    ap.add_argument("--language", default="zh_cn")
    ap.add_argument("--top-n", type=int, default=3)
    ap.add_argument("--limit-members-per-union", type=int, default=0)
    ap.add_argument("--selected-types", default="")
    ap.add_argument("--login-timeout", type=float, default=10)
    ap.add_argument("--union-timeout", type=float, default=12)
    ap.add_argument("--detail-timeout", type=float, default=10)
    ap.add_argument("--ping-wait", type=float, default=1)
    ap.add_argument("--send-ping", action="store_true", default=True)
    ap.add_argument("--no-send-ping", dest="send_ping", action="store_false")
    ap.add_argument("--sleep", type=float, default=0.08)
    ap.add_argument("--member-retries", type=int, default=1, help="成员属性失败后的重试次数")
    ap.add_argument("--retry-sleep", type=float, default=0.15, help="成员属性重试前等待秒数")
    ap.add_argument("--member-concurrency", type=int, default=1, help="成员属性 worker 数；默认单连接，避免同账号多 WS 踢线")
    ap.add_argument("--allow-partial-attrs", action="store_true", help="允许成员属性不完整时仍返回成功码")
    ap.add_argument("--output-dir", default="", help="可选；默认写入 outputs")
    ap.add_argument("--login-diagnostics-file", default="", help="仅保存脱敏的分阶段登录证据")
    ap.add_argument("--rating-region-id", type=int, default=0, help="可选；由跨区账号 wrapper 显式传入以记录评级合区 epoch")
    ap.add_argument("--rating-db-path", default="", help="可选；评级合区 epoch SQLite 路径")
    ap.add_argument("--quota-only", action="store_true", help="只保留本次已有妖盟榜的名额，不读取成员")
    ap.add_argument("--expected-server-start", type=int, default=0, help="可选；账号预期服段起始区服")
    ap.add_argument("--expected-server-end", type=int, default=0, help="可选；账号预期服段结束区服")
    args = ap.parse_args()
    try:
        with cli_account_lease(args):
            return asyncio.run(run(args))
    except KeyboardInterrupt:
        return 130
    except Exception as e:
        console_print(f"[EXCEPTION] {type(e).__name__}: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
