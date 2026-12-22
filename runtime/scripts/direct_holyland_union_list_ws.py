# -*- coding: utf-8 -*-
"""
直连 WSS 获取“九幽争霸 / HolyLand”妖盟列表与本盟参与名单。

已确认协议：
  S_HOLY_LAND_BASE_INFO_LOAD        = 209501 -> R=9501
  S_HOLY_LAND_GROUP                 = 209502 -> R=9502
  S_HOLY_LAND_UNION_GET_MEMBER_LIST = 209503 -> R=9503
  S_HOLY_LAND_UNION_RANK_LIST       = 209517 -> R=9517
  S_HOLY_LAND_ALL_JOIN_SERVER       = 209519 -> R=9519

默认读取：
  outputs/current_account_server_probe_latest.secrets.json

默认输出：
  outputs/jiuyou_union_list_YYYYMMDD_HHMMSS.json/csv
  outputs/jiuyou_union_list_latest.json/csv
  outputs/jiuyou_union_rank_latest.csv
  outputs/jiuyou_join_member_list_latest.csv

注意：不在 stdout 打印 token。
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import importlib.util
import json
import inspect
import pathlib
import re
import sys
import time
from urllib.parse import quote
from typing import Any, Dict, List, Optional, Tuple
from contextlib import nullcontext
from account_task_lock import storage_lock
from login_diagnostics import (
    LoginStageError, MESSAGES, failure_details, merge_account_evidence,
    record_runtime_stage, sanitize_diagnostics,
)


try:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    sys.stderr.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
except Exception:
    pass


ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "outputs"
BASE_SCRIPT = pathlib.Path(__file__).resolve().with_name("direct_union_detail_ws.py")
REFRESH_SCRIPT = pathlib.Path(__file__).resolve().with_name("refresh_login_material_from_credentials.py")
SCRIPT_DIR = pathlib.Path(__file__).resolve().parent


def _load_module(name: str, path: pathlib.Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


base = _load_module("direct_union_detail_ws_base_for_holyland", BASE_SCRIPT)
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))
import network_profiles
import jiuyou_existing_login_json
refresh_login_material_from_credentials = _load_module(
    "direct_holyland_refresh_login_material", REFRESH_SCRIPT
)


S_HOLY_LAND_BASE_INFO_LOAD = 209501
R_HOLY_LAND_BASE_INFO_LOAD = 9501
S_HOLY_LAND_GROUP = 209502
R_HOLY_LAND_GROUP = 9502
S_HOLY_LAND_UNION_GET_MEMBER_LIST = 209503
R_HOLY_LAND_UNION_GET_MEMBER_LIST = 9503
S_HOLY_LAND_UNION_RANK_LIST = 209517
R_HOLY_LAND_UNION_RANK_LIST = 9517
S_HOLY_LAND_UNION_GROUP_POINT_INFO = 209507
R_HOLY_LAND_UNION_GROUP_POINT_INFO = 9507
S_HOLY_LAND_ALL_JOIN_SERVER = 209519
R_HOLY_LAND_ALL_JOIN_SERVER = 9519


class WebSocketLoginError(LoginStageError):
    """Credential-free, typed failure returned by the WSS login handshake."""

    def __init__(self, reason: str, numeric_ret: Optional[int] = None) -> None:
        if reason not in {
            "login_no_response",
            "session_expired",
            "login_rejected",
        }:
            raise ValueError("Invalid WebSocket login failure reason")
        numeric_ret = numeric_ret if type(numeric_ret) is int else None
        if reason == 'session_expired' and numeric_ret != 30:
            reason = 'login_rejected'
        self.reason = reason
        self.numeric_ret = numeric_ret
        status = ('no_response' if reason == 'login_no_response' else 'expired'
                  if reason == 'session_expired' else 'rejected' if numeric_ret is not None else 'invalid_response')
        super().__init__('wss_login', status, numeric_ret,
                         'WSS 登录未收到响应' if reason == 'login_no_response' else 'WSS 登录响应状态无效'
                         if numeric_ret is None else 'WSS 登录拒绝')


DEFAULT_LOGIN_JSON = None
DEFAULT_ACCOUNTS_FILE = pathlib.Path(
    getattr(refresh_login_material_from_credentials, "ACCOUNTS_FILE", ROOT / "secrets" / "cross_accounts.local.json")
)
DEFAULT_PRIVATE_CSV = pathlib.Path(
    getattr(refresh_login_material_from_credentials, "PRIVATE_CSV", ROOT / "secrets" / "cross_accounts.private.csv")
)
DEFAULT_CONTEXT_JSON = pathlib.Path(
    getattr(refresh_login_material_from_credentials, "CONTEXT_PATH", ROOT / "secrets" / "channel_sdk_context.local.json")
)
DEFAULT_DEVICE_PROFILES_JSON = pathlib.Path(
    getattr(
        refresh_login_material_from_credentials,
        "DEVICE_PROFILES_PATH",
        ROOT / "secrets" / "device_profiles.private.json",
    )
)
DEFAULT_LOGIN_OUTPUT_DIR = pathlib.Path(
    getattr(refresh_login_material_from_credentials, "OUTPUT_DIR", ROOT / "secrets" / "login_materials")
)
DEFAULT_LOGIN_JOBS_DIR = pathlib.Path(
    getattr(refresh_login_material_from_credentials, "JOBS_DIR", ROOT / "outputs" / "collection_jobs")
)
DEFAULT_NETWORK_PROFILES_JSON = pathlib.Path(
    getattr(
        refresh_login_material_from_credentials,
        "NETWORK_PROFILES_PATH",
        ROOT / "secrets" / "network_profiles.private.json",
    )
)

_LOGIN_PATH_CACHE: Dict[Tuple[Any, ...], pathlib.Path] = {}
_SENSITIVE_VALUE_RE = re.compile(
    r"(?is)([\"']?(?:password|pwd|app_pst|token|openid|openId|authorization)[\"']?\s*[:=]\s*)"
    r"(?:[\"'][^\"']*[\"']|[^,\s;&}]+)"
)
_BEARER_RE = re.compile(r"(?i)(\bbearer\s+)[^\s,;]+")


def _redact_error(value: Any, limit: int = 300) -> str:
    """Keep refresh/network diagnostics useful without echoing credential material."""
    text = str(value or "").replace("\r", " ").replace("\n", " ")
    text = _SENSITIVE_VALUE_RE.sub(r"\1***", text)
    text = _BEARER_RE.sub(r"\1***", text)
    return re.sub(r"\s+", " ", text).strip()[:limit]


def clear_login_material_cache() -> None:
    """Clear the process-local account/login path cache (primarily for tests)."""
    _LOGIN_PATH_CACHE.clear()


def _path_from_arg(value: Any, default: pathlib.Path) -> pathlib.Path:
    raw = str(value or "").strip()
    path = pathlib.Path(raw) if raw else pathlib.Path(default)
    if not path.is_absolute():
        path = ROOT / path
    return path


def _arg(args: argparse.Namespace, name: str, default: Any = "") -> Any:
    return getattr(args, name, default)


def _login_source_key(args: argparse.Namespace, account_id: str, login_json: str) -> Tuple[Any, ...]:
    if login_json:
        return ("login-json", str(_path_from_arg(login_json, ROOT)))
    return (
        "account-id",
        account_id,
        str(_path_from_arg(_arg(args, "accounts_file"), DEFAULT_ACCOUNTS_FILE)),
        str(_path_from_arg(_arg(args, "private_csv"), DEFAULT_PRIVATE_CSV)),
        str(_path_from_arg(_arg(args, "context_json"), DEFAULT_CONTEXT_JSON)),
        str(_path_from_arg(_arg(args, "device_profiles_json"), DEFAULT_DEVICE_PROFILES_JSON)),
        str(_path_from_arg(_arg(args, "output_dir"), DEFAULT_LOGIN_OUTPUT_DIR)),
        str(_path_from_arg(_arg(args, "jobs_dir"), DEFAULT_LOGIN_JOBS_DIR)),
        str(_path_from_arg(_arg(args, "network_profiles_json"), DEFAULT_NETWORK_PROFILES_JSON)),
        str(_arg(args, "network_profile_id", "") or "").strip(),
        _intval(_arg(args, "server_id"), 0),
        _intval(_arg(args, "max_probe"), 64),
        bool(_arg(args, "no_probe", False)),
        float(_arg(args, "sdk_timeout", 20) or 20),
        bool(_arg(args, "strict_batch_runtime", False)),
    )


def resolve_login_json(args: argparse.Namespace) -> pathlib.Path:
    """Resolve either an explicit login JSON or a credential-backed account source.

    Batch callers serialize shared catalog writes through account_library_lock,
    while their independent network logins may overlap. Cache the resulting path
    so a caller reconnecting its WSS socket does not repeat the SDK login.
    """
    login_json = str(_arg(args, "login_json", "") or "").strip()
    account_id = str(_arg(args, "account_id", "") or "").strip()
    if bool(login_json) == bool(account_id):
        raise RuntimeError("必须且只能指定一个登录源：--account-id 或 --login-json")

    token_override = str(_arg(args, "token", "") or "").strip()
    if token_override:
        raise RuntimeError("禁止通过命令行传入明文 token；请使用 --account-id 或 --login-json")

    # The all-groups batch can opt into a local-only path. Keep this separate
    # from the regular account-id source: that source intentionally refreshes
    # credentials, while this mode must fail closed on the persisted runtime
    # login material and must never fall through to the refresher.
    if bool(_arg(args, "existing_login_json_only", False)):
        if login_json or not account_id:
            raise RuntimeError("现存登录 JSON 模式必须且只能使用运行态账号编号")
        accounts_file = _path_from_arg(
            _arg(args, "accounts_file"), DEFAULT_ACCOUNTS_FILE
        )
        path, login_material = jiuyou_existing_login_json.resolve_existing_login_material_data(
            account_id,
            accounts_file=accounts_file,
        )
        # The validator returns the exact first usable result it bound to the
        # runtime account. Do not reparse through the legacy loader, whose
        # ret == 0 check also accepts a JSON boolean False.
        setattr(args, "_existing_login_material_payload", login_material)
        return path

    strict_batch_runtime = bool(_arg(args, "strict_batch_runtime", False))

    key = _login_source_key(args, account_id, login_json)
    # The batch's one-shot expired-session recovery must obtain a fresh SDK
    # result rather than reuse a previously resolved account-id path.
    force_refresh = bool(_arg(args, "force_account_login_refresh", False))
    if force_refresh:
        _LOGIN_PATH_CACHE.pop(key, None)
    cached = None if force_refresh else _LOGIN_PATH_CACHE.get(key)
    if cached is not None and cached.is_file():
        return cached

    if login_json:
        path = _path_from_arg(login_json, ROOT)
        if not path.is_file():
            raise RuntimeError(f"登录材料文件不存在：{path}")
        _LOGIN_PATH_CACHE[key] = path
        return path

    try:
        result = refresh_login_material_from_credentials.refresh_account_login_material(
            account_id,
            accounts_file=_path_from_arg(_arg(args, "accounts_file"), DEFAULT_ACCOUNTS_FILE),
            private_csv=_path_from_arg(_arg(args, "private_csv"), DEFAULT_PRIVATE_CSV),
            context_path=_path_from_arg(_arg(args, "context_json"), DEFAULT_CONTEXT_JSON),
            device_profiles_path=_path_from_arg(
                _arg(args, "device_profiles_json"), DEFAULT_DEVICE_PROFILES_JSON
            ),
            output_dir=_path_from_arg(_arg(args, "output_dir"), DEFAULT_LOGIN_OUTPUT_DIR),
            jobs_dir=_path_from_arg(_arg(args, "jobs_dir"), DEFAULT_LOGIN_JOBS_DIR),
            network_profiles_path=_path_from_arg(
                _arg(args, "network_profiles_json"),
                DEFAULT_NETWORK_PROFILES_JSON,
            ),
            network_profile_id=str(_arg(args, "network_profile_id", "") or "").strip(),
            allow_mumu_context=False,
            explicit_server_id=_intval(_arg(args, "server_id"), 0) or None,
            probe_range=not bool(_arg(args, "no_probe", False)),
            max_probe=max(1, _intval(_arg(args, "max_probe"), 64)),
            timeout=float(_arg(args, "sdk_timeout", 20) or 20),
            strict_batch_runtime=strict_batch_runtime,
            **({"account_library_lock": args.account_library_lock}
               if getattr(args, 'account_library_lock', None) is not None else {}),
            **({"cancel_event": args.login_cancel_event}
               if getattr(args, 'login_cancel_event', None) is not None else {}),
        )
    except Exception as exc:
        raise RuntimeError(f"账号登录材料刷新失败：{_redact_error(exc)}") from exc

    if not isinstance(result, dict) or not result.get("ok"):
        if isinstance(result, dict) and result.get('loginDiagnostics'):
            args._login_diagnostics = sanitize_diagnostics(result['loginDiagnostics'])
            detail = args._login_diagnostics.get('lastFailure')
            if detail:
                raise LoginStageError(detail['phase'], detail['status'], detail.get('code'),
                                      f"账号登录材料刷新失败：{MESSAGES[detail['status']]}",
                                      http_status=detail.get('httpStatus'))
        error = result.get("error") if isinstance(result, dict) else "返回结构异常"
        raise RuntimeError(f"账号登录材料刷新失败：{_redact_error(error)}")
    raw_path = result.get("loginMaterialPath")
    if not raw_path:
        raise RuntimeError("账号登录材料刷新成功但未返回登录 JSON 路径")
    path = _path_from_arg(raw_path, ROOT)
    if not path.is_file():
        raise RuntimeError(f"刷新后的登录材料文件不存在：{path}")
    _LOGIN_PATH_CACHE[key] = path
    if force_refresh:
        # Consume the one-shot override now that a fresh account-id result is
        # cached. Any later WSS reconnect on these args reuses that result.
        setattr(args, "force_account_login_refresh", False)
    return path


def add_login_source_arguments(parser: argparse.ArgumentParser) -> argparse.ArgumentParser:
    """Add the shared account/login-json source and refresh override arguments.

    The helper is idempotent and tolerates callers that already added ``--login-json``
    (the batch collector does this). Source exclusivity is enforced by argparse and
    rechecked by :func:`resolve_login_json` for programmatic callers.
    """
    if getattr(parser, "_xddq_login_source_group", None) is not None:
        return parser

    login_action = parser._option_string_actions.get("--login-json")
    if login_action is None:
        source_group = parser.add_mutually_exclusive_group(required=True)
        source_group.add_argument("--login-json", default="", help="已有本机登录材料 JSON")
    else:
        login_action.required = False
        login_action.default = ""
        source_group = parser.add_mutually_exclusive_group(required=True)
        source_group._group_actions.append(login_action)

    account_action = parser._option_string_actions.get("--account-id")
    if account_action is None:
        source_group.add_argument("--account-id", default="", help="私密账号池中的账号 ID（推荐）")
    else:
        account_action.required = False
        source_group._group_actions.append(account_action)

    def add_option(*flags: str, **kwargs: Any) -> None:
        if not any(flag in parser._option_string_actions for flag in flags):
            parser.add_argument(*flags, **kwargs)

    add_option("--accounts-file", default=str(DEFAULT_ACCOUNTS_FILE))
    add_option("--private-csv", default=str(DEFAULT_PRIVATE_CSV))
    add_option("--context-json", "--context-path", dest="context_json", default=str(DEFAULT_CONTEXT_JSON))
    add_option(
        "--device-profiles-json",
        "--device-profiles-path",
        dest="device_profiles_json",
        default=str(DEFAULT_DEVICE_PROFILES_JSON),
    )
    add_option("--output-dir", default=str(DEFAULT_LOGIN_OUTPUT_DIR))
    add_option("--jobs-dir", default=str(DEFAULT_LOGIN_JOBS_DIR))
    add_option(
        "--network-profiles-json",
        default=str(DEFAULT_NETWORK_PROFILES_JSON),
        help="仅用于账号密码刷新；WSS 采集保持直连",
    )
    add_option(
        "--network-profile-id",
        default="",
        help="仅用于账号密码刷新；WSS 采集保持直连",
    )
    add_option("--server-id", type=int, default=0, help="优先尝试的具体区服 ID")
    add_option("--max-probe", type=int, default=64)
    add_option(
        "--no-probe",
        "--no-probe-range",
        dest="no_probe",
        action="store_true",
        default=False,
        help="不遍历账号配置的服段",
    )
    add_option("--sdk-timeout", type=float, default=20, help="账号/渠道 SDK 刷新超时秒数")
    setattr(parser, "_xddq_login_source_group", source_group)
    return parser


def _intval(v: Any, default: int = 0) -> int:
    try:
        return int(v)
    except Exception:
        return default


def decode_player_head(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["playerId"] = int(f.value)
        elif f.no == 2 and f.wire == 0:
            out["serverId"] = int(f.value)
        elif f.no == 3 and f.wire == 0:
            out["headIcon"] = int(f.value)
        elif f.no == 4 and f.wire == 2:
            out["wxHeadUrl"] = base.as_utf8(f.value)
        elif f.no == 5 and f.wire == 0:
            out["equipHeadIconFrame"] = int(f.value)
        else:
            out.setdefault("unknown", []).append(
                {"no": f.no, "wire": f.wire, "len": len(f.value) if isinstance(f.value, bytes) else None}
            )
    return out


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
            out["peakTitleDataRawLen"] = len(f.value)
    return out


def decode_game_type_group(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"groupIdArray": []}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["gameType"] = int(f.value)
        elif f.no == 2 and f.wire == 0:
            out["groupIdArray"].append(int(f.value))
        elif f.no == 2 and f.wire == 2:
            # 兼容 packed repeated int32。
            pos = 0
            while pos < len(f.value):
                v, pos = base.read_varint(f.value, pos)
                out["groupIdArray"].append(int(v))
    return out


def decode_union_name_server(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 2:
            out["unionName"] = base.as_utf8(f.value)
        elif f.no == 2 and f.wire == 0:
            out["serverId"] = int(f.value)
    return out


def decode_base_info(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {
        "gameTypeGroupDataArray": [],
        "top3Union": [],
        "unionServerIdList": [],
        "unknown": [],
    }
    int_fields = {
        1: "ret",
        2: "selfRank",
        3: "group",
        4: "gameType",
        5: "unionId",
        6: "position",
        12: "bigGroup",
        13: "active",
        14: "nextWeekGameType",
        15: "groupType",
    }
    for f in base.read_fields(buf):
        if f.no in int_fields and f.wire == 0:
            out[int_fields[f.no]] = int(f.value)
        elif f.no == 7 and f.wire == 2:
            out["roundSettleInfoRawLen"] = len(f.value)
        elif f.no == 8 and f.wire == 2:
            out["gameTypeGroupDataArray"].append(decode_game_type_group(f.value))
        elif f.no == 10 and f.wire == 2:
            out["top3Union"].append(decode_union_base(f.value))
        elif f.no == 11 and f.wire == 0:
            out["canWorship"] = bool(f.value)
        elif f.no == 16 and f.wire == 2:
            out["unionServerIdList"].append(decode_union_name_server(f.value))
        else:
            out["unknown"].append(
                {"no": f.no, "wire": f.wire, "len": len(f.value) if isinstance(f.value, bytes) else None}
            )
    if not out["unknown"]:
        out.pop("unknown", None)
    return out


def decode_group_union(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["unionId"] = int(f.value)
        elif f.no == 2 and f.wire == 2:
            out["unionName"] = base.as_utf8(f.value)
        elif f.no == 3 and f.wire == 0:
            out["flag"] = int(f.value)
        elif f.no == 4 and f.wire == 2:
            out["masterName"] = base.as_utf8(f.value)
        elif f.no == 5 and f.wire == 0:
            out["rank"] = int(f.value)
        elif f.no == 6 and f.wire == 0:
            out["cityScore"] = int(f.value)
        elif f.no == 7 and f.wire == 0:
            out["serverId"] = int(f.value)
        else:
            out.setdefault("unknown", []).append(
                {"no": f.no, "wire": f.wire, "len": len(f.value) if isinstance(f.value, bytes) else None}
            )
    return out


def decode_group_response(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ret": None, "groupInfo": [], "unknown": []}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["ret"] = int(f.value)
        elif f.no == 2 and f.wire == 2:
            out["groupInfo"].append(decode_group_union(f.value))
        else:
            out["unknown"].append(
                {"no": f.no, "wire": f.wire, "len": len(f.value) if isinstance(f.value, bytes) else None}
            )
    if not out["unknown"]:
        out.pop("unknown", None)
    return out


def decode_rank_union(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["unionRank"] = int(f.value)
        elif f.no == 2 and f.wire == 0:
            out["unionFlag"] = int(f.value)
        elif f.no == 3 and f.wire == 2:
            out["unionName"] = base.as_utf8(f.value)
        elif f.no == 4 and f.wire == 2:
            out["masterName"] = base.as_utf8(f.value)
        elif f.no == 5 and f.wire == 0:
            out["serverId"] = int(f.value)
        elif f.no == 6 and f.wire == 0:
            out["unionScore"] = int(f.value)
        elif f.no == 7 and f.wire == 0:
            out["unionId"] = int(f.value)
    return out


def decode_rank_response(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ret": None, "unionRankDataArray": []}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["ret"] = int(f.value)
        elif f.no == 2 and f.wire == 2:
            out["unionRankDataArray"].append(decode_rank_union(f.value))
    return out


def decode_group_point_entry(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["rank"] = int(f.value)
        elif f.no == 2 and f.wire == 0:
            out["point"] = int(f.value)
        elif f.no == 3 and f.wire == 0:
            out["gameType"] = int(f.value)
        elif f.no == 4 and f.wire == 0:
            out["time"] = int(f.value)
        else:
            out.setdefault("unknown", []).append(
                {"no": f.no, "wire": f.wire, "len": len(f.value) if isinstance(f.value, bytes) else None}
            )
    return out


def decode_group_point_response(buf: bytes) -> Dict[str, Any]:
    """209507: one union's group placement / city score records for this month."""
    out: Dict[str, Any] = {"ret": None, "unionName": "", "info": [], "groupId": None}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["ret"] = int(f.value)
        elif f.no == 2 and f.wire == 2:
            out["unionName"] = base.as_utf8(f.value)
        elif f.no == 3 and f.wire == 2:
            out["info"].append(decode_group_point_entry(f.value))
        elif f.no == 4 and f.wire == 0:
            out["groupId"] = int(f.value)
        else:
            out.setdefault("unknown", []).append(
                {"no": f.no, "wire": f.wire, "len": len(f.value) if isinstance(f.value, bytes) else None}
            )
    return out


def decode_join_member(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 2:
            out["headInfo"] = decode_player_head(f.value)
        elif f.no == 2 and f.wire == 2:
            out["nickname"] = base.as_utf8(f.value)
        elif f.no == 3 and f.wire == 2:
            out["fightValue"] = base.as_utf8(f.value)
        elif f.no == 4 and f.wire == 0:
            out["position"] = int(f.value)
        else:
            out.setdefault("unknown", []).append(
                {"no": f.no, "wire": f.wire, "len": len(f.value) if isinstance(f.value, bytes) else None}
            )
    return out


def decode_member_response(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ret": None, "joinMemberList": []}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["ret"] = int(f.value)
        elif f.no == 2 and f.wire == 2:
            out["joinMemberList"].append(decode_join_member(f.value))
        elif f.no == 3 and f.wire == 0:
            out["unionExp"] = int(f.value)
        else:
            out.setdefault("unknown", []).append(
                {"no": f.no, "wire": f.wire, "len": len(f.value) if isinstance(f.value, bytes) else None}
            )
    return out


def decode_all_join_server(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ret": None, "serverIdArray": []}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["ret"] = int(f.value)
        elif f.no == 2 and f.wire == 0:
            out["serverIdArray"].append(int(f.value))
        elif f.no == 2 and f.wire == 2:
            pos = 0
            while pos < len(f.value):
                v, pos = base.read_varint(f.value, pos)
                out["serverIdArray"].append(int(v))
    return out


def persist_login_evidence(args: argparse.Namespace) -> None:
    """Owner-enabled metadata write; never refresh credentials or touch the CSV."""
    if not getattr(args, 'record_account_diagnostics', False):
        return
    account_id = str(_arg(args, 'account_id', '') or '').strip()
    used_path = str(_arg(args, '_resolved_login_material_path', '') or '').strip()
    if not account_id or not used_path:
        return
    accounts_file = _path_from_arg(_arg(args, 'accounts_file'), DEFAULT_ACCOUNTS_FILE)
    lock = getattr(args, 'account_library_lock', None)
    try:
        with storage_lock(accounts_file.parent), (lock if lock is not None else nullcontext()):
            accounts = refresh_login_material_from_credentials.read_accounts(accounts_file)
            matching = [item for item in accounts if item.get('id') == account_id]
            if len(matching) != 1:
                return
            current = matching[0]
            current_path = str(current.get('loginMaterialPath') or '')
            pointer = pathlib.Path(current_path)
            if not pointer.is_absolute():
                pointer = accounts_file.parent / pointer
            if not current_path or pointer.resolve() != pathlib.Path(used_path).resolve():
                return  # A newer refresh won; never attach old-session evidence to it.
            updated = merge_account_evidence(current, getattr(args, '_login_diagnostics', None))
            if updated.get('loginDiagnostics', {}).get('stages', {}).get('wss_login', {}).get('status') == 'passed':
                updated['tokenStatus'] = 'valid'
            failure = updated.get('loginDiagnostics', {}).get('lastFailure')
            if failure:
                updated['lastError'] = MESSAGES[failure['status']]
                if failure['status'] == 'expired':
                    updated['tokenStatus'] = 'expired'
            elif updated.get('loginDiagnostics', {}).get('stages', {}).get('wss_login', {}).get('status') == 'passed':
                updated['lastError'] = None
            refresh_login_material_from_credentials.write_accounts(
                refresh_login_material_from_credentials.replace_account(accounts, updated), accounts_file,
            )
    except OSError:
        # Preserve auth evidence; this is a local persistence failure, not risk control.
        record_runtime_stage(args, 'account_storage', 'storage_error')


def websocket_proxy(args: argparse.Namespace) -> Optional[str]:
    profiles, bindings = network_profiles.load_network_profiles(
        _path_from_arg(_arg(args, 'network_profiles_json'), DEFAULT_NETWORK_PROFILES_JSON)
    )
    profile = network_profiles.profile_for_account(
        str(_arg(args, 'account_id', '')), profiles, bindings,
        profile_id=str(_arg(args, 'network_profile_id', '')),
    )
    if profile.is_direct:
        return None
    if not profile.enabled or profile.protocol not in {'http', 'https'}:
        raise RuntimeError('Jiuyou WebSocket requires an enabled HTTP/HTTPS proxy profile')
    username, password = profile.credentials()
    authority = f'{quote(username, safe="")}:{quote(password, safe="")}@' if username else ''
    return f'{profile.protocol}://{authority}{profile.host}:{profile.port}'


async def ws_connect_and_login(
    args: argparse.Namespace, *, reuse_authenticated_material: bool = False,
) -> Tuple[Any, int, str, Dict[str, Any], List[Dict[str, Any]]]:
    from game_ws_session import open_authenticated_websocket
    proxy = websocket_proxy(args)
    connect_kwargs = dict(max_size=None, ping_interval=None, close_timeout=2)
    if 'proxy' in inspect.signature(base.websockets.connect).parameters:
        connect_kwargs['proxy'] = proxy
    elif proxy:
        raise RuntimeError('Jiuyou proxy requires websockets >= 15; direct fallback disabled')
    if reuse_authenticated_material:
        # Business-request recovery must use the exact material authenticated
        # by this owner, even if another job replaced the catalog pointer.
        # Never call the SDK/resolver or read a newer material generation.
        login = getattr(args, '_authenticated_login_material', None)
        if not isinstance(login, dict):
            raise LoginStageError('material', 'invalid_response', message='缺少本次已认证的登录材料')
    elif getattr(args, 'async_login_refresh', False):
        # SDK/player login uses blocking urllib. Keep it off the WSS loop so
        # every active account can make progress and stop signals are timely.
        # The batch supplies a shared library-only lock and a per-account
        # cancellation event; no network call holds the catalog write lock.
        refresh = asyncio.create_task(asyncio.to_thread(resolve_login_json, args))
        try:
            login_path = await asyncio.shield(refresh)
        except asyncio.CancelledError:
            cancel_event = getattr(args, 'login_cancel_event', None)
            if cancel_event is not None:
                cancel_event.set()
            # Threads cannot be killed safely. Wait for the bounded current
            # HTTP request to finish before releasing the batch/pool locks.
            # The refresher checks the event before any next probe/write.
            try:
                await asyncio.shield(refresh)
            except Exception:
                pass
            raise
    else:
        login_path = resolve_login_json(args)
    if not reuse_authenticated_material:
        args._resolved_login_material_path = str(login_path)
        if bool(_arg(args, "existing_login_json_only", False)):
            login = getattr(args, "_existing_login_material_payload", None)
            if not isinstance(login, dict):
                raise RuntimeError("现存登录 JSON 校验未返回登录材料")
        else:
            login = base.load_login_material(login_path)
    player_id = int(args.login_player_id or login["playerId"])
    token = str(login["token"])
    ws_url = str(args.ws_url or login["wsAddress"])
    raw_frames: List[Dict[str, Any]] = []
    print(f"[1/6] Login material ready; proxy={bool(proxy)}")
    try:
        ws, login_rsp, raw_frames = await open_authenticated_websocket(
            base, args, ws_url=ws_url, player_id=player_id, token=token, language=args.language,
            login_timeout=args.login_timeout, ping=args.send_ping, ping_wait=getattr(args, 'ping_wait', 1),
            connect_kwargs=connect_kwargs, raw_frames=raw_frames,
        )
        print(f"[2/6] WSS 登录 OK：ret={login_rsp.get('ret')}")
    except LoginStageError as exc:
        persist_login_evidence(args)
        if exc.phase == 'wss_login' and exc.status in {'no_response', 'expired', 'rejected', 'invalid_response'}:
            if exc.status == 'no_response':
                raise WebSocketLoginError('login_no_response') from None
            if exc.status in {'expired', 'rejected'} or '缺少有效返回码' in str(exc):
                raise WebSocketLoginError('session_expired' if exc.status == 'expired' else 'login_rejected',
                                          numeric_ret=exc.numeric_code) from None
        raise
    args._authenticated_login_material = dict(login)
    persist_login_evidence(args)
    return ws, player_id, ws_url, login_rsp, raw_frames


async def request_one(
    ws: Any,
    player_id: int,
    request_msg_id: int,
    response_msg_id: int,
    payload: bytes,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> bytes:
    await ws.send(base.build_packet(request_msg_id, player_id, payload))
    msg_id, rsp_payload, seen = await base.recv_until(ws, [response_msg_id], timeout, raw_frames)
    if msg_id != response_msg_id or rsp_payload is None:
        raise RuntimeError(f"请求 {request_msg_id}->{response_msg_id} 超时；seenTail={seen[-30:]}")
    return rsp_payload


async def request_base_info(ws: Any, player_id: int, timeout: float, raw_frames: List[Dict[str, Any]]) -> Dict[str, Any]:
    payload = await request_one(
        ws, player_id, S_HOLY_LAND_BASE_INFO_LOAD, R_HOLY_LAND_BASE_INFO_LOAD, b"", timeout, raw_frames
    )
    return decode_base_info(payload)


async def request_group(
    ws: Any,
    player_id: int,
    game_type: int,
    group_id: int,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Dict[str, Any]:
    payload = base.enc_int(1, int(group_id)) + base.enc_int(2, int(game_type))
    rsp = await request_one(ws, player_id, S_HOLY_LAND_GROUP, R_HOLY_LAND_GROUP, payload, timeout, raw_frames)
    return decode_group_response(rsp)


async def request_rank_list(
    ws: Any,
    player_id: int,
    game_type: int,
    group_id: int,
    start_rank: int,
    end_rank: int,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Dict[str, Any]:
    payload = (
        base.enc_int(1, int(game_type))
        + base.enc_int(2, int(start_rank))
        + base.enc_int(3, int(end_rank))
        + base.enc_int(4, int(group_id))
    )
    rsp = await request_one(ws, player_id, S_HOLY_LAND_UNION_RANK_LIST, R_HOLY_LAND_UNION_RANK_LIST, payload, timeout, raw_frames)
    return decode_rank_response(rsp)


async def request_group_point_info(
    ws: Any,
    player_id: int,
    union_id: int,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Dict[str, Any]:
    """Read a union's within-group weekly records (same block as the role)."""
    payload = base.enc_int(1, int(union_id))
    rsp = await request_one(
        ws,
        player_id,
        S_HOLY_LAND_UNION_GROUP_POINT_INFO,
        R_HOLY_LAND_UNION_GROUP_POINT_INFO,
        payload,
        timeout,
        raw_frames,
    )
    return decode_group_point_response(rsp)


async def request_member_list(
    ws: Any,
    player_id: int,
    union_id: int,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Dict[str, Any]:
    payload = base.enc_int(1, int(union_id))
    rsp = await request_one(
        ws,
        player_id,
        S_HOLY_LAND_UNION_GET_MEMBER_LIST,
        R_HOLY_LAND_UNION_GET_MEMBER_LIST,
        payload,
        timeout,
        raw_frames,
    )
    return decode_member_response(rsp)


async def request_all_join_server(
    ws: Any, player_id: int, timeout: float, raw_frames: List[Dict[str, Any]]
) -> Dict[str, Any]:
    rsp = await request_one(
        ws, player_id, S_HOLY_LAND_ALL_JOIN_SERVER, R_HOLY_LAND_ALL_JOIN_SERVER, b"", timeout, raw_frames
    )
    return decode_all_join_server(rsp)


def server_text(server_map: Dict[int, str], server_id: Any) -> str:
    sid = _intval(server_id, 0)
    return server_map.get(sid, "")


def fight_value_and_text(raw: Any) -> Tuple[Any, str]:
    val = base.fight_to_int(raw)
    return (val if val is not None else "", base.fmt_fight(val))


def flatten_group_rows(
    groups: List[Dict[str, Any]],
    base_info: Dict[str, Any],
    server_map: Dict[int, str],
) -> List[Dict[str, Any]]:
    self_union_id = _intval(base_info.get("unionId"), -1)
    current_group = _intval(base_info.get("group"), -1)
    current_game_type = _intval(base_info.get("gameType"), -1)
    rows: List[Dict[str, Any]] = []
    seen: set[Tuple[int, int, int]] = set()
    for g in groups:
        game_type = _intval(g.get("gameType"), 0)
        group_id = _intval(g.get("groupId"), 0)
        for item in g.get("groupInfo") or []:
            union_id = _intval(item.get("unionId"), 0)
            key = (game_type, group_id, union_id)
            if key in seen:
                continue
            seen.add(key)
            sid = item.get("serverId")
            rows.append(
                {
                    "gameType": game_type,
                    "groupId": group_id,
                    "group_rank": item.get("rank", ""),
                    "union_name": item.get("unionName", ""),
                    "unionId": union_id or "",
                    "serverId": sid if sid is not None else "",
                    "server_text": server_text(server_map, sid),
                    "masterName": item.get("masterName", ""),
                    "flag": item.get("flag", ""),
                    "cityScore": item.get("cityScore", ""),
                    "is_self_union": union_id == self_union_id,
                    "is_current_group": game_type == current_game_type and group_id == current_group,
                    "ret": g.get("ret"),
                }
            )
    rows.sort(key=lambda r: (_intval(r["gameType"]), _intval(r["groupId"]), _intval(r["group_rank"], 999999)))
    return rows


def flatten_rank_rows(rank_rsp: Dict[str, Any], base_info: Dict[str, Any], server_map: Dict[int, str]) -> List[Dict[str, Any]]:
    self_union_id = _intval(base_info.get("unionId"), -1)
    rows: List[Dict[str, Any]] = []
    for item in rank_rsp.get("unionRankDataArray") or []:
        sid = item.get("serverId")
        union_id = _intval(item.get("unionId"), 0)
        rows.append(
            {
                "union_rank": item.get("unionRank", ""),
                "union_name": item.get("unionName", ""),
                "unionId": union_id or "",
                "serverId": sid if sid is not None else "",
                "server_text": server_text(server_map, sid),
                "masterName": item.get("masterName", ""),
                "unionScore": item.get("unionScore", ""),
                "unionFlag": item.get("unionFlag", ""),
                "is_self_union": union_id == self_union_id,
                "ret": rank_rsp.get("ret"),
            }
        )
    rows.sort(key=lambda r: _intval(r["union_rank"], 999999))
    return rows


def flatten_member_rows(member_rsp: Dict[str, Any], server_map: Dict[int, str]) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for idx, item in enumerate(member_rsp.get("joinMemberList") or [], 1):
        head = item.get("headInfo") or {}
        fight_value, fight_text = fight_value_and_text(item.get("fightValue"))
        sid = head.get("serverId")
        rows.append(
            {
                "idx_in_response": idx,
                "nickname": item.get("nickname", ""),
                "playerId": head.get("playerId", ""),
                "serverId": sid if sid is not None else "",
                "server_text": server_text(server_map, sid),
                "fight_raw": item.get("fightValue", ""),
                "fight_value": fight_value,
                "fight_text": fight_text,
                "position": item.get("position", ""),
                "headIcon": head.get("headIcon", ""),
                "equipHeadIconFrame": head.get("equipHeadIconFrame", ""),
                "wxHeadUrl": head.get("wxHeadUrl", ""),
                "ret": member_rsp.get("ret"),
            }
        )
    rows.sort(key=lambda r: _intval(r.get("fight_value"), -1), reverse=True)
    for i, r in enumerate(rows, 1):
        r["rank_by_fight"] = i
    return rows


def write_csv(path: pathlib.Path, rows: List[Dict[str, Any]], fieldnames: List[str]) -> None:
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames, extrasaction="ignore")
        w.writeheader()
        for row in rows:
            w.writerow({k: row.get(k, "") for k in fieldnames})


async def run(args: argparse.Namespace) -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    server_map = base.load_server_name_map()
    ws, player_id, ws_url, login_rsp, raw_frames = await ws_connect_and_login(args)
    try:
        base_info = await request_base_info(ws, player_id, args.timeout, raw_frames)
        print(
            f"[3/6] 九幽基础信息 OK：ret={base_info.get('ret')} "
            f"gameType={base_info.get('gameType')} group={base_info.get('group')} "
            f"unionId={base_info.get('unionId')} selfRank={base_info.get('selfRank')}"
        )
        if base_info.get("ret") != 0:
            raise RuntimeError(f"九幽基础信息 ret={base_info.get('ret')}")

        group_targets: List[Tuple[int, int]] = []
        if args.only_current_group:
            group_targets = [(_intval(base_info.get("gameType")), _intval(base_info.get("group")))]
        else:
            for item in base_info.get("gameTypeGroupDataArray") or []:
                game_type = _intval(item.get("gameType"))
                for group_id in item.get("groupIdArray") or []:
                    group_targets.append((game_type, _intval(group_id)))
            if not group_targets:
                group_targets = [(_intval(base_info.get("gameType")), _intval(base_info.get("group")))]
        # 去重且保持顺序。
        group_targets = list(dict.fromkeys(group_targets))

        groups: List[Dict[str, Any]] = []
        for idx, (game_type, group_id) in enumerate(group_targets, 1):
            rsp = await request_group(ws, player_id, game_type, group_id, args.timeout, raw_frames)
            rsp["gameType"] = game_type
            rsp["groupId"] = group_id
            groups.append(rsp)
            print(
                f"      group {idx}/{len(group_targets)} gameType={game_type} "
                f"groupId={group_id} ret={rsp.get('ret')} count={len(rsp.get('groupInfo') or [])}"
            )
            if args.sleep > 0:
                await asyncio.sleep(args.sleep)

        rank_rsp: Dict[str, Any] = {"ret": None, "unionRankDataArray": []}
        if args.include_rank:
            rank_rsp = await request_rank_list(
                ws,
                player_id,
                _intval(base_info.get("gameType")),
                _intval(base_info.get("group")),
                args.rank_start,
                args.rank_end,
                args.timeout,
                raw_frames,
            )
            print(
                f"[4/6] 九幽妖盟排行 OK：ret={rank_rsp.get('ret')} "
                f"count={len(rank_rsp.get('unionRankDataArray') or [])}"
            )
        else:
            print("[4/6] 已跳过九幽妖盟排行")

        member_rsp: Dict[str, Any] = {"ret": None, "joinMemberList": []}
        if args.include_members and base_info.get("unionId"):
            member_rsp = await request_member_list(ws, player_id, _intval(base_info.get("unionId")), args.timeout, raw_frames)
            print(
                f"[5/6] 本盟参与名单 OK：ret={member_rsp.get('ret')} "
                f"count={len(member_rsp.get('joinMemberList') or [])} unionExp={member_rsp.get('unionExp')}"
            )
        else:
            print("[5/6] 已跳过本盟参与名单")

        all_join_server: Dict[str, Any] = {"ret": None, "serverIdArray": []}
        if args.include_join_server:
            all_join_server = await request_all_join_server(ws, player_id, args.timeout, raw_frames)
    finally:
        await ws.close()

    group_rows = flatten_group_rows(groups, base_info, server_map)
    rank_rows = flatten_rank_rows(rank_rsp, base_info, server_map)
    member_rows = flatten_member_rows(member_rsp, server_map)
    self_union_id = _intval(base_info.get("unionId"), -1)
    self_group_matches = [r for r in group_rows if _intval(r.get("unionId"), 0) == self_union_id]
    self_rank_matches = [r for r in rank_rows if _intval(r.get("unionId"), 0) == self_union_id]
    current_group_rows = [r for r in group_rows if r.get("is_current_group")]

    stamp = time.strftime("%Y%m%d_%H%M%S")
    out_json = OUT_DIR / f"jiuyou_union_list_{stamp}.json"
    out_csv = OUT_DIR / f"jiuyou_union_list_{stamp}.csv"
    latest_json = OUT_DIR / "jiuyou_union_list_latest.json"
    latest_csv = OUT_DIR / "jiuyou_union_list_latest.csv"
    rank_csv = OUT_DIR / f"jiuyou_union_rank_{stamp}.csv"
    rank_latest_csv = OUT_DIR / "jiuyou_union_rank_latest.csv"
    member_csv = OUT_DIR / f"jiuyou_join_member_list_{stamp}.csv"
    member_latest_csv = OUT_DIR / "jiuyou_join_member_list_latest.csv"

    artifact = {
        "createdAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "protocol": {
            "baseInfo": [S_HOLY_LAND_BASE_INFO_LOAD, R_HOLY_LAND_BASE_INFO_LOAD],
            "group": [S_HOLY_LAND_GROUP, R_HOLY_LAND_GROUP],
            "memberList": [S_HOLY_LAND_UNION_GET_MEMBER_LIST, R_HOLY_LAND_UNION_GET_MEMBER_LIST],
            "rankList": [S_HOLY_LAND_UNION_RANK_LIST, R_HOLY_LAND_UNION_RANK_LIST],
            "allJoinServer": [S_HOLY_LAND_ALL_JOIN_SERVER, R_HOLY_LAND_ALL_JOIN_SERVER],
        },
        "wsAddress": ws_url,
        "playerId": player_id,
        "loginResponse": login_rsp,
        "baseInfo": base_info,
        "groupTargets": [{"gameType": gt, "groupId": gid} for gt, gid in group_targets],
        "groups": groups,
        "groupUnionRows": group_rows,
        "currentGroupUnionRows": current_group_rows,
        "rankRequest": {
            "gameType": base_info.get("gameType"),
            "groupId": base_info.get("group"),
            "startRank": args.rank_start,
            "endRank": args.rank_end,
        },
        "rankResponse": rank_rsp,
        "rankRows": rank_rows,
        "memberResponse": member_rsp,
        "memberRows": member_rows,
        "allJoinServer": all_join_server,
        "verification": {
            "selfUnionId": self_union_id,
            "selfUnionInGroupRows": self_group_matches,
            "selfUnionInRankRows": self_rank_matches,
            "groupUnionCount": len(group_rows),
            "uniqueUnionCount": len({_intval(r.get("unionId"), 0) for r in group_rows if r.get("unionId")}),
            "currentGroupUnionCount": len(current_group_rows),
            "rankCount": len(rank_rows),
            "joinMemberCount": len(member_rows),
        },
        "rawFrames": raw_frames if args.save_raw_frames else [],
    }

    text = json.dumps(artifact, ensure_ascii=False, indent=2)
    out_json.write_text(text, encoding="utf-8")
    latest_json.write_text(text, encoding="utf-8")

    group_fields = [
        "gameType",
        "groupId",
        "group_rank",
        "union_name",
        "unionId",
        "serverId",
        "server_text",
        "masterName",
        "flag",
        "cityScore",
        "is_self_union",
        "is_current_group",
        "ret",
    ]
    rank_fields = [
        "union_rank",
        "union_name",
        "unionId",
        "serverId",
        "server_text",
        "masterName",
        "unionScore",
        "unionFlag",
        "is_self_union",
        "ret",
    ]
    member_fields = [
        "rank_by_fight",
        "idx_in_response",
        "nickname",
        "playerId",
        "serverId",
        "server_text",
        "fight_text",
        "fight_raw",
        "fight_value",
        "position",
        "headIcon",
        "equipHeadIconFrame",
        "wxHeadUrl",
        "ret",
    ]
    write_csv(out_csv, group_rows, group_fields)
    latest_csv.write_bytes(out_csv.read_bytes())
    write_csv(rank_csv, rank_rows, rank_fields)
    rank_latest_csv.write_bytes(rank_csv.read_bytes())
    write_csv(member_csv, member_rows, member_fields)
    member_latest_csv.write_bytes(member_csv.read_bytes())

    print(
        f"[6/6] 输出 OK：groupUnions={len(group_rows)} "
        f"currentGroup={len(current_group_rows)} rankRows={len(rank_rows)} members={len(member_rows)}"
    )
    if self_group_matches:
        m = self_group_matches[0]
        print(
            f"[验证] 本盟命中 group：{m.get('union_name')} "
            f"gameType={m.get('gameType')} groupId={m.get('groupId')} rank={m.get('group_rank')} "
            f"serverId={m.get('serverId')} unionId={m.get('unionId')}"
        )
    if self_rank_matches:
        m = self_rank_matches[0]
        print(
            f"[验证] 本盟命中 rank：{m.get('union_name')} "
            f"rank={m.get('union_rank')} score={m.get('unionScore')} "
            f"serverId={m.get('serverId')} unionId={m.get('unionId')}"
        )
    print(f"[OK] JSON       : {out_json}")
    print(f"[OK] Union CSV  : {out_csv}")
    print(f"[OK] Rank CSV   : {rank_csv}")
    print(f"[OK] Member CSV : {member_csv}")
    print(f"[OK] Latest JSON: {latest_json}")
    print(f"[OK] Latest CSV : {latest_csv}")
    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="直连 WSS 获取九幽争霸妖盟列表")
    add_login_source_arguments(p)
    p.add_argument("--ws-url", default="")
    p.add_argument("--login-diagnostics-file", default="", help="脱敏登录证据文件（不包含认证材料）")
    p.add_argument("--login-player-id", type=int, default=0)
    p.add_argument("--language", default="zh_cn")
    # Game WSS acknowledgements can arrive after a transient server-side
    # delay. Keep the wait bounded, but do not classify a 10-second delay as
    # a dead session before the existing-JSON one-shot recovery can run.
    p.add_argument("--login-timeout", type=float, default=20)
    p.add_argument("--timeout", type=float, default=15)
    p.add_argument("--ping-wait", type=float, default=1)
    p.add_argument("--send-ping", action="store_true", default=True)
    p.add_argument("--no-send-ping", dest="send_ping", action="store_false")
    p.add_argument("--only-current-group", action="store_true", help="只拉当前 gameType/group，不遍历 baseInfo 给出的所有组")
    p.add_argument("--include-rank", action="store_true", default=True)
    p.add_argument("--no-include-rank", dest="include_rank", action="store_false")
    p.add_argument("--rank-start", type=int, default=1)
    p.add_argument("--rank-end", type=int, default=100)
    p.add_argument("--include-members", action="store_true", default=True)
    p.add_argument("--no-include-members", dest="include_members", action="store_false")
    p.add_argument("--include-join-server", action="store_true", default=False)
    p.add_argument("--save-raw-frames", action="store_true", default=False)
    p.add_argument("--sleep", type=float, default=0.05)
    return p


def main() -> int:
    args = build_arg_parser().parse_args()
    try:
        return asyncio.run(run(args))
    except KeyboardInterrupt:
        return 130
    except Exception as e:
        print(f"[EXCEPTION] {type(e).__name__}: {_redact_error(e)}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
