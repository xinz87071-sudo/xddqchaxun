"""Resolve and validate an already persisted runtime login material file.

This module intentionally does not import the credential refresher, read the
private CSV, contact the SDK, or write account state.  It is the fail-closed
path used by the all-groups batch's existing-JSON mode.
"""
from __future__ import annotations

import json
import math
import os
import pathlib
import re
import stat
from collections.abc import Mapping
from numbers import Number
from typing import Any


MAX_LOGIN_JSON_BYTES = 4 * 1024 * 1024
MAX_SAFE_INTEGER = (1 << 53) - 1
_SERVER_ID_MIN = 100_000
_SERVER_ID_MAX = 9_999_999
_SERVER_RANGE_RE = re.compile(r"(\d{6,7})\s*[-–]\s*(\d{6,7})")


class ExistingLoginMaterialError(RuntimeError):
    """A safe, credential-free failure with a stable batch reason code."""

    def __init__(self, reason_code: str):
        self.reason_code = reason_code
        messages = {
            "missing_login_material": "账号没有可用的现存登录 JSON",
            "invalid_login_material": "现存登录 JSON 无效",
            "login_material_account_mismatch": "现存登录 JSON 与账号或区服不匹配",
            "login_material_outside_root": "现存登录 JSON 路径超出允许目录",
        }
        super().__init__(messages.get(reason_code, "现存登录 JSON 校验失败"))


def _clean_text(value: Any) -> str:
    return "" if value is None else str(value).strip()


def _to_optional_int(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float):
        if not math.isfinite(value) or not value.is_integer():
            return None
        return int(value)
    text = _clean_text(value)
    if not re.fullmatch(r"[+-]?\d+", text):
        return None
    try:
        return int(text)
    except ValueError:
        return None


def _to_optional_digits_int(value: Any) -> int | None:
    if isinstance(value, str) and not re.fullmatch(r"\d+", value.strip()):
        return None
    return _to_optional_int(value)


def _safe_player_id(value: Any) -> int | None:
    parsed = _to_optional_digits_int(value)
    if parsed is None or parsed <= 0 or parsed > MAX_SAFE_INTEGER:
        return None
    return parsed


def _is_game_server_id(value: int | None) -> bool:
    return value is not None and _SERVER_ID_MIN <= value <= _SERVER_ID_MAX


def _safe_server_id(value: Any) -> int | None:
    if isinstance(value, str):
        text = value.strip()
        if not re.fullmatch(r"\d{6,7}", text):
            return None
        parsed = int(text)
    else:
        parsed = _to_optional_int(value)
    return parsed if _is_game_server_id(parsed) else None


def _valid_server_range(start: Any, end: Any) -> tuple[int, int] | None:
    first = _safe_server_id(start)
    last = _safe_server_id(end)
    if (_is_game_server_id(first) and _is_game_server_id(last)
            and last >= first):
        return first, last
    return None


def account_server_range(account: Mapping[str, Any]) -> tuple[int, int] | None:
    """Mirror refresh_login_material_from_credentials.account_server_range."""
    for start_key, end_key in (
        ("serverStart", "serverEnd"),
        ("bid", "eid"),
        ("min_sid", "max_sid"),
    ):
        found = _valid_server_range(account.get(start_key), account.get(end_key))
        if found is not None:
            return found
    server_range = _clean_text(account.get("serverRange"))
    match = _SERVER_RANGE_RE.search(server_range)
    if match:
        found = _valid_server_range(int(match.group(1)), int(match.group(2)))
        if found is not None:
            return found
    return None


def player_server_id_candidates(player_id: Any) -> list[int]:
    """Mirror the refresh helper's ordered 7-digit then 6-digit prefixes."""
    text = _clean_text(player_id)
    if not re.fullmatch(r"\d{6,}", text):
        return []
    lengths = (7, 6) if len(text) >= 7 else (6,)
    result: list[int] = []
    for length in lengths:
        candidate = int(text[:length])
        if candidate not in result:
            result.append(candidate)
    return result


def player_server_id(
    player_id: Any,
    server_range: tuple[int, int] | None = None,
) -> int | None:
    candidates = player_server_id_candidates(player_id)
    if server_range:
        matched = next(
            (server_id for server_id in candidates
             if _is_game_server_id(server_id)
             and server_range[0] <= server_id <= server_range[1]),
            None,
        )
        if matched is not None:
            return matched
    # Existing six-digit servers remain the default without a maintained range.
    return candidates[-1] if candidates else None


def _contained(candidate: pathlib.Path, root: pathlib.Path) -> bool:
    try:
        candidate_text = os.path.normcase(os.path.abspath(str(candidate)))
        root_text = os.path.normcase(os.path.abspath(str(root)))
        return os.path.commonpath((candidate_text, root_text)) == root_text
    except (OSError, ValueError):
        return False


def _resolve_material_path(
    login_material_path: Any,
    secrets_root: pathlib.Path,
) -> pathlib.Path:
    raw = _clean_text(login_material_path)
    if not raw:
        raise ExistingLoginMaterialError("missing_login_material")

    secrets_root = pathlib.Path(secrets_root).expanduser().resolve()
    lexical_root = secrets_root / "login_materials"
    supplied = pathlib.Path(raw).expanduser()
    lexical_path = supplied if supplied.is_absolute() else secrets_root / supplied
    lexical_path = pathlib.Path(os.path.abspath(str(lexical_path)))
    lexical_root = pathlib.Path(os.path.abspath(str(lexical_root)))
    if not _contained(lexical_path, lexical_root):
        raise ExistingLoginMaterialError("login_material_outside_root")
    if lexical_path.suffix.lower() != ".json":
        raise ExistingLoginMaterialError("invalid_login_material")

    try:
        real_secrets_root = secrets_root.resolve(strict=True)
        real_root = lexical_root.resolve(strict=True)
        real_path = lexical_path.resolve(strict=True)
    except FileNotFoundError:
        raise ExistingLoginMaterialError("missing_login_material") from None
    except (OSError, RuntimeError):
        raise ExistingLoginMaterialError("invalid_login_material") from None
    # A symlink at login_materials cannot redefine the trusted root outside
    # the configured secrets directory.
    expected_real_root = real_secrets_root / "login_materials"
    if (not _contained(real_root, expected_real_root)
            or not _contained(real_path, real_root)):
        raise ExistingLoginMaterialError("login_material_outside_root")

    try:
        file_stat = real_path.stat()
    except FileNotFoundError:
        raise ExistingLoginMaterialError("missing_login_material") from None
    except OSError:
        raise ExistingLoginMaterialError("invalid_login_material") from None
    if not stat.S_ISREG(file_stat.st_mode):
        raise ExistingLoginMaterialError("invalid_login_material")
    if file_stat.st_size > MAX_LOGIN_JSON_BYTES:
        raise ExistingLoginMaterialError("invalid_login_material")
    return real_path


def _is_zero_ret(value: Any) -> bool:
    return isinstance(value, Number) and not isinstance(value, bool) and value == 0


def _truthy_create_player(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, Number):
        return value != 0
    return _clean_text(value).lower() in {"1", "true", "yes"}


def _first_usable_parsed(root: dict[str, Any]) -> dict[str, Any]:
    results = root.get("results")
    if not isinstance(results, list):
        raise ExistingLoginMaterialError("invalid_login_material")
    for result in results:
        if not isinstance(result, dict):
            continue
        parsed = result.get("parsed") or {}
        if not isinstance(parsed, dict):
            continue
        # Match base.load_login_material's ordered candidate selection, except
        # booleans are not accepted as numeric ret=0.
        if (_is_zero_ret(parsed.get("ret"))
                and parsed.get("token")
                and parsed.get("playerId")
                and parsed.get("wsAddress")):
            return parsed
    raise ExistingLoginMaterialError("invalid_login_material")


def _read_selected_parsed(path: pathlib.Path) -> tuple[dict[str, Any], dict[str, Any]]:
    try:
        with path.open("rb") as handle:
            payload = handle.read(MAX_LOGIN_JSON_BYTES + 1)
    except OSError:
        raise ExistingLoginMaterialError("invalid_login_material") from None
    if len(payload) > MAX_LOGIN_JSON_BYTES:
        raise ExistingLoginMaterialError("invalid_login_material")
    try:
        root = json.loads(payload.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ExistingLoginMaterialError("invalid_login_material") from None
    if not isinstance(root, dict):
        raise ExistingLoginMaterialError("invalid_login_material")
    return root, _first_usable_parsed(root)


def _validate_binding(
    account: Mapping[str, Any],
    artifact: Mapping[str, Any],
    parsed: Mapping[str, Any],
) -> dict[str, Any]:
    player_id = _safe_player_id(parsed.get("playerId"))
    token = parsed.get("token")
    ws_address = parsed.get("wsAddress")
    if (player_id is None or not isinstance(token, str) or not token.strip()
            or not isinstance(ws_address, str) or not ws_address.strip()
            or _truthy_create_player(parsed.get("createPlayer"))):
        raise ExistingLoginMaterialError("invalid_login_material")

    configured_player = account.get("playerId")
    if configured_player is not None and _clean_text(configured_player):
        expected_player_id = _safe_player_id(configured_player)
        if expected_player_id is None or expected_player_id != player_id:
            raise ExistingLoginMaterialError("login_material_account_mismatch")

    player_prefixes = [
        server_id for server_id in player_server_id_candidates(player_id)
        if _is_game_server_id(server_id)
    ]
    artifact_server_value = artifact.get("serverId")
    artifact_server_id = None
    if artifact_server_value is not None and _clean_text(artifact_server_value):
        artifact_server_id = _safe_server_id(artifact_server_value)
        if (artifact_server_id is None
                or artifact_server_id not in player_prefixes):
            raise ExistingLoginMaterialError("login_material_account_mismatch")

    configured_server_value = account.get("serverId")
    configured_server_id = None
    if configured_server_value is not None and _clean_text(configured_server_value):
        configured_server_id = _safe_server_id(configured_server_value)
        if (configured_server_id is None
                or configured_server_id not in player_prefixes):
            raise ExistingLoginMaterialError("login_material_account_mismatch")
        if (artifact_server_id is not None
                and artifact_server_id != configured_server_id):
            raise ExistingLoginMaterialError("login_material_account_mismatch")

    server_range = account_server_range(account)
    chosen_server_id = artifact_server_id or configured_server_id
    if server_range is not None:
        if chosen_server_id is not None:
            if not server_range[0] <= chosen_server_id <= server_range[1]:
                raise ExistingLoginMaterialError("login_material_account_mismatch")
        elif not any(server_range[0] <= server_id <= server_range[1]
                     for server_id in player_prefixes):
            raise ExistingLoginMaterialError("login_material_account_mismatch")

    # Keep the same public fields consumed by the WSS collector's base loader,
    # but use the already-validated first candidate (rather than reparsing via
    # base.load_login_material, whose legacy ret comparison accepts False == 0).
    return {
        "playerId": player_id,
        "token": token,
        "wsAddress": ws_address,
        "openId": str(parsed.get("openId", "")),
        "nickName": str(parsed.get("nickName", "")),
        "roleId": parsed.get("roleId"),
        "realmsId": parsed.get("realmsId"),
    }


def validate_login_material(
    login_material_path: Any,
    account: Mapping[str, Any],
    *,
    secrets_root: pathlib.Path,
) -> pathlib.Path:
    """Validate and return a confined, existing login JSON path.

    The selected payload follows the first-usable-result order of
    ``direct_union_detail_ws.load_login_material``.  Its player/server binding
    is checked before returning; no credential or refresh fallback is possible.
    """
    path = _resolve_material_path(login_material_path, pathlib.Path(secrets_root))
    try:
        artifact, parsed = _read_selected_parsed(path)
    except ExistingLoginMaterialError:
        raise
    _validate_binding(account, artifact, parsed)
    return path


def _read_runtime_account(account_id: str, accounts_file: pathlib.Path) -> tuple[dict[str, Any], pathlib.Path]:
    account_id = _clean_text(account_id)
    if not account_id:
        raise ExistingLoginMaterialError("login_material_account_mismatch")
    accounts_file = pathlib.Path(accounts_file).expanduser()
    secrets_root = accounts_file.parent
    try:
        root = json.loads(accounts_file.read_text(encoding="utf-8-sig"))
    except FileNotFoundError:
        raise ExistingLoginMaterialError("login_material_account_mismatch") from None
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        raise ExistingLoginMaterialError("login_material_account_mismatch") from None
    if not isinstance(root, list):
        raise ExistingLoginMaterialError("login_material_account_mismatch")
    matches = [
        row for row in root
        if isinstance(row, dict) and _clean_text(row.get("id")) == account_id
    ]
    if len(matches) != 1:
        raise ExistingLoginMaterialError("login_material_account_mismatch")
    account = matches[0]
    if any(_clean_text(account.get(key)).lower() == "disabled"
           for key in ("tokenStatus", "token_status")):
        raise ExistingLoginMaterialError("login_material_account_mismatch")
    return account, secrets_root


def resolve_existing_login_material_data(
    account_id: str,
    *,
    accounts_file: pathlib.Path,
) -> tuple[pathlib.Path, dict[str, Any]]:
    """Resolve a runtime account's path and return its validated WSS payload."""
    account, secrets_root = _read_runtime_account(account_id, accounts_file)
    path = _resolve_material_path(account.get("loginMaterialPath"), secrets_root)
    try:
        artifact, parsed = _read_selected_parsed(path)
    except ExistingLoginMaterialError:
        raise
    login_material = _validate_binding(account, artifact, parsed)
    return path, login_material


def resolve_existing_login_material(
    account_id: str,
    *,
    accounts_file: pathlib.Path,
) -> pathlib.Path:
    """Read one enabled runtime account and validate its configured JSON file."""
    path, _login_material = resolve_existing_login_material_data(
        account_id,
        accounts_file=accounts_file,
    )
    return path
