# -*- coding: utf-8 -*-
"""只读 WarSeason WSS client used by the Guixu admin collector.

This module intentionally does not contain a default group/alliance ID and
does not save wire frames. The group is learned from the 17500 login push and
all subsequent request bodies are built from that live value.
"""
from __future__ import annotations

import argparse
import asyncio
import collections
import importlib.util
import os
import pathlib
import re
import sys
import time
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Callable, Optional


SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
PROJECT_RUNTIME = SCRIPT_DIR.parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import login_diagnostics as diagnostics


def runtime_root() -> pathlib.Path:
    configured = os.environ.get("XDDQ_RUNTIME_ROOT", "").strip()
    return pathlib.Path(configured).expanduser() if configured else PROJECT_RUNTIME


def outputs_root() -> pathlib.Path:
    configured = os.environ.get("XDDQ_OUTPUTS_ROOT", "").strip()
    return pathlib.Path(configured).expanduser() if configured else runtime_root() / "outputs"


def _load_sibling(name: str, filename: str) -> Any:
    path = SCRIPT_DIR / filename
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError("collector dependency is unavailable")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


base = _load_sibling("direct_union_detail_ws_guixu_runtime", "direct_union_detail_ws.py")
refresh_module = _load_sibling(
    "refresh_login_material_for_guixu_runtime", "refresh_login_material_from_credentials.py"
)
mumu_module = _load_sibling("capture_mumu_login_for_guixu_runtime", "capture_mumu_login_material.py")


class GuixuError(RuntimeError):
    """Safe, user-facing collector error without protocol or credential details."""


class LoginMaterialError(GuixuError):
    pass


class TransportError(GuixuError):
    pass


class ProtocolError(GuixuError):
    pass


class NonParticipantError(GuixuError):
    pass


class GroupMismatchError(GuixuError):
    pass


class ResponseRejected(GuixuError):
    pass


class PartialCollectionError(ProtocolError):
    """The protocol was readable, but a complete 16-alliance result is absent."""


@dataclass(frozen=True, repr=False)
class LoginMaterial:
    player_id: int
    token: str = field(repr=False)
    ws_url: str = field(repr=False)
    _material_path: Optional[pathlib.Path] = field(default=None, repr=False, compare=False)
    _diagnostics: Any = field(default=None, repr=False, compare=False)

    def __repr__(self) -> str:
        return f"LoginMaterial(player_id={self.player_id}, token=<redacted>, ws_url=<redacted>)"


@dataclass(frozen=True)
class GroupSnapshot:
    group_id: int
    joined: bool


def resolve_login_material(source: str, account_id: str = "") -> LoginMaterial:
    """Refresh through the existing account pool or capture the current MuMu session.

    The resolved filesystem path and all login fields stay in-process; callers
    receive only the values needed by the WSS client and must not serialize them.
    """
    source = str(source or "").strip().lower()
    rt = runtime_root()
    out = outputs_root()
    login_dir = rt / "secrets" / "login_materials"
    material_diagnostics: Any = None
    try:
        if source == "pool":
            account = str(account_id or "").strip()
            if not account:
                raise LoginMaterialError("账号池来源需要 account-id")
            accounts_file = rt / "secrets" / "cross_accounts.local.json"
            existing_account, _accounts = refresh_module.find_account(account, accounts_file)
            try:
                existing_server_id = int(existing_account.get("serverId") or 0)
            except (TypeError, ValueError):
                existing_server_id = 0
            if existing_server_id <= 0:
                raise LoginMaterialError("账号池账号缺少已知 serverId，拒绝服段探测")

            # The existing refresh helper can optionally infer candidate
            # servers from a playerId. For this one-group collector, constrain
            # it to the account's maintained serverId and disable range probes.
            old_candidates = refresh_module.candidate_server_ids
            refresh_module.candidate_server_ids = lambda *_a, **_kw: [existing_server_id]
            try:
                result = refresh_module.refresh_account_login_material(
                    account,
                    accounts_file=accounts_file,
                    private_csv=rt / "secrets" / "cross_accounts.private.csv",
                    context_path=rt / "secrets" / "channel_sdk_context.local.json",
                    device_profiles_path=rt / "secrets" / "device_profiles.private.json",
                    network_profiles_path=rt / "secrets" / "network_profiles.private.json",
                    output_dir=login_dir,
                    jobs_dir=out / "collection_jobs",
                    allow_mumu_context=False,
                    explicit_server_id=existing_server_id,
                    probe_range=False,
                    max_probe=1,
                    job_id="",
                )
            finally:
                refresh_module.candidate_server_ids = old_candidates
            if isinstance(result, dict):
                material_diagnostics = diagnostics.sanitize_diagnostics(result.get("loginDiagnostics"))
            if not isinstance(result, dict) or not result.get("ok") or not result.get("loginMaterialPath"):
                failure = material_diagnostics.get("lastFailure", {})
                if failure and failure.get("phase") in diagnostics.PHASES and failure.get("status") in diagnostics.FAILURES:
                    raise diagnostics.LoginStageError(
                        failure["phase"], failure["status"], failure.get("code"),
                        "账号池登录材料刷新失败", http_status=failure.get("httpStatus"),
                    )
                raise LoginMaterialError("账号池登录材料刷新失败")
            material_path = pathlib.Path(str(result["loginMaterialPath"]))
        elif source == "mumu":
            if account_id:
                raise LoginMaterialError("MuMu 来源不能指定账号池 account-id")
            # The shared capture helper uses module constants rather than the
            # runtime-root helper, so redirect only its artifact destinations.
            mumu_module.ROOT = rt
            mumu_module.SECRETS_DIR = login_dir
            mumu_module.OUTPUT_DIR = out / "login_captures"
            region_id = int(os.environ.get("XDDQ_MUMU_REGION_ID", "0") or 0)
            capture_args = argparse.Namespace(
                region_id=region_id,
                adb="",
                serial="",
                server_id=0,
                uid="",
                uname="",
                package_id="35003001",
                timeout=15,
            )
            captured = mumu_module.capture(capture_args)
            material_path = pathlib.Path(captured.login_material_path)
            material_diagnostics = diagnostics.mark_stage(None, "material", "ready")
        else:
            raise LoginMaterialError("未知登录来源")

        material = base.load_login_material(material_path)
        player_id = int(material["playerId"])
        token = str(material["token"])
        ws_url = str(material["wsAddress"])
        if player_id <= 0 or not token or not ws_url:
            raise LoginMaterialError("登录材料不完整")
        if not material_diagnostics or not material_diagnostics.get("stages", {}).get("material"):
            material_diagnostics = diagnostics.mark_stage(material_diagnostics, "material", "ready")
        return LoginMaterial(
            player_id=player_id,
            token=token,
            ws_url=ws_url,
            _material_path=material_path,
            _diagnostics=diagnostics.sanitize_diagnostics(material_diagnostics),
        )
    except diagnostics.LoginStageError:
        # Preserve typed channel/player-login/storage classifications from
        # material refresh helpers rather than flattening them to one error.
        raise
    except GuixuError:
        raise
    except Exception:
        # Never surface helper exception strings: they can contain a private
        # path, WSS URL, token, SDK response, or ADB output.
        raise LoginMaterialError("登录材料准备失败；敏感细节已隐藏") from None


MAX_DECODE_DEPTH = 8
_TEXT_RE = re.compile(r"^[\t\n\r\x20-\x7e\u00a0-\ud7ff\ue000-\uffff\U00010000-\U0010ffff]+$")


def decode_bytes_value(raw: bytes, depth: int) -> Any:
    if not raw:
        return ""
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        text = None
    if text is not None and text and "\x00" not in text and _TEXT_RE.match(text):
        return text
    if depth < MAX_DECODE_DEPTH:
        try:
            fields = base.read_fields(raw)
        except Exception:
            fields = []
        if fields and all(1 <= f.no < (1 << 29) for f in fields):
            return decode_generic(raw, depth + 1)
    return "0x" + raw.hex()


def decode_generic(buf: bytes, depth: int = 0) -> dict[str, Any]:
    """Decode protobuf wire fields to fN keys; repeated values remain ordered."""
    buckets: dict[int, list[Any]] = {}
    for f in base.read_fields(buf):
        if f.wire in (0, 1, 5):
            value: Any = int(f.value)
        elif f.wire == 2:
            value = decode_bytes_value(f.value, depth)
        else:
            raise ProtocolError("WarSeason 响应包含不支持的 wire 类型")
        buckets.setdefault(f.no, []).append(value)
    return {f"f{no}": values[0] if len(values) == 1 else values for no, values in buckets.items()}


def extract_ret(decoded: Any) -> Optional[int]:
    value = decoded.get("f1") if isinstance(decoded, dict) else None
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def normalized_name(value: Any) -> str:
    return unicodedata.normalize("NFC", str(value or "").strip())


def _positive_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    text = str(value or "").strip()
    if not re.fullmatch(r"[0-9]+", text):
        return None
    parsed = int(text)
    return parsed if parsed > 0 else None


def extract_group_snapshot(decoded: dict[str, Any]) -> GroupSnapshot:
    group_id = parse_exact_nonnegative_int(decoded.get("f1"))
    joined_value = decoded.get("f6")
    if (
        group_id is None
        or not isinstance(joined_value, int)
        or isinstance(joined_value, bool)
        or joined_value not in (0, 1)
    ):
        raise ProtocolError("归墟分组推送缺少 groupId/joined 字段")
    joined = joined_value == 1
    if joined and group_id <= 0:
        raise ProtocolError("已参赛会话的 groupId 无效")
    return GroupSnapshot(group_id=group_id, joined=joined)


def extract_enter_names(decoded: dict[str, Any]) -> list[str]:
    entries = decoded.get("f8")
    if not isinstance(entries, list):
        raise ProtocolError("17501 未返回可识别的妖盟名称列表")
    names: list[str] = []
    for entry in entries:
        if not isinstance(entry, dict):
            raise ProtocolError("17501 妖盟名称条目格式无效")
        name = normalized_name(entry.get("f1"))
        if not name:
            raise ProtocolError("17501 妖盟名称为空")
        names.append(name)
    return names


def extract_map_alliances(decoded: dict[str, Any]) -> list[dict[str, Any]]:
    entries = decoded.get("f6")
    if not isinstance(entries, list):
        raise ProtocolError("17503 未返回可识别的妖盟列表")
    alliances: list[dict[str, Any]] = []
    for entry in entries:
        if not isinstance(entry, dict):
            raise ProtocolError("17503 妖盟条目格式无效")
        union_id = _positive_int(entry.get("f1"))
        name = normalized_name(entry.get("f3"))
        if union_id is None or not name:
            raise ProtocolError("17503 妖盟 unionId/name 无效")
        alliances.append({"unionId": union_id, "name": name})
    return alliances


def validate_discovered_alliances(
    enter_names: list[str], alliances: list[dict[str, Any]], expected_count: int = 16
) -> list[dict[str, Any]]:
    """Require an exact, duplicate-free 16-alliance match across 17501/17503."""
    if len(enter_names) != expected_count or len(alliances) != expected_count:
        raise PartialCollectionError("归墟妖盟数量不足或异常，未满足完整 16 盟")
    ids = [item["unionId"] for item in alliances]
    names = [item["name"] for item in alliances]
    if len(set(ids)) != expected_count:
        raise PartialCollectionError("17503 妖盟 ID 存在重复")
    if collections.Counter(enter_names) != collections.Counter(names):
        raise PartialCollectionError("17501 与 17503 妖盟名单不一致，拒绝跨分组混采")
    return alliances


def parse_member_rows(decoded: dict[str, Any]) -> list[dict[str, Any]]:
    entries = decoded.get("f3")
    if isinstance(entries, dict):
        entries = [entries]
    if not isinstance(entries, list) or not entries:
        raise PartialCollectionError("217575 未返回有效的全盟 memberDetailList")
    rows: list[dict[str, Any]] = []
    seen: set[int] = set()
    for item in entries:
        if not isinstance(item, dict) or not isinstance(item.get("f1"), dict):
            raise ProtocolError("217575 成员条目格式无效")
        player = item["f1"]
        player_id = _positive_int(player.get("f1"))
        name = str(player.get("f3") or "").strip()
        fight_value = parse_exact_nonnegative_int(player.get("f5"))
        if player_id is None or not name or fight_value is None:
            raise ProtocolError("217575 成员 playerId/name/fightValue 无效")
        if player_id in seen:
            raise PartialCollectionError("217575 成员 playerId 重复")
        seen.add(player_id)
        rows.append({
            "playerId": player_id,
            "nickName": name,
            "fightValue": fight_value,
            "exp": parse_optional_nonnegative_int(item.get("f3")),
            "exploit": parse_optional_nonnegative_int(item.get("f6")),
            "position": parse_optional_nonnegative_int(item.get("f5")),
            "isCommander": parse_optional_nonnegative_int(item.get("f4")),
            "serverId": parse_optional_nonnegative_int(player.get("f8")),
            "region": str(player.get("f11") or "").strip() or None,
        })
    return rows


def parse_exact_nonnegative_int(value: Any) -> Optional[int]:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value >= 0 else None
    text = str(value or "").strip()
    if not re.fullmatch(r"[0-9]+", text):
        return None
    return int(text)


def parse_optional_nonnegative_int(value: Any) -> Optional[int]:
    if value is None:
        return None
    return parse_exact_nonnegative_int(value)


def parse_simple_body(decoded: dict[str, Any]) -> dict[str, Any]:
    """Map 217517's common body data without converting missing fields to zero."""
    body = decoded.get("f2") if isinstance(decoded.get("f2"), dict) else {}
    body_list = body.get("f1")
    body_powers: list[str] = []
    if isinstance(body_list, dict):
        body_list = [body_list]
    if isinstance(body_list, list):
        for item in body_list:
            if not isinstance(item, dict):
                continue
            power = item.get("f3")
            parsed = parse_exact_nonnegative_int(power)
            if parsed is not None:
                body_powers.append(str(parsed))
    return {
        "reviveItemNum": parse_optional_nonnegative_int(body.get("f4")),
        "reviveCount": parse_optional_nonnegative_int(body.get("f2")),
        "freeReviveCount": parse_optional_nonnegative_int(body.get("f3")),
        "seasonExp": parse_optional_nonnegative_int(body.get("f5")),
        "bodyFightValues": body_powers,
    }


def _is_transport_exception(exc: BaseException) -> bool:
    if isinstance(exc, (TransportError, TimeoutError, asyncio.TimeoutError, ConnectionError, OSError)):
        return True
    try:
        return isinstance(exc, base.websockets.exceptions.ConnectionClosed)
    except Exception:
        return False


def _websocket_handshake_http_status(exc: BaseException) -> int | None:
    """Extract only a valid HTTP status from a websocket handshake error."""
    response = getattr(exc, "response", None)
    status = getattr(response, "status_code", None)
    if status is None:
        status = getattr(exc, "status_code", None)
    return status if type(status) is int and 100 <= status <= 599 else None


class WarSeasonClient:
    """Serial request client that caches 17500 even when it arrives pre-login."""

    PLAYER_LOGIN_REQ = 20001
    PLAYER_LOGIN_RESP = 1
    GROUP_PUSH = 17500
    ENTER_REQ = 217501
    ENTER_RESP = 17501
    MAP_REQ = 217503
    MAP_RESP = 17503
    MEMBER_REQ = 217575
    MEMBER_RESP = 17575
    SIMPLE_BODY_REQ = 217517
    SIMPLE_BODY_RESP = 17517
    PING_WAIT = 1.0

    def __init__(
        self,
        login: LoginMaterial,
        *,
        login_timeout: float = 12.0,
        group_timeout: float = 8.0,
        request_timeout: float = 15.0,
        throttle_seconds: float = 0.12,
        max_transport_attempts: int = 3,
        sleep: Callable[[float], Any] = asyncio.sleep,
        diagnostics_owner: Any = None,
    ) -> None:
        self.login = login
        self.login_timeout = login_timeout
        self.group_timeout = group_timeout
        self.request_timeout = request_timeout
        self.throttle_seconds = max(0.0, throttle_seconds)
        self.max_transport_attempts = max(1, min(3, int(max_transport_attempts)))
        self.sleep = sleep
        self.ws: Any = None
        self.group: Optional[GroupSnapshot] = None
        self.expected_group_id: Optional[int] = None
        self.enter_names: list[str] = []
        self.discovered_alliances: list[dict[str, Any]] = []
        self._last_request_time = 0.0
        self._diagnostics_owner = diagnostics_owner if diagnostics_owner is not None else self
        self._diagnostics_owner._login_diagnostics = diagnostics.sanitize_diagnostics(
            getattr(self._diagnostics_owner, "_login_diagnostics", None)
        )
        self._pending_group_error: Optional[GuixuError] = None

    @property
    def login_diagnostics(self) -> dict[str, Any]:
        return diagnostics.sanitize_diagnostics(
            getattr(self._diagnostics_owner, "_login_diagnostics", None)
        )

    def _record_stage(
        self,
        phase: str,
        status: str,
        *,
        code: Any = None,
        http_status: int | None = None,
    ) -> None:
        diagnostics.record_runtime_stage(
            self._diagnostics_owner, phase, status, code=code, http_status=http_status
        )

    def _record_failure(self, error: BaseException, default_phase: str) -> None:
        details = diagnostics.failure_details(error, default_phase)
        self._record_stage(
            details.get("phase", default_phase),
            details.get("status", "failed"),
            code=details.get("code"),
            http_status=details.get("httpStatus"),
        )

    def _record_business_failure(self, error: BaseException) -> None:
        # Business/group failures are separate evidence from a successful WSS
        # authentication; never demote or replace the wss_login stage.
        if diagnostics.stage(self.login_diagnostics, "wss_login").get("status") != "passed":
            return
        details = diagnostics.failure_details(error, "business")
        self._record_stage(
            "business",
            details.get("status", "failed"),
            code=details.get("code"),
            http_status=details.get("httpStatus"),
        )

    def _defer_group_error(self, error: GuixuError) -> None:
        if self._pending_group_error is None:
            self._pending_group_error = error

    def _raise_pending_group_error(self) -> None:
        error, self._pending_group_error = self._pending_group_error, None
        if error is not None:
            self._record_business_failure(error)
            raise error

    def _observe_group_push(self, player_id: int, payload: bytes) -> None:
        if player_id != self.login.player_id:
            raise ProtocolError("17500 响应头 playerId 与登录会话不一致")
        snapshot = extract_group_snapshot(decode_generic(payload))
        if self.expected_group_id is not None and snapshot.group_id != self.expected_group_id:
            raise GroupMismatchError("重连后归墟 groupId 与本次采集不一致，已停止")
        if self.expected_group_id is None:
            self.expected_group_id = snapshot.group_id
        self.group = snapshot
        if not snapshot.joined:
            raise NonParticipantError("当前登录会话未加入归墟战场")

    async def _recv_target(self, wanted_id: int, timeout: float) -> tuple[int, bytes]:
        if self.ws is None:
            raise TransportError("WSS 会话不可用")
        deadline = asyncio.get_running_loop().time() + max(0.1, timeout)
        while True:
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                raise TimeoutError("WarSeason 响应超时")
            frame = await asyncio.wait_for(self.ws.recv(), timeout=remaining)
            frame_bytes = frame.encode("utf-8") if isinstance(frame, str) else bytes(frame)
            try:
                packets = list(base.split_packets(frame_bytes))
            except Exception:
                raise ProtocolError("WSS 返回无效协议帧") from None
            target: Optional[tuple[int, bytes]] = None
            for msg_id, header_player_id, payload, _full in packets:
                if msg_id == self.GROUP_PUSH:
                    try:
                        self._observe_group_push(header_player_id, payload)
                    except GuixuError as exc:
                        # Keep parsing this custom grouped receive: a valid
                        # login response may share the frame with a bad push.
                        self._defer_group_error(exc)
                if msg_id == wanted_id and target is None:
                    target = (header_player_id, payload)
            if target is not None:
                return target

    async def _wait_for_group(self, timeout: float) -> GroupSnapshot:
        if self.group is not None:
            self._raise_pending_group_error()
            return self.group
        if self.ws is None:
            raise TransportError("WSS 会话不可用")
        deadline = asyncio.get_running_loop().time() + max(0.1, timeout)
        while self.group is None:
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                self._raise_pending_group_error()
                raise TimeoutError("归墟分组推送超时")
            try:
                frame = await asyncio.wait_for(self.ws.recv(), timeout=remaining)
            except (TimeoutError, asyncio.TimeoutError):
                self._raise_pending_group_error()
                raise
            frame_bytes = frame.encode("utf-8") if isinstance(frame, str) else bytes(frame)
            try:
                packets = list(base.split_packets(frame_bytes))
            except Exception:
                raise ProtocolError("WSS 返回无效协议帧") from None
            for msg_id, header_player_id, payload, _full in packets:
                if msg_id == self.GROUP_PUSH:
                    try:
                        self._observe_group_push(header_player_id, payload)
                    except GuixuError as exc:
                        self._defer_group_error(exc)
        self._raise_pending_group_error()
        assert self.group is not None
        return self.group

    async def _connect_once(self) -> GroupSnapshot:
        self.group = None
        self._pending_group_error = None
        self._record_stage("wss_connect", "checking")
        try:
            self.ws = await base.websockets.connect(
                self.login.ws_url,
                max_size=None,
                ping_interval=None,
                close_timeout=2,
            )
            self._record_stage("wss_connect", "passed")
            self._record_stage("wss_login", "checking")
            await self.ws.send(
                base.build_packet(
                    self.PLAYER_LOGIN_REQ,
                    self.login.player_id,
                    base.payload_login(self.login.token, "zh_cn", 0),
                )
            )
            try:
                header_player_id, payload = await self._recv_target(self.PLAYER_LOGIN_RESP, self.login_timeout)
            except (TimeoutError, asyncio.TimeoutError):
                self._record_stage("wss_login", "no_response")
                raise
            if header_player_id != self.login.player_id:
                self._record_stage("wss_login", "invalid_response")
                raise ProtocolError("登录响应头 playerId 与登录会话不一致")
            try:
                login_response = base.decode_rsp_login(payload)
            except Exception:
                self._record_stage("wss_login", "invalid_response")
                raise ProtocolError("WSS 登录响应解析失败") from None
            try:
                diagnostics.validate_wss_login_response(login_response)
            except diagnostics.LoginStageError as exc:
                self._record_stage(
                    exc.phase,
                    exc.status,
                    code=exc.numeric_code,
                    http_status=exc.http_status,
                )
                # Keep the established public connector contract.
                raise ResponseRejected("WSS 登录响应未通过认证校验") from None
            self._record_stage("wss_login", "passed", code=0)
            self._raise_pending_group_error()
            await self.ws.send(
                base.build_packet(base.S_PLAYER_PING, self.login.player_id, b"")
            )
            try:
                ping_player_id, _ping_payload = await self._recv_target(
                    base.R_PLAYER_PING, self.PING_WAIT
                )
            except TimeoutError:
                # The researched client treats the ping reply as best-effort.
                # _recv_target still processes and caches any 17500 pushes
                # received while waiting, so an early group cannot be lost.
                pass
            else:
                if ping_player_id != self.login.player_id:
                    raise ProtocolError("心跳响应头 playerId 与登录会话不一致")
            self._raise_pending_group_error()
            group = await self._wait_for_group(self.group_timeout)
            self._record_stage("business", "passed")
            return group
        except GuixuError as exc:
            if diagnostics.stage(self.login_diagnostics, "wss_login").get("status") == "checking":
                self._record_stage("wss_login", "invalid_response")
            else:
                self._record_business_failure(exc)
            await self.close()
            raise
        except asyncio.CancelledError:
            # Cancellation is not authentication success or a protocol result,
            # but the direct socket still must not leak on task cancellation.
            await self.close()
            raise
        except Exception as exc:
            if self.ws is None:
                http_status = _websocket_handshake_http_status(exc)
                if http_status is None:
                    self._record_failure(exc, "wss_connect")
                else:
                    status = "rejected" if 400 <= http_status < 500 else "network_error"
                    self._record_stage("wss_connect", status, http_status=http_status)
            elif diagnostics.stage(self.login_diagnostics, "wss_login").get("status") == "checking":
                status = "network_error" if _is_transport_exception(exc) else "invalid_response"
                if isinstance(exc, (TimeoutError, asyncio.TimeoutError)):
                    status = "no_response"
                self._record_stage("wss_login", status)
            else:
                self._record_business_failure(exc)
            await self.close()
            if _is_transport_exception(exc):
                raise TransportError("WSS 登录或分组发现失败") from None
            raise ProtocolError("WSS 登录或分组协议解析失败") from None

    async def connect(self) -> GroupSnapshot:
        """Establish a WSS login with a bounded, direct-only retry budget."""
        for attempt in range(self.max_transport_attempts):
            try:
                return await self._connect_once()
            except Exception as exc:
                await self.close()
                if not _is_transport_exception(exc):
                    raise
                if attempt + 1 >= self.max_transport_attempts:
                    raise TransportError("WSS 登录连续无进展，已达到有限重试上限") from None
        raise TransportError("WSS 登录失败") from None

    async def _request_once(self, request_id: int, response_id: int, body: bytes) -> dict[str, Any]:
        if self.ws is None:
            raise TransportError("WSS 会话不可用")
        if self.group is None or self.expected_group_id is None:
            raise ProtocolError("请求前缺少实时归墟 groupId")
        if self.throttle_seconds:
            elapsed = time.monotonic() - self._last_request_time
            if elapsed < self.throttle_seconds:
                await self.sleep(self.throttle_seconds - elapsed)
        self._last_request_time = time.monotonic()
        try:
            await self.ws.send(base.build_packet(request_id, self.login.player_id, body))
            header_player_id, payload = await self._recv_target(response_id, self.request_timeout)
            self._raise_pending_group_error()
            if header_player_id != self.login.player_id:
                raise ProtocolError("WarSeason 响应头 playerId 与登录会话不一致")
            decoded = decode_generic(payload)
            ret = extract_ret(decoded)
            if ret != 0:
                self._record_stage(
                    "business",
                    "invalid_response" if ret is None else "rejected",
                    code=ret,
                )
                raise ResponseRejected("WarSeason 响应 ret 缺失或非 0")
            self._record_stage("business", "passed")
            return decoded
        except GuixuError as exc:
            if not isinstance(exc, ResponseRejected):
                self._record_business_failure(exc)
            raise
        except Exception as exc:
            self._record_business_failure(exc)
            raise

    async def request(self, request_id: int, response_id: int, body: bytes) -> dict[str, Any]:
        attempts = 0
        while attempts < self.max_transport_attempts:
            if self.ws is None:
                try:
                    await self._connect_once()
                except Exception as exc:
                    if not _is_transport_exception(exc):
                        raise
                    attempts += 1
                    continue
            try:
                return await self._request_once(request_id, response_id, body)
            except Exception as exc:
                if not _is_transport_exception(exc):
                    raise
                attempts += 1
                await self.close()
        raise TransportError("连续请求无响应，已达到有限重试上限") from None

    def group_field(self) -> bytes:
        if self.expected_group_id is None:
            raise ProtocolError("尚未发现实时归墟 groupId")
        return base.enc_int(1, self.expected_group_id)

    async def discover(self) -> list[dict[str, Any]]:
        enter = await self.request(self.ENTER_REQ, self.ENTER_RESP, self.group_field())
        self.enter_names = extract_enter_names(enter)
        map_response = await self.request(self.MAP_REQ, self.MAP_RESP, self.group_field())
        self.discovered_alliances = extract_map_alliances(map_response)
        return validate_discovered_alliances(self.enter_names, self.discovered_alliances)

    async def fetch_members(self, union_id: int) -> list[dict[str, Any]]:
        if self.expected_group_id is None:
            raise ProtocolError("尚未发现实时归墟 groupId")
        body = self.group_field() + base.enc_int(2, int(union_id)) + base.enc_int(3, 1)
        response = await self.request(self.MEMBER_REQ, self.MEMBER_RESP, body)
        return parse_member_rows(response)

    async def fetch_simple_body(self, player_id: int) -> dict[str, Any]:
        if self.expected_group_id is None:
            raise ProtocolError("尚未发现实时归墟 groupId")
        body = self.group_field() + base.enc_int(2, int(player_id))
        response = await self.request(self.SIMPLE_BODY_REQ, self.SIMPLE_BODY_RESP, body)
        return parse_simple_body(response)

    async def close(self) -> None:
        ws, self.ws = self.ws, None
        if ws is not None:
            try:
                await ws.close()
            except Exception:
                pass
        self._record_stage("connection", "closed")
