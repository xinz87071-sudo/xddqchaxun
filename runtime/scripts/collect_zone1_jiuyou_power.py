# -*- coding: utf-8 -*-
"""本地批量汇总一战区九幽参赛妖盟战力。

输入 CSV 只需要“妖盟编号、妖盟名称”两列；每个妖盟优先从普通妖盟榜取得
官方 fightValue，榜单未命中时才汇总普通妖盟详情中的全部成员战力。输出 CSV
只保留采集时间、编号、名称和战力。
登录账号只会从私密账号表中标记为 ratingAccount=true 的评级账号池选择，
不能传入明文凭据。
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import copy
import importlib.util
import json
import os
import pathlib
import sys
import time
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from datetime import datetime
from typing import Any, Dict, Iterable, List, Tuple

import game_ws_session
import login_diagnostics


try:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    sys.stderr.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
except Exception:
    pass


ROOT = pathlib.Path(__file__).resolve().parents[1]
WORK_DIR = pathlib.Path(__file__).resolve().parent
# This local-only tool is intentionally connected to the local website runtime so
# its rating pool exactly matches the accounts configured by the admin interface.
LOCAL_RUNTIME_ROOT = pathlib.Path(
    os.environ.get("XDDQ_LOCAL_RUNTIME_ROOT", r"D:\桌面\问鼎台5199\runtime")
)
RUNTIME_ROOT = LOCAL_RUNTIME_ROOT if (LOCAL_RUNTIME_ROOT / "scripts").is_dir() else ROOT
HOLY_SCRIPT = RUNTIME_ROOT / "scripts" / "direct_holyland_union_list_ws.py"
CROSS_UNION_SCRIPT = RUNTIME_ROOT / "scripts" / "direct_cross_top_unions_ws.py"
FULL_UNION_POOL_SCRIPT = RUNTIME_ROOT / "scripts" / "collect_full_union_pool.py"
DEFAULT_INPUT_CSV = ROOT / "outputs" / "一战区九幽参赛妖盟_20260801.csv"
DEFAULT_OUTPUT_DIR = WORK_DIR / "outputs"
RETRYABLE_RET_CODES = {30}
ANTI_ABUSE_MARKERS = (
    "captcha",
    "verification",
    "too frequent",
    "rate limit",
    "anti-bot",
    "risk control",
    "验证码",
    "频繁",
    "风控",
    "防刷",
)
NO_LOGIN_MATERIAL_ERROR = "所选评级账号没有可用的现有 WSS 登录材料"
NO_REFRESH_AFTER_NETWORK_FAILURE = "existing WSS login material failed without confirmed session expiry"


def _load_module(name: str, path: pathlib.Path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


holy = _load_module("direct_holyland_union_list_ws_for_zone1_power", HOLY_SCRIPT)
cross = _load_module("direct_cross_top_unions_ws_for_zone1_power", CROSS_UNION_SCRIPT)
full_union_pool = _load_module("collect_full_union_pool_for_zone1_power", FULL_UNION_POOL_SCRIPT)
DEFAULT_RATING_ACCOUNTS_FILE = pathlib.Path(holy.DEFAULT_ACCOUNTS_FILE)


def _to_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def _clean_text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def timestamp_now() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def timestamped_output_path(value: str, stamp: str | None = None) -> pathlib.Path:
    path = pathlib.Path(value)
    stamp = stamp or time.strftime("%Y%m%d_%H%M%S")
    suffix = path.suffix or ".csv"
    stem = path.stem if path.suffix else path.name
    return path.with_name(f"{stem}_{stamp}{suffix}")


def load_targets(input_csv: pathlib.Path) -> List[Dict[str, Any]]:
    if not input_csv.is_file():
        raise RuntimeError(f"妖盟清单不存在：{input_csv}")

    with input_csv.open("r", encoding="utf-8-sig", newline="") as handle:
        reader = csv.DictReader(handle)
        headers = set(reader.fieldnames or [])
        required = {"妖盟编号", "妖盟名称"}
        if not required.issubset(headers):
            raise RuntimeError("妖盟清单必须包含“妖盟编号、妖盟名称”两列")

        by_id: Dict[int, Dict[str, Any]] = {}
        for line_number, row in enumerate(reader, start=2):
            union_id = _to_int((row.get("妖盟编号") or "").strip())
            if union_id <= 0:
                raise RuntimeError(f"第 {line_number} 行妖盟编号无效")
            union_name = (row.get("妖盟名称") or "").strip()
            existing = by_id.get(union_id)
            if existing is None:
                by_id[union_id] = {"unionId": union_id, "unionName": union_name}
                continue
            if union_name and existing["unionName"] and existing["unionName"] != union_name:
                raise RuntimeError(f"妖盟编号 {union_id} 存在名称冲突")
            if union_name:
                existing["unionName"] = union_name

    return [by_id[union_id] for union_id in sorted(by_id)]


def parse_fight_value(value: Any) -> int | None:
    """Parse fight values without routing long decimal strings through float."""
    if value is None:
        return None
    text = str(value).strip().replace(",", "")
    if not text:
        return None
    try:
        return int(Decimal(text))
    except (InvalidOperation, ValueError, OverflowError):
        return None


def format_power_as_trillion(value: Any) -> str:
    """Format a decimal power value as Chinese trillion units for CSV export."""
    power = parse_fight_value(value)
    if power is None:
        return ""
    trillion = (Decimal(power) / Decimal("1000000000000")).quantize(
        Decimal("0.001"),
        rounding=ROUND_HALF_UP,
    )
    return f"{trillion}万亿"


def sum_regular_member_power(members: Iterable[Dict[str, Any]]) -> int:
    total = 0
    for member in members:
        value = parse_fight_value((member.get("playerData") or {}).get("fightValue"))
        if value is not None:
            total += value
    return total


def official_power_from_union_rows(union_id: int, union_rows: Iterable[Dict[str, Any]]) -> str | None:
    """Return the regular-union ranking's official total for the exact union ID."""
    for item in union_rows:
        base_data = item.get("baseData") or {}
        if _to_int(base_data.get("unionId")) != union_id:
            continue
        power = parse_fight_value(item.get("fightValue"))
        return str(power) if power is not None else None
    return None


def server_id_from_union_id(union_id: int) -> int:
    text = str(union_id)
    if not text.isdigit() or len(text) < 6:
        return 0
    return int(text[:7] if len(text) >= 11 else text[:6])


def looks_like_anti_abuse(value: Any) -> bool:
    text = str(value or "").lower()
    return any(marker in text for marker in ANTI_ABUSE_MARKERS)


def is_local_material_error(error: BaseException) -> bool:
    details = login_diagnostics.failure_details(error, "material")
    return (
        isinstance(error, FileNotFoundError)
        or (details.get("phase") == "material" and details.get("status") == "invalid_response")
    )


def is_explicit_wss_expiry(error: BaseException) -> bool:
    return (
        isinstance(error, login_diagnostics.LoginStageError)
        and login_diagnostics.is_explicit_session_expiry(error)
    )


def should_use_sdk_fallback(login_paths: Iterable[pathlib.Path], failures: Iterable[BaseException]) -> bool:
    paths = list(login_paths)
    if not paths:
        return True
    return any(
        is_explicit_wss_expiry(error) or is_local_material_error(error)
        for error in failures
    )


def safe_failure_message(exc: Exception) -> str:
    if looks_like_anti_abuse(exc):
        return "[停止] 账号 SDK 登录触发验证码或风控，请完成验证或稍后再试"
    if NO_LOGIN_MATERIAL_ERROR in str(exc):
        return "[停止] 所选账号没有可用的现有 WSS 登录材料；已跳过 SDK 登录"
    if NO_REFRESH_AFTER_NETWORK_FAILURE in str(exc):
        return "[停止] 现有 WSS 登录材料失败且未确认会话失效；未调用 SDK 刷新"
    return f"[异常] {type(exc).__name__}"


def load_rating_account_pool(accounts_file: pathlib.Path) -> List[Dict[str, Any]]:
    """Load non-sensitive metadata for the accounts explicitly marked for rating.

    This intentionally returns only the opaque account ID and selection metadata. The
    credential CSV, SDK context, and refreshed login material stay inside the shared
    login helper and are never copied into this tool's output or logs.
    """
    try:
        raw = json.loads(accounts_file.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise RuntimeError("评级账号池配置不存在") from exc
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise RuntimeError("评级账号池配置无法读取") from exc
    if not isinstance(raw, list):
        raise RuntimeError("评级账号池配置格式无效")

    blocked_statuses = {"error", "disabled", "blocked", "captcha", "risk_control"}
    accounts: List[Dict[str, Any]] = []
    for item in raw:
        if not isinstance(item, dict) or item.get("ratingAccount") is not True:
            continue
        account_id = _clean_text(item.get("id"))
        token_status = _clean_text(item.get("tokenStatus")).lower()
        if not account_id or token_status in blocked_statuses:
            continue
        accounts.append({
            "id": account_id,
            "regionId": _to_int(item.get("regionId")),
            "tokenStatus": token_status or "pending",
            "hasLoginMaterial": bool(_clean_text(item.get("loginMaterialPath"))),
        })
    return accounts


def ordered_rating_accounts(accounts: Iterable[Dict[str, Any]]) -> List[Dict[str, Any]]:
    candidates = list(accounts)
    if not candidates:
        raise RuntimeError("没有可用的评级账号")

    status_rank = {"valid": 0, "ok": 0, "ready": 0, "pending": 1, "expired": 2}
    candidates.sort(key=lambda account: (
        status_rank.get(_clean_text(account.get("tokenStatus")).lower(), 1),
        0 if account.get("hasLoginMaterial") else 1,
        _to_int(account.get("regionId")),
        _clean_text(account.get("id")),
    ))
    return candidates


def select_rating_account_ids(
    accounts: Iterable[Dict[str, Any]],
    requested_id: str,
    limit: int,
    offset: int = 0,
    region_id: int = 0,
) -> List[str]:
    candidates = ordered_rating_accounts(accounts)
    if region_id > 0:
        candidates = [
            account for account in candidates
            if _to_int(account.get("regionId")) == region_id
        ]
        if not candidates:
            raise RuntimeError("指定跨服区域没有可用的评级账号")
    requested_id = _clean_text(requested_id)
    if requested_id and requested_id.lower() != "auto":
        if any(account.get("id") == requested_id for account in candidates):
            return [requested_id]
        raise RuntimeError("指定账号不是可用的评级账号")
    start = max(0, offset)
    end = start + max(1, limit)
    selected = [_clean_text(account.get("id")) for account in candidates[start:end]]
    if not selected:
        raise RuntimeError("指定偏移后的评级账号池为空")
    return selected


def select_rating_account_id(accounts: Iterable[Dict[str, Any]], requested_id: str) -> str:
    return select_rating_account_ids(accounts, requested_id, 1)[0]


def prepare_rating_login_source(args: argparse.Namespace) -> List[str]:
    """Configure shared credential paths and return selected rating-pool account IDs."""
    accounts_file = pathlib.Path(args.rating_accounts_file)
    account_ids = select_rating_account_ids(
        load_rating_account_pool(accounts_file),
        args.rating_account_id,
        min(args.pool_size, args.concurrency, 16),
        args.pool_offset,
        args.rating_region_id,
    )
    # The shared refresh helper owns credentials and SDK context. This tool only
    # passes opaque account IDs and never writes those values to outputs or logs.
    args.account_id = ""
    args.login_json = ""
    args.accounts_file = str(accounts_file)
    args.private_csv = str(holy.DEFAULT_PRIVATE_CSV)
    args.context_json = str(holy.DEFAULT_CONTEXT_JSON)
    args.device_profiles_json = str(holy.DEFAULT_DEVICE_PROFILES_JSON)
    args.output_dir = str(holy.DEFAULT_LOGIN_OUTPUT_DIR)
    args.jobs_dir = str(holy.DEFAULT_LOGIN_JOBS_DIR)
    args.no_probe = False
    args.max_probe = 64
    args.sdk_timeout = 20
    args.token = ""
    return account_ids


def resolve_existing_rating_login_paths(
    accounts_file: pathlib.Path,
    account_ids: Iterable[str],
    owner_args: argparse.Namespace | None = None,
) -> List[pathlib.Path]:
    """Reuse current login JSONs for the selected rating accounts without SDK login."""
    try:
        candidates = full_union_pool.load_candidates(accounts_file)
    except Exception as exc:
        raise RuntimeError("评级账号登录材料索引无法读取") from exc
    by_id = {candidate.account_id: candidate.login_path for candidate in candidates}
    if owner_args is not None:
        owner_args._candidate_by_login_path = {
            str(candidate.login_path.resolve()): candidate for candidate in candidates
        }
    return [by_id[account_id] for account_id in account_ids if account_id in by_id]


def refresh_one_rating_login(args: argparse.Namespace, account_id: str) -> pathlib.Path:
    """Last-resort serialized SDK refresh when no selected account has usable JSON."""
    args.account_id = account_id
    return holy.resolve_login_json(args)


def connection_owner(args: argparse.Namespace, login_path: pathlib.Path) -> argparse.Namespace:
    """Give every socket an isolated diagnostic namespace, even across accounts."""
    owner = copy.copy(args)
    owner._login_diagnostics = None
    owner._quiet_login_diagnostics = False
    owner.login_diagnostics_file = ""
    candidate_map = getattr(args, "_candidate_by_login_path", {})
    candidate = candidate_map.get(str(login_path.resolve())) if isinstance(candidate_map, dict) else None
    owner.account_id = getattr(candidate, "account_id", "") or getattr(args, "account_id", "")
    accounts_file = getattr(candidate, "accounts_file", None)
    owner.accounts_file = str(accounts_file or getattr(args, "rating_accounts_file", "") or "")
    owner._resolved_login_material_path = str(login_path.resolve())
    owner.record_account_diagnostics = bool(owner.account_id and owner.accounts_file)
    if hasattr(args, "account_library_lock"):
        owner.account_library_lock = args.account_library_lock
    return owner


async def connect_worker(args: argparse.Namespace, login_path: pathlib.Path) -> Tuple[Any, int, List[Dict[str, Any]], Any]:
    if not login_path.is_file():
        raise FileNotFoundError("login material file not found")
    login = holy.base.load_login_material(login_path)
    player_id = int(args.login_player_id or login["playerId"])
    ws_url = str(args.ws_url or login["wsAddress"])
    token = str(login["token"])
    owner = connection_owner(args, login_path)
    try:
        ws, _login_response, raw_frames = await game_ws_session.open_authenticated_websocket(
            holy.base,
            owner,
            ws_url=ws_url,
            player_id=player_id,
            token=token,
            language=args.language,
            login_timeout=args.login_timeout,
            ping=bool(args.send_ping),
            ping_wait=args.ping_wait,
            live_show_type=0,
            connect_kwargs={"close_timeout": 2},
        )
        login_diagnostics.record_runtime_stage(owner, "connection", "ready")
        login_diagnostics.persist_account_evidence(owner)
        return ws, player_id, raw_frames, owner
    except Exception:
        login_diagnostics.persist_account_evidence(owner)
        raise


async def close_socket(ws: Any) -> None:
    try:
        await ws.close()
    except Exception:
        pass


def unpack_connection(connection: Tuple[Any, ...]) -> Tuple[Any, int, List[Dict[str, Any]], Any]:
    if len(connection) >= 4:
        return connection[0], connection[1], connection[2], connection[3]
    return connection[0], connection[1], connection[2], None


async def close_connection(connection: Tuple[Any, ...]) -> None:
    ws, _player_id, _raw_frames, owner = unpack_connection(connection)
    if owner is None:
        await close_socket(ws)
        return
    await game_ws_session.close_game_websocket(ws, owner)
    login_diagnostics.persist_account_evidence(owner)


async def open_existing_connections(
    args: argparse.Namespace,
    login_paths: Iterable[pathlib.Path],
) -> Tuple[List[Tuple[pathlib.Path, Tuple[Any, ...]]], bool, List[BaseException]]:
    """Open one WSS connection per existing rating-account login material."""
    paths = list(login_paths)
    attempts = await asyncio.gather(
        *(connect_worker(args, path) for path in paths),
        return_exceptions=True,
    )
    connections: List[Tuple[pathlib.Path, Tuple[Any, ...]]] = []
    anti_abuse = False
    failures: List[BaseException] = []
    for path, result in zip(paths, attempts):
        if isinstance(result, Exception):
            failures.append(result)
            anti_abuse = anti_abuse or looks_like_anti_abuse(result)
            continue
        connections.append((path, result))
    return connections, anti_abuse, failures


async def request_official_rank_power(
    ws: Any,
    player_id: int,
    union_id: int,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> str | None:
    """Read the official power from the regular union ranking for one union ID."""
    await ws.send(
        holy.base.build_packet(
            cross.S_UNION_LIST,
            player_id,
            holy.base.enc_int(1, union_id),
        )
    )
    msg_id, payload, seen = await holy.base.recv_until(
        ws,
        [cross.R_UNION_LIST],
        timeout,
        raw_frames,
    )
    if msg_id != cross.R_UNION_LIST or payload is None:
        raise RuntimeError(f"普通妖盟榜响应超时，帧数={len(seen)}")
    decoded = cross.decode_rsp_union_list(payload)
    return official_power_from_union_rows(union_id, decoded.get("unionList") or [])


async def request_regular_detail_power(
    ws: Any,
    player_id: int,
    union_id: int,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> str | None:
    """Fallback to all current union members when the ranking omits the union."""
    await ws.send(
        holy.base.build_packet(
            holy.base.S_UNION_DETAIL,
            player_id,
            holy.base.payload_union_detail(union_id, server_id_from_union_id(union_id)),
        )
    )
    msg_id, payload, seen = await holy.base.recv_until(
        ws,
        [holy.base.R_UNION_DETAIL],
        timeout,
        raw_frames,
    )
    if msg_id != holy.base.R_UNION_DETAIL or payload is None:
        raise RuntimeError(f"普通妖盟详情响应超时，帧数={len(seen)}")
    decoded = holy.base.decode_rsp_union_detail(payload)
    members = decoded.get("memberList") or []
    if _to_int(decoded.get("ret"), -1) != 0 or not members:
        return None
    return str(sum_regular_member_power(members))


def mark_connection_business(owner: Any, status: str, error: BaseException | None = None) -> None:
    if owner is None:
        return
    details = login_diagnostics.failure_details(error, "business") if error is not None else {}
    login_diagnostics.record_runtime_stage(
        owner,
        details.get("phase", "business"),
        details.get("status", status),
        code=details.get("code"),
        http_status=details.get("httpStatus"),
    )


async def request_target(
    args: argparse.Namespace,
    target: Dict[str, Any],
    connection: Tuple[Any, ...],
    login_path: pathlib.Path,
    stop_event: asyncio.Event,
) -> Tuple[Dict[str, Any], Tuple[Any, ...]]:
    ws, player_id, raw_frames, owner = unpack_connection(connection)
    last_error = ""
    attempts = max(1, args.ret_retries + 1)

    for attempt in range(1, attempts + 1):
        try:
            official_power = await request_official_rank_power(
                ws,
                player_id,
                target["unionId"],
                args.timeout,
                raw_frames,
            )
            if official_power is not None:
                mark_connection_business(owner, "passed")
                return {
                    **target,
                    "power": official_power,
                    "method": "official_rank",
                    "ok": True,
                    "error": "",
                    "collectedAt": timestamp_now(),
                }, connection

            detail_power = await request_regular_detail_power(
                ws,
                player_id,
                target["unionId"],
                args.timeout,
                raw_frames,
            )
            if detail_power is not None:
                mark_connection_business(owner, "passed")
                return {
                    **target,
                    "power": detail_power,
                    "method": "member_detail_sum",
                    "ok": True,
                    "error": "",
                    "collectedAt": timestamp_now(),
                }, connection
            # The regular ranking and detail services can briefly disagree while
            # their snapshots are being refreshed. Treat one unavailable result
            # exactly like other retryable collection failures: reconnect once
            # (according to --ret-retries) before recording a final omission.
            last_error = "regular_union_unavailable"
        except Exception as exc:
            mark_connection_business(owner, "failed", exc)
            # Keep error details out of logs. The exception text is used only to
            # recognise a captcha/risk-control signal and stop subsequent work.
            last_error = "anti_abuse" if looks_like_anti_abuse(exc) else type(exc).__name__

        if looks_like_anti_abuse(last_error):
            stop_event.set()
            break
        if attempt >= attempts:
            break

        await close_connection(connection)
        await asyncio.sleep(args.reconnect_sleep)
        connection = await connect_worker(args, login_path)
        ws, player_id, raw_frames, owner = unpack_connection(connection)

    return {
        **target,
        "power": "",
        "method": "",
        "ok": False,
        "error": last_error or "unknown_error",
        "collectedAt": timestamp_now(),
    }, connection


async def worker(
    worker_id: int,
    args: argparse.Namespace,
    login_path: pathlib.Path,
    queue: asyncio.Queue[Dict[str, Any]],
    results: List[Dict[str, Any]],
    stop_event: asyncio.Event,
    initial_connection: Tuple[Any, ...] | None = None,
) -> None:
    connection = initial_connection
    try:
        if connection is None:
            connection = await connect_worker(args, login_path)
        while not stop_event.is_set():
            try:
                target = queue.get_nowait()
            except asyncio.QueueEmpty:
                return
            result, connection = await request_target(args, target, connection, login_path, stop_event)
            results.append(result)
            if not result["ok"]:
                print(f"[worker {worker_id}] 编号={target['unionId']} 失败：{result['error']}", file=sys.stderr)
            if args.sleep > 0:
                await asyncio.sleep(args.sleep)
    except Exception as exc:
        # A rejected socket must not discard work owned by healthy workers. Only a
        # recognised captcha/risk-control response stops the whole collection.
        if looks_like_anti_abuse(exc):
            stop_event.set()
        print(f"[worker {worker_id}] 连接失败：{type(exc).__name__}", file=sys.stderr)
    finally:
        if connection is not None:
            await close_connection(connection)


async def collect(args: argparse.Namespace) -> Tuple[List[Dict[str, Any]], int, bool]:
    targets = load_targets(pathlib.Path(args.input_csv))
    if args.limit > 0:
        targets = targets[:args.limit]
    if not targets:
        raise RuntimeError("妖盟清单为空")
    account_ids = prepare_rating_login_source(args)
    login_paths = resolve_existing_rating_login_paths(
        pathlib.Path(args.rating_accounts_file), account_ids, args
    )
    connections, stopped_for_safety, failures = await open_existing_connections(args, login_paths)
    if stopped_for_safety:
        return [], len(targets), True
    if not connections:
        if args.no_sdk_refresh:
            raise RuntimeError(NO_LOGIN_MATERIAL_ERROR)
        if not should_use_sdk_fallback(login_paths, failures):
            raise RuntimeError(NO_REFRESH_AFTER_NETWORK_FAILURE)
        # Existing login JSONs are preferred. SDK refresh is deliberately a single
        # fallback operation so multiple accounts never authenticate concurrently.
        login_path = refresh_one_rating_login(args, account_ids[0])
        connections, stopped_for_safety, _fallback_failures = await open_existing_connections(args, [login_path])
        if stopped_for_safety or not connections:
            return [], len(targets), stopped_for_safety
    concurrency = min(len(connections), len(targets))
    print(f"[1/3] 已使用评级账号池；妖盟={len(targets)} 并发账号={concurrency}")

    queue: asyncio.Queue[Dict[str, Any]] = asyncio.Queue()
    for target in targets:
        queue.put_nowait(target)
    results: List[Dict[str, Any]] = []
    stop_event = asyncio.Event()
    await asyncio.gather(*[
        worker(index + 1, args, connections[index][0], queue, results, stop_event, connections[index][1])
        for index in range(concurrency)
    ])
    results.sort(key=lambda item: item["unionId"])
    return results, len(targets), stop_event.is_set()


def write_output(output_csv: pathlib.Path, results: List[Dict[str, Any]]) -> None:
    output_csv.parent.mkdir(parents=True, exist_ok=True)
    with output_csv.open("w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.DictWriter(handle, fieldnames=["采集时间", "妖盟编号", "妖盟名称", "妖盟战力"])
        writer.writeheader()
        for result in results:
            writer.writerow({
                "采集时间": result["collectedAt"],
                "妖盟编号": str(result["unionId"]),
                "妖盟名称": result["unionName"],
                "妖盟战力": format_power_as_trillion(result["power"]),
            })


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="本地一战区九幽妖盟战力采集")
    parser.add_argument(
        "--rating-account-id",
        default="auto",
        help="评级账号池账号 ID；默认自动选择可用账号",
    )
    parser.add_argument(
        "--rating-region-id",
        type=int,
        default=0,
        help="仅从指定跨服区域的评级账号中选择；0 表示不筛选",
    )
    parser.add_argument(
        "--rating-accounts-file",
        default=str(DEFAULT_RATING_ACCOUNTS_FILE),
        help=argparse.SUPPRESS,
    )
    parser.add_argument("--input-csv", default=str(DEFAULT_INPUT_CSV), help="含妖盟编号、妖盟名称的 CSV")
    parser.add_argument("--out-csv", default="", help="仅输出时间戳、编号、名称、战力的 CSV")
    parser.add_argument("--limit", type=int, default=0, help="只采集前 N 个妖盟；0 表示全部")
    parser.add_argument(
        "--concurrency",
        type=int,
        default=8,
        help="并行评级账号会话数，范围 1-16",
    )
    parser.add_argument("--pool-size", type=int, default=8, help="最多使用的评级账号数，范围 1-16")
    parser.add_argument("--pool-offset", type=int, default=0, help="跳过前 N 个评级账号后选择下一批")
    parser.add_argument("--no-sdk-refresh", action="store_true", help="仅使用已有登录材料，不触发 SDK 登录")
    parser.add_argument("--timeout", type=float, default=12)
    parser.add_argument("--login-timeout", type=float, default=10)
    parser.add_argument("--reconnect-sleep", type=float, default=0.2)
    parser.add_argument("--ret-retries", type=int, default=1)
    parser.add_argument(
        "--sleep",
        type=float,
        default=0.1,
        help="每个连接两次妖盟请求间隔秒数；默认 0.1 秒",
    )
    parser.add_argument("--language", default="zh_cn")
    parser.add_argument("--ws-url", default="")
    parser.add_argument("--login-player-id", type=int, default=0)
    parser.add_argument("--ping-wait", type=float, default=0.5)
    parser.add_argument("--send-ping", action="store_true", default=True)
    parser.add_argument("--no-send-ping", dest="send_ping", action="store_false")
    return parser


def main() -> int:
    args = build_arg_parser().parse_args()
    if args.concurrency < 1:
        print("--concurrency 必须至少为 1", file=sys.stderr)
        return 1
    if args.pool_size < 1:
        print("--pool-size 必须至少为 1", file=sys.stderr)
        return 1
    if args.pool_offset < 0:
        print("--pool-offset 不能小于 0", file=sys.stderr)
        return 1
    if args.rating_region_id < 0:
        print("--rating-region-id 不能小于 0", file=sys.stderr)
        return 1
    if args.limit < 0:
        print("--limit 不能小于 0", file=sys.stderr)
        return 1
    requested_output = args.out_csv or str(DEFAULT_OUTPUT_DIR / "一战区九幽妖盟战力.csv")
    args.out_csv = str(timestamped_output_path(requested_output))
    try:
        results, target_count, stopped_for_safety = asyncio.run(collect(args))
    except KeyboardInterrupt:
        return 130
    except Exception as exc:
        print(safe_failure_message(exc), file=sys.stderr)
        return 3 if looks_like_anti_abuse(exc) else 1

    output_csv = pathlib.Path(args.out_csv)
    write_output(output_csv, results)
    ok_count = sum(1 for result in results if result["ok"])
    official_count = sum(1 for result in results if result.get("method") == "official_rank")
    fallback_count = sum(1 for result in results if result.get("method") == "member_detail_sum")
    print(
        f"[2/3] 成功={ok_count}/{target_count} 官方榜={official_count} "
        f"成员汇总回退={fallback_count} 安全停止={'是' if stopped_for_safety else '否'}"
    )
    print(f"[3/3] 输出={output_csv}")
    return 0 if ok_count == target_count and not stopped_for_safety else 2


if __name__ == "__main__":
    raise SystemExit(main())
