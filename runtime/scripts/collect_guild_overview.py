"""One-shot, serial, read-only guild activity overview collector.

The only public entry point is a JSON document on stdin.  Credentials and
session material stay in process memory and are never written or echoed.
"""
from __future__ import annotations

import argparse
import asyncio
from contextlib import contextmanager, nullcontext
from datetime import datetime, timezone
import json
import os
import pathlib
import sys
import time
from types import SimpleNamespace
from typing import Any, Callable, Iterator, Mapping


SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import channel_login  # noqa: E402
import direct_union_detail_ws as wire  # noqa: E402
import game_session  # noqa: E402
import game_ws_session  # noqa: E402
import guild_overview_protocol as protocol  # noqa: E402


REQUEST_TIMEOUT_SECONDS = 15.0
LOGIN_TIMEOUT_SECONDS = 12.0
REQUEST_INTERVAL_SECONDS = 1.2
MAX_LOGIN_CAPTURE_FRAMES = 64
MAX_LOGIN_CAPTURE_BYTES = 1_500_000
PASSIVE_ACTIVITY_WAIT_SECONDS = 2.5


class LockBusy(RuntimeError):
    pass


class CollectorError(RuntimeError):
    def __init__(self, code: str, warning: str) -> None:
        super().__init__(code)
        self.code = code
        self.warning = warning


class ActivityUnavailable(RuntimeError):
    def __init__(self, code: str, warning: str) -> None:
        super().__init__(code)
        self.code = code
        self.warning = warning


class ReadOnlyProtocolClient:
    """A single WSS connection with fixed requests and a serial rate limit."""

    def __init__(
        self, ws: Any, player_id: int, *, base_module: Any = wire,
        sleep: Callable[[float], Any] = asyncio.sleep, interval: float = REQUEST_INTERVAL_SECONDS,
    ) -> None:
        self.ws = ws
        self.player_id = int(player_id)
        self.base = base_module
        self.sleep = sleep
        self.interval = max(0.0, float(interval))
        self.last_request_at: float | None = None

    async def request(self, request_id: int, response_id: int, body: bytes) -> bytes:
        if protocol.READ_ONLY_REQUESTS.get(int(request_id)) != int(response_id):
            raise protocol.ReadOnlyViolation("request outside read-only allowlist")
        if self.last_request_at is not None and self.interval:
            elapsed = time.monotonic() - self.last_request_at
            if elapsed < self.interval:
                await self.sleep(self.interval - elapsed)
        await self.ws.send(self.base.build_packet(request_id, self.player_id, body))
        self.last_request_at = time.monotonic()
        msg_id, payload, seen = await self.base.recv_until(
            self.ws, [int(response_id)], REQUEST_TIMEOUT_SECONDS, []
        )
        if msg_id != int(response_id) or payload is None:
            raise CollectorError("query_error", "只读查询未收到预期响应。")
        header_player_id = next(
            (int(entry[1]) for entry in seen if int(entry[0]) == int(response_id)),
            None,
        )
        if header_player_id != self.player_id:
            raise CollectorError("response_identity_mismatch", "响应会话身份校验未通过。")
        return bytes(payload)


class _ProtocolTap:
    """Delegate protocol calls while retaining bounded in-memory WSS frames."""

    def __init__(
        self, base_module: Any, connector: Callable[..., Any],
        captured: list[bytes], hit_headers: dict[int, int],
    ) -> None:
        self._base = base_module
        self._captured = captured
        self._hit_headers = hit_headers
        self.websockets = SimpleNamespace(connect=connector)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._base, name)

    def _capture_frame(self, frame: Any, raw_frames: list[dict[str, Any]] | None = None) -> list[tuple[int, int, bytes, bytes]]:
        frame_bytes = frame.encode("utf-8") if isinstance(frame, str) else bytes(frame)
        total_capture_bytes = sum(len(item) for item in self._captured)
        if (
            len(self._captured) < MAX_LOGIN_CAPTURE_FRAMES
            and total_capture_bytes + len(frame_bytes) <= MAX_LOGIN_CAPTURE_BYTES
        ):
            self._captured.append(frame_bytes)
        try:
            packets = list(self._base.split_packets(frame_bytes))
        except Exception:
            if raw_frames is not None:
                raw_frames.append({"kind": "invalid", "len": len(frame_bytes), "packets": []})
            return []
        if raw_frames is not None:
            raw_frames.append({
                "kind": "binary",
                "len": len(frame_bytes),
                "packets": [
                    {"msgId": int(msg_id), "playerId": int(header_pid), "payloadLen": len(payload), "packetLen": len(full)}
                    for msg_id, header_pid, payload, full in packets
                ],
            })
        return packets

    async def recv_until(
        self, ws: Any, wanted_msg_ids: Any, timeout: float, raw_frames: list[dict[str, Any]],
    ) -> tuple[int | None, bytes | None, list[tuple[int, int, int]]]:
        wanted = {int(item) for item in wanted_msg_ids}
        seen: list[tuple[int, int, int]] = []
        deadline = asyncio.get_running_loop().time() + max(0.1, float(timeout))
        while True:
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                return None, None, seen
            try:
                frame = await asyncio.wait_for(ws.recv(), timeout=remaining)
            except (TimeoutError, asyncio.TimeoutError):
                return None, None, seen
            packets = self._capture_frame(frame, raw_frames)
            if not packets:
                continue
            target: tuple[int, bytes] | None = None
            for msg_id, header_player_id, payload, full in packets:
                seen.append((int(msg_id), int(header_player_id), len(payload)))
                if int(msg_id) in wanted and target is None:
                    target = (int(msg_id), bytes(payload))
                    self._hit_headers[int(msg_id)] = int(header_player_id)
            if target is not None:
                return target[0], target[1], seen

    async def capture_passively(self, ws: Any, timeout: float) -> None:
        """Drain unsolicited WSS frames for a bounded interval; send no packet."""
        deadline = asyncio.get_running_loop().time() + max(0.0, float(timeout))
        while True:
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                return
            try:
                frame = await asyncio.wait_for(ws.recv(), timeout=remaining)
            except (TimeoutError, asyncio.TimeoutError):
                return
            self._capture_frame(frame)


class _AdvisoryFileLock:
    def __init__(self, path: pathlib.Path) -> None:
        self.path = pathlib.Path(path)
        self.handle: Any = None

    def acquire(self) -> None:
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self.handle = self.path.open("a+b")
        self.handle.seek(0, os.SEEK_END)
        if self.handle.tell() == 0:
            self.handle.write(b"0")
            self.handle.flush()
        self.handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(self.handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.handle.close()
            self.handle = None
            raise LockBusy() from None

    def release(self) -> None:
        handle, self.handle = self.handle, None
        if handle is None:
            return
        try:
            handle.seek(0)
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
        finally:
            handle.close()


@contextmanager
def query_locks(runtime_root: pathlib.Path | None = None) -> Iterator[None]:
    """Hold an overview lock and the shared daily-collection lock for the query."""
    configured_root = os.environ.get("XDDQ_RUNTIME_ROOT", "").strip()
    root = pathlib.Path(runtime_root or configured_root or SCRIPT_DIR.parent).resolve()
    overview_path = root / "locks" / "guild-overview.lock"
    daily_raw = os.environ.get("XDDQ_COLLECTION_LOCK_FILE", "").strip()
    daily_path = pathlib.Path(daily_raw).resolve() if daily_raw else root / "locks" / "daily-collection.lock"
    if overview_path.resolve() == daily_path.resolve():
        raise LockBusy()
    overview_lock = _AdvisoryFileLock(overview_path)
    daily_lock = _AdvisoryFileLock(daily_path)
    overview_lock.acquire()
    try:
        daily_lock.acquire()
    except Exception:
        overview_lock.release()
        raise
    try:
        yield
    finally:
        daily_lock.release()
        overview_lock.release()


def _positive_int(value: Any, label: str) -> int:
    if isinstance(value, bool):
        raise ValueError(label)
    try:
        parsed = int(value)
    except (TypeError, ValueError, OverflowError):
        raise ValueError(label) from None
    if parsed <= 0:
        raise ValueError(label)
    return parsed


def _validated_request(request: Mapping[str, Any]) -> dict[str, Any]:
    if not isinstance(request, Mapping):
        raise ValueError("request")
    activity = str(request.get("activity") or "").strip().lower()
    if activity not in {"wanmeng", "weiyang"}:
        raise ValueError("activity")
    region_id = _positive_int(request.get("regionId"), "regionId")
    union_id = _positive_int(request.get("unionId"), "unionId")
    union_server_id = _positive_int(request.get("unionServerId"), "unionServerId")
    account = request.get("account")
    if not isinstance(account, Mapping):
        raise ValueError("account")
    username = str(account.get("username") or "").strip()
    password = str(account.get("password") or "")
    server_id = _positive_int(account.get("serverId"), "serverId")
    if not username or not password:
        raise ValueError("account credentials")
    return {
        "activity": activity,
        "regionId": region_id,
        "unionId": union_id,
        "unionServerId": union_server_id,
        "account": {"username": username, "password": password, "serverId": server_id},
    }


def _build_session_material(
    request: Mapping[str, Any], *, dependencies: Mapping[str, Any],
) -> tuple[dict[str, Any], dict[str, Any]]:
    context_loader = dependencies.get("sdk_context_loader", channel_login.load_sdk_context)
    channel_login_fn = dependencies.get("channel_login", channel_login.channel_login)
    player_login_fn = dependencies.get("player_login", game_session.post_player_login)
    context_path = dependencies.get("sdk_context_path")
    if context_path is None:
        secrets_root = os.environ.get("XDDQ_SECRETS_ROOT", "").strip()
        context_path = (
            pathlib.Path(secrets_root) / "channel_sdk_context.local.json"
            if secrets_root else channel_login.DEFAULT_CONTEXT_PATH
        )
    context = context_loader(pathlib.Path(context_path), allow_mumu=False)
    channel_material = channel_login_fn(
        account=request["account"]["username"],
        password=request["account"]["password"],
        sdk_context=context,
        timeout=20.0,
    )
    if not isinstance(channel_material, Mapping) or not channel_material.get("ok"):
        raise CollectorError("login_failed", "渠道账号认证未完成。")

    android_id = str(context.get("ue_androidid") or context.get("android_id") or "")
    model = str(context.get("phone_model") or context.get("phone_model_name") or "")
    payload = game_session.build_player_login_payload(
        app_pst=str(channel_material.get("app_pst") or ""),
        uid=str(channel_material.get("uid") or ""),
        uname=str(channel_material.get("uname") or ""),
        client_id=str(channel_material.get("client_id") or context.get("client_id") or ""),
        android_id=android_id,
        model=model,
        package_id=str(context.get("package_id") or "35003001"),
    )
    raw_player_login = player_login_fn(
        request["account"]["serverId"], payload, timeout=15.0,
    )
    normalized = game_session.normalize_player_login_response(raw_player_login)
    artifact = game_session.build_login_artifact(
        region_id=request["regionId"],
        server_id=request["account"]["serverId"],
        parsed=normalized,
        source="guild-overview-memory-only",
    )
    parsed = (artifact.get("results") or [{}])[0].get("parsed") or {}
    if not isinstance(parsed, dict):
        raise CollectorError("login_failed", "游戏登录材料未通过校验。")
    return parsed, context


def _is_owner_context(dependencies: Mapping[str, Any]) -> Any:
    factory = dependencies.get("owner_factory")
    return factory() if callable(factory) else SimpleNamespace(_login_diagnostics=None)


async def _open_session(
    session: Mapping[str, Any], *, dependencies: Mapping[str, Any],
) -> tuple[Any, dict[str, Any], list[bytes], Any, _ProtocolTap]:
    connector = dependencies.get("websocket_connector", wire.websockets.connect)
    captured: list[bytes] = []
    hit_headers: dict[int, int] = {}
    owner = _is_owner_context(dependencies)
    tap = _ProtocolTap(wire, connector, captured, hit_headers)
    try:
        ws, login_response, _safe_frames = await game_ws_session.open_authenticated_websocket(
            tap,
            owner,
            ws_url=str(session["wsAddress"]),
            player_id=int(session["playerId"]),
            token=str(session["token"]),
            language="zh_cn",
            login_timeout=LOGIN_TIMEOUT_SECONDS,
            ping=False,
        )
    except Exception:
        raise CollectorError("wss_login_failed", "WSS登录未完成。") from None
    if hit_headers.get(wire.R_PLAYER_LOGIN) != int(session["playerId"]):
        try:
            await game_ws_session.close_game_websocket(ws, owner)
        finally:
            raise CollectorError("wss_identity_mismatch", "WSS登录响应会话身份校验未通过。")
    return ws, dict(login_response), captured, owner, tap


async def _collect_success(
    request: Mapping[str, Any], session: Mapping[str, Any], *, dependencies: Mapping[str, Any],
) -> dict[str, Any]:
    ws, login_response, login_wire_frames, owner, tap = await _open_session(session, dependencies=dependencies)
    rate_sleep = dependencies.get("sleep", asyncio.sleep)
    warnings: list[str] = []
    query = ReadOnlyProtocolClient(
        ws, int(session["playerId"]), base_module=tap, sleep=rate_sleep,
    )
    try:
        union_body = wire.payload_union_detail(int(request["unionId"]), int(request["unionServerId"]))
        union_payload = await query.request(
            protocol.UNION_DETAIL_REQ, protocol.UNION_DETAIL_RESP, union_body,
        )
        try:
            union_detail = wire.decode_rsp_union_detail(union_payload)
        except Exception:
            raise CollectorError("identity_unverified", "妖盟归属响应结构不完整。") from None
        ok, identity_reason = protocol.validate_union_identity(
            union_detail,
            expected_union_id=int(request["unionId"]),
            expected_server_id=int(request["unionServerId"]),
            session_player_id=int(session["playerId"]),
        )
        if not ok:
            if identity_reason == "identity_mismatch":
                raise CollectorError("identity_mismatch", "当前登录角色不属于所选妖盟。")
            raise CollectorError("identity_unverified", "未能完整验证当前角色妖盟归属。")

        if request["activity"] == "wanmeng":
            members_payload = await query.request(
                protocol.WANMENG_MEMBERS_REQ,
                protocol.WANMENG_MEMBERS_RESP,
                protocol.build_wanmeng_members_body(),
            )
            try:
                _, members = protocol.parse_wanmeng_members(members_payload)
            except protocol.ResponseRetError:
                raise CollectorError("query_error", "万盟争锋全员查询返回非成功ret，语义未确认。") from None
            except protocol.ProtocolDataError:
                raise CollectorError("query_error", "万盟争锋全员响应结构不完整。") from None
            if not members:
                raise ActivityUnavailable("empty_result", "万盟争锋全员查询成功，但当前没有可展示成员行。")
            try:
                task_payload = await query.request(
                    protocol.WANMENG_TASKS_REQ,
                    protocol.WANMENG_TASKS_RESP,
                    protocol.build_wanmeng_tasks_body(int(request["unionId"])),
                )
                _, tasks = protocol.parse_wanmeng_tasks(task_payload)
            except protocol.ResponseRetError:
                raise CollectorError("query_error", "万盟争锋盟级任务查询返回非成功ret，语义未确认。") from None
            except protocol.ProtocolDataError:
                raise CollectorError("query_error", "万盟争锋盟级任务响应结构不完整。") from None
            except CollectorError:
                raise
            try:
                tables = protocol.build_wanmeng_tables(
                    members, tasks, union_id=int(request["unionId"]),
                )
            except protocol.EmptyResultError:
                raise ActivityUnavailable("empty_result", "万盟争锋响应无可用成员数据。") from None
            except protocol.ProtocolDataError as exc:
                if "target union absent" in str(exc):
                    raise CollectorError("identity_mismatch", "全员积分响应中没有所选妖盟ID。") from None
                raise CollectorError("query_error", "万盟争锋响应无法匹配本盟与单一对手。") from None
            warnings.extend([
                "万盟争锋数据来自本次只读响应；f6字段语义未知且未展示。",
                "逐成员逐任务完成状态无可验证只读字段，未构造该数据。",
            ])
            snapshot = _snapshot(request, tables, warnings)
            return {"status": "success", "code": "ok", "snapshot": snapshot, "warnings": warnings}

        resolver = dependencies.get("activity_id_resolver", protocol.discover_weiyang_activity_id)
        def resolve_current_activity() -> int | None:
            try:
                return resolver(
                    login_response,
                    login_wire_frames,
                    union_id=int(request["unionId"]),
                    server_id=int(request["account"]["serverId"]),
                    expected_player_id=int(session["playerId"]),
                )
            except Exception:
                return None

        activity_id = resolve_current_activity()
        if activity_id is None:
            passive_wait = dependencies.get("passive_activity_wait_seconds", PASSIVE_ACTIVITY_WAIT_SECONDS)
            await tap.capture_passively(ws, float(passive_wait))
            activity_id = resolve_current_activity()
        if isinstance(activity_id, bool) or not isinstance(activity_id, int) or activity_id <= 0:
            raise ActivityUnavailable(
                "activity_id_unavailable",
                "未能从当前登录实时证据发现未央仙境活动实例ID；拒绝使用历史活动ID。",
            )

        send_payload = await query.request(
            protocol.WEIYANG_RECORD_REQ,
            protocol.WEIYANG_RECORD_RESP,
            protocol.build_weiyang_record_body(activity_id, 1),
        )
        receive_payload = await query.request(
            protocol.WEIYANG_RECORD_REQ,
            protocol.WEIYANG_RECORD_RESP,
            protocol.build_weiyang_record_body(activity_id, 2),
        )
        score_payload = await query.request(
            protocol.WEIYANG_UNION_SCORE_REQ,
            protocol.WEIYANG_UNION_SCORE_RESP,
            protocol.build_weiyang_union_score_body(activity_id, int(request["unionId"])),
        )
        try:
            _, send_rows, unknown_send_items = protocol.parse_weiyang_bonus_records(send_payload)
            _, receive_rows, unknown_receive_items = protocol.parse_weiyang_bonus_records(receive_payload)
            _, score_rows = protocol.parse_weiyang_union_scores(score_payload)
        except protocol.ResponseRetError:
            raise CollectorError("query_error", "未央仙境只读查询返回非成功ret，未知ret语义未作推断。") from None
        except protocol.ProtocolDataError:
            raise CollectorError("query_error", "未央仙境响应结构不完整。") from None
        if not send_rows or not receive_rows:
            warnings.append("发放或领取页本次ret为0但没有记录；按成功空页显示，不据此推断活动未开放。")
        if not score_rows:
            warnings.append("未央成员积分响应为空，表中玩家ID留空。")
        tables, table_warnings = protocol.build_weiyang_tables(send_rows, receive_rows, score_rows)
        warnings.extend(table_warnings)
        unknown_items = unknown_send_items | unknown_receive_items
        if unknown_items:
            warnings.append("记录包含未纳入已知三档灵羽石口径的道具字段；成长值未计算这些字段。")
        snapshot = _snapshot(request, tables, warnings)
        return {"status": "success", "code": "ok", "snapshot": snapshot, "warnings": warnings}
    finally:
        await game_ws_session.close_game_websocket(ws, owner)


def _snapshot(
    request: Mapping[str, Any], tables: list[dict[str, Any]], warnings: list[str],
) -> dict[str, Any]:
    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    return {
        "activity": str(request["activity"]),
        "regionId": str(int(request["regionId"])),
        "unionId": str(int(request["unionId"])),
        "queriedAt": now,
        "roundId": None,
        "roundLabel": "本次查询快照（轮次未提供）",
        "tables": tables,
        "warnings": list(warnings),
    }


def _response(status: str, code: str, warnings: list[str], snapshot: dict[str, Any] | None = None) -> dict[str, Any]:
    result: dict[str, Any] = {"status": status, "code": code, "warnings": warnings}
    if snapshot is not None:
        result["snapshot"] = snapshot
    return result


async def collect_guild_overview(
    raw_request: Mapping[str, Any], *, dependencies: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Collect one account/one union/one activity exactly once, no retries."""
    deps = dict(dependencies or {})
    try:
        request = _validated_request(raw_request)
    except Exception:
        return _response("error", "invalid_request", ["请求参数不完整或格式无效。"])

    lock_factory = deps.get("lock_factory", query_locks)
    try:
        lock_context = lock_factory()
        with lock_context:
            try:
                session, _context = _build_session_material(request, dependencies=deps)
            except CollectorError as exc:
                return _response("error", exc.code, [exc.warning])
            except Exception:
                return _response("error", "login_failed", ["账号认证或游戏登录未完成。"])
            try:
                return await _collect_success(request, session, dependencies=deps)
            except ActivityUnavailable as exc:
                return _response("unavailable", exc.code, [exc.warning])
            except CollectorError as exc:
                return _response("error", exc.code, [exc.warning])
            except protocol.ReadOnlyViolation:
                return _response("error", "read_only_violation", ["请求被只读协议白名单拒绝。"])
            except protocol.ResponseRetError:
                return _response("error", "query_error", ["只读查询返回未知非成功ret，未推断活动状态。"])
            except protocol.ProtocolDataError:
                return _response("error", "query_error", ["只读查询响应结构不完整。"])
            except Exception:
                return _response("error", "query_error", ["只读查询未完成；敏感细节已隐藏。"])
    except LockBusy:
        return _response("unavailable", "collection_busy", ["妖盟概览或每日采集正在运行，本次查询未启动。"])
    except Exception:
        return _response("error", "collector_unavailable", ["采集器暂不可用；敏感细节已隐藏。"])


def main() -> int:
    try:
        raw = sys.stdin.read()
        request = json.loads(raw)
        if not isinstance(request, dict):
            raise ValueError("request")
    except Exception:
        result = _response("error", "invalid_request", ["stdin请求不是有效JSON对象。"])
    else:
        result = asyncio.run(collect_guild_overview(request))
    sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
