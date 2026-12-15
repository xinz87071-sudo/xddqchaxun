#!/usr/bin/env python3
"""Refresh known unions through a pool of existing game sessions."""

from __future__ import annotations

from account_task_lock import AccountBusy, AccountLease, account_keys, account_lease, task_lease

import argparse
import asyncio
import csv
import datetime as dt
import importlib.util
import json
import math
import os
import pathlib
import re
import shutil
import sqlite3
import sys
import time
import uuid
from contextlib import closing
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any, Callable

import game_ws_session
import login_diagnostics
import collection_control


ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
RUNTIME_ROOT = pathlib.Path(os.environ.get("XDDQ_RUNTIME_ROOT") or ROOT)
SECRETS_DIR = RUNTIME_ROOT / "secrets"
DEFAULT_ACCOUNTS = SECRETS_DIR / "cross_accounts.local.json"
DEFAULT_INDEX = RUNTIME_ROOT / "outputs" / "reference_union_index" / "reference_union_index_latest.json"
DEFAULT_OUTPUT_DIR = RUNTIME_ROOT / "outputs" / "full_union_pool"
DEFAULT_POOL_CONFIG = RUNTIME_ROOT / "config" / "full_union_account_pool.json"
DEFAULT_HISTORY_DB = RUNTIME_ROOT / "data" / "xddq_history.sqlite3"
DEFAULT_MANAGEMENT_DB = RUNTIME_ROOT / "data" / "site_auth.sqlite3"
COLLECTION_JOBS_DIR = pathlib.Path(os.environ.get("XDDQ_OUTPUTS_ROOT") or RUNTIME_ROOT / "outputs") / "collection_jobs"
# Once a socket is being discarded, do not spend the normal authentication
# deadline waiting for a server-side close handshake. This is not a shorter
# S_PLAYER_LOGIN response timeout and cannot turn an unknown login into success.
POOL_WEBSOCKET_CLOSE_TIMEOUT = 0.5


def load_module(name: str, path: pathlib.Path) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load module: {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


base = load_module("full_union_pool_base", SCRIPT_DIR / "direct_union_detail_ws.py")
cross = load_module("full_union_pool_cross", SCRIPT_DIR / "direct_cross_top_unions_ws.py")
refresh_login = load_module(
    "full_union_pool_refresh", SCRIPT_DIR / "refresh_login_material_from_credentials.py"
)
history_db = load_module("full_union_pool_history", SCRIPT_DIR / "history_db.py")


def now_iso() -> str:
    return dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec="seconds")


def is_explicit_wss_expiry(error: Any) -> bool:
    return (
        isinstance(error, login_diagnostics.LoginStageError)
        and error.phase == "wss_login"
        and login_diagnostics.is_explicit_session_expiry(error)
    )


class RepeatedWssNoResponse(login_diagnostics.LoginStageError):
    """Two ordinary same-material WSS login attempts both lacked a response."""

    def __init__(self) -> None:
        super().__init__(
            "wss_login",
            "no_response",
            None,
            "WSS login returned no_response twice with the same login material",
        )


class LoginMaterialUnavailable(login_diagnostics.LoginStageError):
    """Local missing/invalid material, not a claim of remote WSS expiry."""
    def __init__(self):
        super().__init__('material', 'invalid_response', message='账号尚无可用登录材料，需要受限获取')


class NoUsableSessionError(RuntimeError):
    def __init__(self, validation):
        self.validation = dict(validation)
        reason = self.validation.get('automaticRefreshPause')
        message = ('所有候选游戏账号均正在执行其他任务，本次未登录；请等待账号空闲'
                   if self.validation.get('busy') and self.validation.get('busy') == self.validation.get('checked')
                   else 'no account session passed WebSocket login')
        if reason:
            message += f'; 自动刷新已暂停：{reason}；不会通过手动重试自动清空保护'
        super().__init__(message)


def is_recoverable_wss_login(error: Any) -> bool:
    if is_explicit_wss_expiry(error):
        return True
    return (
        isinstance(error, RepeatedWssNoResponse)
        and error.phase == "wss_login"
        and error.status == "no_response"
        and error.numeric_code is None
    )


async def open_session_with_login_retry(candidate: "Candidate", timeout: float) -> "Session":
    """Retry one typed WSS no-response with the original JSON, never recursively."""
    try:
        return await open_session(candidate, timeout)
    except login_diagnostics.LoginStageError as first_error:
        if not (
            not isinstance(first_error, RepeatedWssNoResponse)
            and first_error.phase == "wss_login"
            and first_error.status == "no_response"
            and first_error.numeric_code is None
        ):
            raise

    try:
        return await open_session(candidate, timeout)
    except login_diagnostics.LoginStageError as second_error:
        if (
            second_error.phase == "wss_login"
            and second_error.status == "no_response"
            and second_error.numeric_code is None
        ):
            raise RepeatedWssNoResponse() from second_error
        raise


def recovery_account_key(candidate: "Candidate") -> str:
    catalog = candidate.accounts_file or refresh_login.ACCOUNTS_FILE
    try:
        catalog_path = os.path.normcase(
            str(pathlib.Path(catalog).expanduser().resolve())
        )
    except (OSError, RuntimeError, TypeError, ValueError):
        catalog_path = os.path.normcase(str(catalog))
    return json.dumps(
        [catalog_path, str(candidate.account_id)],
        ensure_ascii=False,
        separators=(",", ":"),
    )


def safe_recovery_message(candidate: "Candidate", message: Any) -> str:
    """Keep diagnostics actionable without copying login secrets to journals."""
    if isinstance(message, login_diagnostics.LoginStageError):
        text = (
            f"{type(message).__name__} phase={message.phase} status={message.status} "
            f"code={message.numeric_code}: {message}"
        )
    else:
        text = str(message or "refresh failed")
    for secret in (candidate.token, candidate.ws_url):
        if secret:
            text = text.replace(secret, "[redacted]")
    text = re.sub(
        r"(?i)([\"']?(?:token|access[_-]?token|authorization|password)[\"']?\s*[:=]\s*)"
        r"(?:[\"']?)(?:bearer\s+)?[^\s,;\"'}]+",
        r"\1[redacted]",
        text,
    )
    return text[:300]


class _SdkRefreshCancelled(asyncio.CancelledError):
    """Cancellation raised after the in-flight SDK thread has been drained."""

    def __init__(self, sdk_result: Any = None, sdk_error: BaseException | None = None) -> None:
        super().__init__("SDK refresh coroutine cancelled after worker drain")
        self.sdk_result = sdk_result
        self.sdk_error = sdk_error


def read_json(path: pathlib.Path) -> Any:
    return json.loads(path.read_text(encoding="utf-8-sig"))


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding="utf-8")


def write_job(job_id: str, value: dict[str, Any]) -> None:
    if job_id:
        collection_control.atomic_job_write(COLLECTION_JOBS_DIR / f"{job_id}.json", value)


def to_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def server_id_from_union_id(value: Any) -> int:
    text = str(value or "").strip()
    if not text.isdigit() or len(text) < 6:
        return 0
    return int(text[:7] if len(text) >= 11 else text[:6])


def resolve_login_path(account: dict[str, Any]) -> pathlib.Path | None:
    raw = str(account.get("loginMaterialPath") or "").strip()
    if raw:
        path = pathlib.Path(raw)
        if not path.is_absolute():
            path = RUNTIME_ROOT / path
        if path.is_file():
            return path
    region_id = to_int(account.get("regionId"))
    expected_player = to_int(account.get('playerId'))
    if not region_id or not expected_player:
        return None
    candidates = sorted(
        (SECRETS_DIR / "login_materials").glob(f"{region_id}-*.secrets.json"),
        key=lambda item: item.stat().st_mtime,
        reverse=True,
    )
    # A cross-region is not an account identity. Never borrow another account's
    # newest JSON merely because it shares this region.
    for path in candidates:
        try:
            if int(base.load_login_material(path).get('playerId') or 0) == expected_player:
                return path
        except Exception:
            continue
    return None


@dataclass
class Candidate:
    account_id: str
    region_id: int
    login_path: pathlib.Path
    player_id: int
    ws_url: str
    token: str
    modified_at: float
    accounts_file: pathlib.Path | None = None
    material_state: str = 'ready'


@dataclass
class Session:
    candidate: Candidate
    websocket: Any
    session_source: str = "existing"
    loginDiagnostics: dict[str, Any] | None = None
    diagnostic_owner: Any = field(default=None, repr=False, compare=False)
    account_lease: Any = field(default=None, repr=False, compare=False)
    recovery_error: str | None = field(default=None, repr=False, compare=False)
    rating_topology_attempted: bool = field(
        default=False, init=False, repr=False, compare=False
    )
    rating_topology_result: dict[str, Any] | None = field(
        default=None, init=False, repr=False, compare=False
    )
    rating_topology_lock: asyncio.Lock = field(
        default_factory=asyncio.Lock, init=False, repr=False, compare=False
    )


def candidate_from_login_path(
    account_id: str, region_id: int, login_path: pathlib.Path,
    accounts_file: pathlib.Path | None = None,
) -> Candidate:
    material = base.load_login_material(login_path)
    player_id = int(material.get("playerId") or 0)
    ws_url = str(material.get("wsAddress") or "").strip()
    token = str(material.get("token") or "").strip()
    if not player_id or not ws_url or not token:
        raise RuntimeError("refreshed login material is incomplete")
    return Candidate(
        account_id=account_id,
        region_id=region_id,
        login_path=login_path,
        player_id=player_id,
        ws_url=ws_url,
        token=token,
        modified_at=login_path.stat().st_mtime,
        accounts_file=accounts_file,
    )


def _credential_account_ids(path: pathlib.Path) -> set[str]:
    """Read IDs only into eligibility state; never persist or log credentials."""
    try:
        if path.stat().st_size > 10 * 1024 * 1024:
            return set()
        with path.open(encoding='utf-8-sig', newline='') as stream:
            rows = list(csv.DictReader(stream))
    except (OSError, UnicodeError, csv.Error):
        return set()
    counts: dict[str, int] = {}
    valid: set[str] = set()
    for row in rows:
        account_id = str(row.get('account_id') or '').strip()
        counts[account_id] = counts.get(account_id, 0) + 1
        if account_id and row.get('account') and row.get('password') and not refresh_login._is_disabled_account_record(row):
            valid.add(account_id)
    return {value for value in valid if counts[value] == 1}


def load_candidates(accounts_path: pathlib.Path, *, include_unready: bool = False,
                    private_csv: pathlib.Path | None = None, account_id: str = '') -> list[Candidate]:
    accounts = read_json(accounts_path)
    if not isinstance(accounts, list):
        raise RuntimeError("cross_accounts.local.json must be an array")
    candidates: list[Candidate] = []
    seen_players: set[int] = set()
    credential_ids = None
    for account in accounts:
        if not isinstance(account, dict):
            continue
        row_id = str(account.get("id") or "").strip()
        if account_id and row_id != account_id:
            continue
        if not row_id or refresh_login._is_disabled_account_record(account):
            continue
        login_path = resolve_login_path(account)
        try:
            if login_path is None:
                raise LoginMaterialUnavailable()
            candidate = candidate_from_login_path(
                row_id, to_int(account.get("regionId")), login_path,
                accounts_file=accounts_path,
            )
            expected = to_int(account.get('playerId'))
            if expected and candidate.player_id != expected:
                raise LoginMaterialUnavailable()
        except Exception:
            if not include_unready:
                continue
            if credential_ids is None:
                credential_ids = _credential_account_ids(pathlib.Path(private_csv or refresh_login.PRIVATE_CSV))
            if row_id in credential_ids:
                candidates.append(Candidate(row_id, to_int(account.get('regionId')),
                    login_path or accounts_path.parent/'login_materials'/'unavailable',
                    to_int(account.get('playerId')), '', '', 0., accounts_path, 'unavailable'))
            continue
        if candidate.player_id in seen_players:
            continue
        seen_players.add(candidate.player_id)
        candidates.append(candidate)
    candidates.sort(key=lambda item: (-item.modified_at, item.account_id))
    return candidates


def apply_pool_order(
    candidates: list[Candidate],
    pool_config_path: pathlib.Path,
    requested_pool_size: int | None = None,
) -> tuple[list[Candidate], int | None]:
    if not pool_config_path.is_file():
        return candidates, None
    try:
        config = read_json(pool_config_path)
        configured = config.get("accounts") or []
        account_ids = [
            str(item.get("account_id") or "").strip()
            for item in configured
            if isinstance(item, dict) and str(item.get("account_id") or "").strip()
        ]
        order = {account_id: index for index, account_id in enumerate(account_ids)}
        candidates.sort(
            key=lambda item: (
                0 if item.account_id in order else 1,
                order.get(item.account_id, 999999),
                -item.modified_at,
            )
        )
        requested_size = to_int(requested_pool_size)
        if requested_size > 0:
            return candidates, requested_size
        configured_size = to_int(config.get("poolSize")) or len(account_ids)
        return candidates, configured_size or None
    except Exception as exc:
        print(f"[pool] ignored invalid pool config: {type(exc).__name__}: {exc}")
        return candidates, None


def write_pool_config(path: pathlib.Path, sessions: list[Session]) -> None:
    write_json(
        path,
        {
            "version": 1,
            "updatedAt": now_iso(),
            "poolSize": len(sessions),
            "accounts": [
                {
                    "slot": index + 1,
                    "account_id": session.candidate.account_id,
                    "region_id": session.candidate.region_id,
                }
                for index, session in enumerate(sessions)
            ],
        },
    )


def load_excluded_union_ids(db_path: pathlib.Path | None) -> set[str]:
    if db_path is None or not db_path.is_file():
        return set()
    try:
        with closing(sqlite3.connect(db_path)) as conn:
            return {
                str(row[0])
                for row in conn.execute(
                    "select union_id from site_managed_alliances where status = 'excluded'"
                ).fetchall()
            }
    except sqlite3.Error:
        return set()


def load_discovered_registration_unions(index_path: pathlib.Path) -> list[dict[str, Any]]:
    discovered_path = (
        index_path.parent.parent / "registration_discovery" / "discovered_unions.json"
    )
    if not discovered_path.is_file():
        return []
    try:
        artifact = read_json(discovered_path)
    except (OSError, ValueError):
        return []
    unions = artifact.get("unions") if isinstance(artifact, dict) else None
    if not isinstance(unions, list):
        return []
    return [item for item in unions if isinstance(item, dict)]


def load_union_rows(
    index_path: pathlib.Path,
    limit: int = 0,
    management_db: pathlib.Path | None = DEFAULT_MANAGEMENT_DB,
    *,
    exact_union_id: str | None = None,
) -> list[dict[str, Any]]:
    artifact = read_json(index_path)
    unions = artifact.get("unions") if isinstance(artifact, dict) else None
    if not isinstance(unions, list):
        raise RuntimeError("union index does not contain a unions array")
    if exact_union_id is not None:
        if not re.fullmatch(r"[1-9][0-9]{7,19}", exact_union_id):
            raise RuntimeError("invalid exact union ID")
        if len(unions) != 1 or not isinstance(unions[0], dict):
            raise RuntimeError("exact union index must contain exactly one target")
        row = unions[0]
        if str(row.get("union_id")) != exact_union_id:
            raise RuntimeError("exact union index target does not match the requested ID")
        if any(type(row.get(key)) is not int or row[key] <= 0 for key in ("region_id", "server_id")):
            raise RuntimeError("exact union index target must contain a valid region and server")
        if exact_union_id in load_excluded_union_ids(management_db):
            raise RuntimeError("exact union target is excluded")
        return [dict(row, union_id=exact_union_id)]
    if not unions:
        fallback_path = (
            index_path.parent.parent
            / "full_union_pool"
            / "full_union_data_latest.json"
        )
        if fallback_path.is_file():
            fallback_artifact = read_json(fallback_path)
            fallback_results = (
                fallback_artifact.get("results")
                if isinstance(fallback_artifact, dict)
                else None
            )
            if isinstance(fallback_results, list):
                unions = []
                for item in fallback_results:
                    if not isinstance(item, dict) or not to_int(item.get("union_id")):
                        continue

                    def first_value(*keys: str) -> Any:
                        for key in keys:
                            value = item.get(key)
                            if value not in (None, ""):
                                return value
                        return ""

                    unions.append(
                        {
                            **item,
                            "union_id": item.get("union_id"),
                            "server_id": first_value("server_id")
                            or server_id_from_union_id(item.get("union_id")),
                            "alliance_id": first_value(
                                "source_alliance_id", "alliance_id"
                            ),
                            "alliance_name": first_value(
                                "source_alliance_name", "alliance_name"
                            ),
                            "total_power": first_value(
                                "source_total_power",
                                "total_power_raw",
                                "total_power",
                            ),
                            "region_id": first_value(
                                "source_region_id", "region_id"
                            ),
                            "region_label": first_value(
                                "source_region_label", "region_label"
                            ),
                            "member_count": first_value("member_count"),
                            "parent_alliance": first_value("parent_alliance"),
                        }
                    )
    # Registration discovery writes a separate durable artifact because it is
    # also used by the public registration catalog. Include those unions in
    # scheduled/manual collection without replacing the reference index.
    merged_by_union: dict[int, dict[str, Any]] = {}
    for item in [*unions, *load_discovered_registration_unions(index_path)]:
        if not isinstance(item, dict):
            continue
        union_id = to_int(item.get("union_id"))
        if not union_id:
            continue
        merged_by_union[union_id] = {
            **merged_by_union.get(union_id, {}),
            **item,
        }

    rows: list[dict[str, Any]] = []
    seen: set[int] = set()
    excluded = load_excluded_union_ids(management_db)
    for item in merged_by_union.values():
        if not isinstance(item, dict):
            continue
        union_id = to_int(item.get("union_id"))
        if not union_id or union_id in seen or str(union_id) in excluded:
            continue
        seen.add(union_id)
        rows.append(dict(item, union_id=str(union_id)))
    rows.sort(key=lambda item: to_int(item.get("union_id")))
    return rows[:limit] if limit > 0 else rows


def validate_exact_union_paths(
    parser: argparse.ArgumentParser,
    args: argparse.Namespace,
    default_output_dir: pathlib.Path,
) -> None:
    if args.exact_union_id is None:
        args.index_json = args.index_json or str(DEFAULT_INDEX)
        args.output_dir = args.output_dir or str(default_output_dir)
        return
    if not re.fullmatch(r"[1-9][0-9]{7,19}", args.exact_union_id):
        parser.error("--exact-union-id must be a positive numeric union ID")
    if not args.index_json or not args.output_dir:
        parser.error("--exact-union-id requires an explicit --index-json and --output-dir")
    if (
        pathlib.Path(args.index_json).resolve() == DEFAULT_INDEX.resolve()
        or pathlib.Path(args.output_dir).resolve() == default_output_dir.resolve()
    ):
        parser.error("--exact-union-id requires isolated collection paths")


def load_resume_success(path: pathlib.Path | None) -> dict[str, dict[str, Any]]:
    if path is None:
        return {}
    artifact = read_json(path)
    results = artifact.get("results") if isinstance(artifact, dict) else None
    if not isinstance(results, list):
        raise RuntimeError("resume JSON does not contain a results array")
    successful: dict[str, dict[str, Any]] = {}
    for item in results:
        if not isinstance(item, dict) or item.get("status") != "success":
            continue
        union_id = str(item.get("union_id") or "").strip()
        if not union_id:
            continue
        normalized = dict(item)
        normalized["server_id"] = server_id_from_union_id(union_id)
        normalized.setdefault("query_method", "union_list_exact")
        successful[union_id] = normalized
    return successful


def load_successful_today(
    path: pathlib.Path | None, today: str
) -> dict[str, dict[str, Any]]:
    if path is None or not path.is_file():
        return {}
    artifact = read_json(path)
    results = artifact.get("results") if isinstance(artifact, dict) else None
    if not isinstance(results, list):
        return {}
    successful: dict[str, dict[str, Any]] = {}
    for item in results:
        if (
            not isinstance(item, dict)
            or item.get("status") != "success"
            or item.get("stale") is True
            or str(item.get("queried_at") or "")[:10] != today
        ):
            continue
        union_id = str(item.get("union_id") or "").strip()
        if union_id:
            successful[union_id] = dict(item)
    return successful


async def open_session(candidate: Candidate, timeout: float) -> Session:
    lease = AccountLease([*account_keys(candidate.account_id,
                          accounts_file=candidate.accounts_file or refresh_login.ACCOUNTS_FILE,
                          login_path=candidate.login_path), 'player:' + str(candidate.player_id)])
    lease.acquire()
    owner = SimpleNamespace(
        _login_diagnostics=None,
        account_id=candidate.account_id,
        accounts_file=str(candidate.accounts_file or ""),
        _resolved_login_material_path=str(candidate.login_path),
        record_account_diagnostics=candidate.accounts_file is not None,
    )
    try:
        websocket, _response, _frames = await game_ws_session.open_authenticated_websocket(
            base,
            owner,
            ws_url=candidate.ws_url,
            player_id=candidate.player_id,
            token=candidate.token,
            language="zh_cn",
            login_timeout=timeout,
            connect_kwargs={"open_timeout": timeout, "close_timeout": POOL_WEBSOCKET_CLOSE_TIMEOUT},
        )
        login_diagnostics.record_runtime_stage(owner, "connection", "ready")
        login_diagnostics.persist_account_evidence(owner)
        return Session(
            candidate=candidate,
            websocket=websocket,
            loginDiagnostics=login_diagnostics.sanitize_diagnostics(getattr(owner, "_login_diagnostics", None)),
            diagnostic_owner=owner,
            account_lease=lease,
        )
    except BaseException:
        lease.release()
        login_diagnostics.persist_account_evidence(owner)
        raise


async def close_session(session: Session) -> None:
    try:
        await _close_session_socket(session)
    finally:
        if session.account_lease is not None:
            session.account_lease.release()
            session.account_lease = None


async def _close_session_socket(session: Session) -> None:
    owner = session.diagnostic_owner
    if owner is None:
        try:
            await session.websocket.close()
        except Exception:
            pass
        return
    await game_ws_session.close_game_websocket(session.websocket, owner)
    session.loginDiagnostics = login_diagnostics.sanitize_diagnostics(
        getattr(owner, "_login_diagnostics", None)
    )
    login_diagnostics.persist_account_evidence(owner)


def validation_progress_publisher() -> Callable[[dict[str, Any]], bool]:
    """Coalesce transient disk updates, not the in-memory job state or stop checks."""
    last_published = None
    last_state = None

    def should_publish(snapshot: dict[str, Any]) -> bool:
        nonlocal last_published, last_state
        now = time.monotonic()
        state = (snapshot.get('selectionState'), snapshot.get('automaticRefreshPause'))
        if (state[0] == 'selecting' and state == last_state and last_published is not None
                and now - last_published < 0.25):
            return False
        last_published, last_state = now, state
        return True

    return should_publish


async def prepare_union_regions(
    sessions: list[Session], *, db_path: pathlib.Path | str, timeout: float,
    on_progress: Callable[[int, int], None] | None = None,
) -> list[dict[str, Any]]:
    """Bound independent region reads and preserve the order of observations per region."""
    total = len(sessions)
    if not total:
        return []
    limit = asyncio.Semaphore(min(4, total))
    region_locks: dict[int | None, asyncio.Lock] = {}
    finished = 0
    if on_progress:
        on_progress(0, total)

    async def observe(session: Session) -> dict[str, Any]:
        nonlocal finished
        lock = region_locks.setdefault(session.candidate.region_id, asyncio.Lock())
        async with lock, limit:
            result = await record_session_rating_topology(
                session, db_path=db_path, timeout=timeout,
            )
            finished += 1
            if on_progress:
                on_progress(finished, total)
            return result

    tasks = [asyncio.create_task(observe(item)) for item in sessions]
    try:
        return await asyncio.gather(*tasks)
    finally:
        for task in tasks:
            if not task.done():
                task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def record_session_rating_topology(
    session: Session,
    *,
    db_path: pathlib.Path | str,
    timeout: float,
    source_path: str = "full-union-pool#201651",
) -> dict[str, Any]:
    """Persist one exact 201651 topology observation for this logged-in session.

    The observing account's home ``candidate.region_id`` is the source region.
    The result is cached on the Session instance (not account ID) so callers
    sharing a live socket do not send a duplicate protocol request; a newly
    opened/reconnected Session can make a fresh observation.
    """
    async with session.rating_topology_lock:
        if session.rating_topology_attempted:
            previous = session.rating_topology_result or {
                "confirmed": False,
                "status": "already_attempted",
                "reason": "session_attempt_already_started",
            }
            return {**previous, "alreadyAttempted": True}
        # Record the attempt before awaiting the network request. The per-session
        # lock prevents concurrent callers from duplicating it.
        session.rating_topology_attempted = True
        try:
            result = await _record_session_rating_topology_once(
                session, db_path=db_path, timeout=timeout, source_path=source_path,
            )
        except Exception as exc:
            region_id = getattr(session.candidate, "region_id", None)
            result = {
                "confirmed": False,
                "recorded": False,
                "status": "collector_error",
                "regionId": (
                    region_id
                    if isinstance(region_id, int) and not isinstance(region_id, bool)
                    else None
                ),
                "reason": "topology_observation_failed",
                "errorType": type(exc).__name__,
            }
        session.rating_topology_result = result
        return dict(result)


async def _record_session_rating_topology_once(
    session: Session,
    *,
    db_path: pathlib.Path | str,
    timeout: float,
    source_path: str,
) -> dict[str, Any]:

    region_id = getattr(session.candidate, "region_id", None)
    player_id = getattr(session.candidate, "player_id", None)
    if isinstance(region_id, bool) or not isinstance(region_id, int) or region_id <= 0:
        result = {
            "confirmed": False,
            "status": "invalid_home_region_id",
            "reason": "candidate_region_id_must_be_positive_integer",
        }
        session.rating_topology_result = result
        return dict(result)
    if isinstance(player_id, bool) or not isinstance(player_id, int) or player_id <= 0:
        result = {
            "confirmed": False,
            "status": "invalid_login_player_id",
            "regionId": region_id,
            "reason": "candidate_player_id_must_be_positive_integer",
        }
        session.rating_topology_result = result
        return dict(result)
    if (
        isinstance(timeout, bool)
        or not isinstance(timeout, (int, float))
        or not timeout > 0
    ):
        result = {
            "confirmed": False,
            "status": "invalid_timeout",
            "regionId": region_id,
            "reason": "timeout_must_be_positive",
        }
        session.rating_topology_result = result
        return dict(result)

    try:
        response = await cross.request_cross_servers(
            session.websocket, player_id, timeout, []
        )
        # Keep this boundary explicit even though the protocol helper currently
        # validates responses itself; it protects the ledger from mocked or
        # alternate request implementations returning nonzero/empty scopes.
        validated = cross.validate_cross_servers_response(response)
    except Exception as exc:
        result = {
            "confirmed": False,
            "status": "request_failed",
            "regionId": region_id,
            "reason": "topology_request_or_validation_failed",
            "errorType": type(exc).__name__,
        }
        session.rating_topology_result = result
        return dict(result)

    server_ids = validated["serverList"]
    recorded_at = cross.beijing_timestamp()
    connection = None
    try:
        connection = history_db.connect_db(db_path)
        connection.execute("BEGIN IMMEDIATE")
        ledger_result = history_db.record_cross_region_observation(
            connection,
            region_id=region_id,
            server_ids=server_ids,
            recorded_at=recorded_at,
            response_ret=validated["ret"],
            source_path=source_path,
            invalidate_ratings=False,
        )
        connection.commit()
    except Exception as exc:
        if connection is not None:
            try:
                connection.rollback()
            except Exception:
                pass
        result = {
            "confirmed": True,
            "recorded": False,
            "status": "ledger_write_failed",
            "regionId": region_id,
            "serverCount": len(server_ids),
            "recordedAt": recorded_at,
            "reason": "topology_was_received_but_ledger_write_failed",
            "errorType": type(exc).__name__,
        }
        session.rating_topology_result = result
        return dict(result)
    finally:
        if connection is not None:
            connection.close()

    ledger_status = str(ledger_result.get("status") or "unknown")
    result = {
        "confirmed": True,
        "recorded": ledger_status in {"baseline", "same_topology", "reference_updated"},
        "status": ledger_status,
        "regionId": region_id,
        "serverCount": len(server_ids),
        "serverIds": list(server_ids),
        "recordedAt": recorded_at,
        "ledger": ledger_result,
    }
    session.rating_topology_result = result
    return dict(result)


class RefreshCoordinator:
    def __init__(
        self,
        enabled: bool,
        timeout: float,
        max_attempts: int = 2,
        recovery_budget: Any = None,
    ) -> None:
        self.enabled = enabled
        self.timeout = timeout
        self.max_attempts = max(0, int(max_attempts))
        self.attempts: dict[str, int] = {}
        self.lock = asyncio.Lock()
        if recovery_budget is None:
            # Legacy name, now a live cross-process mutex only. It never reads
            # historical daily quota or risk-stop state.
            from session_recovery_budget import RecoveryBudget

            recovery_budget = RecoveryBudget(
                RUNTIME_ROOT / "locks" / "session-recovery.json"
            )
        self.recovery_budget = recovery_budget

    def can_refresh(self, candidate: Candidate) -> tuple[bool, str]:
        account_id = candidate.account_id
        # Keep a bounded task lifecycle, not a risk-based account blacklist.
        attempts = self.attempts.get(account_id, 0)
        if attempts >= self.max_attempts:
            return False, "refresh attempt budget exhausted"
        return True, ""

    @staticmethod
    def _recovery_outcome(error: Any, diagnostics: Any = None) -> str:
        details = login_diagnostics.failure_details(error, "channel")
        control_phases = {"channel", "captcha", "player_login", "wss_login"}
        last_failure = (
            diagnostics.get("lastFailure")
            if isinstance(diagnostics, dict)
            else None
        )

        def is_server_limit(item: Any) -> bool:
            if not isinstance(item, dict):
                return False
            return (
                item.get("status") == "risk_control"
                or item.get("httpStatus") == 429
                or (
                    item.get("phase") in control_phases
                    and item.get("code") == 12
                )
            )

        # A server-side limit always wins over a local captcha diagnostic.
        # HTTP 429 may also arrive in a plain SDK error string, while code 12
        # and risk_control are preserved by failure_details/lastFailure.
        if (
            is_server_limit(details)
            or is_server_limit(last_failure)
            or re.search(r"\bHTTP\s*429\b", str(error or ""), re.IGNORECASE)
        ):
            return "blocked"

        def is_confirmed_local_captcha_failure(item: Any) -> bool:
            if not isinstance(item, dict) or item.get("phase") != "captcha":
                return False
            if item.get("code") is not None or item.get("httpStatus") is not None:
                return False
            substage = item.get("substage")
            status = item.get("status")
            local_image_statuses = {
                "image_locate": {"failed"},  # Historical diagnostics.
                "image_locate_bad_input": {"failed", "invalid_response"},
                "image_locate_low_score": {"failed"},
                "image_locate_ambiguous": {"failed"},
                "image_locate_dual_mismatch": {"failed"},
                "image_locate_dependency": {"failed"},
            }
            return (
                status in local_image_statuses.get(substage, set())
                or (
                    substage == "gate"
                    and status in {"captcha_required", "storage_error", "failed"}
                )
            )

        # failure_details may infer channel/captcha_required from user-facing
        # text. Only typed LoginStageError details or the structured latest
        # diagnostic can establish one of these narrowly known local failures.
        if (
            isinstance(error, login_diagnostics.LoginStageError)
            and is_confirmed_local_captcha_failure(details)
        ) or is_confirmed_local_captcha_failure(last_failure):
            return "account_blocked"

        if (
            details.get("phase") in control_phases
            and details.get("status") in {"risk_control", "captcha_required"}
        ):
            return "blocked"
        if (
            isinstance(last_failure, dict)
            and last_failure.get("phase") in control_phases
            and last_failure.get("status") in {"risk_control", "captcha_required"}
        ):
            return "blocked"
        text = str(error or "").lower()
        if any(
            marker in text
            for marker in (
                "账号或密码", "账号密码", "密码错误", "账号错误", "凭据",
                "credential", "invalid password", "invalid username",
                "account credentials",
            )
        ):
            return "account_blocked"
        if any(
            marker in text
            for marker in (
                "防刷", "anti_abuse", "anti-abuse", "风控", "risk_control",
                "验证码", "captcha", "滑块", "verification",
            )
        ):
            return "blocked"
        return "failed"

    @staticmethod
    def _control_diagnostic_reason(diagnostics: Any) -> str:
        last_failure = (
            diagnostics.get("lastFailure")
            if isinstance(diagnostics, dict)
            else None
        )
        if (
            isinstance(last_failure, dict)
            and last_failure.get("phase") in {"channel", "captcha", "player_login", "wss_login"}
            and last_failure.get("status") in {"risk_control", "captcha_required"}
        ):
            return (
                f"login diagnostics phase={last_failure['phase']} "
                f"status={last_failure['status']}"
            )
        return ""

    @staticmethod
    async def _await_sdk_to_finish(*args: Any, **kwargs: Any) -> Any:
        """Keep the persistent lease until an uncancellable SDK worker drains."""
        worker = asyncio.create_task(asyncio.to_thread(*args, **kwargs))
        try:
            return await asyncio.shield(worker)
        except asyncio.CancelledError:
            # asyncio.to_thread cannot stop a running synchronous SDK call.
            # Shielding the worker and draining it here prevents releasing the
            # cross-process lease while the SDK may still mutate login state.
            while not worker.done():
                try:
                    await asyncio.shield(worker)
                except asyncio.CancelledError:
                    continue
                except BaseException:
                    break
            sdk_result = None
            sdk_error = None
            if worker.done():
                try:
                    sdk_result = worker.result()
                except BaseException as exc:
                    sdk_error = exc
            raise _SdkRefreshCancelled(sdk_result, sdk_error) from None

    async def _quiet_close(self, session: Session | None) -> None:
        if session is None:
            return
        try:
            await close_session(session)
        except Exception:
            pass

    @task_lease(lambda b: account_keys(b["candidate"].account_id,
        accounts_file=b["candidate"].accounts_file or refresh_login.ACCOUNTS_FILE,
        login_path=b["candidate"].login_path) + ['player:' + str(b["candidate"].player_id)],
        on_busy=lambda b: (None, str(AccountBusy())))
    async def refresh(
        self, candidate: Candidate, *, cause: BaseException | None = None
    ) -> tuple[Session | None, str]:
        if not is_recoverable_wss_login(cause) and not isinstance(cause, LoginMaterialUnavailable):
            return None, "automatic login JSON refresh requires typed WSS expiry or repeated WSS no_response"
        if not self.enabled:
            return None, "automatic login JSON refresh is disabled"
        allowed, reason = self.can_refresh(candidate)
        if not allowed:
            return None, safe_recovery_message(candidate, reason)

        async with self.lock:
            allowed, reason = self.can_refresh(candidate)
            if not allowed:
                return None, safe_recovery_message(candidate, reason)

            refreshed_session: Session | None = None
            reason = ""
            outcome = "failed"
            finish_error: BaseException | None = None
            try:
                with self.recovery_budget.attempt(
                    recovery_account_key(candidate),
                    fallback=isinstance(cause, (RepeatedWssNoResponse, LoginMaterialUnavailable)),
                ) as lease:
                    if not lease.allowed:
                        return None, safe_recovery_message(
                            candidate,
                            f"shared recovery budget denied refresh: {lease.reason}",
                        )
                    self.attempts[candidate.account_id] = (
                        self.attempts.get(candidate.account_id, 0) + 1
                    )
                    print(
                        f"[refresh] account={candidate.account_id} refreshing login JSON serially",
                        flush=True,
                    )
                    try:
                        result = await self._await_sdk_to_finish(
                            refresh_login.refresh_account_login_material,
                            candidate.account_id,
                            accounts_file=candidate.accounts_file or refresh_login.ACCOUNTS_FILE,
                            timeout=self.timeout,
                            job_id=f"full-union-refresh-{uuid.uuid4().hex[:10]}",
                            account_library_lock=login_diagnostics._metadata_lock,
                            **({'strict_batch_runtime': True} if isinstance(cause, LoginMaterialUnavailable) else {}),
                            **({'cancel_event': collection_control.current_stop_event()}
                               if collection_control.current_stop_event() is not None else {}),
                        )
                        if not isinstance(result, dict):
                            reason = "login JSON refresh returned an invalid result"
                        elif not result.get("ok"):
                            reason = safe_recovery_message(
                                candidate,
                                result.get("error") or "login JSON refresh failed",
                            )
                            diagnostics = result.get("loginDiagnostics")
                            outcome = self._recovery_outcome(reason, diagnostics)
                            evidence = self._control_diagnostic_reason(diagnostics)
                            if evidence:
                                reason = f"{reason}; {evidence}"
                        else:
                            login_path = pathlib.Path(
                                str(result.get("loginMaterialPath") or "")
                            )
                            if not login_path.is_absolute():
                                login_path = ROOT / login_path
                            try:
                                refreshed = candidate_from_login_path(
                                    candidate.account_id,
                                    to_int(result.get("regionId"), candidate.region_id),
                                    login_path,
                                    accounts_file=candidate.accounts_file,
                                )
                                # Validate fresh material with one raw WSS
                                # handshake. It must not enter the same-material
                                # retry path or recurse back into this refresh.
                                refreshed_session = await open_session(
                                    refreshed, self.timeout
                                )
                            except Exception as exc:
                                reason = safe_recovery_message(
                                    candidate,
                                    f"refreshed JSON WSS validation failed: "
                                    f"{safe_recovery_message(candidate, exc)}",
                                )
                                outcome = self._recovery_outcome(exc)
                            else:
                                refreshed_session.session_source = "refreshed"
                                outcome = "success"
                    except _SdkRefreshCancelled as exc:
                        reason = "login JSON refresh was cancelled after its SDK worker drained"
                        if exc.sdk_error is not None:
                            outcome = self._recovery_outcome(exc.sdk_error)
                            reason = (
                                f"{reason}; SDK error="
                                f"{safe_recovery_message(candidate, exc.sdk_error)}"
                            )
                        elif isinstance(exc.sdk_result, dict):
                            sdk_result = exc.sdk_result
                            diagnostics = sdk_result.get("loginDiagnostics")
                            outcome = self._recovery_outcome(
                                sdk_result.get("error"), diagnostics
                            )
                            if sdk_result.get("error"):
                                reason = (
                                    f"{reason}; SDK result="
                                    f"{safe_recovery_message(candidate, sdk_result.get('error'))}"
                                )
                            evidence = self._control_diagnostic_reason(diagnostics)
                            if evidence:
                                reason = f"{reason}; {evidence}"
                        else:
                            outcome = "failed"
                        raise
                    except asyncio.CancelledError:
                        reason = "login JSON refresh was cancelled before SDK completion"
                        outcome = "failed"
                        raise
                    except Exception as exc:
                        reason = safe_recovery_message(
                            candidate, exc
                        )
                        outcome = self._recovery_outcome(exc)
                    finally:
                        try:
                            lease.finish(outcome)
                        except BaseException as exc:
                            finish_error = exc

                    if finish_error is not None:
                        await self._quiet_close(refreshed_session)
                        refreshed_session = None
                        reason = "recovery budget state could not be saved; refreshed session discarded"
                        outcome = "failed"
                    elif refreshed_session is not None:
                        print(
                            f"[refresh] account={candidate.account_id} login JSON refreshed and WSS verified",
                            flush=True,
                        )
            except asyncio.CancelledError:
                await self._quiet_close(refreshed_session)
                raise
            except Exception as exc:
                await self._quiet_close(refreshed_session)
                return None, safe_recovery_message(
                    candidate,
                    f"shared recovery budget rejected refresh: {type(exc).__name__}: {exc}",
                )

            if refreshed_session is not None:
                return refreshed_session, ""
            return None, reason or "login JSON refresh failed; shared recovery budget recorded failure"


async def select_pool(
    candidates: list[Candidate],
    pool_size: int,
    validation_concurrency: int,
    timeout: float,
    refresh_coordinator: RefreshCoordinator,
    on_progress: Callable[[dict[str, Any]], None] | None = None,
) -> tuple[list[Session], list[dict[str, str]]]:
    selected: list[Session] = []
    rejected: list[dict[str, str]] = []
    target = max(0, int(pool_size))
    concurrency = max(1, int(validation_concurrency))
    started_at = time.monotonic()
    progress = {
        "target": target,
        "checked": 0,
        "accepted": 0,
        "refreshAttempted": 0,
        "rejected": 0,
        "lastAccountId": "",
        "lastResult": "",
        "bootstrapCandidates": sum(candidate.material_state != 'ready' for candidate in candidates),
        "automaticRefreshPause": None,
        "candidateTotal": len(candidates),
        "validationActive": 0,
        "validationPending": len(candidates),
        "refreshQueued": 0,
        "refreshInFlight": False,
        "refreshCompleted": 0,
        "elapsedSeconds": 0.0,
        "estimatedRemainingSeconds": None,
        "estimateBasis": "warming_up",
        "selectionState": "selecting",
    }

    next_candidate = 0
    validation_tasks: dict[asyncio.Task[tuple[Candidate, Session | None, BaseException | None]], int] = {}
    refresh_queue: list[tuple[int, Candidate, BaseException]] = []
    refresh_task: asyncio.Task[tuple[Session | None, str]] | None = None
    refresh_info: tuple[int, Candidate, BaseException] | None = None
    # A session belongs to this function until explicitly transferred to the
    # caller. Keeping an identity map makes every surplus/abort close once-only.
    owned_sessions: dict[int, Session] = {}
    final_state: str | None = None

    def emit_progress() -> None:
        elapsed = max(0.0, time.monotonic() - started_at)
        active = sum(not task.done() for task in validation_tasks)
        if final_state is not None:
            state = final_state
        elif (
            len(selected) >= target
            and not validation_tasks
            and not refresh_queue
            and refresh_task is None
        ):
            state = "ready"
        elif (
            next_candidate >= len(candidates)
            and not validation_tasks
            and active == 0
            and not refresh_queue
            and refresh_task is None
        ):
            state = "exhausted"
        else:
            state = "selecting"

        if state in {"ready", "exhausted"}:
            estimate_basis = "finished"
            eta: int | None = 0
        elif progress["accepted"] <= 0:
            estimate_basis = "warming_up"
            eta = None
        else:
            estimate_basis = "observed_ready_rate"
            remaining = max(0, target - len(selected))
            raw_eta = remaining * elapsed / progress["accepted"]
            eta = int(math.ceil(max(0.0, raw_eta))) if math.isfinite(raw_eta) else None

        progress.update(
            {
                "candidateTotal": len(candidates),
                "validationActive": active,
                "validationPending": max(0, len(candidates) - next_candidate),
                "refreshQueued": len(refresh_queue),
                "refreshInFlight": refresh_task is not None and not refresh_task.done(),
                "elapsedSeconds": float(elapsed),
                "estimatedRemainingSeconds": eta,
                "estimateBasis": estimate_basis,
                "selectionState": state,
            }
        )
        if on_progress is not None:
            on_progress(dict(progress))

    def report(candidate: Candidate, result: str, *, count_checked: bool = True) -> None:
        if count_checked:
            progress["checked"] += 1
        progress["lastAccountId"] = candidate.account_id
        progress["lastResult"] = result
        emit_progress()

    async def validate(
        candidate: Candidate,
    ) -> tuple[Candidate, Session | None, BaseException | None]:
        if candidate.material_state != 'ready':
            return candidate, None, LoginMaterialUnavailable()
        try:
            return candidate, await open_session_with_login_retry(candidate, timeout), None
        except Exception as exc:
            return candidate, None, exc

    def own(session: Session) -> None:
        owned_sessions[id(session)] = session

    async def close_owned(session: Session, *, suppress_errors: bool = False) -> None:
        owned = owned_sessions.pop(id(session), None)
        if owned is None:
            return
        if suppress_errors:
            try:
                await await_cleanup(close_session(owned))
            except BaseException:
                pass
        else:
            close_task = asyncio.create_task(close_session(owned))
            try:
                await asyncio.shield(close_task)
            except asyncio.CancelledError:
                try:
                    await await_cleanup(close_task)
                except BaseException:
                    pass
                raise

    def reject(candidate: Candidate, error_text: str, result: str) -> None:
        rejected.append({"account_id": candidate.account_id, "error": error_text})
        progress["rejected"] += 1
        progress["lastAccountId"] = candidate.account_id
        progress["lastResult"] = result
        emit_progress()

    async def process_validation_result(
        result: tuple[Candidate, Session | None, BaseException | None],
        *,
        index: int,
        allow_refresh: bool = True,
    ) -> None:
        candidate, session, error = result
        if session is not None:
            own(session)
            if len(selected) < target:
                selected.append(session)
                progress["accepted"] += 1
                report(candidate, "accepted")
                print(
                    f"[pool] accepted account={candidate.account_id} "
                    f"region={candidate.region_id} ({len(selected)}/{target})"
                )
            else:
                report(candidate, "validated_but_pool_full")
                await close_owned(session)
            return

        assert error is not None
        if isinstance(error, AccountBusy):
            progress["busy"] = progress.get("busy", 0) + 1
            report(candidate, "account_busy")
            rejected.append({"account_id": candidate.account_id, "error": str(error), "code": "account_busy"})
            return
        report(candidate, "validation_failed")
        error_text = safe_recovery_message(candidate, error)
        print(f"[pool] rejected account={candidate.account_id}: {error_text}")
        if is_recoverable_wss_login(error) or isinstance(error, LoginMaterialUnavailable):
            if allow_refresh and len(selected) < target:
                refresh_queue.append((index, candidate, error))
                emit_progress()
            else:
                reject(candidate, f"{type(error).__name__}: {error}", "refresh_skipped_pool_full")
        else:
            reject(candidate, error_text, "validation_rejected")

    async def process_refresh_result(
        index: int,
        candidate: Candidate,
        validation_error: BaseException,
        result: tuple[Session | None, str],
        *,
        allow_accept: bool = True,
    ) -> None:
        refreshed_session, refresh_error = result
        progress["refreshCompleted"] += 1
        if refreshed_session is not None:
            own(refreshed_session)
            if allow_accept and len(selected) < target:
                selected.append(refreshed_session)
                progress["accepted"] += 1
                report(candidate, "accepted_refreshed", count_checked=False)
                print(
                    f"[pool] accepted refreshed account={candidate.account_id} "
                    f"region={candidate.region_id} ({len(selected)}/{target})"
                )
            else:
                report(candidate, "refreshed_but_pool_full", count_checked=False)
                await close_owned(refreshed_session)
            return

        validation_error_text = f"{type(validation_error).__name__}: {validation_error}"
        pause = re.search(r'\brecovery_budget_[a-z_]+\b', str(refresh_error))
        if pause:
            progress['automaticRefreshPause'] = pause.group(0)
        reject(
            candidate,
            safe_recovery_message(
                candidate,
                f"{validation_error_text}; recovery={refresh_error}",
            ),
            "refresh_failed",
        )
        print(
            f"[refresh] account={candidate.account_id} failed: "
            f"{safe_recovery_message(candidate, refresh_error)}",
            flush=True,
        )

    async def start_validations() -> None:
        nonlocal next_candidate
        while (
            len(validation_tasks) < concurrency
            and next_candidate < len(candidates)
            and len(selected) < target
        ):
            index = next_candidate
            candidate = candidates[index]
            next_candidate += 1
            task = asyncio.create_task(validate(candidate), name=f"pool-validate-{index}")
            validation_tasks[task] = index

    def start_refresh() -> None:
        nonlocal refresh_task, refresh_info
        if refresh_task is not None or not refresh_queue or len(selected) >= target:
            return
        refresh_info = refresh_queue.pop(0)
        index, candidate, validation_error = refresh_info
        progress["refreshAttempted"] += 1
        progress["lastAccountId"] = candidate.account_id
        progress["lastResult"] = "refreshing"
        refresh_task = asyncio.create_task(
            refresh_coordinator.refresh(candidate, cause=validation_error),
            name=f"pool-refresh-{index}",
        )
        emit_progress()

    async def process_completed_events(done: set[asyncio.Task[Any]]) -> None:
        nonlocal refresh_task, refresh_info
        # Process every completion from this event-loop tick in original
        # candidate order. A single refresh task shares the same queue but
        # never overlaps another refresh.
        events: list[tuple[int, int, asyncio.Task[Any]]] = []
        for task in done:
            if task in validation_tasks:
                events.append((validation_tasks[task], 0, task))
            elif task is refresh_task and refresh_info is not None:
                events.append((refresh_info[0], 1, task))
        for index, kind, task in sorted(events, key=lambda event: (event[0], event[1])):
            if kind == 0:
                validation_tasks.pop(task, None)
                result = task.result()
                await process_validation_result(result, index=index)
            else:
                assert refresh_info is not None
                refresh_index, candidate, validation_error = refresh_info
                result = task.result()
                refresh_task = None
                refresh_info = None
                await process_refresh_result(
                    refresh_index, candidate, validation_error, result
                )

    async def finish_at_target() -> None:
        nonlocal final_state
        # Do not start queued refreshes once the target has been reached.
        while refresh_queue:
            _index, candidate, error = refresh_queue.pop(0)
            reject(
                candidate,
                f"{type(error).__name__}: {error}",
                "refresh_skipped_pool_full",
            )
        await cancel_validations_and_close_surplus(allow_refresh=False)
        await finish_refresh_without_accepting()
        final_state = "ready"
        emit_progress()

    async def await_cleanup(awaitable: Any) -> Any:
        """Finish cleanup awaits despite cancellation of the selection task."""
        task = asyncio.ensure_future(awaitable)
        while not task.done():
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                # Keep draining owned sockets / the serial SDK lease. The
                # original cancellation is re-raised after cleanup completes.
                if task.done():
                    break
                continue
        return task.result()

    async def cancel_validations_and_close_surplus(*, allow_refresh: bool) -> None:
        pending = sorted(validation_tasks.items(), key=lambda item: item[1])
        for task, _index in pending:
            task.cancel()
        results = await await_cleanup(
            asyncio.gather(*(task for task, _index in pending), return_exceptions=True)
        ) if pending else []
        validation_tasks.clear()
        for (task, _index), result in zip(pending, results):
            if isinstance(result, asyncio.CancelledError):
                continue
            if isinstance(result, BaseException):
                raise result
            await process_validation_result(
                result,
                index=_index,
                allow_refresh=allow_refresh,
            )

    async def finish_refresh_without_accepting() -> None:
        nonlocal refresh_task, refresh_info
        if refresh_task is None or refresh_info is None:
            return
        task = refresh_task
        index, candidate, validation_error = refresh_info
        while not task.done():
            done, _pending = await asyncio.wait({task}, timeout=1.0)
            if not done:
                emit_progress()
        result = task.result()
        refresh_task = None
        refresh_info = None
        await process_refresh_result(
            index, candidate, validation_error, result, allow_accept=False
        )

    async def drain_on_abort() -> None:
        nonlocal refresh_task, refresh_info
        pending = sorted(validation_tasks.items(), key=lambda item: item[1])
        for task, _index in pending:
            task.cancel()
        try:
            results = await await_cleanup(
                asyncio.gather(*(task for task, _index in pending), return_exceptions=True)
            ) if pending else []
            validation_tasks.clear()
            for result in results:
                if isinstance(result, tuple) and len(result) == 3:
                    _candidate, session, _error = result
                    if session is not None:
                        own(session)
        except BaseException:
            validation_tasks.clear()

        if refresh_task is not None:
            task = refresh_task
            # Propagate selection cancellation into the existing coordinator so
            # its SDK worker is cancelled/drained under the shared recovery
            # lease before the lease can be released.
            if not task.done():
                task.cancel()
            try:
                result = await await_cleanup(task)
                if isinstance(result, tuple) and len(result) == 2 and result[0] is not None:
                    own(result[0])
            except BaseException:
                pass
            refresh_task = None
            refresh_info = None

        for session in list(owned_sessions.values()):
            await close_owned(session, suppress_errors=True)

    emit_progress()
    try:
        while True:
            completed_now = {task for task in validation_tasks if task.done()}
            if refresh_task is not None and refresh_task.done():
                completed_now.add(refresh_task)
            if completed_now:
                await process_completed_events(completed_now)

            if target == 0 or len(selected) >= target:
                # Harvest already-completed work before stopping, but never
                # dispatch a new candidate or begin a queued refresh afterward.
                await finish_at_target()
                break

            await start_validations()
            start_refresh()
            emit_progress()

            if (
                next_candidate >= len(candidates)
                and not validation_tasks
                and refresh_task is None
                and not refresh_queue
            ):
                final_state = "exhausted"
                emit_progress()
                break

            wait_set: set[asyncio.Task[Any]] = set(validation_tasks)
            if refresh_task is not None:
                wait_set.add(refresh_task)
            if not wait_set:
                # A queued refresh is started on the next loop turn. Otherwise
                # the pipeline is exhausted and the next branch will return.
                if refresh_queue:
                    continue
                final_state = "exhausted"
                emit_progress()
                break

            done, _pending = await asyncio.wait(
                wait_set,
                timeout=1.0,
                return_when=asyncio.FIRST_COMPLETED,
            )
            if not done:
                emit_progress()
                continue
            await process_completed_events(done)
    except BaseException:
        await drain_on_abort()
        raise

    # Returning the selected sessions transfers ownership to the caller. Every
    # other completed session has already been closed above.
    for session in selected:
        owned_sessions.pop(id(session), None)
    return selected, rejected


def assign_rows(
    rows: list[dict[str, Any]], sessions: list[Session]
) -> list[list[dict[str, Any]]]:
    assignments: list[list[dict[str, Any]]] = [[] for _ in sessions]
    for index, row in enumerate(rows):
        assignments[index % len(sessions)].append(row)
    return assignments


async def query_union(session: Session, source: dict[str, Any], timeout: float) -> dict[str, Any]:
    owner = session.diagnostic_owner
    if owner is not None:
        login_diagnostics.record_runtime_stage(owner, "business", "checking")
    try:
        result = await _query_union_once(session, source, timeout)
    except Exception as exc:
        if owner is not None:
            details = login_diagnostics.failure_details(exc, "business")
            login_diagnostics.record_runtime_stage(
                owner,
                details["phase"],
                details["status"],
                code=details.get("code"),
                http_status=details.get("httpStatus"),
            )
            session.loginDiagnostics = login_diagnostics.sanitize_diagnostics(
                getattr(owner, "_login_diagnostics", None)
            )
        raise
    if owner is not None:
        login_diagnostics.record_runtime_stage(owner, "business", "passed" if result.get('status') == 'success' else 'failed')
        session.loginDiagnostics = login_diagnostics.sanitize_diagnostics(
            getattr(owner, "_login_diagnostics", None)
        )
    return result


async def _query_union_once(session: Session, source: dict[str, Any], timeout: float) -> dict[str, Any]:
    union_id = to_int(source.get("union_id"))
    payload = base.enc_int(1, union_id)
    await session.websocket.send(
        base.build_packet(cross.S_UNION_LIST, session.candidate.player_id, payload)
    )
    msg_id, response, seen = await base.recv_until(
        session.websocket, [cross.R_UNION_LIST], timeout, []
    )
    if msg_id != cross.R_UNION_LIST or response is None:
        raise RuntimeError(f"union response missing; seen={seen}")
    decoded = cross.decode_rsp_union_list(response)
    exact_refresh = source.get("_exact_refresh") is True
    if exact_refresh and decoded.get("ret") != 0:
        return await query_union_detail_summary(session, source, timeout)
    unions = decoded.get("unionList") or []
    exact = next(
        (
            item
            for item in unions
            if to_int((item.get("baseData") or {}).get("unionId")) == union_id
        ),
        None,
    )
    if exact is None:
        return await query_union_detail_summary(session, source, timeout)
    normalized = cross.normalize_union_rank(exact, 1, {})
    if exact_refresh and (
        to_int(normalized.get("serverId")) != to_int(source.get("server_id"))
        or not re.fullmatch(r"[1-9][0-9]{0,127}", str(normalized.get("union_fight_raw") or ""))
    ):
        return await query_union_detail_summary(session, source, timeout)
    return {
        "status": "success",
        "union_id": str(union_id),
        "server_id": normalized.get("serverId", ""),
        "alliance_name": normalized.get("union_name", ""),
        "total_power": normalized.get("union_fight_value", ""),
        "total_power_raw": normalized.get("union_fight_raw", ""),
        "total_power_text": normalized.get("union_fight_text", ""),
        "member_count": normalized.get("amount", ""),
        "leader_name": normalized.get("leaderName", ""),
        "cross": normalized.get("cross", ""),
        "grade_list": normalized.get("gradeList") or [],
        "query_method": "union_list_exact",
        "source_alliance_id": source.get("alliance_id", ""),
        "source_alliance_name": source.get("alliance_name", ""),
        "source_total_power": source.get("total_power", ""),
        "source_region_id": source.get("region_id", ""),
        "source_region_label": source.get("region_label", ""),
        "parent_alliance": source.get("parent_alliance", ""),
        "query_account_id": session.candidate.account_id,
        "queried_at": now_iso(),
        "error": "",
    }


async def query_union_detail_summary(
    session: Session, source: dict[str, Any], timeout: float
) -> dict[str, Any]:
    union_id = to_int(source.get("union_id"))
    server_id = to_int(source.get("server_id")) or server_id_from_union_id(union_id)
    await session.websocket.send(
        base.build_packet(
            base.S_UNION_DETAIL,
            session.candidate.player_id,
            base.payload_union_detail(union_id, server_id),
        )
    )
    msg_id, response, seen = await base.recv_until(
        session.websocket, [base.R_UNION_DETAIL], timeout, []
    )
    if msg_id != base.R_UNION_DETAIL or response is None:
        raise RuntimeError(f"union detail response missing; seen={seen}")
    decoded = base.decode_rsp_union_detail(response)
    if to_int(decoded.get("ret"), -1) != 0:
        return {
            "status": "unavailable",
            "union_id": str(union_id),
            "server_id": server_id,
            "source_alliance_name": source.get("alliance_name", ""),
            "source_total_power": source.get("total_power", ""),
            "source_region_id": source.get("region_id", ""),
            "source_region_label": source.get("region_label", ""),
            "parent_alliance": source.get("parent_alliance", ""),
            "query_account_id": session.candidate.account_id,
            "query_method": "union_detail_sum",
            "queried_at": now_iso(),
            "error": f"union detail ret={decoded.get('ret')}",
        }
    members = decoded.get("memberList") or []
    alliance_name = str(decoded.get("allianceName") or "").strip() \
        or base.union_name_from_members(members)
    fight_values = [
        base.fight_to_int((member.get("playerData") or {}).get("fightValue"))
        for member in members
    ]
    total_power = sum(value for value in fight_values if value is not None)
    invalid_exact = False
    if source.get("_exact_refresh") is True:
        detail = decoded.get("otherUnionData") or {}
        identity = detail.get("baseData") or {}
        player_ids = [to_int((member.get("playerData") or {}).get("playerId")) for member in members]
        invalid_exact = (
            type(decoded.get("ret")) is not int
            or str(identity.get("unionId")) != str(union_id)
            or identity.get("serverId") != server_id
            or identity.get("memberNum", detail.get("amount")) != len(members)
            or not all(player_ids)
            or len(set(player_ids)) != len(members)
            or any(value is None or value <= 0 for value in fight_values)
        )
    if not members or invalid_exact:
        return {
            "status": "unavailable",
            "union_id": str(union_id),
            "server_id": server_id,
            "source_alliance_name": source.get("alliance_name", ""),
            "source_total_power": source.get("total_power", ""),
            "source_region_id": source.get("region_id", ""),
            "source_region_label": source.get("region_label", ""),
            "parent_alliance": source.get("parent_alliance", ""),
            "query_account_id": session.candidate.account_id,
            "query_method": "union_detail_sum",
            "queried_at": now_iso(),
            "error": "union detail identity or power incomplete" if invalid_exact else "union detail returned no members",
        }
    return {
        "status": "success",
        "union_id": str(union_id),
        "server_id": server_id,
        "alliance_name": alliance_name or source.get("alliance_name", ""),
        "total_power": total_power,
        "total_power_raw": str(total_power),
        "total_power_text": base.fmt_fight(total_power),
        "member_count": len(members),
        "leader_name": "",
        "cross": "",
        "query_method": "union_detail_sum",
        "source_alliance_id": source.get("alliance_id", ""),
        "source_alliance_name": alliance_name or source.get("alliance_name", ""),
        "source_total_power": source.get("total_power", ""),
        "source_region_id": source.get("region_id", ""),
        "source_region_label": source.get("region_label", ""),
        "parent_alliance": source.get("parent_alliance", ""),
        "query_account_id": session.candidate.account_id,
        "queried_at": now_iso(),
        "error": "",
    }


class Progress:
    def __init__(
        self,
        total: int,
        report_every: int,
        checkpoint_path: pathlib.Path,
        started_at: str,
        job_id: str = "",
        mode: str = "all-existing",
        pool_size: int = 0,
    ) -> None:
        self.pool_size = pool_size
        self.last_job_report = 0.0
        self.total = total
        self.report_every = max(1, report_every)
        self.checkpoint_path = checkpoint_path
        self.started_at = started_at
        self.job_id = job_id
        self.mode = mode
        self.started_monotonic = time.monotonic()
        self.completed = 0
        self.success = 0
        self.unavailable = 0
        self.failed = 0
        self.next_report = self.report_every
        self.results: list[dict[str, Any]] = []
        self.lock = asyncio.Lock()

    def report_job(self) -> None:
        self.last_job_report = time.monotonic()
        write_job(
            self.job_id,
            {
                "id": self.job_id,
                "type": "full-union-update",
                "mode": self.mode,
                "status": "running",
                "createdAt": self.started_at,
                "finishedAt": None,
                "message": f"已查询 {self.completed}/{self.total} 个妖盟" if self.completed else "正在采集妖盟战力",
                "poolSize": self.pool_size,
                "total": self.total,
                "completed": self.completed,
                "success": self.success,
                "unavailable": self.unavailable,
                "failed": self.failed,
                "stale": 0,
            },
        )

    async def add(self, result: dict[str, Any]) -> None:
        async with self.lock:
            self.results.append(result)
            self.completed += 1
            if result.get("status") == "success":
                self.success += 1
            elif result.get("status") == "unavailable":
                self.unavailable += 1
            else:
                self.failed += 1
            should_report = self.completed >= self.next_report or self.completed == self.total
            # The UI should not wait for the next large, durable checkpoint.
            if should_report or self.completed == 1 or time.monotonic() - self.last_job_report >= 2:
                self.report_job()
            if not should_report:
                return
            elapsed = max(0.001, time.monotonic() - self.started_monotonic)
            rate = self.completed / elapsed
            print(
                f"[progress] {self.completed}/{self.total} "
                f"success={self.success} unavailable={self.unavailable} "
                f"failed={self.failed} "
                f"elapsed={elapsed:.1f}s rate={rate:.2f}/s",
                flush=True,
            )
            write_json(
                self.checkpoint_path,
                {
                    "status": "running" if self.completed < self.total else "complete",
                    "startedAt": self.started_at,
                    "updatedAt": now_iso(),
                    "total": self.total,
                    "completed": self.completed,
                    "success": self.success,
                    "unavailable": self.unavailable,
                    "failed": self.failed,
                    "results": self.results,
                },
            )
            while self.next_report <= self.completed:
                self.next_report += self.report_every


async def worker(
    worker_index: int,
    session: Session,
    rows: list[dict[str, Any]],
    progress: Progress,
    timeout: float,
    retries: int,
    sleep_seconds: float,
    refresh_coordinator: RefreshCoordinator,
) -> None:
    current = session
    for source in rows:
        result: dict[str, Any] | None = None
        error = ""
        for attempt in range(retries + 1):
            try:
                result = await query_union(current, source, timeout)
                break
            except Exception as exc:
                error = f"{type(exc).__name__}: {exc}"
                if attempt >= retries:
                    break
                await close_session(current)
                try:
                    current = await open_session_with_login_retry(current.candidate, timeout)
                except Exception as reconnect_exc:
                    if is_recoverable_wss_login(reconnect_exc):
                        refreshed, refresh_error = await refresh_coordinator.refresh(
                            current.candidate, cause=reconnect_exc
                        )
                        if refreshed is not None:
                            current = refreshed
                            continue
                        error = (
                            f"{error}; reconnect={type(reconnect_exc).__name__}: "
                            f"{reconnect_exc}; recovery={safe_recovery_message(current.candidate, refresh_error)}"
                        )
                    else:
                        error = (
                            f"{error}; reconnect={type(reconnect_exc).__name__}: "
                            f"{reconnect_exc}; no automatic refresh: typed WSS expiry or "
                            "repeated typed WSS no_response required"
                        )
                    break
        if result is None:
            result = {
                "status": "failed",
                "union_id": str(source.get("union_id") or ""),
                "source_alliance_name": source.get("alliance_name", ""),
                "source_region_id": source.get("region_id", ""),
                "query_account_id": current.candidate.account_id,
                "queried_at": now_iso(),
                "error": error or "query failed",
            }
        await progress.add(result)
        if sleep_seconds > 0:
            await asyncio.sleep(sleep_seconds)
    await close_session(current)
    print(
        f"[worker {worker_index}] account={current.candidate.account_id} "
        f"finished assigned={len(rows)}",
        flush=True,
    )


def write_csv(path: pathlib.Path, rows: list[dict[str, Any]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    preferred = [
        "status",
        "union_id",
        "server_id",
        "alliance_name",
        "total_power",
        "total_power_text",
        "member_count",
        "leader_name",
        "query_method",
        "source_region_id",
        "source_region_label",
        "parent_alliance",
        "query_account_id",
        "queried_at",
        "error",
    ]
    extra = sorted({key for row in rows for key in row} - set(preferred))
    fields = preferred + extra
    with path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fields, extrasaction="ignore")
        writer.writeheader()
        writer.writerows(rows)


async def run(args: argparse.Namespace) -> int:
    started_at = now_iso()
    exact_union_id = getattr(args, "exact_union_id", None)
    mode = "exact-union" if exact_union_id else "only-pending-today" if args.only_pending_today else "all-existing"
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    output_dir = pathlib.Path(args.output_dir)
    output_dir.mkdir(parents=True, exist_ok=True)
    checkpoint_path = output_dir / "full_union_pool_checkpoint_latest.json"
    latest_path = output_dir / "full_union_data_latest.json"

    all_rows = load_union_rows(
        pathlib.Path(args.index_json),
        args.limit,
        pathlib.Path(args.management_db) if args.management_db else None,
        exact_union_id=exact_union_id,
    )
    active_union_ids = {str(row.get("union_id")) for row in all_rows}
    resume_path = pathlib.Path(args.resume_json) if args.resume_json and not exact_union_id else None
    prior_success = load_resume_success(resume_path)
    preserved_success = (
        load_resume_success(latest_path)
        if not exact_union_id and args.preserve_previous and latest_path.is_file()
        else {}
    )
    prior_success = {
        union_id: row for union_id, row in prior_success.items()
        if union_id in active_union_ids
    }
    preserved_success = {
        union_id: row for union_id, row in preserved_success.items()
        if union_id in active_union_ids
    }
    if args.only_pending_today:
        prior_success = {
            **load_successful_today(latest_path, started_at[:10]),
            **prior_success,
        }
        prior_success = {
            union_id: row for union_id, row in prior_success.items()
            if union_id in active_union_ids
        }
    rows = [row for row in all_rows if str(row.get("union_id")) not in prior_success]
    if not all_rows:
        raise RuntimeError("no union ids to query")
    print(
        f"[init] unions={len(all_rows)} resumeSuccess={len(prior_success)} "
        f"pending={len(rows)}"
    )
    write_job(
        args.job_id,
        {
            "id": args.job_id,
            "type": "full-union-update",
            "mode": mode,
            "status": "running",
            "createdAt": started_at,
            "finishedAt": None,
            "message": "正在验证账号池与登录 JSON",
            "total": len(rows),
            "completed": 0,
            "success": 0,
            "unavailable": 0,
            "failed": 0,
            "stale": 0,
        },
    )
    if not rows:
        print("[done] resume already contains every union")
        write_job(
            args.job_id,
            {
                "id": args.job_id,
                "type": "full-union-update",
                "mode": mode,
                "status": "success",
                "createdAt": started_at,
                "finishedAt": now_iso(),
                "message": (
                    "今天所有妖盟战力均已成功更新，无需重复查询"
                    if args.only_pending_today
                    else "续跑文件已包含全部妖盟，无需重复查询"
                ),
                "total": 0,
                "completed": 0,
                "success": 0,
                "unavailable": 0,
                "failed": 0,
                "stale": 0,
            },
        )
        return 0

    candidates = load_candidates(pathlib.Path(args.accounts_json), include_unready=args.auto_refresh,
                                 account_id=getattr(args, 'account_id', ''))
    pool_config_path = pathlib.Path(args.pool_config)
    candidates, configured_pool_size = apply_pool_order(
        candidates,
        pool_config_path,
        requested_pool_size=args.pool_size,
    )
    if not candidates:
        raise RuntimeError("no login material candidates")
    print(f"[init] accountCandidates={len(candidates)}")

    validation_progress: dict[str, Any] = {}
    should_publish = validation_progress_publisher()

    def on_validation_progress(snapshot: dict[str, Any]) -> None:
        validation_progress.clear()
        validation_progress.update(snapshot)
        if not should_publish(snapshot):
            return
        write_job(
            args.job_id,
            {
                "id": args.job_id,
                "type": "full-union-update",
                "mode": mode,
                "status": "running",
                "createdAt": started_at,
                "finishedAt": None,
                "message": (
                    f"正在验证账号池：已检查 {snapshot['checked']}/{len(candidates)}，"
                    f"已接受 {snapshot['accepted']}/{min(args.pool_size, len(candidates))}"
                ),
                "total": len(rows),
                "completed": 0,
                "success": 0,
                "unavailable": 0,
                "failed": 0,
                "stale": 0,
                "validation": dict(snapshot),
            },
        )

    refresh_coordinator = RefreshCoordinator(
        args.auto_refresh,
        args.refresh_timeout,
        max_attempts=args.max_refresh_attempts,
    )

    sessions, rejected = await select_pool(
        candidates,
        min(configured_pool_size or args.pool_size, len(candidates)),
        args.validation_concurrency,
        args.login_timeout,
        refresh_coordinator,
        on_validation_progress,
    )
    if not sessions:
        raise NoUsableSessionError(validation_progress)

    # Observe the actual cross-server set on each selected account's own live
    # session before union work starts. A failed observation is diagnostic only:
    # it must not turn an otherwise valid union collection into a task failure.
    def on_region_progress(done: int, total: int) -> None:
        write_job(args.job_id, {
            "id": args.job_id, "type": "full-union-update", "mode": mode,
            "status": "running", "createdAt": started_at, "finishedAt": None,
            "message": f"校验结束，可用账号 {len(sessions)} 个",
            "preparation": {"completed": done, "total": total}, "poolSize": len(sessions),
            "total": len(rows), "completed": 0, "success": 0, "unavailable": 0,
            "failed": 0, "stale": 0,
        })

    topology_results = await prepare_union_regions(
        sessions if not exact_union_id else [], db_path=pathlib.Path(args.history_db),
        timeout=args.request_timeout, on_progress=on_region_progress,
    )
    topology_status_counts: dict[str, int] = {}
    for result in topology_results:
        status = str(result.get("status") or "unknown")
        topology_status_counts[status] = topology_status_counts.get(status, 0) + 1
    topology_summary = {
        "attemptedSessions": len(topology_results),
        "confirmedResponses": sum(
            result.get("confirmed") is True for result in topology_results
        ),
        "ledgerRecorded": sum(
            result.get("recorded") is True for result in topology_results
        ),
        "unconfirmed": sum(
            result.get("confirmed") is not True for result in topology_results
        ),
        "statusCounts": topology_status_counts,
    }
    print(
        "[rating-topology] "
        f"attempted={topology_summary['attemptedSessions']} "
        f"confirmed={topology_summary['confirmedResponses']} "
        f"ledgerRecorded={topology_summary['ledgerRecorded']} "
        f"unconfirmed={topology_summary['unconfirmed']}",
        flush=True,
    )

    if not exact_union_id:
        write_pool_config(pool_config_path, sessions)

    full_assignments = assign_rows(all_rows, sessions)
    pending_ids = {str(row.get("union_id")) for row in rows}
    assignments = [
        [row for row in assigned if str(row.get("union_id")) in pending_ids]
        for assigned in full_assignments
    ]
    assignment_rows = []
    for session, full_assigned, pending_assigned in zip(
        sessions, full_assignments, assignments
    ):
        assignment_rows.append(
            {
                "account_id": session.candidate.account_id,
                "region_id": session.candidate.region_id,
                "assigned_count": len(full_assigned),
                "union_ids": [str(item["union_id"]) for item in full_assigned],
                "pending_count": len(pending_assigned),
                "pending_union_ids": [
                    str(item["union_id"]) for item in pending_assigned
                ],
            }
        )
    assignment_path = output_dir / f"full_union_pool_assignments_{stamp}.json"
    write_json(
        assignment_path,
        {
            "createdAt": started_at,
            "indexPath": str(pathlib.Path(args.index_json)),
            "unionCount": len(all_rows),
            "pendingCount": len(rows),
            "fullUnionCount": len(all_rows),
            "resumeSuccessCount": len(prior_success),
            "poolSize": len(sessions),
            "accounts": assignment_rows,
            "rejectedAccounts": rejected,
        },
    )
    shutil.copyfile(assignment_path, output_dir / "full_union_pool_assignments_latest.json")
    print(
        "[assign] "
        + ", ".join(
            f"{item['account_id']}={item['assigned_count']}"
            f"(pending {item['pending_count']})"
            for item in assignment_rows
        )
    )

    progress = Progress(
        len(rows), args.report_every, checkpoint_path, started_at, args.job_id, mode,
        pool_size=len(sessions),
    )
    progress.report_job()
    if exact_union_id:
        for row in rows:
            row["_exact_refresh"] = True
    await asyncio.gather(
        *(
            worker(
                index + 1,
                session,
                assigned,
                progress,
                args.request_timeout,
                args.retries,
                args.sleep,
                refresh_coordinator,
            )
            for index, (session, assigned) in enumerate(zip(sessions, assignments))
        )
    )

    merged = {**prior_success}
    stale_count = 0
    for item in progress.results:
        union_id = str(item.get("union_id") or "").strip()
        if not union_id:
            continue
        if item.get("status") == "failed" and union_id in preserved_success:
            previous = dict(preserved_success[union_id])
            previous["stale"] = True
            previous["refresh_error"] = str(item.get("error") or "query failed")
            merged[union_id] = previous
            stale_count += 1
        else:
            merged[union_id] = item
    results = sorted(merged.values(), key=lambda item: to_int(item.get("union_id")))
    final_success = sum(1 for item in results if item.get("status") == "success")
    final_unavailable = sum(
        1 for item in results if item.get("status") == "unavailable"
    )
    final_failed = len(all_rows) - final_success - final_unavailable
    json_path = output_dir / f"full_union_data_{stamp}.json"
    csv_path = output_dir / f"full_union_data_{stamp}.csv"
    active_csv_path = output_dir / f"full_union_active_{stamp}.csv"
    unavailable_csv_path = output_dir / f"full_union_unavailable_{stamp}.csv"
    final = {
        "status": "complete",
        "mode": mode,
        "startedAt": started_at,
        "completedAt": now_iso(),
        "sourceIndex": str(pathlib.Path(args.index_json)),
        "total": len(all_rows),
        "success": final_success,
        "unavailable": final_unavailable,
        "failed": final_failed,
        "queryFailed": progress.failed,
        "stale": stale_count,
        "resumeSuccess": len(prior_success),
        "queriedThisRun": len(rows),
        "pool": [
            {
                "account_id": session.candidate.account_id,
                "region_id": session.candidate.region_id,
                "assigned_count": len(assigned),
            }
            for session, assigned in zip(sessions, assignments)
        ],
        "results": results,
    }
    write_json(json_path, final)
    write_csv(csv_path, results)
    write_csv(
        active_csv_path,
        [item for item in results if item.get("status") == "success"],
    )
    write_csv(
        unavailable_csv_path,
        [item for item in results if item.get("status") != "success"],
    )
    shutil.copyfile(json_path, output_dir / "full_union_data_latest.json")
    shutil.copyfile(csv_path, output_dir / "full_union_data_latest.csv")
    shutil.copyfile(active_csv_path, output_dir / "full_union_active_latest.csv")
    shutil.copyfile(
        unavailable_csv_path, output_dir / "full_union_unavailable_latest.csv"
    )
    write_json(checkpoint_path, final)
    history_result: dict[str, Any] | None = None
    if not args.no_history and (not exact_union_id or final_success == 1):
        history_result = history_db.import_full_union_pool_file(
            json_path,
            db_path=pathlib.Path(args.history_db),
            **({"exact_union_id": exact_union_id} if exact_union_id else {}),
        )
        if exact_union_id:
            write_json(output_dir / "full_union_history.json", history_result)
        print(
            f"[history] regions={history_result.get('importedRegions', 0)} "
            f"unions={history_result.get('unionRows', 0)}",
            flush=True,
        )
    job_failed = progress.failed > 0 or final_failed > 0
    write_job(
        args.job_id,
        {
            "id": args.job_id,
            "type": "full-union-update",
            "mode": mode,
            "status": "failed" if job_failed else "success",
            "createdAt": started_at,
            "finishedAt": now_iso(),
            "message": (
                f"更新完成：本轮成功 {progress.success}，沿用旧值 {stale_count}，"
                f"不可用 {progress.unavailable}，技术失败 {progress.failed}"
            ),
            "total": len(rows),
            "completed": len(rows),
            "success": progress.success,
            "unavailable": progress.unavailable,
            "failed": progress.failed,
            "stale": stale_count,
            "history": history_result,
            "ratingTopology": topology_summary,
            "poolSize": len(sessions),
        },
    )
    print(
        f"[done] total={len(all_rows)} success={final_success} "
        f"unavailable={final_unavailable} failed={final_failed}"
    )
    print(f"[done] assignments={assignment_path}")
    print(f"[done] json={json_path}")
    print(f"[done] csv={csv_path}")
    print(f"[done] activeCsv={active_csv_path}")
    print(f"[done] unavailableCsv={unavailable_csv_path}")
    return 0 if not job_failed else 2


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument("--index-json")
    parser.add_argument("--accounts-json", default=str(DEFAULT_ACCOUNTS))
    parser.add_argument("--account-id", default="", help="只使用指定账号；不切换账号，用于受控验收")
    parser.add_argument("--pool-config", default=str(DEFAULT_POOL_CONFIG))
    parser.add_argument("--output-dir")
    parser.add_argument("--pool-size", type=int, default=12)
    parser.add_argument("--validation-concurrency", type=int, default=12)
    parser.add_argument("--report-every", type=int, default=200)
    parser.add_argument("--login-timeout", type=float, default=12)
    parser.add_argument("--request-timeout", type=float, default=10)
    parser.add_argument("--retries", type=int, default=1)
    parser.add_argument("--sleep", type=float, default=0.03)
    parser.add_argument("--limit", type=int, default=0)
    parser.add_argument("--resume-json", default="")
    parser.add_argument("--refresh-timeout", type=float, default=20)
    parser.add_argument("--max-refresh-attempts", type=int, default=2)
    parser.add_argument("--auto-refresh", action="store_true", default=True)
    parser.add_argument("--no-auto-refresh", dest="auto_refresh", action="store_false")
    parser.add_argument("--job-id", default="")
    parser.add_argument("--stop-file", default="", help="由任务管理器创建的本任务停止标记")
    exact_mode_group = parser.add_mutually_exclusive_group()
    exact_mode_group.add_argument(
        "--exact-union-id", help="仅更新隔离索引中与此编号精确匹配的一个妖盟",
    )
    exact_mode_group.add_argument(
        "--only-pending-today",
        action="store_true",
        help="只更新本地日期今天尚未实时成功的妖盟",
    )
    parser.add_argument("--history-db", default=str(DEFAULT_HISTORY_DB))
    parser.add_argument("--management-db", default=str(DEFAULT_MANAGEMENT_DB))
    parser.add_argument("--no-history", action="store_true")
    parser.add_argument("--preserve-previous", action="store_true", default=True)
    parser.add_argument(
        "--no-preserve-previous", dest="preserve_previous", action="store_false"
    )
    args = parser.parse_args()
    validate_exact_union_paths(parser, args, DEFAULT_OUTPUT_DIR)
    if args.exact_union_id and args.resume_json:
        parser.error("--exact-union-id does not accept --resume-json")
    return args


def main() -> int:
    args = parse_args()
    try:
        return asyncio.run(collection_control.run_stoppable(lambda: run(args), args.stop_file))
    except collection_control.CollectionStopped:
        print('[stopped] 已停止；已入库数据保留', flush=True)
        return 130
    except KeyboardInterrupt:
        print("[cancelled]")
        return 130
    except Exception as exc:
        print(f"[fatal] {type(exc).__name__}: {exc}")
        write_job(
            args.job_id,
            {
                "id": args.job_id,
                "type": "full-union-update",
                "mode": "only-pending-today" if args.only_pending_today else "all-existing",
                "status": "failed",
                "createdAt": now_iso(),
                "finishedAt": now_iso(),
                "message": f"{type(exc).__name__}: {exc}",
                "total": 0,
                "completed": 0,
                "success": 0,
                "unavailable": 0,
                "failed": 1,
                "stale": 0,
                **({'validation': exc.validation} if isinstance(exc, NoUsableSessionError) else {}),
            },
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
