#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Collect a sanitized Jiuyou grouping draft for administrator review."""

from __future__ import annotations

from account_task_lock import AccountBusy, account_keys, task_lease

import argparse
import asyncio
import copy
import datetime as dt
import importlib.util
import json
import math
import os
import pathlib
import re
import sqlite3
import sys
import tempfile
import time
import uuid
from collections import Counter
from contextlib import contextmanager
from typing import Any, Awaitable, Callable


ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
HOLY_SCRIPT = SCRIPT_DIR / 'direct_holyland_union_list_ws.py'
def resolve_output_roots(
    project_runtime: pathlib.Path,
    runtime_root_value: str | None = None,
    outputs_root_value: str | None = None,
) -> tuple[pathlib.Path, pathlib.Path]:
    runtime_root = pathlib.Path(runtime_root_value or project_runtime).expanduser()
    outputs_root = pathlib.Path(
        outputs_root_value or runtime_root / 'outputs',
    ).expanduser()
    return runtime_root, outputs_root


RUNTIME_ROOT, OUTPUTS_ROOT = resolve_output_roots(
    ROOT,
    os.environ.get('XDDQ_RUNTIME_ROOT'),
    os.environ.get('XDDQ_OUTPUTS_ROOT'),
)
JOBS_DIR = OUTPUTS_ROOT / 'jiuyou_jobs'
CAPTURES_FILE = OUTPUTS_ROOT / 'jiuyou_admin' / 'captures.json'
CHINA_TZ = dt.timezone(dt.timedelta(hours=8))
MAX_BUSINESS_SESSION_RECOVERIES = 3
MAX_BLOCK_BUSINESS_SESSION_RECOVERIES = 12
BUSINESS_SESSION_RECOVERY_DELAY = 2.0
JIUYOU_ZONE_COUNT = 20
JIUYOU_WEEKLY_RANGE_COUNT = JIUYOU_ZONE_COUNT * 2
JIUYOU_FINAL_RANGE_START = 16
JIUYOU_FINAL_RANGE_END = JIUYOU_FINAL_RANGE_START + JIUYOU_ZONE_COUNT - 1
# 209502 is scoped to a weekly block of four ranges (= two war zones and four
# half zones).  A single role whose 209501 returns a target in that block may
# read every group of the block; other blocks answer ret=9501.  Zones past the
# currently open ones simply have no group at offset 1.
JIUYOU_WEEKLY_BLOCK_RANGE_COUNT = 4
JIUYOU_BLOCK_MAX_GROUP_OFFSET = 16
JIUYOU_GROUP_NOT_FOUND_RET = 9501
JIUYOU_GROUP_NOT_ACCESSIBLE_RET = 9502
# Month-final brackets do not follow the legacy weekly range-to-zone formula.
# For 2026-12 the monthly finals consist of 21 merged war zones keyed by
# final groupId range (9-21 are observed directly; 1-8 come from the monthly
# schedule cross-check).  Only consulted when alliance voting has no clear
# consensus, so synthetic/legacy fixtures with a clear vote stay unaffected.
JIUYOU_FINAL_RANGE_ZONE_OVERRIDES: dict[str, dict[int, int]] = {
    '2026-12': {
        1: 16, 2: 17, 3: 18, 4: 19, 5: 20, 6: 21,
        7: 12, 8: 13, 9: 14, 10: 15,
        11: 9, 12: 10, 13: 11,
        14: 1, 15: 2, 16: 3, 17: 4, 18: 5, 19: 6, 20: 7, 21: 8,
    },
}
# Observed across every range of war zones 1-16: the number and position of
# gameType=2 (神威) groups changes with the week of the month.  209502 ignores
# its gameType argument and does not echo it, so ranges other than the role's
# own half zone can only be inferred from this structure (the role's own range
# always uses 209501's exact targets).
#   week 1 (2026-12 & 2027-01): 神威A/B are the first two offsets; all later
#     offsets are 精锐.
#   week 2 (2026-12): 神威A-C are the last three offsets.
#   week 3+ (2026-12): each half zone ends with four 神威 groups.
JIUYOU_FIRST_WEEK_DIVINE_GROUPS = 2
JIUYOU_SECOND_WEEK_DIVINE_GROUPS = 3
JIUYOU_DIVINE_GROUPS_PER_RANGE = 4
# One block capture reads four half zones and then every alliance's member
# power, roughly four times the request volume of a single-half capture.
# Keep its own pacing below the game server's 209503 rate limit (ret=30)
# instead of relying on the global collector --sleep value.
JIUYOU_BLOCK_COLLECT_SLEEP_SECONDS = 0.12
JIUYOU_BLOCK_COLLECT_MEMBER_SLEEP_SECONDS = 0.12
# 209507 returns one union's monthly within-group weekly records (rank, city
# score point, gameType, time).  It lets a block capture fill the cumulative
# points and within-group placement of the other three half zones whose
# tier-wide 209517 leaderboard is not readable from this role.
JIUYOU_GROUP_POINT_HISTORY_SLEEP_SECONDS = 0.12
JIUYOU_GROUP_POINT_HISTORY_RETRIES = 1
JIUYOU_GROUP_POINT_HISTORY_MAX_CONSECUTIVE_FAILURES = 3
# A whole block reads hundreds of alliances' member rosters in one capture.
# An occasional dropped/timed-out 209503 response must not discard the entire
# block: retry the single lookup once in place, then skip it and stop only
# after repeated consecutive failures indicate the session itself is unusable.
JIUYOU_MEMBER_POWER_RETRIES = 1
JIUYOU_MEMBER_POWER_RETRY_DELAY_SECONDS = 0.5
JIUYOU_MEMBER_POWER_MAX_CONSECUTIVE_FAILURES = 3


class JiuyouBusinessRequestError(RuntimeError):
    """A business return code is not evidence of login/session expiry."""

    def __init__(self, request_id: int, ret: int) -> None:
        self.request_id = request_id
        self.ret = ret
        super().__init__(f'九幽业务请求 {request_id} 返回 ret={ret}，本次采集已停止')


# The collector stores only public capture data.  Keep the result of the last
# save on the function as a small compatibility bridge for callers that still
# expect ``(created, duplicate_id)`` while the CLI needs richer job metadata.
LAST_SAVE_SUMMARY: dict[str, Any] = {
    'updated': False,
    'scoreUpdateCount': 0,
    'settledGroupCount': 0,
    'addedGroupCount': 0,
    'captureIDs': [],
    'updatedCount': 0,
    'settlementState': 'unsettled',
    'fullySettledGroupCount': 0,
    'partialSettlementGroupCount': 0,
    'pendingSettlementGroupCount': 0,
    'settlementWarnings': [],
    'settlementSourceRegistrationCount': 0,
}


class CaptureBuildError(RuntimeError):
    """The game responses were read but could not be normalized into a draft."""


class GroupDataEmptyError(RuntimeError):
    """A successful group query contained no usable alliance identities."""


class LocalExportWriteError(RuntimeError):
    """A normalized draft could not be written to the local export path."""


def load_module(name: str, path: pathlib.Path):
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError('无法加载九幽协议脚本')
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


holy = load_module('collect_jiuyou_admin_holy', HOLY_SCRIPT)


def clean_int(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except (TypeError, ValueError):
        return default


def optional_int(value: Any) -> int | None:
    """Parse an integer while keeping missing/invalid values distinguishable."""
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace('+00:00', 'Z')


def _as_china_time(value: dt.datetime | None) -> dt.datetime:
    """Normalize a datetime to Asia/Shanghai without consulting host locale."""
    current = value or dt.datetime.now(CHINA_TZ)
    if current.tzinfo is None:
        current = current.replace(tzinfo=CHINA_TZ)
    return current.astimezone(CHINA_TZ)


def month_competition_saturdays(year: int, month: int) -> list[dt.date]:
    """Return the first four Saturdays in a calendar month."""
    first = dt.date(year, month, 1)
    saturdays: list[dt.date] = []
    cursor = first
    while cursor.month == month:
        if cursor.weekday() == 5:
            saturdays.append(cursor)
        cursor += dt.timedelta(days=1)
    return saturdays[:4]


def completed_week_index(now: dt.datetime | None = None) -> int:
    """Return the latest completed weekly match index (1..4), or zero.

    A Saturday match is considered complete at 21:00 China time.  On Sunday
    and later dates the latest Saturday is already complete.  This function is
    intentionally independent of ``event_schedule`` because the latter names
    the currently displayed grouping week.
    """
    current = _as_china_time(now)
    saturdays = month_competition_saturdays(current.year, current.month)
    completed = 0
    for index, day in enumerate(saturdays, 1):
        if current.date() > day:
            completed = index
            continue
        if current.date() == day:
            match_time = (current.hour, current.minute, current.second, current.microsecond)
            if match_time >= (21, 0, 0, 0):
                completed = index
        break
    return completed


def final_settlement_ready(capture: dict[str, Any]) -> bool:
    """Accept final ranks from the fourth-round Sunday cutoff through month end."""
    created_at = str(capture.get('createdAt') or '').strip()
    event_month = str(capture.get('eventMonth') or '').strip()
    try:
        captured_at = dt.datetime.fromisoformat(created_at.replace('Z', '+00:00'))
    except ValueError:
        return False
    china = _as_china_time(captured_at)
    if f'{china.year:04d}-{china.month:02d}' != event_month:
        return False
    saturdays = month_competition_saturdays(china.year, china.month)
    if len(saturdays) < 4:
        return False
    final_sunday = saturdays[3] + dt.timedelta(days=1)
    if china.date() < final_sunday:
        return False
    if china.date() == final_sunday:
        return (china.hour, china.minute, china.second, china.microsecond) >= (21, 0, 0, 0)
    return True


def atomic_write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp_path: pathlib.Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            'w', encoding='utf-8', delete=False, dir=path.parent, suffix='.tmp'
        ) as handle:
            temp_path = pathlib.Path(handle.name)
            json.dump(value, handle, ensure_ascii=False, indent=2)
            handle.write('\n')
        temp_path.replace(path)
    finally:
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)


def read_json(path: pathlib.Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, UnicodeDecodeError, json.JSONDecodeError):
        return fallback


def jiuyou_database_path() -> pathlib.Path | None:
    """Return the authoritative Jiuyou database path when explicitly set.

    The web application keeps Jiuyou captures in SQLite.  The collector still
    supports its standalone JSON mode, so an unset or blank environment value
    must continue to select the legacy JSON store.
    """
    value = os.environ.get('XDDQ_JIUYOU_DB', '').strip()
    return pathlib.Path(value).expanduser() if value else None


def _prepare_jiuyou_database(conn: sqlite3.Connection) -> None:
    """Create the minimal schema shared with ``server/jiuyouDatabase.ts``."""
    conn.execute(
        '''
        CREATE TABLE IF NOT EXISTS jiuyou_captures (
          id TEXT PRIMARY KEY,
          event_month TEXT NOT NULL,
          week_index INTEGER NOT NULL,
          zone INTEGER NOT NULL,
          half TEXT NOT NULL,
          status TEXT NOT NULL,
          published_at TEXT,
          created_at TEXT NOT NULL,
          payload TEXT NOT NULL
        )
        '''
    )


def _read_sqlite_capture_store(conn: sqlite3.Connection) -> dict[str, Any]:
    """Read every valid payload from the Node-compatible capture table.

    Node's reader ignores malformed payloads and requires the payload id to
    agree with the table primary key.  Mirroring that behavior prevents a
    corrupt row from being copied into the collector's in-memory store.
    """
    captures: list[dict[str, Any]] = []
    rows = conn.execute(
        '''
        SELECT id, payload
        FROM jiuyou_captures
        ORDER BY created_at ASC, id ASC
        '''
    ).fetchall()
    for row_id, raw_payload in rows:
        try:
            payload = json.loads(str(raw_payload))
        except (TypeError, json.JSONDecodeError):
            continue
        if not isinstance(payload, dict) or str(payload.get('id') or '') != str(row_id):
            continue
        captures.append(payload)
    return {'version': 1, 'captures': captures}


def _sqlite_capture_row(capture: dict[str, Any]) -> tuple[Any, ...] | None:
    """Map one capture to the metadata columns used by Node's database."""
    capture_id = str(capture.get('id') or '').strip()
    if not capture_id:
        return None
    published_at = str(capture.get('publishedAt') or '').strip() or None
    created_at = str(capture.get('createdAt') or '').strip() or now_iso()
    return (
        capture_id,
        str(capture.get('eventMonth') or ''),
        clean_int(capture.get('weekIndex')),
        clean_int(capture.get('zone')),
        str(capture.get('half') or ''),
        str(capture.get('status') or 'pending_review'),
        published_at,
        created_at,
        json.dumps(capture, ensure_ascii=False, separators=(',', ':')),
    )


def _write_sqlite_capture_store(
    conn: sqlite3.Connection,
    store: dict[str, Any],
) -> None:
    """Upsert capture payloads and Node-readable metadata in the open txn."""
    captures = store.get('captures') if isinstance(store, dict) else []
    if not isinstance(captures, list):
        captures = []
    statement = '''
        INSERT INTO jiuyou_captures (
          id, event_month, week_index, zone, half, status, published_at,
          created_at, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          event_month = excluded.event_month,
          week_index = excluded.week_index,
          zone = excluded.zone,
          half = excluded.half,
          status = excluded.status,
          published_at = excluded.published_at,
          created_at = excluded.created_at,
          payload = excluded.payload
    '''
    for capture in captures:
        if not isinstance(capture, dict):
            continue
        row = _sqlite_capture_row(capture)
        if row is not None:
            conn.execute(statement, row)


def _append_sqlite_capture_rows(conn: sqlite3.Connection, captures: list[dict[str, Any]]) -> None:
    """Insert new captures without issuing an UPDATE for any existing row.

    Group-only snapshots are append-only: a duplicate group must never cause
    review, publication, faction, score, or settlement data already stored in
    the Jiuyou capture table to be reserialized or overwritten.
    """
    statement = '''
        INSERT INTO jiuyou_captures (
          id, event_month, week_index, zone, half, status, published_at,
          created_at, payload
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO NOTHING
    '''
    for capture in captures:
        row = _sqlite_capture_row(capture)
        if row is not None:
            conn.execute(statement, row)


@contextmanager
def _capture_store_transaction(
    captures_file: pathlib.Path,
    *,
    append_only: bool = False,
):
    """Yield a store and persistence callback for JSON or SQLite mode.

    With ``XDDQ_JIUYOU_DB`` set, the read, merge, and write all happen while a
    single ``BEGIN IMMEDIATE`` transaction is open.  Without it, the existing
    atomic JSON path is intentionally left unchanged.
    """
    database_path = jiuyou_database_path()
    if database_path is None:
        store = read_json(captures_file, {'version': 1, 'captures': []})
        yield store, lambda next_store: atomic_write_json(captures_file, next_store)
        return

    database_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(database_path), timeout=30, isolation_level=None)
    try:
        conn.execute('PRAGMA busy_timeout = 30000')
        conn.execute('BEGIN IMMEDIATE')
        _prepare_jiuyou_database(conn)
        store = _read_sqlite_capture_store(conn)
        original_by_id = ({
            str(capture.get('id') or ''): copy.deepcopy(capture)
            for capture in store.get('captures', [])
            if isinstance(capture, dict) and str(capture.get('id') or '')
        } if append_only else {})

        def persist(next_store: dict[str, Any]) -> None:
            if not append_only:
                _write_sqlite_capture_store(conn, next_store)
                return
            captures = next_store.get('captures') if isinstance(next_store, dict) else []
            if not isinstance(captures, list):
                raise ValueError('Invalid append-only capture store')
            next_by_id = {
                str(capture.get('id') or ''): capture
                for capture in captures
                if isinstance(capture, dict) and str(capture.get('id') or '')
            }
            updated_sources: list[dict[str, Any]] = []
            for capture_id, original in original_by_id.items():
                current = next_by_id.get(capture_id)
                if current == original:
                    continue
                if not isinstance(current, dict):
                    raise RuntimeError('Append-only capture operation modified an existing capture')
                old_without_sources = dict(original)
                new_without_sources = dict(current)
                old_without_sources.pop('settlementAccountIds', None)
                new_without_sources.pop('settlementAccountIds', None)
                if old_without_sources != new_without_sources:
                    raise RuntimeError('Append-only capture operation modified an existing capture')
                updated_sources.append(current)
            appended = [
                capture for capture in captures
                if isinstance(capture, dict)
                and str(capture.get('id') or '')
                and str(capture.get('id') or '') not in original_by_id
            ]
            _append_sqlite_capture_rows(conn, appended)
            for capture in updated_sources:
                capture_id = str(capture.get('id') or '')
                conn.execute(
                    'UPDATE jiuyou_captures SET payload = ? WHERE id = ?',
                    (json.dumps(capture, ensure_ascii=False, separators=(',', ':')), capture_id),
                )

        yield store, persist
        conn.execute('COMMIT')
    except BaseException:
        if conn.in_transaction:
            conn.execute('ROLLBACK')
        raise
    finally:
        conn.close()


SENSITIVE_JOB_KEYS = {
    'loginmaterialpath', 'login_json', 'loginjson', 'token', 'app_pst',
    'openid', 'password', 'uid', 'uname', 'wsaddress', 'adbserial',
}


def sanitize_job_payload(value: dict[str, Any]) -> dict[str, Any]:
    """Keep local job files useful without persisting login material metadata."""
    def clean(item: Any) -> Any:
        if isinstance(item, dict):
            return {
                str(key): clean(child)
                for key, child in item.items()
                if str(key).replace('_', '').lower() not in SENSITIVE_JOB_KEYS
            }
        if isinstance(item, list):
            return [clean(child) for child in item]
        return item

    cleaned = clean(value)
    return cleaned if isinstance(cleaned, dict) else {}


def write_job(job_id: str, payload: dict[str, Any], jobs_dir: pathlib.Path = JOBS_DIR) -> None:
    atomic_write_json(jobs_dir / f'{job_id}.json', sanitize_job_payload(payload))


def classify_game_type(game_type: int) -> dict[str, Any]:
    if game_type not in (1, 2, 3, 4):
        raise RuntimeError('gameType 无效')
    return {
        1: {'tier': 'elite', 'label': '精锐'},
        2: {'tier': 'divine', 'label': '神威'},
        3: {'tier': 'elite', 'label': '群英对决'},
        4: {'tier': 'divine', 'label': '巅峰对决'},
    }[game_type]


def _legacy_group_location(range_index: int) -> dict[str, Any]:
    return {
        'zone': (range_index + 1) // 2,
        'half': 'upper' if range_index % 2 == 1 else 'lower',
    }


def classify_group_id(group_id: int, game_type: int | None = None) -> dict[str, Any]:
    """Derive a bracket-aware twenty-zone location from a group ID."""
    if group_id < 100000:
        raise RuntimeError('groupId 无效')
    if game_type is not None and game_type not in (1, 2, 3, 4):
        raise RuntimeError('gameType 无效')
    range_index = group_id // 100000
    if game_type in (3, 4):
        if JIUYOU_FINAL_RANGE_START <= range_index <= JIUYOU_FINAL_RANGE_END:
            return {
                'zone': range_index - JIUYOU_FINAL_RANGE_START + 1,
                'half': 'upper' if range_index % 2 == 1 else 'lower',
            }
        if range_index < JIUYOU_FINAL_RANGE_START:
            return _legacy_group_location(range_index)
        raise RuntimeError('groupId 超出九幽战区范围')
    if game_type in (1, 2) and not 1 <= range_index <= JIUYOU_WEEKLY_RANGE_COUNT:
        raise RuntimeError('groupId 超出九幽战区范围')
    location = _legacy_group_location(range_index)
    if game_type in (1, 2) and not 1 <= location['zone'] <= JIUYOU_ZONE_COUNT:
        raise RuntimeError('groupId 超出九幽战区范围')
    return location


def _read_capture_store_for_zone_lookup() -> list[dict[str, Any]]:
    """Read saved captures without opening a write transaction."""
    database_path = jiuyou_database_path()
    if database_path is not None:
        if not database_path.exists():
            return []
        try:
            conn = sqlite3.connect(f'file:{database_path}?mode=ro', uri=True, timeout=5)
            try:
                rows = conn.execute('SELECT payload FROM jiuyou_captures').fetchall()
            finally:
                conn.close()
        except sqlite3.Error:
            return []
        captures: list[dict[str, Any]] = []
        for (raw,) in rows:
            try:
                payload = json.loads(str(raw))
            except (TypeError, json.JSONDecodeError):
                continue
            if isinstance(payload, dict):
                captures.append(payload)
        return captures
    store = read_json(CAPTURES_FILE, {'version': 1, 'captures': []})
    captures = store.get('captures') if isinstance(store, dict) else []
    return [item for item in captures or [] if isinstance(item, dict)]


def load_known_weekly_union_zones(event_month: str) -> dict[str, int]:
    """Map unionId -> war zone using this month's saved weekly captures."""
    if not event_month:
        return {}
    relevant: list[tuple[tuple[int, str], dict[str, Any], int]] = []
    for capture in _read_capture_store_for_zone_lookup():
        if str(capture.get('eventMonth') or '') != event_month:
            continue
        if str(capture.get('half') or '') not in ('upper', 'lower'):
            continue
        zone = clean_int(capture.get('zone'))
        if not 1 <= zone <= JIUYOU_ZONE_COUNT:
            continue
        week = clean_int(capture.get('weekIndex'))
        relevant.append(((week, str(capture.get('createdAt') or '')), capture, zone))
    relevant.sort(key=lambda item: item[0])
    zones: dict[str, int] = {}
    for _order, capture, zone in relevant:
        for group in capture.get('groups') or []:
            if not isinstance(group, dict):
                continue
            if clean_int(group.get('gameType')) not in (1, 2):
                continue
            for row in group.get('alliances') or []:
                if not isinstance(row, dict):
                    continue
                union_id = clean_int(row.get('unionId'))
                if union_id > 0:
                    zones[str(union_id)] = zone
    return zones


def _final_zone_vote(
    groups: list[Any],
    known_zones: dict[str, int],
) -> int | None:
    if not known_zones:
        return None
    votes: Counter[int] = Counter()
    matched = 0
    for group in groups:
        if not isinstance(group, dict):
            continue
        if clean_int(group.get('gameType')) not in (3, 4):
            continue
        rows = group.get('alliances')
        if not isinstance(rows, list):
            rows = group.get('groupInfo') or []
        for row in rows:
            if not isinstance(row, dict):
                continue
            union_id = clean_int(row.get('unionId'))
            zone = known_zones.get(str(union_id)) if union_id > 0 else None
            if zone is not None:
                votes[zone] += 1
                matched += 1
    if not votes:
        return None
    zone, count = votes.most_common(1)[0]
    if matched == 1 and count == 1:
        return zone
    if count >= 2 and count * 3 >= matched * 2:
        return zone
    return None


def infer_final_zone_from_alliances(
    capture: dict[str, Any],
    known_zones: dict[str, int],
) -> int | None:
    """Infer a final capture's war zone from its alliances' weekly zones.

    Final-bracket groupId ranges have moved between months, so the raw range
    alone cannot name the war zone. Every final participant played in the same
    month's weekly war zone; a clear majority of its known alliances therefore
    identifies the final zone reliably.
    """
    if not known_zones or str(capture.get('half') or '') != 'final':
        return None
    return _final_zone_vote(capture.get('groups') or [], known_zones)


def _is_final_group(group: Any) -> bool:
    return isinstance(group, dict) and clean_int(group.get('gameType')) in (3, 4)


def final_groups_by_range(groups: list[Any]) -> dict[int, list[dict[str, Any]]]:
    """Partition final groups by their groupId range (one range per zone)."""
    result: dict[int, list[dict[str, Any]]] = {}
    for group in groups:
        if not _is_final_group(group):
            continue
        group_id = clean_int(group.get('groupId'))
        if group_id <= 0:
            continue
        result.setdefault(group_id // 100000, []).append(group)
    return result


def _fallback_final_group_zone(groups: list[dict[str, Any]]) -> int | None:
    for group in groups:
        try:
            return classify_group_id(
                clean_int(group.get('groupId')), clean_int(group.get('gameType')),
            )['zone']
        except RuntimeError:
            continue
    return None


def _final_zone_override_for_range(event_month: str, range_index: int) -> int | None:
    return JIUYOU_FINAL_RANGE_ZONE_OVERRIDES.get(event_month, {}).get(range_index)


def _single_final_range(groups: list[Any]) -> int | None:
    ranges = {
        clean_int(group.get('groupId')) // 100000
        for group in groups
        if isinstance(group, dict) and clean_int(group.get('groupId')) > 0
    }
    return next(iter(ranges)) if len(ranges) == 1 else None


def final_zone_for_groups(
    groups: list[Any],
    known_zones: dict[str, int],
    event_month: str = '',
) -> int | None:
    """Resolve one final scope's zone from its group responses."""
    inferred = _final_zone_vote(groups, known_zones)
    if inferred is not None and 1 <= inferred <= JIUYOU_ZONE_COUNT:
        return inferred
    override = _final_zone_override_for_range(event_month, _single_final_range(groups) or 0)
    if override is not None and 1 <= override <= JIUYOU_ZONE_COUNT:
        return override
    fallback = _fallback_final_group_zone([group for group in groups if isinstance(group, dict)])
    if fallback is not None and 1 <= fallback <= JIUYOU_ZONE_COUNT:
        return fallback
    return None


def final_zone_by_range(
    groups: list[Any],
    known_zones: dict[str, int],
    event_month: str = '',
) -> dict[int, int]:
    """Resolve every final range in a (possibly two-zone) capture."""
    result: dict[int, int] = {}
    for range_index, subset in final_groups_by_range(groups).items():
        zone = final_zone_for_groups(subset, known_zones, event_month)
        if zone is not None:
            result[range_index] = zone
    return result


def final_capture_scopes(capture: dict[str, Any]) -> list[dict[str, Any]]:
    """Return every final zone scope present in a capture's groups."""
    if str(capture.get('half') or '') != 'final':
        return []
    event_month = str(capture.get('eventMonth') or '')
    known_zones = load_known_weekly_union_zones(event_month)
    zones = sorted(set(final_zone_by_range(capture.get('groups') or [], known_zones, event_month).values()))
    return [{'zone': zone, 'half': 'final'} for zone in zones if 1 <= zone <= JIUYOU_ZONE_COUNT]


def _resolve_final_capture_zone_with_known(
    capture: dict[str, Any],
    known_zones: dict[str, int],
) -> dict[str, Any]:
    if str(capture.get('half') or '') != 'final':
        return capture
    event_month = str(capture.get('eventMonth') or '')
    groups = capture.get('groups') or []
    # A final block capture carries two adjacent final ranges (two zones).
    # Keep the top-level zone tied to the primary group's range; split
    # records resolve each range independently when saved.
    primary_range = clean_int(capture.get('primaryGroupId')) // 100000 if capture.get('primaryGroupId') else None
    ranges = final_groups_by_range(groups)
    if primary_range and len(ranges) > 1 and primary_range in ranges:
        groups = ranges[primary_range]
    inferred = _final_zone_vote(groups, known_zones)
    if inferred is not None and 1 <= inferred <= JIUYOU_ZONE_COUNT:
        capture['zone'] = inferred
        return capture
    override_range = primary_range if primary_range in ranges else _single_final_range(groups)
    override = _final_zone_override_for_range(event_month, override_range or 0)
    if override is not None and 1 <= override <= JIUYOU_ZONE_COUNT:
        capture['zone'] = override
    return capture


def resolve_final_capture_zone(capture: dict[str, Any]) -> dict[str, Any]:
    """Correct a final capture's displayed zone while keeping detectedZone."""
    if str(capture.get('half') or '') != 'final':
        return capture
    known_zones = load_known_weekly_union_zones(str(capture.get('eventMonth') or ''))
    return _resolve_final_capture_zone_with_known(capture, known_zones)


def group_letter(index: int) -> str:
    value = index + 1
    label = ''
    while value > 0:
        value -= 1
        label = chr(65 + value % 26) + label
        value //= 26
    return label


def build_group_labels(targets: list[tuple[int, int]]) -> dict[tuple[int, int], str]:
    by_type: dict[tuple[int, int], set[int]] = {}
    for game_type, group_id in targets:
        try:
            activity = classify_game_type(game_type)
            classify_group_id(group_id, game_type)
        except RuntimeError:
            continue
        range_index = group_id // 100000
        by_type.setdefault((game_type, range_index), set()).add(group_id)
    result: dict[tuple[int, int], str] = {}
    for (game_type, _range_index), group_ids in by_type.items():
        activity = classify_game_type(game_type)
        prefix = activity['label']
        for index, group_id in enumerate(sorted(group_ids)):
            suffix = '' if game_type == 4 else group_letter(index)
            result[(game_type, group_id)] = f'{prefix}{suffix}'
    return result


def event_schedule(now: dt.datetime | None = None) -> tuple[str, int]:
    current = _as_china_time(now)
    competition_days = month_competition_saturdays(current.year, current.month)
    week_index = 1
    for index, day in enumerate(competition_days, 1):
        if current.date() >= day:
            # The first Saturday starts week 1; the second Saturday starts
            # week 2.  Dates between Saturdays remain in the prior week.
            week_index = index
        else:
            break
    return f'{current.year:04d}-{current.month:02d}', week_index


def group_targets(base_info: dict[str, Any]) -> list[tuple[int, int]]:
    targets: list[tuple[int, int]] = []
    for item in base_info.get('gameTypeGroupDataArray') or []:
        game_type = clean_int(item.get('gameType'))
        for group_id_value in item.get('groupIdArray') or []:
            target = (game_type, clean_int(group_id_value))
            try:
                classify_game_type(target[0])
                classify_group_id(target[1], target[0])
            except RuntimeError:
                continue
            if target not in targets:
                targets.append(target)
    fallback = (clean_int(base_info.get('gameType')), clean_int(base_info.get('group')))
    if not targets:
        try:
            classify_game_type(fallback[0])
            classify_group_id(fallback[1], fallback[0])
        except RuntimeError:
            pass
        else:
            targets.append(fallback)
    return sorted(targets)


def block_index_for_range(range_index: int) -> int:
    """Return the 1-based two-war-zone block that owns a weekly range."""
    return (range_index - 1) // JIUYOU_WEEKLY_BLOCK_RANGE_COUNT + 1


def block_index_for_zone(zone: int) -> int:
    """Return the 1-based two-war-zone block that owns a war zone."""
    return (zone - 1) // 2 + 1


def block_ranges(block_index: int) -> list[int]:
    start = (block_index - 1) * JIUYOU_WEEKLY_BLOCK_RANGE_COUNT + 1
    return list(range(start, start + JIUYOU_WEEKLY_BLOCK_RANGE_COUNT))


def weekly_block_ranges(targets: list[tuple[int, int]]) -> list[int]:
    """Expand weekly targets into every half-zone range of their block(s)."""
    ranges: set[int] = set()
    for game_type, group_id in targets:
        if game_type not in (1, 2):
            continue
        range_index = group_id // 100000
        if not 1 <= range_index <= JIUYOU_WEEKLY_RANGE_COUNT:
            continue
        for value in block_ranges(block_index_for_range(range_index)):
            if 1 <= value <= JIUYOU_WEEKLY_RANGE_COUNT:
                ranges.add(value)
    return sorted(ranges)


def infer_weekly_game_type(
    group_id: int,
    range_group_count: int,
    known_types: dict[int, int] | None = None,
    week_index: int | None = None,
) -> int:
    """Resolve gameType for a weekly group discovered outside 209501 targets.

    The role's own half zone comes from 209501 and is authoritative.  For the
    other three half zones of its block:
      * week 1: the first two offsets are 神威 (gameType 2), the rest 精锐;
      * week 2: the last three offsets are 神威;
      * week 3+: the last four offsets are 神威.
    When ``week_index`` is unknown the legacy week 3+ tail rule is kept.
    """
    if known_types:
        known = known_types.get(group_id)
        if known in (1, 2):
            return known
    offset = int(group_id) % 100000
    count = int(range_group_count)
    if week_index == 1:
        return 2 if 1 <= offset <= JIUYOU_FIRST_WEEK_DIVINE_GROUPS else 1
    if week_index == 2:
        return 2 if offset > count - JIUYOU_SECOND_WEEK_DIVINE_GROUPS else 1
    if offset > count - JIUYOU_DIVINE_GROUPS_PER_RANGE:
        return 2
    return 1


def same_weekly_block(zone: int, other_zone: int) -> bool:
    return (
        1 <= zone <= JIUYOU_ZONE_COUNT
        and 1 <= other_zone <= JIUYOU_ZONE_COUNT
        and block_index_for_zone(zone) == block_index_for_zone(other_zone)
    )


def _power_sort_value(row: dict[str, Any]) -> int:
    value = optional_int(row.get('power'))
    return value if value is not None and value >= 0 else -1


def derive_missing_overall_ranks(groups: list[dict[str, Any]]) -> int:
    """Fill ``overallRank`` for half zones without a 209517 leaderboard.

    209517 only returns the collecting role's own half zone.  Every other
    half zone of the block is fully enumerated by 209502 and its unions get
    their cumulative score from 209507, so the tier-wide placement can be
    rebuilt with the ordering observed on 209517: ``unionScore`` descending,
    union power descending for ties, ``unionId`` ascending as the final
    deterministic key.  A bucket is only ranked when every union has a score
    and a unique id; a partially read half stays untouched.  Buckets that
    already contain a 209517 rank are authoritative and never rewritten.
    """
    buckets: dict[tuple[int, int], list[dict[str, Any]]] = {}
    for group in groups:
        game_type = clean_int(group.get('gameType'))
        if game_type not in (1, 2):
            continue
        range_index = clean_int(group.get('groupId')) // 100000
        rows = [row for row in group.get('alliances') or [] if isinstance(row, dict)]
        buckets.setdefault((range_index, game_type), []).extend(rows)
    filled = 0
    for rows in buckets.values():
        if not rows or any(row.get('overallRank') is not None for row in rows):
            continue
        if any(optional_int(row.get('score')) is None for row in rows):
            continue
        union_ids = [str(row.get('unionId') or '') for row in rows]
        if any(not union_id for union_id in union_ids) or len(set(union_ids)) != len(rows):
            continue
        ordered = sorted(rows, key=lambda row: (
            -clean_int(row.get('score')),
            -_power_sort_value(row),
            clean_int(row.get('unionId')),
        ))
        for rank, row in enumerate(ordered, 1):
            row['overallRank'] = rank
            filled += 1
    return filled


def capture_primary_target(
    base_info: dict[str, Any], groups: list[dict[str, Any]],
) -> tuple[int, int]:
    """Choose the capture's battlefield without trusting an optional base field.

    ``209501.group`` normally identifies the current group, but can be absent
    or transiently zero even though the same response provides valid concrete
    targets and every ``209502`` group query has completed.  A successful
    collection must not lose all groups at the final normalization step merely
    because that optional current-group field is stale.
    """
    candidates = [
        (clean_int(base_info.get('gameType')), clean_int(base_info.get('group'))),
        *[
            (clean_int(group.get('gameType')), clean_int(group.get('groupId')))
            for group in groups
            if isinstance(group, dict)
        ],
    ]
    for game_type, group_id in candidates:
        try:
            classify_game_type(game_type)
            classify_group_id(group_id, game_type)
        except RuntimeError:
            continue
        return game_type, group_id
    raise CaptureBuildError('采集到的九幽分组缺少有效战区信息')


def build_capture(
    base_info: dict[str, Any],
    groups: list[dict[str, Any]],
    ranks: dict[int, dict[str, Any]],
    powers: dict[int, str | None],
    *,
    captured_at: dt.datetime | None = None,
    account_id: str | None = None,
    history_points: dict[int, dict[str, Any]] | None = None,
    group_rank_results: bool = True,
) -> dict[str, Any]:
    targets = [(clean_int(group.get('gameType')), clean_int(group.get('groupId'))) for group in groups]
    labels = build_group_labels(targets)
    capture_groups: list[dict[str, Any]] = []
    group_rank_evidence = False
    for response in sorted(groups, key=lambda row: (clean_int(row.get('gameType')), clean_int(row.get('groupId')))):
        game_type = clean_int(response.get('gameType'))
        group_id = clean_int(response.get('groupId'))
        classification = classify_game_type(game_type)
        classify_group_id(group_id, game_type)
        alliances = []
        for item in sorted(response.get('groupInfo') or [], key=lambda row: clean_int(row.get('rank'), 999)):
            union_id = clean_int(item.get('unionId'))
            rank = ranks.get(union_id, {})
            history = (history_points or {}).get(union_id) or {}
            score = optional_int(rank.get('unionScore')) if rank else None
            overall_rank = optional_int(rank.get('unionRank')) if rank else None
            if score is None and history.get('score') is not None:
                score = optional_int(history.get('score'))
            group_rank = optional_int(item.get('rank'))
            if group_rank is None or not 1 <= group_rank <= 12:
                group_rank = optional_int(history.get('rank'))
            if group_rank is not None and not 1 <= group_rank <= 12:
                group_rank = None
            city_score = optional_int(item.get('cityScore'))
            if city_score is None or city_score < 0:
                city_score = optional_int(history.get('point'))
            if city_score is not None and city_score < 0:
                city_score = None
            alliances.append({
                'seedRank': clean_int(item.get('rank')),
                'unionId': str(union_id),
                'name': str(item.get('unionName') or ''),
                'leaderName': str(item.get('masterName') or ''),
                'power': powers.get(union_id),
                'score': score,
                'overallRank': overall_rank,
                'groupRank': group_rank,
                'cityScore': city_score,
            })
        group_ranks = [row['groupRank'] for row in alliances if row['groupRank'] is not None]
        if (
            alliances
            and 1 <= len(alliances) <= 12
            and len(group_ranks) == len(alliances)
            and len(set(group_ranks)) == len(alliances)
        ):
            group_rank_evidence = True
        capture_groups.append({
            'gameType': game_type,
            'groupId': group_id,
            'groupLabel': labels.get((game_type, group_id), str(group_id)),
            'tier': classification['tier'],
            'alliances': alliances,
        })

    # 209517 is authoritative for the role's own half.  Sibling halves of a
    # block get their tier-wide placement rebuilt from 209507 scores + power.
    derive_missing_overall_ranks(capture_groups)

    primary_game_type, primary_group_id = capture_primary_target(base_info, groups)
    primary = classify_group_id(primary_group_id, primary_game_type)
    score_values = [
        clean_int(row.get('unionScore'))
        for row in ranks.values()
        if row.get('unionScore') is not None
    ]
    event_month, week_index = event_schedule(captured_at)
    result_week = completed_week_index(captured_at)
    # A post-match 209502 snapshot carries each alliance's latest settled
    # within-group placement (rank/cityScore), which is itself a result signal
    # even when the role's own 209517 leaderboard read failed or only covers
    # its own half zone.
    has_settled_scores = (
        any(score > 0 for score in score_values)
        or (group_rank_results and result_week >= 1 and group_rank_evidence)
    )
    capture = {
        'id': str(uuid.uuid4()),
        'accountId': str(account_id or '').strip() or None,
        'eventMonth': event_month,
        'weekIndex': week_index,
        # The score response may be collected on Saturday evening or later;
        # derive the result week from the China-time match cutoff rather than
        # the currently displayed grouping week.
        'resultWeekIndex': result_week,
        'createdAt': now_iso(),
        'reviewedAt': None,
        'status': 'pending_review',
        'zone': primary['zone'],
        'half': 'final' if primary_game_type in (3, 4) else primary['half'],
        'detectedZone': primary['zone'],
        # Final brackets are an activity scope, while detectedHalf remains
        # the historical group-id half used by the import consistency checks.
        'detectedHalf': primary['half'],
        'primaryGameType': primary_game_type,
        'primaryGroupId': primary_group_id,
        'hasSettledScores': has_settled_scores,
        'groups': capture_groups,
    }
    return capture


def build_local_import_package(capture: dict[str, Any], *, exported_at: str | None = None) -> dict[str, Any]:
    """Return the strict, credential-free envelope accepted by the website.

    Keep this explicit rather than serializing ``capture`` wholesale: new
    collector-only fields cannot accidentally become upload fields, and the
    private account id never leaves the local machine.
    """
    groups: list[dict[str, Any]] = []
    for group in capture.get('groups') or []:
        if not isinstance(group, dict):
            continue
        alliances: list[dict[str, Any]] = []
        for alliance in group.get('alliances') or []:
            if not isinstance(alliance, dict):
                continue
            alliances.append({
                'seedRank': clean_int(alliance.get('seedRank')),
                'unionId': str(alliance.get('unionId') or ''),
                'name': str(alliance.get('name') or ''),
                'leaderName': str(alliance.get('leaderName') or ''),
                'power': alliance.get('power'),
                'score': optional_int(alliance.get('score')),
                'overallRank': optional_int(alliance.get('overallRank')),
                'groupRank': optional_int(alliance.get('groupRank')),
                'cityScore': optional_int(alliance.get('cityScore')),
            })
        groups.append({
            'gameType': clean_int(group.get('gameType')),
            'groupId': clean_int(group.get('groupId')),
            'groupLabel': str(group.get('groupLabel') or ''),
            'tier': str(group.get('tier') or ''),
            'alliances': alliances,
        })
    return {
        'format': 'wendingtai-jiuyou-import',
        'version': 1,
        'exportedAt': exported_at or now_iso(),
        'capture': {
            'eventMonth': str(capture.get('eventMonth') or ''),
            'weekIndex': clean_int(capture.get('weekIndex')),
            'resultWeekIndex': clean_int(capture.get('resultWeekIndex')),
            'createdAt': str(capture.get('createdAt') or ''),
            'zone': clean_int(capture.get('zone')),
            'half': str(capture.get('half') or ''),
            'detectedZone': clean_int(capture.get('detectedZone')),
            'detectedHalf': str(capture.get('detectedHalf') or ''),
            'primaryGameType': clean_int(capture.get('primaryGameType')),
            'primaryGroupId': clean_int(capture.get('primaryGroupId')),
            'hasSettledScores': capture.get('hasSettledScores') is True,
            'groups': groups,
        },
    }


def capture_schedule_week(capture: dict[str, Any]) -> int:
    fallback = clean_int(capture.get('weekIndex'))
    created_at = str(capture.get('createdAt') or '').strip()
    try:
        captured_at = dt.datetime.fromisoformat(created_at.replace('Z', '+00:00'))
    except ValueError:
        return fallback
    event_month, week_index = event_schedule(captured_at)
    return week_index if event_month == str(capture.get('eventMonth') or '') else fallback


def capture_keys(capture: dict[str, Any]) -> set[str]:
    prefix = f"{capture.get('eventMonth')}:{capture_schedule_week(capture)}"
    return {
        f"{prefix}:{clean_int(group.get('gameType'))}:{clean_int(group.get('groupId'))}"
        for group in capture.get('groups') or []
        if isinstance(group, dict)
    }


def _capture_group_key(capture: dict[str, Any], group: dict[str, Any]) -> str:
    return (
        f"{capture.get('eventMonth')}:{capture_schedule_week(capture)}:"
        f"{clean_int(group.get('gameType'))}:{clean_int(group.get('groupId'))}"
    )


def _has_valid_union_identity(row: Any) -> bool:
    if not isinstance(row, dict):
        return False
    return clean_int(row.get('unionId', row.get('union_id'))) > 0


def _validate_capture_group_alliances(capture: Any) -> None:
    """Reject captures that would persist an empty or unidentifiable group."""
    if not isinstance(capture, dict):
        raise CaptureBuildError('九幽采集未返回有效分组')
    groups = capture.get('groups')
    if not isinstance(groups, list) or not groups:
        raise CaptureBuildError('九幽采集未返回有效分组')
    for group in groups:
        if not isinstance(group, dict):
            raise CaptureBuildError('九幽采集分组格式无效')
        alliances = group.get('alliances')
        if (
            not isinstance(alliances, list)
            or not alliances
            or not any(_has_valid_union_identity(row) for row in alliances)
        ):
            raise CaptureBuildError('九幽分组响应未包含有效妖盟')


def _group_identity(group: dict[str, Any]) -> tuple[int, int]:
    return clean_int(group.get('gameType')), clean_int(group.get('groupId'))


def _row_union_id(row: dict[str, Any]) -> str:
    value = row.get('unionId', row.get('union_id'))
    if value is None:
        return ''
    return str(value)


def _settlement_final_rank(value: Any) -> int | None:
    """Parse a persisted final rank without truncating invalid float values."""
    if isinstance(value, bool):
        return None
    if isinstance(value, float) and (
        not math.isfinite(value) or not value.is_integer()
    ):
        return None
    return optional_int(value)


def _row_score(row: dict[str, Any]) -> int | None:
    value = row.get('score', row.get('unionScore'))
    parsed = optional_int(value)
    return parsed if parsed is not None and parsed >= 0 else None


def _row_overall_rank(row: dict[str, Any]) -> int | None:
    value = row.get('overallRank', row.get('unionRank'))
    parsed = optional_int(value)
    return parsed if parsed is not None and parsed > 0 else None


def _row_group_rank(row: dict[str, Any]) -> int | None:
    """Return the within-group placement (209502 rank / 209507 latest rank)."""
    value = optional_int(row.get('groupRank', row.get('group_rank')))
    return value if value is not None and 1 <= value <= 12 else None


def _row_city_score(row: dict[str, Any]) -> int | None:
    """Return the within-group city score (209502 cityScore / 209507 point)."""
    value = optional_int(row.get('cityScore', row.get('city_score')))
    return value if value is not None and value >= 0 else None


def _row_has_collection_rank(row: dict[str, Any]) -> bool:
    """Whether a row's score/rank snapshot is complete enough to publish.

    ``groupRank`` + ``cityScore`` replace ``overallRank`` for the three block
    halves whose tier-wide leaderboard is not readable from this role, but a
    missing cumulative ``score`` (209517 or 209507) still counts as missing.
    """
    if _row_group_rank(row) is not None and _row_city_score(row) is not None:
        return row.get('score') is not None or row.get('overallRank') is not None
    return row.get('score') is not None and row.get('overallRank') is not None


def _china_month_from_timestamp(value: int) -> str:
    try:
        moment = dt.datetime.fromtimestamp(int(value), tz=dt.timezone.utc).astimezone(CHINA_TZ)
    except (OverflowError, OSError, TypeError, ValueError):
        return ''
    return f'{moment.year:04d}-{moment.month:02d}'


def summarize_group_point_history(
    response: dict[str, Any], *, game_type: int, event_month: str | None = None,
) -> dict[str, int | None] | None:
    """Summarize one 209507 response into latest placement and season points.

    Each record is one weekly round with a within-group ``rank`` and city
    ``point``; that round's added points are ``13 - rank``.  Only rounds from
    the group's own activity type count, mirroring how 209517 totals reset
    when an alliance changes between elite and divine.
    """
    if clean_int(response.get('ret'), -1) != 0:
        return None
    entries: list[tuple[int, int, int | None]] = []
    for item in response.get('info') or []:
        if not isinstance(item, dict):
            continue
        rank = optional_int(item.get('rank'))
        if rank is None or not 1 <= rank <= 12:
            continue
        entry_type = optional_int(item.get('gameType'))
        if entry_type is not None and entry_type != game_type:
            continue
        timestamp = optional_int(item.get('time')) or 0
        if event_month and timestamp and _china_month_from_timestamp(timestamp) != event_month:
            continue
        point = optional_int(item.get('point'))
        entries.append((timestamp, rank, point if point is not None and point >= 0 else None))
    if not entries:
        return None
    entries.sort(key=lambda entry: entry[0])
    _, latest_rank, latest_point = entries[-1]
    return {
        'rank': latest_rank,
        'point': latest_point,
        'score': sum(13 - rank for _, rank, _ in entries),
    }


def _capture_scope(capture: dict[str, Any]) -> tuple[Any, Any, Any]:
    return capture.get('eventMonth'), capture.get('zone'), capture.get('half')


def _same_scope(left: dict[str, Any], right: dict[str, Any]) -> bool:
    return _capture_scope(left) == _capture_scope(right)


def _same_final_settlement_scope(left: dict[str, Any], right: dict[str, Any]) -> bool:
    """Final placement may cross a manually corrected zone, but not its event week."""
    return (
        str(left.get('eventMonth') or '') == str(right.get('eventMonth') or '')
        and left.get('half') == 'final'
        and right.get('half') == 'final'
        and capture_schedule_week(left) == capture_schedule_week(right)
    )


MAX_SETTLEMENT_ACCOUNT_IDS = 32
MAX_SETTLEMENT_ACCOUNT_ID_LENGTH = 128


def _safe_settlement_account_id(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    if any(ord(char) < 32 or ord(char) == 127 for char in value):
        return None
    account_id = value.strip()
    if (
        not account_id
        or len(account_id) > MAX_SETTLEMENT_ACCOUNT_ID_LENGTH
    ):
        return None
    return account_id


def _register_settlement_source(target: dict[str, Any], account_id: Any) -> bool:
    'Record one server-side account source without changing its original owner.'
    source_id = _safe_settlement_account_id(account_id)
    if source_id is None:
        return False
    raw_ids = target.get('settlementAccountIds')
    normalized: list[str] = []
    if isinstance(raw_ids, list):
        for value in raw_ids:
            candidate = _safe_settlement_account_id(value)
            if candidate and candidate not in normalized:
                normalized.append(candidate)
    if source_id in normalized:
        retained = [value for value in normalized if value != source_id][-31:] + [source_id]
    else:
        retained = normalized[-31:] + [source_id]
    if raw_ids == retained:
        return False
    target['settlementAccountIds'] = retained
    return True


def _same_capture_period(left: dict[str, Any], right: dict[str, Any]) -> bool:
    return (
        str(left.get('eventMonth') or '') == str(right.get('eventMonth') or '')
        and capture_schedule_week(left) == capture_schedule_week(right)
    )


def _capture_group_scope_matches(
    capture: dict[str, Any], group: dict[str, Any], *, allow_manual_final_zone: bool = False,
) -> bool:
    try:
        location = classify_group_id(
            clean_int(group.get('groupId')), clean_int(group.get('gameType')),
        )
    except (RuntimeError, TypeError, ValueError):
        return False
    half = 'final' if clean_int(group.get('gameType')) in (3, 4) else location['half']
    if allow_manual_final_zone and capture.get('half') == 'final' and half == 'final':
        return True
    return (capture.get('zone'), capture.get('half')) == (location['zone'], half)


def _unique_group_by_identity(
    capture: dict[str, Any], identity: tuple[int, int]
) -> dict[str, Any] | None:
    matches = [
        group for group in capture.get('groups') or []
        if isinstance(group, dict) and _group_identity(group) == identity
    ]
    return matches[0] if len(matches) == 1 else None


def _reliable_group_identity_match(
    target_group: dict[str, Any], source_group: dict[str, Any]
) -> bool:
    'Require one unambiguous group; exact union membership permits seed reordering.'
    if _group_identity(target_group) != _group_identity(source_group):
        return False

    def maps(group: dict[str, Any]):
        by_union: dict[str, int] = {}
        by_seed: dict[int, str] = {}
        rows = group.get('alliances')
        if not isinstance(rows, list) or not rows:
            return None
        for row in rows:
            if not isinstance(row, dict):
                return None
            union_id = _row_union_id(row)
            seed_rank = _row_seed_rank(row)
            if (
                not union_id or clean_int(union_id) <= 0 or seed_rank is None
                or union_id in by_union or seed_rank in by_seed
            ):
                return None
            by_union[union_id] = seed_rank
            by_seed[seed_rank] = union_id
        return by_union, by_seed

    target_maps = maps(target_group)
    source_maps = maps(source_group)
    if target_maps is None or source_maps is None:
        return False
    target_unions, target_seeds = target_maps
    source_unions, source_seeds = source_maps
    if target_unions.keys() == source_unions.keys():
        return True
    for union_id in target_unions.keys() & source_unions.keys():
        if target_unions[union_id] != source_unions[union_id]:
            return False
    for seed_rank in target_seeds.keys() & source_seeds.keys():
        if target_seeds[seed_rank] != source_seeds[seed_rank]:
            return False
    return any(
        target_unions[union_id] == source_unions[union_id]
        for union_id in target_unions.keys() & source_unions.keys()
    )


def _reliable_capture_group_match(
    target: dict[str, Any],
    target_group: dict[str, Any],
    source: dict[str, Any],
    source_group: dict[str, Any],
) -> bool:
    if not _reliable_group_identity_match(target_group, source_group):
        return False
    identity = _group_identity(target_group)
    target_union_ids = set(_rows_by_union(target_group))
    source_union_ids = set(_rows_by_union(source_group))
    matched = target_union_ids & source_union_ids
    if not matched:
        return False
    for capture, expected_group in ((target, target_group), (source, source_group)):
        locations: dict[str, set[tuple[int, int]]] = {}
        counts: dict[str, int] = {}
        for group in capture.get('groups') or []:
            if not isinstance(group, dict):
                continue
            group_identity = _group_identity(group)
            for row in group.get('alliances') or []:
                if not isinstance(row, dict):
                    continue
                union_id = _row_union_id(row)
                if union_id:
                    counts[union_id] = counts.get(union_id, 0) + 1
                    locations.setdefault(union_id, set()).add(group_identity)
        for union_id in matched:
            if (
                counts.get(union_id) != 1
                or locations.get(union_id) != {_group_identity(expected_group)}
            ):
                return False
    return identity == _group_identity(source_group)


def _settlement_group_state(group: dict[str, Any]) -> tuple[str, str]:
    raw_rows = group.get('alliances')
    if not isinstance(raw_rows, list):
        return 'pending', 'incomplete_result_data'
    rows = [row for row in raw_rows if isinstance(row, dict)]
    all_rows_are_dicts = len(rows) == len(raw_rows)
    union_ids = [_row_union_id(row).strip() for row in rows]
    final_ranks = [_settlement_final_rank(row.get('finalRank')) for row in rows]
    valid_ranks = [rank for rank in final_ranks if rank is not None and 1 <= rank <= 12]
    fully_settled = (
        bool(rows)
        and all_rows_are_dicts
        and all(union_ids)
        and len(set(union_ids)) == len(rows)
        and len(valid_ranks) == len(rows)
        and len(set(valid_ranks)) == len(rows)
    )
    if fully_settled:
        return 'settled', ''
    if valid_ranks:
        return 'partial', 'partial_final_rank'
    if any(rank is not None for rank in final_ranks):
        return 'pending', 'invalid_final_rank'
    return 'pending', 'final_rank_missing'


def settlement_summary(
    captures: list[dict[str, Any]],
    warning_codes: dict[tuple[int, int], str] | None = None,
) -> dict[str, Any]:
    'Summarize persisted final-rank coverage without treating score reads as settlement.'
    groups = [
        group
        for capture in captures
        if isinstance(capture, dict)
        for group in capture.get('groups') or []
        if isinstance(group, dict)
    ]
    fully_settled = 0
    partial = 0
    pending = 0
    warnings: list[dict[str, Any]] = []
    for group in groups:
        state, code = _settlement_group_state(group)
        if state == 'settled':
            fully_settled += 1
            continue
        if state == 'partial':
            partial += 1
        else:
            pending += 1
        if len(warnings) < 24:
            identity = _group_identity(group)
            warnings.append({
                'gameType': identity[0],
                'groupId': identity[1],
                'code': (warning_codes or {}).get(identity, code),
            })
    if groups and fully_settled == len(groups):
        state = 'settled'
    elif fully_settled or partial:
        state = 'partial'
    else:
        state = 'unsettled'
    return {
        'settlementState': state,
        'fullySettledGroupCount': fully_settled,
        'partialSettlementGroupCount': partial,
        'pendingSettlementGroupCount': pending,
        'settlementWarnings': warnings,
    }


def _add_settlement_summary(
    summary: dict[str, Any],
    captures: list[dict[str, Any]],
    warning_codes: dict[tuple[int, int], str] | None = None,
) -> None:
    summary.update(settlement_summary(captures, warning_codes))




def _settlement_warning_codes(
    captures: list[dict[str, Any]],
    target: dict[str, Any],
    incoming: dict[str, Any],
    *,
    baseline_overrides: dict[tuple[tuple[int, int], str], int | None] | None = None,
    blocked_group_identities: set[tuple[int, int]] | None = None,
    blocked_union_ids: set[str] | None = None,
) -> dict[tuple[int, int], str]:
    'Explain unsettled groups using only bounded, non-sensitive reason codes.'
    result: dict[tuple[int, int], str] = {}
    incoming_groups: dict[tuple[int, int], dict[str, Any]] = {}
    incoming_ambiguous: set[tuple[int, int]] = set()
    for group in incoming.get('groups') or []:
        if not isinstance(group, dict):
            continue
        identity = _group_identity(group)
        if identity in incoming_groups:
            incoming_ambiguous.add(identity)
        incoming_groups[identity] = group
    current_map = _build_rank_map(incoming)
    for target_group in target.get('groups') or []:
        if not isinstance(target_group, dict):
            continue
        identity = _group_identity(target_group)
        state, _default_code = _settlement_group_state(target_group)
        if state == 'settled':
            continue
        target_rows = target_group.get('alliances')
        if (
            blocked_group_identities and identity in blocked_group_identities
        ) or (
            blocked_union_ids and isinstance(target_rows, list) and any(
                _row_union_id(row) in blocked_union_ids
                for row in target_rows if isinstance(row, dict)
            )
        ):
            result[identity] = 'identity_conflict'
            continue
        if identity in incoming_ambiguous:
            result[identity] = 'identity_conflict'
            continue
        incoming_group = incoming_groups.get(identity)
        if incoming_group is None:
            result[identity] = 'incomplete_result_data'
            continue
        raw_target_rows = target_group.get('alliances')
        target_rows = [row for row in raw_target_rows or [] if isinstance(row, dict)]
        if not isinstance(raw_target_rows, list) or len(target_rows) != len(raw_target_rows):
            result[identity] = 'incomplete_result_data'
            continue
        if target.get('half') == 'final':
            rank_map = _incoming_group_rank_map(target_group, incoming_group)
            if rank_map is None or len(rank_map) < len(target_rows):
                result[identity] = 'incomplete_result_data'
            else:
                result[identity] = 'no_valid_score_delta'
            continue
        target_unions = _rows_by_union(target_group)
        if not target_unions or any(
            union_id not in current_map or current_map[union_id].get('score') is None
            for union_id in target_unions
        ):
            result[identity] = 'incomplete_result_data'
            continue
        baseline = _snapshot_baseline_scores(
            captures, target, target_group, baseline_overrides
        )
        if any(union_id not in baseline for union_id in target_unions):
            result[identity] = 'missing_baseline'
            continue
        deltas = {
            union_id: current_map[union_id]['score'] - baseline[union_id]
            for union_id in target_unions
        }
        counts = {delta: list(deltas.values()).count(delta) for delta in set(deltas.values())}
        valid = [
            delta for delta in deltas.values()
            if 1 <= delta <= 12 and counts[delta] == 1
        ]
        if not valid or len(valid) < len(target_unions):
            result[identity] = 'no_valid_score_delta'
    return result


def settlement_job_fields(summary: dict[str, Any]) -> dict[str, Any]:
    'Return the stable settlement summary fields used by final job records.'
    defaults = {
        'settlementState': 'unsettled',
        'fullySettledGroupCount': 0,
        'partialSettlementGroupCount': 0,
        'pendingSettlementGroupCount': 0,
        'settlementWarnings': [],
    }
    return {
        key: copy.deepcopy(summary.get(key, default))
        for key, default in defaults.items()
    }


def settlement_status_message(
    summary: dict[str, Any], *, scores_read: bool = False
) -> str:
    fields = settlement_job_fields(summary)
    state = fields['settlementState']
    complete = clean_int(fields['fullySettledGroupCount'])
    partial = clean_int(fields['partialSettlementGroupCount'])
    pending = clean_int(fields['pendingSettlementGroupCount'])
    if state == 'settled':
        return f'完整结算{complete}个分组'
    if state == 'partial':
        return f'部分结果：完整{complete}组、部分{partial}组、待结算{pending}组'
    return '积分已读但尚未结算' if scores_read else '尚未读取到可确认的结算结果'


def _group_by_identity(capture: dict[str, Any], identity: tuple[int, int]) -> dict[str, Any] | None:
    for group in capture.get('groups') or []:
        if isinstance(group, dict) and _group_identity(group) == identity:
            return group
    return None


def _rows_by_union(group: dict[str, Any]) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for row in group.get('alliances') or []:
        if isinstance(row, dict):
            union_id = _row_union_id(row)
            if union_id and union_id not in result:
                result[union_id] = row
    return result


def _row_seed_rank(row: dict[str, Any]) -> int | None:
    """Return a valid within-group seed rank, keeping missing values distinct."""
    value = optional_int(row.get('seedRank', row.get('rank')))
    return value if value is not None and 1 <= value <= 12 else None


def _row_has_power(row: dict[str, Any]) -> bool:
    """Whether a row contains a non-empty power value worth preserving."""
    value = row.get('power')
    if value is None:
        return False
    return not (isinstance(value, str) and not value.strip())


def _capture_row_keys(capture: dict[str, Any]) -> set[tuple[tuple[int, int], str]]:
    """Return group/union identities present in a capture."""
    keys: set[tuple[tuple[int, int], str]] = set()
    for group in capture.get('groups') or []:
        if not isinstance(group, dict):
            continue
        identity = _group_identity(group)
        for row in group.get('alliances') or []:
            if not isinstance(row, dict):
                continue
            union_id = _row_union_id(row)
            if union_id:
                keys.add((identity, union_id))
    return keys


def _safe_new_alliance_row(row: dict[str, Any]) -> dict[str, Any] | None:
    """Copy only public alliance fields when appending a newly seen row."""
    union_id = _row_union_id(row)
    seed_rank = _row_seed_rank(row)
    if not union_id or seed_rank is None:
        return None
    return {
        'seedRank': seed_rank,
        'unionId': union_id,
        'name': str(row.get('name') or row.get('unionName') or ''),
        'leaderName': str(row.get('leaderName') or row.get('masterName') or ''),
        'power': row.get('power'),
        'score': _row_score(row),
        'overallRank': _row_overall_rank(row),
        'groupRank': _row_group_rank(row),
        'cityScore': _row_city_score(row),
    }


def _incoming_group_rank_map(
    target_group: dict[str, Any],
    incoming_group: dict[str, Any] | None,
) -> dict[str, int] | None:
    """Return authoritative final ranks for matched rows with valid rank data.

    Ordinary-week ranks belong to the tier-wide leaderboard and callers must
    not use this map as group placement. Short groups are valid, but every row
    saved for the target must match a unique incoming union and seed rank.
    Rows without a usable rank are omitted; duplicate ranks are omitted too.
    """
    if incoming_group is None:
        return None
    target_rows = target_group.get('alliances') or []
    incoming_rows = incoming_group.get('alliances') or []
    if not 1 <= len(target_rows) <= 12 or not 1 <= len(incoming_rows) <= 12:
        return None
    incoming_by_union: dict[str, dict[str, Any]] = {}
    for row in incoming_rows:
        if not isinstance(row, dict):
            return None
        union_id = _row_union_id(row)
        if not union_id or union_id in incoming_by_union:
            return None
        incoming_by_union[union_id] = row
    candidate_ranks: dict[str, int] = {}
    target_union_ids: set[str] = set()
    for row in target_rows:
        if not isinstance(row, dict):
            return None
        union_id = _row_union_id(row)
        seed_rank = _row_seed_rank(row)
        incoming_row = incoming_by_union.get(union_id)
        if not union_id or union_id in target_union_ids or seed_rank is None or incoming_row is None:
            return None
        target_union_ids.add(union_id)
        if _row_seed_rank(incoming_row) != seed_rank:
            return None
        rank = _row_overall_rank(incoming_row)
        if rank is not None and 1 <= rank <= 12:
            candidate_ranks[union_id] = rank
    rank_counts: dict[int, int] = {}
    for rank in candidate_ranks.values():
        rank_counts[rank] = rank_counts.get(rank, 0) + 1
    return {
        union_id: rank for union_id, rank in candidate_ranks.items()
        if rank_counts[rank] == 1
    }


def _snapshot_baseline_scores(
    captures: list[dict[str, Any]],
    target: dict[str, Any],
    target_group: dict[str, Any],
    overrides: dict[tuple[tuple[int, int], str], int | None] | None = None,
    sources: dict[str, dict[str, Any]] | None = None,
) -> dict[str, int]:
    """Resolve baselines by stable union id in the previous result period.

    Group numbers are reassigned weekly. A genuine observed same-week baseline
    wins, but a legacy unprovenanced value must not mask newer period evidence.
    """
    identity = _group_identity(target_group)
    result: dict[str, int] = {}
    target_rows = _rows_by_union(target_group)
    target_result_week = optional_int(target.get('resultWeekIndex')) or 0
    target_week = optional_int(target.get('weekIndex')) or 1
    previous_week = target_week - 1
    candidates = [
        capture for capture in captures
        if str(capture.get('id') or '') != str(target.get('id') or '')
        and _same_scope(capture, target)
        and (optional_int(capture.get('weekIndex')) or 0) <= target_week
        and optional_int(capture.get('resultWeekIndex')) == previous_week
        and capture.get('hasSettledScores') is True
        and str(capture.get('createdAt') or '') <= str(target.get('createdAt') or '')
    ]
    candidates.sort(key=lambda capture: (
        str(capture.get('createdAt') or ''),
        str(capture.get('id') or ''),
    ), reverse=True)
    for union_id, row in target_rows.items():
        saved = optional_int(row.get('settlementBaselineScore'))
        provenance = row.get('settlementBaselineSource')
        trusted = (isinstance(provenance, dict) and provenance.get('kind') == 'pre_match'
                   and provenance.get('captureId') == target.get('id')
                   and optional_int(provenance.get('resultWeekIndex')) == previous_week)
        if saved is not None and saved >= 0 and trusted:
            result[union_id] = saved
            if sources is not None:
                sources[union_id] = dict(provenance)
            continue
        if (target.get('half') == 'final' or target_result_week == previous_week
                or (target_week == 1 and target_result_week <= 1)):
            score = (overrides[(identity, union_id)] if overrides and (identity, union_id) in overrides
                     else saved if saved is not None else _row_score(row))
            if score is not None and score >= 0:
                result[union_id] = score
                if sources is not None:
                    sources[union_id] = {'kind': 'pre_match', 'captureId': str(target.get('id') or ''),
                                         'resultWeekIndex': previous_week}
                continue
        ambiguous = False
        for capture in candidates:
            matches = [item for group in capture.get('groups') or [] if isinstance(group, dict)
                       for item in group.get('alliances') or [] if isinstance(item, dict)
                       and _row_union_id(item) == union_id]
            if len(matches) > 1:
                ambiguous = True
                break
            score = _row_score(matches[0]) if matches else None
            if score is not None:
                result[union_id] = score
                if sources is not None:
                    sources[union_id] = {'kind': 'previous_result', 'captureId': str(capture.get('id') or ''),
                                         'resultWeekIndex': previous_week}
                break
        if not ambiguous and union_id not in result and saved is not None and saved >= 0:
            result[union_id] = saved
    return result


def _build_rank_map(capture: dict[str, Any]) -> dict[str, dict[str, int | None]]:
    """Build a union-id keyed rank snapshot from one capture.

    Duplicate union ids are removed because their score provenance is
    ambiguous. Every valid returned row participates, even when its group is
    smaller than the game's usual twelve seats.
    """
    rank_map: dict[str, dict[str, int | None]] = {}
    ambiguous: set[str] = set()
    for group in capture.get('groups') or []:
        if not isinstance(group, dict):
            continue
        rows = _rows_by_union(group)
        for union_id, row in rows.items():
            if union_id in ambiguous:
                continue
            snapshot = {
                'score': _row_score(row),
                'overallRank': _row_overall_rank(row),
                'groupRank': _row_group_rank(row),
                'cityScore': _row_city_score(row),
            }
            existing = rank_map.get(union_id)
            if existing is not None:
                rank_map.pop(union_id, None)
                ambiguous.add(union_id)
            else:
                rank_map[union_id] = snapshot
    return rank_map


def _merge_capture_scores(
    existing: dict[str, Any],
    incoming: dict[str, Any],
    *,
    blocked_group_identities: set[tuple[int, int]] | None = None,
    blocked_union_ids: set[str] | None = None,
) -> int:
    """Merge a duplicate snapshot without guessing row identity.

    A later response can contain an alliance which was absent from an earlier
    partial response.  It is safe to append that row only when both its
    ``unionId`` and its within-group ``seedRank`` are unique and consistent.
    Conflicting rows are left untouched and their group is blocked from
    settlement for this response.  This is deliberately stricter than a
    union-id-only merge: a changed seed rank can otherwise attach a score to
    the wrong alliance.
    """
    if blocked_group_identities is not None:
        blocked_group_identities.clear()
    if blocked_union_ids is not None:
        blocked_union_ids.clear()

    existing_groups: dict[tuple[int, int], list[dict[str, Any]]] = {}
    existing_union_locations: dict[str, list[tuple[tuple[int, int], dict[str, Any]]]] = {}
    for group in existing.get('groups') or []:
        if not isinstance(group, dict):
            continue
        identity = _group_identity(group)
        existing_groups.setdefault(identity, []).append(group)
        for row in group.get('alliances') or []:
            if not isinstance(row, dict):
                continue
            union_id = _row_union_id(row)
            if union_id:
                existing_union_locations.setdefault(union_id, []).append((identity, row))

    incoming_union_locations: dict[str, list[tuple[tuple[int, int], dict[str, Any]]]] = {}
    for group in incoming.get('groups') or []:
        if not isinstance(group, dict):
            continue
        identity = _group_identity(group)
        for row in group.get('alliances') or []:
            if not isinstance(row, dict):
                continue
            union_id = _row_union_id(row)
            if union_id:
                incoming_union_locations.setdefault(union_id, []).append((identity, row))
    ambiguous_incoming_unions = {
        union_id for union_id, locations in incoming_union_locations.items()
        if len(locations) != 1
    }

    changed_rows = 0
    changed_row_ids: set[str] = set()
    for incoming_group in incoming.get('groups') or []:
        if not isinstance(incoming_group, dict):
            continue
        identity = _group_identity(incoming_group)
        matching_groups = existing_groups.get(identity, [])
        # A duplicate capture can be identified by one group key while a
        # malformed payload contains another copy of that key.  Do not choose
        # between duplicate targets.
        if len(matching_groups) != 1:
            continue
        existing_group = matching_groups[0]
        existing_rows = [
            row for row in existing_group.get('alliances') or []
            if isinstance(row, dict)
        ]
        existing_union_rows: dict[str, dict[str, Any]] = {}
        existing_union_counts: dict[str, int] = {}
        existing_seed_rows: dict[int, dict[str, Any]] = {}
        existing_seed_counts: dict[int, int] = {}
        for row in existing_rows:
            union_id = _row_union_id(row)
            if union_id:
                existing_union_counts[union_id] = existing_union_counts.get(union_id, 0) + 1
                existing_union_rows.setdefault(union_id, row)
            seed_rank = _row_seed_rank(row)
            if seed_rank is not None:
                existing_seed_counts[seed_rank] = existing_seed_counts.get(seed_rank, 0) + 1
                existing_seed_rows.setdefault(seed_rank, row)

        incoming_rows = [
            row for row in incoming_group.get('alliances') or []
            if isinstance(row, dict)
        ]
        incoming_seed_counts: dict[int, int] = {}
        for row in incoming_rows:
            seed_rank = _row_seed_rank(row)
            if seed_rank is not None:
                incoming_seed_counts[seed_rank] = incoming_seed_counts.get(seed_rank, 0) + 1
        ambiguous_incoming_seeds = {
            seed_rank for seed_rank, count in incoming_seed_counts.items() if count != 1
        }
        ambiguous_existing_unions = {
            union_id for union_id, count in existing_union_counts.items() if count != 1
        }
        ambiguous_existing_seeds = {
            seed_rank for seed_rank, count in existing_seed_counts.items() if count != 1
        }
        group_conflicted = False
        appended = False

        def mark_conflict(union_id: str = '') -> None:
            nonlocal group_conflicted
            group_conflicted = True
            if blocked_union_ids is not None and union_id:
                blocked_union_ids.add(union_id)

        for row in incoming_rows:
            union_id = _row_union_id(row)
            seed_rank = _row_seed_rank(row)
            if not union_id or seed_rank is None:
                mark_conflict(union_id)
                continue
            if (
                union_id in ambiguous_incoming_unions
                or union_id in ambiguous_existing_unions
                or seed_rank in ambiguous_incoming_seeds
                or seed_rank in ambiguous_existing_seeds
            ):
                mark_conflict(union_id)
                continue

            locations = existing_union_locations.get(union_id, [])
            if any(location_identity != identity for location_identity, _row in locations):
                mark_conflict(union_id)
                continue
            existing_row = existing_union_rows.get(union_id)
            if existing_row is not None:
                # The union exists in this group.  A changed/missing seed rank
                # is an identity conflict; retain the complete old row.
                existing_seed = _row_seed_rank(existing_row)
                if existing_seed != seed_rank or existing_seed_rows.get(seed_rank) is not existing_row:
                    mark_conflict(union_id)
                    continue
                changed = False
                score = _row_score(row)
                if score is not None and existing_row.get('score') != score:
                    existing_row['score'] = score
                    changed = True
                overall_rank = _row_overall_rank(row)
                if overall_rank is not None and existing_row.get('overallRank') != overall_rank:
                    existing_row['overallRank'] = overall_rank
                    changed = True
                group_rank = _row_group_rank(row)
                if group_rank is not None and existing_row.get('groupRank') != group_rank:
                    existing_row['groupRank'] = group_rank
                    changed = True
                city_score = _row_city_score(row)
                if city_score is not None and existing_row.get('cityScore') != city_score:
                    existing_row['cityScore'] = city_score
                    changed = True
                if not _row_has_power(existing_row) and _row_has_power(row):
                    existing_row['power'] = row.get('power')
                    changed = True
                if changed and union_id not in changed_row_ids:
                    changed_row_ids.add(union_id)
                    changed_rows += 1
                continue

            # A new union may not reuse an occupied seat in this group.  The
            # row is appended only after both identity dimensions are clear.
            if seed_rank in existing_seed_rows:
                mark_conflict(union_id)
                continue
            new_row = _safe_new_alliance_row(row)
            if new_row is None:
                mark_conflict(union_id)
                continue
            existing_group.setdefault('alliances', []).append(new_row)
            appended = True
            if union_id not in changed_row_ids:
                changed_row_ids.add(union_id)
                changed_rows += 1

        if appended:
            existing_group['alliances'].sort(key=lambda item: (
                _row_seed_rank(item) or 99,
                _row_union_id(item),
            ))
        if group_conflicted and blocked_group_identities is not None:
            blocked_group_identities.add(identity)
    return changed_rows


def _settle_group_from_rank_map(
    captures: list[dict[str, Any]],
    target: dict[str, Any],
    target_group: dict[str, Any],
    current_map: dict[str, dict[str, int | None]],
    overrides: dict[tuple[tuple[int, int], str], int | None] | None = None,
    direct_rank_map: dict[str, int] | None = None,
) -> tuple[bool, int]:
    """Apply an evidence-backed 1..12 delta subset to one saved weekly group."""
    target_rows = _rows_by_union(target_group)
    row_count = len(target_group.get('alliances') or [])
    if row_count < 1 or row_count > 12 or len(target_rows) != row_count:
        return False, 0
    baseline_sources: dict[str, dict[str, Any]] = {}
    baseline = _snapshot_baseline_scores(captures, target, target_group, overrides, baseline_sources)
    score_update_ids: set[str] = set()
    # Keep the saved target's rank snapshot current whenever this collection
    # contains the union.  Settlement itself remains gated by complete
    # baseline/current evidence below.
    for union_id, target_row in target_rows.items():
        current = current_map.get(union_id)
        if current is None:
            continue
        current_score = current.get('score')
        if current_score is not None and target_row.get('score') != current_score:
            target_row['score'] = current_score
            score_update_ids.add(union_id)
        overall_rank = current.get('overallRank')
        if overall_rank is not None and target_row.get('overallRank') != overall_rank:
            target_row['overallRank'] = overall_rank
            score_update_ids.add(union_id)
        if target.get('half') != 'final':
            group_rank = current.get('groupRank')
            if group_rank is not None and target_row.get('groupRank') != group_rank:
                target_row['groupRank'] = group_rank
                score_update_ids.add(union_id)
            city_score = current.get('cityScore')
            if city_score is not None and target_row.get('cityScore') != city_score:
                target_row['cityScore'] = city_score
                score_update_ids.add(union_id)
    score_update_count = len(score_update_ids)

    if direct_rank_map is not None and target.get('half') == 'final':
        settled_changed = False
        for union_id, target_row in target_rows.items():
            final_rank = direct_rank_map.get(union_id)
            if final_rank is None:
                continue
            weekly_points = None if target.get('half') == 'final' else 13 - final_rank
            if target_row.get('finalRank') != final_rank or target_row.get('weeklyPoints') != weekly_points:
                target_row['finalRank'] = final_rank
                target_row['weeklyPoints'] = weekly_points
                settled_changed = True
        return settled_changed, score_update_count

    # A final bracket is decided by its ending rank and has no weekly score
    # delta to infer.  It may only be settled through the validated direct rank
    # path above.
    if target.get('half') == 'final':
        return False, score_update_count

    # 209502 exposes the latest settled within-group placement (and 209507
    # confirms it for every block half).  A unique 1..12 placement is direct
    # evidence for the weekly result: finalRank = rank and weekly points
    # = 13 - rank, independent of any cumulative score baseline.
    group_rank_counts: dict[int, int] = {}
    for target_row in target_rows.values():
        group_rank = _row_group_rank(target_row)
        if group_rank is not None:
            group_rank_counts[group_rank] = group_rank_counts.get(group_rank, 0) + 1
    direct_settled_ids: set[str] = set()
    settled_changed = False
    for union_id, target_row in target_rows.items():
        group_rank = _row_group_rank(target_row)
        if group_rank is None or group_rank_counts.get(group_rank) != 1:
            continue
        weekly_points = 13 - group_rank
        if target_row.get('finalRank') != group_rank or target_row.get('weeklyPoints') != weekly_points:
            target_row['finalRank'] = group_rank
            target_row['weeklyPoints'] = weekly_points
            settled_changed = True
        direct_settled_ids.add(union_id)

    current_scores: dict[str, int] = {}
    for union_id in target_rows:
        if union_id in direct_settled_ids:
            continue
        current = current_map.get(union_id)
        score = current.get('score') if current is not None else None
        if score is not None:
            current_scores[union_id] = score
    deltas = {
        union_id: current_scores[union_id] - baseline[union_id]
        for union_id in target_rows
        if union_id in current_scores and union_id in baseline
    }
    delta_counts = {
        delta: list(deltas.values()).count(delta)
        for delta in set(deltas.values())
    }
    supported_deltas = {
        union_id: delta
        for union_id, delta in deltas.items()
        if 1 <= delta <= 12 and delta_counts[delta] == 1
    }
    for union_id, target_row in target_rows.items():
        if union_id in direct_settled_ids:
            continue
        weekly_points = supported_deltas.get(union_id)
        if weekly_points is None:
            existing_points = optional_int(target_row.get('weeklyPoints'))
            existing_rank = optional_int(target_row.get('finalRank'))
            if (
                union_id in deltas
                and not (
                    current_scores[union_id] == baseline[union_id]
                    and existing_points is not None and 1 <= existing_points <= 12
                    and existing_rank is not None and 1 <= existing_rank <= 12
                )
            ):
                target_row.pop('weeklyPoints', None)
                target_row.pop('finalRank', None)
            continue
        final_rank = 13 - weekly_points
        target_row['settlementBaselineScore'] = baseline[union_id]
        if union_id in baseline_sources:
            target_row['settlementBaselineSource'] = baseline_sources[union_id]
        if target_row.get('finalRank') != final_rank or target_row.get('weeklyPoints') != weekly_points:
            target_row['finalRank'] = final_rank
            target_row['weeklyPoints'] = weekly_points
            settled_changed = True
    return settled_changed, score_update_count


def _auto_settle(
    captures: list[dict[str, Any]],
    incoming: dict[str, Any],
    *,
    target_id: str | None = None,
    baseline_overrides: dict[tuple[tuple[int, int], str], int | None] | None = None,
    blocked_group_identities: set[tuple[int, int]] | None = None,
    blocked_union_ids: set[str] | None = None,
) -> tuple[int, int]:
    """Automatically settle every eligible weekly group from one rank snapshot."""
    is_final = incoming.get('half') == 'final'
    result_week = optional_int(incoming.get('resultWeekIndex')) or 0
    if is_final and not final_settlement_ready(incoming):
        return 0, 0
    if not is_final and (result_week <= 0 or incoming.get('hasSettledScores') is not True):
        return 0, 0
    incoming_groups_by_identity = {
        _group_identity(group): group
        for group in incoming.get('groups') or []
        if isinstance(group, dict)
    }
    current_map = _build_rank_map(incoming)
    if not current_map:
        return 0, 0

    candidates: list[dict[str, Any]] = []
    for capture in captures:
        if not isinstance(capture, dict):
            continue
        is_incoming = str(capture.get('id') or '') == str(incoming.get('id') or '')
        if target_id is None and is_incoming:
            if not is_final and (result_week != 1 or optional_int(incoming.get('weekIndex')) != 1):
                continue
        if target_id is not None and str(capture.get('id') or '') != target_id:
            continue
        if not (
            _same_scope(capture, incoming)
            or (is_final and _same_final_settlement_scope(capture, incoming))
        ):
            continue
        candidates.append(capture)
    target_week = optional_int(incoming.get('weekIndex')) if is_final else result_week
    exact = [capture for capture in candidates if optional_int(capture.get('weekIndex')) == target_week]
    if exact:
        candidates = exact
    else:
        candidates = [
            capture for capture in candidates
            if optional_int(capture.get('resultWeekIndex')) == target_week
            and (optional_int(capture.get('weekIndex')) or 0) <= (optional_int(incoming.get('weekIndex')) or 0)
        ]
    # If no same-week pre-match capture exists, the first post-match snapshot
    # for week 2+ is itself the only target available to receive settlement.
    # Its baseline is resolved from the previous valid week by
    # ``_snapshot_baseline_scores``.  Keep an existing same-week target ahead
    # of this fallback so a precise pre-match snapshot is never replaced by a
    # less accurate cumulative comparison.
    if (
        not candidates
        and target_id is None
        and not is_final
        and result_week >= 2
    ):
        candidates = [incoming]
    candidates.sort(key=lambda capture: (
        optional_int(capture.get('weekIndex')) or 0,
        str(capture.get('createdAt') or ''),
        str(capture.get('id') or ''),
    ))
    settled_count = 0
    score_update_count = 0
    for target in candidates:
        target_overrides = baseline_overrides
        if target is incoming and result_week == 1:
            target_overrides = {
                (_group_identity(group), union_id): 0
                for group in target.get('groups') or []
                if isinstance(group, dict)
                for union_id in _rows_by_union(group)
            }
        for target_group in target.get('groups') or []:
            if not isinstance(target_group, dict):
                continue
            if (
                blocked_group_identities
                and _group_identity(target_group) in blocked_group_identities
            ):
                # A conflicting union/seed pair was present in this response.
                # Do not let the other rows accidentally produce a partial
                # settlement for a group whose identity is uncertain.
                continue
            if blocked_union_ids and any(
                _row_union_id(row) in blocked_union_ids
                for row in target_group.get('alliances') or []
                if isinstance(row, dict)
            ):
                # The target group id can legitimately be reassigned between
                # snapshots, so also carry the conflict by union id.
                continue
            incoming_group = incoming_groups_by_identity.get(_group_identity(target_group))
            direct_rank_map = (
                _incoming_group_rank_map(target_group, incoming_group)
                if is_final
                else None
            )
            if direct_rank_map is not None:
                if is_final and (
                    target.get('half') != 'final'
                    or optional_int(target.get('weekIndex')) != optional_int(incoming.get('weekIndex'))
                ):
                    direct_rank_map = None
            changed, score_updates = _settle_group_from_rank_map(
                captures,
                target,
                target_group,
                current_map,
                target_overrides,
                direct_rank_map=direct_rank_map,
            )
            if changed:
                settled_count += 1
            score_update_count += score_updates
    return settled_count, score_update_count


def save_capture(
    capture: dict[str, Any], captures_file: pathlib.Path = CAPTURES_FILE, *, detailed: bool = False
) -> tuple[bool, str | None] | tuple[bool, str | None, dict[str, Any]]:
    """Append or merge a capture and automatically settle score deltas.

    The default two-item return is kept for existing callers.  ``detailed``
    adds a summary with ``updated``, ``scoreUpdateCount`` and
    ``settledGroupCount`` for job reporting.
    """
    global LAST_SAVE_SUMMARY
    _validate_capture_group_alliances(capture)
    final_known_zones = (
        load_known_weekly_union_zones(str(capture.get('eventMonth') or ''))
        if str(capture.get('half') or '') == 'final' else {}
    )
    with _capture_store_transaction(captures_file) as (store, persist_store):
        captures = store.get('captures') if isinstance(store, dict) else []
        if not isinstance(captures, list):
            captures = []
        summary = {
            'updated': False,
            'scoreUpdateCount': 0,
            'settledGroupCount': 0,
            'addedGroupCount': 0,
            'captureIDs': [],
            'updatedCount': 0,
            'settlementSourceRegistrationCount': 0,
        }
        settlement_target_ids: set[str] = set()
        settlement_warning_codes: dict[tuple[int, int], str] = {}

        incoming_by_key: dict[str, dict[str, Any]] = {}
        duplicate_input_keys: set[str] = set()
        for group in capture.get('groups') or []:
            key = _capture_group_key(capture, group)
            if key in incoming_by_key:
                duplicate_input_keys.add(key)
            else:
                incoming_by_key[key] = group

        # Map every incoming group identity to all existing records that hold
        # it. A corrupt duplicate key in the store is treated as ambiguous: it
        # is neither merged into an arbitrary reviewed row nor re-created.
        owners_by_key: dict[str, list[dict[str, Any]]] = {}
        incoming_keys = set(incoming_by_key)
        for existing in captures:
            if not isinstance(existing, dict):
                continue
            try:
                existing_keys = capture_keys(existing)
            except Exception:
                continue
            for key in incoming_keys.intersection(existing_keys):
                owners_by_key.setdefault(key, []).append(existing)

        groups_by_capture: dict[int, list[dict[str, Any]]] = {}
        duplicate_records: list[dict[str, Any]] = []
        for key, group in incoming_by_key.items():
            owners = owners_by_key.get(key, [])
            for owner in owners:
                if all(owner is not item for item in duplicate_records):
                    duplicate_records.append(owner)
            if len(owners) == 1 and key not in duplicate_input_keys:
                groups_by_capture.setdefault(id(owners[0]), []).append(group)

        updated_capture_ids: set[str] = set()
        for duplicate in captures:
            if not isinstance(duplicate, dict):
                continue
            matched_groups = groups_by_capture.get(id(duplicate), [])
            if not matched_groups:
                continue

            before = copy.deepcopy(duplicate)
            duplicate['weekIndex'] = capture_schedule_week(duplicate)
            baseline_overrides: dict[tuple[tuple[int, int], str], int | None] = {}
            for group in before.get('groups') or []:
                if not isinstance(group, dict):
                    continue
                identity = _group_identity(group)
                for union_id, row in _rows_by_union(group).items():
                    baseline_overrides[(identity, union_id)] = _row_score(row)

            incoming_slice = copy.deepcopy(capture)
            incoming_slice['groups'] = copy.deepcopy(matched_groups)
            duplicate_capture_id = str(duplicate.get('id') or '')
            if duplicate_capture_id:
                settlement_target_ids.add(duplicate_capture_id)
            source_account_id = _safe_settlement_account_id(capture.get('accountId'))
            if _same_capture_period(duplicate, capture):
                source_registered = False
                for source_group in matched_groups:
                    target_group = _unique_group_by_identity(duplicate, _group_identity(source_group))
                    if (
                        target_group is None
                        or not _capture_group_scope_matches(duplicate, target_group)
                        or not _capture_group_scope_matches(capture, source_group)
                        or not _reliable_capture_group_match(
                            duplicate, target_group, capture, source_group
                        )
                    ):
                        continue
                    source_registered = _register_settlement_source(
                        duplicate, source_account_id
                    ) or source_registered
                if source_registered:
                    summary['settlementSourceRegistrationCount'] += 1
            # A normal capture may combine groups from more than one bracket.
            # Give settlement the matched record's own scope instead of the
            # incoming capture's primary-group scope.
            incoming_slice['zone'] = duplicate.get('zone')
            incoming_slice['half'] = duplicate.get('half')
            blocked_group_identities: set[tuple[int, int]] = set()
            blocked_union_ids: set[str] = set()
            existing_row_keys = _capture_row_keys(duplicate)
            summary['scoreUpdateCount'] += _merge_capture_scores(
                duplicate,
                incoming_slice,
                blocked_group_identities=blocked_group_identities,
                blocked_union_ids=blocked_union_ids,
            )

            result_week = optional_int(capture.get('resultWeekIndex')) or 0
            if result_week == 1 and optional_int(duplicate.get('weekIndex')) == 1:
                for group in before.get('groups') or []:
                    if not isinstance(group, dict):
                        continue
                    identity = _group_identity(group)
                    for union_id, row in _rows_by_union(group).items():
                        if _row_score(row) is None:
                            baseline_overrides[(identity, union_id)] = 0
                for key in _capture_row_keys(duplicate) - existing_row_keys:
                    baseline_overrides[key] = 0
            settled_count, settlement_score_updates = _auto_settle(
                captures,
                incoming_slice,
                target_id=str(duplicate.get('id') or ''),
                baseline_overrides=baseline_overrides,
                blocked_group_identities=blocked_group_identities,
                blocked_union_ids=blocked_union_ids,
            )
            summary['settledGroupCount'] += settled_count
            summary['scoreUpdateCount'] += settlement_score_updates
            settlement_warning_codes.update(_settlement_warning_codes(
                captures,
                duplicate,
                incoming_slice,
                baseline_overrides=baseline_overrides,
                blocked_group_identities=blocked_group_identities,
                blocked_union_ids=blocked_union_ids,
            ))

            # Keep reviewed/publication fields, factions and existing non-empty
            # power values untouched. Only score evidence and result markers
            # are allowed to advance on the matched existing capture.
            incoming_result_week = optional_int(capture.get('resultWeekIndex'))
            existing_result_week = optional_int(duplicate.get('resultWeekIndex'))
            if incoming_result_week is not None and (
                existing_result_week is None
                or incoming_result_week > existing_result_week
            ):
                duplicate['resultWeekIndex'] = incoming_result_week
            if duplicate.get('hasSettledScores') is True or capture.get('hasSettledScores') is True:
                duplicate['hasSettledScores'] = True
            if duplicate != before:
                capture_id = str(duplicate.get('id') or '')
                if capture_id:
                    updated_capture_ids.add(capture_id)

        # Preserve incoming groups that are not represented in the existing
        # month/week store. Split them by their own bracket scope so each new
        # pending-review record has consistent top-level metadata.
        new_groups_by_scope: dict[tuple[int, str, str], list[dict[str, Any]]] = {}
        for key, group in incoming_by_key.items():
            if key in duplicate_input_keys or owners_by_key.get(key):
                continue
            location = classify_group_id(
                clean_int(group.get('groupId')), clean_int(group.get('gameType')),
            )
            half = 'final' if clean_int(group.get('gameType')) in (3, 4) else location['half']
            scope = (location['zone'], half, location['half'])
            new_groups_by_scope.setdefault(scope, []).append(copy.deepcopy(group))

        created_capture_ids: list[str] = []
        existing_ids = {
            str(item.get('id') or '') for item in captures
            if isinstance(item, dict) and str(item.get('id') or '')
        }
        incoming_id = str(capture.get('id') or '').strip()
        preserve_full_capture_scope = (
            not duplicate_records
            and not duplicate_input_keys
            and len(new_groups_by_scope) == 1
            and sum(len(groups) for groups in new_groups_by_scope.values())
            == len(capture.get('groups') or [])
        )
        for scope_index, (scope, new_groups) in enumerate(sorted(new_groups_by_scope.items())):
            zone, half, detected_half = scope
            new_groups.sort(key=lambda group: _group_identity(group))
            new_capture = copy.deepcopy(capture)
            proposed_id = incoming_id if scope_index == 0 else ''
            if not proposed_id or proposed_id in existing_ids or proposed_id in created_capture_ids:
                proposed_id = str(uuid.uuid4())
            new_capture['id'] = proposed_id
            new_capture['groups'] = new_groups
            if not preserve_full_capture_scope:
                new_capture['zone'] = zone
                new_capture['half'] = half
                new_capture['detectedZone'] = zone
                new_capture['detectedHalf'] = detected_half
                new_capture['primaryGameType'] = clean_int(new_groups[0].get('gameType'))
                new_capture['primaryGroupId'] = clean_int(new_groups[0].get('groupId'))
            if half == 'final':
                # Each split final range carries one war zone; resolve its
                # displayed zone from the month's weekly alliance consensus.
                _resolve_final_capture_zone_with_known(new_capture, final_known_zones)
            # A new row has no review evidence even when its bracket scope was
            # copied verbatim from a single full capture.
            new_capture['status'] = 'pending_review'
            new_capture['reviewedAt'] = None
            new_capture['publishedAt'] = None
            # This local-only association is generated from the collector's
            # account argument, never trusted from an uploaded import payload.
            new_capture.pop('settlementAccountIds', None)
            source_registered = any(
                _capture_group_scope_matches(new_capture, group)
                and _register_settlement_source(new_capture, capture.get('accountId'))
                for group in new_groups
            )
            if source_registered:
                summary['settlementSourceRegistrationCount'] += 1
            captures.append(new_capture)
            created_capture_ids.append(proposed_id)
            settlement_target_ids.add(proposed_id)
            summary['addedGroupCount'] += len(new_groups)

            settled_count, settlement_score_updates = _auto_settle(captures, new_capture)
            summary['settledGroupCount'] += settled_count
            summary['scoreUpdateCount'] += settlement_score_updates

        summary['captureIDs'] = created_capture_ids
        summary['updatedCount'] = len(updated_capture_ids)
        summary['updatedCaptureCount'] = len(updated_capture_ids)
        summary['updated'] = bool(updated_capture_ids or created_capture_ids)
        settlement_target_ids.update(updated_capture_ids)
        settled_records = [
            item for item in captures
            if isinstance(item, dict) and str(item.get('id') or '') in settlement_target_ids
        ]
        _add_settlement_summary(summary, settled_records, settlement_warning_codes)
        if summary['updated']:
            next_store = dict(store) if isinstance(store, dict) else {'version': 1}
            next_store['captures'] = captures
            persist_store(next_store)

        duplicate_id = (
            str(duplicate_records[0].get('id') or '') or None
            if duplicate_records else None
        )
        LAST_SAVE_SUMMARY = copy.deepcopy(summary)
        save_capture.last_summary = copy.deepcopy(summary)  # type: ignore[attr-defined]
        if created_capture_ids:
            result = (True, None, summary) if detailed else (True, None)
            return result
        result = (False, duplicate_id, summary) if detailed else (False, duplicate_id)
        return result


def append_group_only_captures(
    capture: dict[str, Any],
    captures_file: pathlib.Path = CAPTURES_FILE,
) -> dict[str, Any]:
    """Append only previously unseen groups from a groups-only account result.

    This is deliberately separate from :func:`save_capture`: pool aggregation
    may partially overlap one or more existing captures, and a capture-level
    duplicate must not swallow otherwise-new groups. Existing capture payloads
    are read-only here; only new ``pending_review`` captures are inserted, with
    score, rank, power, faction, review, publication, and settlement fields
    cleared or absent.

    The incoming object is the normal ``build_capture`` shape produced by one
    account's 209502 responses. A single account may expose more than one zone
    or half; new groups are partitioned into valid per-scope capture records.
    """
    if not isinstance(capture, dict):
        raise ValueError('Invalid groups-only capture')
    event_month = str(capture.get('eventMonth') or '').strip()
    if not re.fullmatch(r'\d{4}-(?:0[1-9]|1[0-2])', event_month):
        raise ValueError('Invalid groups-only event month')
    week_index = optional_int(capture.get('weekIndex'))
    if week_index is None or not 1 <= week_index <= 4:
        raise ValueError('Invalid groups-only week index')
    created_at = str(capture.get('createdAt') or '').strip()
    try:
        captured_at = dt.datetime.fromisoformat(created_at.replace('Z', '+00:00'))
    except ValueError as error:
        raise ValueError('Invalid groups-only capture timestamp') from error
    scheduled_month, scheduled_week = event_schedule(captured_at)
    if (event_month, week_index) != (scheduled_month, scheduled_week):
        raise ValueError('Groups-only capture period changed')
    account_id = _safe_settlement_account_id(capture.get('accountId'))
    if not account_id:
        raise ValueError('Groups-only capture has no account ID')

    raw_groups = capture.get('groups')
    if not isinstance(raw_groups, list) or not raw_groups:
        raise ValueError('Groups-only capture has no groups')

    prepared_groups: list[dict[str, Any]] = []
    seen_input_keys: set[tuple[int, int]] = set()
    duplicate_input_count = 0
    labels = build_group_labels([
        (clean_int(group.get('gameType')), clean_int(group.get('groupId')))
        for group in raw_groups if isinstance(group, dict)
    ])
    for raw_group in raw_groups:
        if not isinstance(raw_group, dict):
            raise ValueError('Invalid groups-only group')
        game_type = clean_int(raw_group.get('gameType'))
        group_id = clean_int(raw_group.get('groupId'))
        classification = classify_game_type(game_type)
        location = classify_group_id(group_id, game_type)
        identity = (game_type, group_id)
        if identity in seen_input_keys:
            duplicate_input_count += 1
            continue
        seen_input_keys.add(identity)

        raw_alliances = raw_group.get('alliances')
        if not isinstance(raw_alliances, list) or not raw_alliances:
            raise ValueError('Invalid groups-only alliance list')
        alliances: list[dict[str, Any]] = []
        seen_union_ids: set[str] = set()
        seen_seed_ranks: set[int] = set()
        for raw_alliance in raw_alliances:
            if not isinstance(raw_alliance, dict):
                raise ValueError('Invalid groups-only alliance')
            seed_rank = optional_int(raw_alliance.get('seedRank'))
            union_id = str(raw_alliance.get('unionId') or '').strip()
            if (seed_rank is None or not 1 <= seed_rank <= 12 or not union_id
                    or union_id in seen_union_ids or seed_rank in seen_seed_ranks):
                raise ValueError('Invalid groups-only alliance identity')
            if clean_int(union_id) <= 0:
                raise ValueError('Invalid groups-only alliance identity')
            seen_union_ids.add(union_id)
            seen_seed_ranks.add(seed_rank)
            alliances.append({
                'seedRank': seed_rank,
                'unionId': union_id,
                'name': str(raw_alliance.get('name') or ''),
                'leaderName': str(raw_alliance.get('leaderName') or ''),
                'power': None,
                'score': None,
                'overallRank': None,
            })
        alliances.sort(key=lambda row: row['seedRank'])
        prepared_groups.append({
            'gameType': game_type,
            'groupId': group_id,
            'groupLabel': str(raw_group.get('groupLabel') or labels.get(identity) or str(group_id)),
            'tier': classification['tier'],
            'alliances': alliances,
            '_zone': location['zone'],
            '_detectedHalf': location['half'],
            '_half': 'final' if game_type in (3, 4) else location['half'],
        })

    if not prepared_groups:
        raise ValueError('Groups-only capture has no unique groups')

    added_group_count = 0
    existing_group_count = 0
    created_capture_ids: list[str] = []
    with _capture_store_transaction(captures_file, append_only=True) as (store, persist_store):
        existing_captures = store.get('captures') if isinstance(store, dict) else []
        if not isinstance(existing_captures, list):
            existing_captures = []
        existing_by_key: dict[str, list[tuple[dict[str, Any], dict[str, Any]]]] = {}
        for existing in existing_captures:
            if not isinstance(existing, dict):
                continue
            for existing_group in existing.get('groups') or []:
                if not isinstance(existing_group, dict):
                    continue
                try:
                    group_key = _capture_group_key(existing, existing_group)
                except Exception:
                    continue
                existing_by_key.setdefault(group_key, []).append((existing, existing_group))

        groups_by_scope: dict[tuple[int, str, str], list[dict[str, Any]]] = {}
        settlement_target_ids: set[str] = set()
        source_registration_ids: set[str] = set()
        new_source_registration_count = 0
        incoming_seen: set[str] = set()
        for group in sorted(prepared_groups, key=lambda row: (row['gameType'], row['groupId'])):
            group_key = (
                f"{event_month}:{scheduled_week}:{group['gameType']}:{group['groupId']}"
            )
            if group_key in incoming_seen:
                duplicate_input_count += 1
                continue
            incoming_seen.add(group_key)
            if group_key in existing_by_key:
                existing_group_count += 1
                owners = existing_by_key[group_key]
                if len(owners) == 1:
                    existing_capture, existing_group = owners[0]
                    existing_id = str(existing_capture.get('id') or '')
                    if (
                        existing_id
                        and _same_capture_period(existing_capture, capture)
                        and _capture_group_scope_matches(existing_capture, existing_group)
                        and _capture_group_scope_matches(capture, group)
                        and _reliable_capture_group_match(
                            existing_capture, existing_group, capture, group
                        )
                    ):
                        if _register_settlement_source(existing_capture, account_id):
                            source_registration_ids.add(existing_id)
                        settlement_target_ids.add(existing_id)
                continue
            scope = (group['_zone'], group['_half'], group['_detectedHalf'])
            groups_by_scope.setdefault(scope, []).append({
                key: value for key, value in group.items()
                if not key.startswith('_')
            })

        new_captures: list[dict[str, Any]] = []
        for (zone, half, detected_half), groups in sorted(groups_by_scope.items()):
            groups.sort(key=lambda row: (row['gameType'], row['groupId']))
            primary = groups[0]
            new_capture = {
                'id': str(uuid.uuid4()),
                'accountId': account_id,
                'eventMonth': event_month,
                'weekIndex': scheduled_week,
                # Group-only snapshots are not evidence that a score was read
                # or settled. Keep the canonical capture's result marker clear.
                'resultWeekIndex': 0,
                'createdAt': created_at,
                'reviewedAt': None,
                'publishedAt': None,
                'status': 'pending_review',
                'zone': zone,
                'half': half,
                'detectedZone': zone,
                'detectedHalf': detected_half,
                'primaryGameType': primary['gameType'],
                'primaryGroupId': primary['groupId'],
                'hasSettledScores': False,
                'groups': groups,
            }
            if _register_settlement_source(new_capture, account_id):
                new_source_registration_count += 1
            new_captures.append(new_capture)
            created_capture_ids.append(new_capture['id'])
            settlement_target_ids.add(new_capture['id'])
            added_group_count += len(groups)

        if new_captures or source_registration_ids:
            next_store = dict(store) if isinstance(store, dict) else {'version': 1}
            next_store['captures'] = [*existing_captures, *new_captures]
            persist_store(next_store)
        settlement_records = [
            item for item in [*existing_captures, *new_captures]
            if isinstance(item, dict) and str(item.get('id') or '') in settlement_target_ids
        ]
        settlement = settlement_summary(settlement_records)

    return {
        'addedGroupCount': added_group_count,
        # This helper's duplicate count is for groups already in the website
        # capture store. The batch coordinator separately counts cross-account
        # duplicates before calling this append-only sink.
        'duplicateGroupCount': existing_group_count,
        'existingGroupCount': existing_group_count,
        'duplicateInputGroupCount': duplicate_input_count,
        'createdCaptureCount': len(created_capture_ids),
        'captureIds': created_capture_ids,
        'uniqueInputGroupCount': len(prepared_groups),
        'settlementSourceRegistrationCount': (
            len(source_registration_ids) + new_source_registration_count
        ),
        **settlement,
    }


def settle_capture(
    capture_id: str,
    incoming: dict[str, Any],
    captures_file: pathlib.Path = CAPTURES_FILE,
) -> dict[str, Any]:
    """Refresh one saved capture with current rank scores and settle it when valid.

    Unlike ``save_capture``, this is intentionally unable to append a new
    grouping draft.  The administrator uses it after a match to refresh the
    exact reviewed capture with the game's cumulative score snapshot.
    """
    target_id = str(capture_id or '').strip()
    if not target_id:
        raise ValueError('缺少要结算的九幽分组记录')
    with _capture_store_transaction(captures_file) as (store, persist_store):
        captures = store.get('captures') if isinstance(store, dict) else []
        if not isinstance(captures, list):
            raise ValueError('九幽分组记录格式无效')
        target = next(
            (
                capture for capture in captures
                if isinstance(capture, dict) and str(capture.get('id') or '') == target_id
            ),
            None,
        )
        if target is None:
            raise ValueError('未找到要结算的九幽分组记录')
        if not isinstance(incoming, dict):
            raise ValueError('采集账号未返回有效的九幽结算结果')
        is_final = target.get('half') == 'final'
        scope_matches = _same_scope(target, incoming) or (
            is_final and _same_final_settlement_scope(target, incoming)
        )
        if not scope_matches:
            raise ValueError('采集账号返回的战区或半区与要结算的记录不一致')
        target_week = capture_schedule_week(target)
        result_week_value = optional_int(incoming.get('resultWeekIndex'))
        if not is_final and result_week_value != target_week:
            raise ValueError('采集结果周与要结算记录的赛程周不一致')
        if is_final and (
            optional_int(incoming.get('weekIndex')) != target_week
            or not final_settlement_ready(incoming)
        ):
            raise ValueError('决赛结果尚未达到可结算时间或赛程周不一致')

        matched_groups: list[dict[str, Any]] = []
        identity_conflicts: set[tuple[int, int]] = set()
        for source_group in incoming.get('groups') or []:
            if not isinstance(source_group, dict):
                continue
            target_group = _unique_group_by_identity(target, _group_identity(source_group))
            if target_group is None:
                continue
            if not (
                _capture_group_scope_matches(
                    target, target_group, allow_manual_final_zone=is_final,
                )
                and _capture_group_scope_matches(
                    incoming, source_group, allow_manual_final_zone=is_final,
                )
            ):
                continue
            if _reliable_capture_group_match(target, target_group, incoming, source_group):
                matched_groups.append(source_group)
            else:
                identity_conflicts.add(_group_identity(target_group))
        if not matched_groups:
            raise ValueError('采集结果与要结算记录没有可靠的分组身份匹配')
        incoming_slice = copy.deepcopy(incoming)
        incoming_slice['groups'] = copy.deepcopy(matched_groups)
        for source_group in incoming_slice['groups']:
            if not isinstance(source_group, dict):
                continue
            target_group = _unique_group_by_identity(target, _group_identity(source_group))
            if target_group is None:
                continue
            source_rows = source_group.get('alliances')
            target_rows = target_group.get('alliances')
            source_by_union = _rows_by_union(source_group)
            target_by_union = _rows_by_union(target_group)
            if (
                not isinstance(source_rows, list)
                or not isinstance(target_rows, list)
                or len(source_by_union) != len(source_rows)
                or len(target_by_union) != len(target_rows)
                or not source_by_union
                or source_by_union.keys() != target_by_union.keys()
            ):
                continue
            for union_id, source_row in source_by_union.items():
                source_row['seedRank'] = _row_seed_rank(target_by_union[union_id])

        before = copy.deepcopy(target)
        if is_final and not final_settlement_ready({
            'eventMonth': target.get('eventMonth'),
            'createdAt': target.get('finalSettlementVerifiedAt'),
        }):
            target['finalSettlementVerifiedAt'] = str(incoming.get('createdAt') or '').strip()
        target['weekIndex'] = target_week
        baseline_overrides: dict[tuple[tuple[int, int], str], int | None] = {}
        for group in before.get('groups') or []:
            if not isinstance(group, dict):
                continue
            identity = _group_identity(group)
            for union_id, row in _rows_by_union(group).items():
                baseline_overrides[(identity, union_id)] = _row_score(row)

        source_registered = any(
            _register_settlement_source(target, incoming.get('accountId'))
            for _group in matched_groups
        )
        blocked_group_identities: set[tuple[int, int]] = set()
        blocked_union_ids: set[str] = set()
        existing_row_keys = _capture_row_keys(target)
        score_update_count = _merge_capture_scores(
            target,
            incoming_slice,
            blocked_group_identities=blocked_group_identities,
            blocked_union_ids=blocked_union_ids,
        )
        blocked_group_identities.update(identity_conflicts)
        result_week = result_week_value or 0
        if result_week == 1 and target_week == 1:
            for group in before.get('groups') or []:
                if not isinstance(group, dict):
                    continue
                identity = _group_identity(group)
                for union_id, row in _rows_by_union(group).items():
                    if _row_score(row) is None:
                        baseline_overrides[(identity, union_id)] = 0
            for key in _capture_row_keys(target) - existing_row_keys:
                baseline_overrides[key] = 0
        settled_group_count, settlement_score_updates = _auto_settle(
            captures,
            incoming_slice,
            target_id=target_id,
            baseline_overrides=baseline_overrides,
            blocked_group_identities=blocked_group_identities,
            blocked_union_ids=blocked_union_ids,
        )
        score_update_count += settlement_score_updates
        incoming_result_week = optional_int(incoming.get('resultWeekIndex'))
        existing_result_week = optional_int(target.get('resultWeekIndex'))
        if incoming_result_week is not None and (
            existing_result_week is None or incoming_result_week > existing_result_week
        ):
            target['resultWeekIndex'] = incoming_result_week
        if target.get('hasSettledScores') is True or incoming.get('hasSettledScores') is True:
            target['hasSettledScores'] = True
        updated = target != before
        summary = {
            'updated': updated,
            'scoreUpdateCount': score_update_count,
            'settledGroupCount': settled_group_count,
            'settlementSourceRegistrationCount': int(source_registered),
        }
        warning_codes = _settlement_warning_codes(
            captures,
            target,
            incoming_slice,
            baseline_overrides=baseline_overrides,
            blocked_group_identities=blocked_group_identities,
            blocked_union_ids=blocked_union_ids,
        )
        _add_settlement_summary(summary, [target], warning_codes)
        if updated:
            next_store = dict(store) if isinstance(store, dict) else {'version': 1}
            next_store['captures'] = captures
            persist_store(next_store)
        return summary


def progress_writer(
    job_id: str,
    created_at: str,
    job_type: str = 'jiuyou-group-capture',
    account_id: str | None = None,
    capture_id: str | None = None,
) -> Callable[[int, str], None]:
    def update(percent: int, message: str) -> None:
        payload = {
            'id': job_id,
            'accountId': account_id,
            'type': job_type,
            'status': 'running',
            'createdAt': created_at,
            'finishedAt': None,
            'message': message,
            'progress': max(0, min(100, percent)),
        }
        if capture_id:
            payload['captureId'] = capture_id
        write_job(job_id, payload)
    return update


async def reconnect(args: argparse.Namespace, *, reuse_authenticated_material: bool = False):
    if reuse_authenticated_material:
        ws, player_id, _ws_url, _login_rsp, raw_frames = await holy.ws_connect_and_login(
            args, reuse_authenticated_material=True,
        )
    else:
        ws, player_id, _ws_url, _login_rsp, raw_frames = await holy.ws_connect_and_login(args)
    return ws, player_id, raw_frames


async def collect_rank_snapshots(
    ws: Any,
    player_id: int,
    targets: list[tuple[int, int]],
    timeout: float,
    raw_frames: list[dict[str, Any]],
    sleep_seconds: float,
    update: Callable[[int, str], None] | None = None,
    on_error: Callable[[BaseException], None] | None = None,
    rank_request: Callable[[int, int, int, int], Awaitable[dict[str, Any]]] | None = None,
) -> dict[int, dict[str, Any]]:
    """Read bounded cumulative rank pages for every concrete game/group target.

    A game type can expose multiple divine groups.  Each request therefore
    carries its own ``group_id``; a non-zero response is merged without
    clearing ranks collected from other successful groups.
    """
    ranks: dict[int, dict[str, Any]] = {}
    total = max(1, len(targets))
    for index, (game_type, group_id) in enumerate(targets, 1):
        # The response can be a half-wide tier leaderboard, not a 12-row group
        # leaderboard. Bound pagination by the discovered groups in that scope.
        max_rank = max(100, 12 * len({
            target_group for target_type, target_group in targets
            if target_type == game_type and target_group // 100000 == group_id // 100000
        }))
        seen_ids: set[int] = set()
        try:
            for start_rank in range(1, max_rank + 1, 100):
                end_rank = min(start_rank + 99, max_rank)
                if rank_request is None:
                    response = await holy.request_rank_list(
                        ws, player_id, game_type, group_id, start_rank, end_rank, timeout, raw_frames
                    )
                else:
                    response = await rank_request(game_type, group_id, start_rank, end_rank)
                if response.get('ret') != 0:
                    raise RuntimeError(f'积分榜查询返回 ret={response.get("ret")}')
                items = response.get('unionRankDataArray') or []
                new_ids = set()
                for item in items:
                    union_id = clean_int(item.get('unionId'))
                    if union_id and union_id not in seen_ids:
                        ranks[union_id] = item
                        new_ids.add(union_id)
                seen_ids.update(new_ids)
                if not new_ids or len(items) < end_rank - start_rank + 1 or end_rank == max_rank:
                    break
                await asyncio.sleep(sleep_seconds)
        except Exception as error:
            # Ranking is supplementary to the complete 209502 grouping.  Keep
            # the grouping and avoid further requests after this connection has
            # already failed.  The reviewable draft will carry empty rank data.
            if on_error is not None:
                on_error(error)
            break
        if update is not None:
            update(40 + round(10 * index / total), '已读取九幽积分榜')
        # Keep the existing serial throttle between every rank request.
        await asyncio.sleep(sleep_seconds)
    return ranks


def add_collection_warning(
    warnings: list[dict[str, str]],
    *,
    phase: str,
    error: BaseException | None = None,
) -> None:
    """Record a credential-free partial-collection warning for the local job.

    The capture package intentionally does not contain warnings.  They describe
    a transient local runtime condition, while the package remains a strict
    public-data envelope for the review/import workflow.
    """
    if any(item.get('phase') == phase for item in warnings):
        return
    details = safe_failure_details(error or RuntimeError(phase))
    warnings.append({
        'phase': phase,
        'code': details['code'],
    })


def capture_collection_summary(capture: dict[str, Any]) -> dict[str, Any]:
    """Return local-only counts used to explain a partial export safely."""
    rows = [
        row
        for group in capture.get('groups') or []
        if isinstance(group, dict)
        for row in group.get('alliances') or []
        if isinstance(row, dict)
    ]
    raw_warnings = capture.get('collectionWarnings') or []
    warnings = [warning for warning in raw_warnings if isinstance(warning, dict)]
    power_collected_count = sum(1 for row in rows if _row_has_power(row))
    missing_power_count = len(rows) - power_collected_count
    missing_rank_count = sum(1 for row in rows if not _row_has_collection_rank(row))
    partial = missing_power_count > 0 or missing_rank_count > 0
    return {
        # A short but otherwise complete group is valid game data. Keep its
        # warning for diagnostics without presenting the export as incomplete.
        'partial': partial,
        'requiresAdminAttention': partial,
        'warningCount': len(warnings),
        'collectionWarnings': warnings,
        'powerCollectedCount': power_collected_count,
        'powerMissingCount': missing_power_count,
        'missingPowerCount': missing_power_count,
        'missingRankCount': missing_rank_count,
    }


def partial_export_message(summary: dict[str, Any]) -> str:
    """Use an actionable but protocol-safe completion message for the panel."""
    if not summary.get('partial'):
        return '本地九幽采集包已导出，可在管理页导入审核'
    if summary.get('powerMissingCount'):
        count = clean_int(summary.get('powerMissingCount'))
        rank_note = '；部分积分或排名也暂未获取' if summary.get('missingRankCount') else ''
        return (
            f'分组已采集并导出，但{count}个妖盟战力未获取{rank_note}；'
            '导入后可由管理员补充或稍后重新采集结算'
        )
    phases = {
        warning.get('phase')
        for warning in summary.get('collectionWarnings') or []
        if isinstance(warning, dict)
    }
    missing: list[str] = []
    if 'rank_snapshot' in phases or summary.get('missingRankCount'):
        missing.append('积分或排名')
    if 'member_power' in phases or summary.get('missingPowerCount'):
        missing.append('妖盟战力')
    details = '、'.join(missing) or '补充数据'
    return f'分组已采集并导出；部分{details}暂未获取，导入后可由管理员补充或稍后重新采集结算'


def local_export_filename(capture: dict[str, Any]) -> str:
    """Build a readable browser-download name from public capture metadata."""
    event_month = str(capture.get('eventMonth') or '').strip()
    week_index = clean_int(capture.get('weekIndex'))
    zone = clean_int(capture.get('zone'))
    half = str(capture.get('half') or '').strip()
    if (not re.fullmatch(r'\d{4}-(?:0[1-9]|1[0-2])', event_month)
            or not 1 <= week_index <= 4 or not 1 <= zone <= JIUYOU_ZONE_COUNT
            or half not in ('upper', 'lower', 'final')):
        raise LocalExportWriteError('本地采集包缺少可用的活动范围')
    half_label = {'upper': '上半区', 'lower': '下半区', 'final': '决赛'}[half]
    return f'问鼎台-九幽分组-{event_month}-第{week_index}周-第{zone}战区{half_label}.json'


def local_export_path(export_path: pathlib.Path, capture: dict[str, Any]) -> pathlib.Path:
    """Resolve UUID placeholders into capture-month/week archive directories.

    The web server starts a job with a UUID path so it can reserve the output
    location before the game response is available.  Once the capture scope is
    known, the file itself should carry the same descriptive name used by the
    browser download rather than retaining that internal UUID.
    """
    # Explicit CLI paths remain backwards compatible (for example
    # ``local-import.json`` in the handoff docs).  The web service uses a UUID
    # placeholder, which is the path we replace after the public scope is known.
    try:
        uuid.UUID(export_path.stem)
    except ValueError:
        return export_path
    public_path = pathlib.Path(local_export_filename(capture))
    return (export_path.parent / str(capture['eventMonth']) / f"week{clean_int(capture['weekIndex'])}"
            / f'{public_path.stem}-{export_path.stem}{public_path.suffix}')


def write_local_capture_package(
    capture: dict[str, Any], export_root: pathlib.Path | None = None,
    export_id: str | None = None,
) -> dict[str, str]:
    """Write one credential-free, uniquely named MuMu-compatible capture package."""
    root = pathlib.Path(export_root) if export_root is not None else OUTPUTS_ROOT / 'jiuyou_admin' / 'exports'
    identifier = str(uuid.UUID(export_id)) if export_id is not None else str(uuid.uuid4())
    filename = local_export_filename(capture)
    target = local_export_path(root / f'{identifier}.json', capture)
    if not target.resolve().is_relative_to(root.resolve()) or target.exists():
        raise LocalExportWriteError('本地采集包路径不可用或文件已存在')
    try:
        atomic_write_json(target, build_local_import_package(capture))
    except Exception as error:
        raise LocalExportWriteError('本地采集包写入失败') from error
    return {
        'exportFileName': filename,
        'storedExportFileName': target.name,
        'exportRelativePath': target.relative_to(root).as_posix(),
    }


def _valid_group_info_rows(response: dict[str, Any]) -> list[dict[str, Any]]:
    """Return unique, identifiable rows from one 209502 response.

    A short response is useful evidence, but rows with no usable union id or
    within-group seed rank cannot safely improve it.  Counting only these
    public identity fields keeps the retry decision conservative without
    retaining or printing any response details.
    """
    raw_rows = response.get('groupInfo')
    if not isinstance(raw_rows, list):
        return []
    rows: list[dict[str, Any]] = []
    seen_union_ids: set[int] = set()
    seen_seed_ranks: set[int] = set()
    for row in raw_rows:
        if not isinstance(row, dict):
            continue
        union_id = clean_int(row.get('unionId'))
        seed_rank = optional_int(row.get('rank', row.get('seedRank')))
        if (
            union_id <= 0
            or seed_rank is None
            or not 1 <= seed_rank <= 12
            or union_id in seen_union_ids
            or seed_rank in seen_seed_ranks
        ):
            continue
        seen_union_ids.add(union_id)
        seen_seed_ranks.add(seed_rank)
        rows.append(row)
    return rows


def _is_retryable_group_response(game_type: int, response: dict[str, Any]) -> bool:
    """Whether an empty weekly response gets one bounded retry."""
    # gameType 3/4 are the final activity brackets.  Their rows must not be
    # treated as normal weekly 12-alliance groups for this retry.
    return game_type in (1, 2) and str(response.get('half') or '').strip() != 'final'


def retry_delay_seconds(args: Any, *, default: float = 0.25) -> float:
    """Resolve the shared retry delay without requiring a new CLI option.

    The nested Holyland parser does not expose the collector's optional retry
    setting.  Test fixtures may explicitly use zero, while the real CLI gets
    a short non-zero delay when the attribute is absent or invalid.
    """
    value = getattr(args, 'retry_sleep', None)
    if value is None:
        return default
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    if not math.isfinite(parsed) or parsed < 0:
        return default
    return parsed


@task_lease(lambda b: account_keys(getattr(b["args"], "account_id", ""),
    accounts_file=getattr(b["args"], "accounts_file", holy.DEFAULT_ACCOUNTS_FILE),
    private_csv=getattr(b["args"], "private_csv", None),
    login_path=getattr(b["args"], "login_json", "")))
async def collect_live(args: argparse.Namespace, update: Callable[[int, str], None]) -> dict[str, Any]:
    update(
        5,
        '正在读取现存登录 JSON'
        if getattr(args, 'existing_login_json_only', False)
        else '正在串行刷新登录材料',
    )
    ws, player_id, raw_frames = await reconnect(args)
    retry_delay = retry_delay_seconds(args)
    business_recoveries = 0
    block_collect = bool(getattr(args, 'block_collect', False))
    final_block_collect = bool(getattr(args, 'final_block_collect', False))
    try:
        base_sleep = max(0.0, float(getattr(args, 'sleep', 0) or 0))
    except (TypeError, ValueError):
        base_sleep = 0.0
    request_sleep = max(base_sleep, JIUYOU_BLOCK_COLLECT_SLEEP_SECONDS) if block_collect else base_sleep
    member_sleep = max(request_sleep, JIUYOU_BLOCK_COLLECT_MEMBER_SLEEP_SECONDS) if block_collect else base_sleep

    async def request_with_session_recovery(request_id: int, request: Callable, *params: int):
        nonlocal ws, player_id, raw_frames, business_recoveries
        cancel = getattr(args, 'login_cancel_event', None)
        if cancel is not None and cancel.is_set():
            raise asyncio.CancelledError
        transient_error: BaseException | None = None
        try:
            response = await request(ws, player_id, *params, args.timeout, raw_frames)
        except Exception as error:
            if not block_collect or isinstance(error, (JiuyouBusinessRequestError, holy.LoginStageError)):
                raise
            # A block capture issues hundreds of reads in one capture; the
            # game service can close the long-lived WSS connection or drop a
            # single response mid-way. Rebuild the same authenticated socket
            # and retry this read rather than discarding the whole block.
            response = None
            transient_error = error
        if (
            transient_error is None
            and (response.get('ret') != 30 or not getattr(args, 'stop_on_request_error', False))
        ):
            return response
        max_recoveries = (
            MAX_BLOCK_BUSINESS_SESSION_RECOVERIES if block_collect
            else MAX_BUSINESS_SESSION_RECOVERIES
        )
        if business_recoveries >= max_recoveries:
            if transient_error is not None:
                raise transient_error
            raise JiuyouBusinessRequestError(request_id, 30)
        # A real 209503/209517 ret=30 (or a dropped block read) can recover on
        # a fresh socket using the same already-authenticated material. Retry
        # only this read; retain prior groups/ranks/power and bound recovery
        # over the capture. No SDK/player-login refresh, account switch, or
        # expiry inference.
        business_recoveries += 1
        args._jiuyou_business_session_recoveries = business_recoveries
        try:
            await ws.close()
        except Exception:
            pass
        holy.record_runtime_stage(args, 'connection', 'closed')
        await asyncio.sleep(BUSINESS_SESSION_RECOVERY_DELAY)
        if cancel is not None and cancel.is_set():
            raise asyncio.CancelledError
        try:
            ws, player_id, raw_frames = await reconnect(args, reuse_authenticated_material=True)
        except holy.WebSocketLoginError as error:
            # Do not let the coordinator's initial-handshake expiry fallback
            # turn a business retry into a new password/SDK login.
            raise holy.LoginStageError(
                'wss_login', error.status, error.numeric_ret,
                '九幽业务重连认证未完成，未刷新登录材料',
            ) from None
        response = await request(ws, player_id, *params, args.timeout, raw_frames)
        if response.get('ret') == 30:
            raise JiuyouBusinessRequestError(request_id, 30)
        return response

    async def rank_request(game_type: int, group_id: int, start_rank: int, end_rank: int):
        return await request_with_session_recovery(
            holy.S_HOLY_LAND_UNION_RANK_LIST, holy.request_rank_list,
            game_type, group_id, start_rank, end_rank,
        )

    def rank_error(error: BaseException) -> None:
        add_collection_warning(collection_warnings, phase='rank_snapshot', error=error)
        if isinstance(error, (JiuyouBusinessRequestError, holy.LoginStageError)):
            raise error

    try:
        update(15, '正在读取九幽基础分组')
        base_info = await holy.request_base_info(ws, player_id, args.timeout, raw_frames)
        if base_info.get('ret') != 0:
            raise RuntimeError(f"九幽基础信息返回 ret={base_info.get('ret')}")
        targets = group_targets(base_info)
        if final_block_collect:
            # A final-block role only contributes its own zone's final groups;
            # drop any weekly targets so the weekly block sweep never runs.
            targets = [(game_type, group_id) for game_type, group_id in targets
                       if game_type in (3, 4)]
            if not targets:
                raise RuntimeError('当前账号未返回九幽决赛分组')
        if not targets:
            raise RuntimeError('当前账号未返回可查询的九幽分组')

        expected = getattr(args, 'expected_jiuyou_scope', None) or (None, None, None)
        expected_zone = expected[1]
        expected_half = expected[2]
        if any(value is not None for value in expected):
            if expected_half == 'final':
                # Final groupId ranges are not a stable zone mapping; the
                # final zone is verified after the alliance consensus below.
                if not any(game_type in (3, 4) for game_type, _ in targets):
                    raise RuntimeError('Jiuyou scope changed; collection stopped before group requests')
            else:
                month, _expected_zone, _expected_half = expected
                locations = [
                    {'zone': classify_group_id(group_id, game_type)['zone'],
                     'half': 'final' if game_type in (3, 4) else classify_group_id(group_id, game_type)['half']}
                    for game_type, group_id in targets
                ]
                block_scope = bool(getattr(args, 'block_collect', False))

                def _matches_expected(location: dict[str, Any]) -> bool:
                    if (month, location['zone'], location['half']) == expected:
                        return True
                    # Block collection reads every half of the expected war-zone
                    # pair.  A role whose own 209501 target sits in the same block
                    # can legitimately serve a sibling half-zone slot.
                    return (
                        block_scope
                        and expected_half != 'final'
                        and location['half'] != 'final'
                        and same_weekly_block(location['zone'], clean_int(expected_zone))
                    )

                if any(not _matches_expected(location) for location in locations):
                    raise RuntimeError('Jiuyou scope changed; collection stopped before group requests')

        def finalize_capture_scope(capture: dict[str, Any]) -> dict[str, Any]:
            resolve_final_capture_zone(capture)
            if expected_half == 'final':
                if capture.get('half') != 'final':
                    raise RuntimeError('Jiuyou scope changed; collection stopped after final verification')
                if expected_zone is not None and clean_int(capture.get('zone')) != clean_int(expected_zone):
                    raise RuntimeError('Jiuyou scope changed; collection stopped after final verification')
            return capture

        groups: list[dict[str, Any]] = []
        collection_warnings: list[dict[str, Any]] = []

        async def fetch_group(game_type: int, group_id: int) -> dict[str, Any]:
            if block_collect:
                response = await request_with_session_recovery(
                    holy.S_HOLY_LAND_GROUP, holy.request_group, game_type, group_id,
                )
            else:
                response = await holy.request_group(
                    ws, player_id, game_type, group_id, args.timeout, raw_frames
                )
            if response.get('ret') == 0 and _is_retryable_group_response(game_type, response):
                initial_row_count = len(_valid_group_info_rows(response))
                if initial_row_count == 0 and not getattr(args, 'skip_group_retry', False):
                    await asyncio.sleep(retry_delay)
                    try:
                        retry_response = await holy.request_group(
                            ws, player_id, game_type, group_id, args.timeout, raw_frames
                        )
                    except Exception:
                        retry_response = None
                    if (
                        isinstance(retry_response, dict)
                        and retry_response.get('ret') == 0
                        and len(_valid_group_info_rows(retry_response)) > initial_row_count
                    ):
                        response = retry_response
            return response

        # Block collection: one weekly role reads not only its own half zone
        # (209501 targets) but every half of the four-range block it belongs
        # to, i.e. two adjacent war zones.  Out-of-block/extra offsets return
        # 9501 and terminate the contiguous offset scan for that range.
        sweep_ranges = (
            weekly_block_ranges(targets)
            if getattr(args, 'block_collect', False)
            else []
        )
        if sweep_ranges:
            known_types = {
                group_id: game_type
                for game_type, group_id in targets
                if game_type in (1, 2)
            }
            current_week_index = event_schedule()[1]
            discovered: dict[int, list[tuple[int, dict[str, Any]]]] = {}
            for range_position, range_index in enumerate(sweep_ranges, 1):
                cells: list[tuple[int, dict[str, Any]]] = []
                for offset in range(1, JIUYOU_BLOCK_MAX_GROUP_OFFSET + 1):
                    group_id = range_index * 100000 + offset
                    request_type = known_types.get(group_id, 1)
                    response = await fetch_group(request_type, group_id)
                    ret = response.get('ret')
                    if ret == JIUYOU_GROUP_NOT_FOUND_RET:
                        break
                    if ret != 0:
                        raise RuntimeError(f'分组查询返回 ret={ret}')
                    valid_group_rows = _valid_group_info_rows(response)
                    if not valid_group_rows:
                        raise GroupDataEmptyError('九幽分组响应未包含有效妖盟')
                    response['groupInfo'] = valid_group_rows
                    response['groupId'] = group_id
                    cells.append((offset, response))
                    await asyncio.sleep(request_sleep)
                discovered[range_index] = cells
                update(
                    15 + round(24 * range_position / len(sweep_ranges)),
                    f'已读取区块半区 {range_position}/{len(sweep_ranges)}',
                )
            for range_index in sweep_ranges:
                cells = discovered.get(range_index) or []
                total_in_range = len(cells)
                for offset, response in cells:
                    group_id = range_index * 100000 + offset
                    response['groupId'] = group_id
                    response['gameType'] = infer_weekly_game_type(
                        group_id, total_in_range, known_types,
                        week_index=current_week_index,
                    )
                    groups.append(response)
            direct_targets = [
                (game_type, group_id) for game_type, group_id in targets
                if game_type not in (1, 2)
            ]
            update(40, f'已读取分组 {len(groups)}/{len(groups)}')
        else:
            direct_targets = list(targets)

        for index, (game_type, group_id) in enumerate(direct_targets, 1):
            response = await fetch_group(game_type, group_id)
            if response.get('ret') != 0:
                raise RuntimeError(f'分组查询返回 ret={response.get("ret")}')
            valid_group_rows = _valid_group_info_rows(response)
            if not valid_group_rows:
                raise GroupDataEmptyError('九幽分组响应未包含有效妖盟')
            # Keep only rows with a unique positive alliance id and seed rank;
            # otherwise a ret=0 response containing placeholders could still
            # become a persisted empty/ghost group.
            response['groupInfo'] = valid_group_rows
            response['gameType'] = game_type
            response['groupId'] = group_id
            groups.append(response)
            if not sweep_ranges:
                update(15 + round(25 * index / len(direct_targets)), f'已读取分组 {index}/{len(direct_targets)}')
            await asyncio.sleep(request_sleep)

        if final_block_collect:
            # Final brackets place one zone per range, but the range offsets
            # shift every month.  A final role's 209502 block can reach the
            # final range adjacent to its own range, but the accessible side is
            # not always predictable from the weekly zone parity.  Probe both
            # neighbours (lower range first) and use the first one that actually
            # returns groups, so mixed-zone ranges (e.g. range 9 -> 8) work too.
            own_ranges = sorted({
                clean_int(group.get('groupId')) // 100000
                for group in groups if _is_final_group(group)
            })
            _own_type, own_group_id = capture_primary_target(base_info, groups)
            own_primary_range = clean_int(own_group_id) // 100000
            partner_ranges = [
                range_index
                for range_index in (own_primary_range - 1, own_primary_range + 1)
                if 1 <= range_index <= JIUYOU_FINAL_RANGE_END and range_index not in own_ranges
            ]
            partner_groups: list[dict[str, Any]] = []
            for partner_range in partner_ranges:
                candidate_groups: list[dict[str, Any]] = []
                for offset in range(1, JIUYOU_BLOCK_MAX_GROUP_OFFSET + 1):
                    group_id = partner_range * 100000 + offset
                    found: tuple[int, dict[str, Any]] | None = None
                    for query_type in (3, 4):
                        response = await fetch_group(query_type, group_id)
                        ret = response.get('ret')
                        if ret in (JIUYOU_GROUP_NOT_FOUND_RET, JIUYOU_GROUP_NOT_ACCESSIBLE_RET):
                            continue
                        if ret != 0:
                            raise RuntimeError(f'分组查询返回 ret={ret}')
                        if not _valid_group_info_rows(response):
                            continue
                        found = (query_type, response)
                        break
                    if found is None:
                        break
                    query_type, response = found
                    response['groupInfo'] = _valid_group_info_rows(response)
                    response['gameType'] = query_type
                    response['groupId'] = group_id
                    candidate_groups.append(response)
                    await asyncio.sleep(request_sleep)
                if candidate_groups:
                    partner_groups = candidate_groups
                    break
            if partner_groups:
                # The last offset (champion group) is gameType 4; earlier
                # offsets are gameType 3, as observed for every final zone.
                for position, group in enumerate(partner_groups):
                    group['gameType'] = 4 if position == len(partner_groups) - 1 else 3
                groups.extend(partner_groups)
                targets = list(targets) + [
                    (clean_int(group.get('gameType')), clean_int(group.get('groupId')))
                    for group in partner_groups
                ]
                update(40, '已读取相邻战区九幽决赛分组')
            else:
                add_collection_warning(collection_warnings, phase='final_block_partner')

        if getattr(args, 'groups_only', False):
            # The all-account coordinator intentionally makes one WSS session
            # and one 209502 request per target. Return immediately here so
            # this path cannot fall through to 209517 rank pages or 209503
            # member/power aggregation. Keep the scheduled period anchored to
            # one timestamp so a week/month boundary cannot fabricate scope.
            captured_at = dt.datetime.now(dt.timezone.utc)
            capture = build_capture(
                base_info,
                groups,
                {},
                {},
                captured_at=captured_at,
                account_id=str(getattr(args, 'account_id', '') or '') or None,
                group_rank_results=False,
            )
            capture = finalize_capture_scope(capture)
            capture['createdAt'] = captured_at.replace(microsecond=0).isoformat().replace('+00:00', 'Z')
            if collection_warnings:
                capture['collectionWarnings'] = collection_warnings
            update(100, '九幽分组读取完成')
            return capture

        ranks = await collect_rank_snapshots(
            ws,
            player_id,
            targets,
            args.timeout,
            raw_frames,
            request_sleep,
            update,
            rank_error,
            rank_request=rank_request,
        )
        if any(warning.get('phase') == 'rank_snapshot' for warning in collection_warnings):
            if getattr(args, 'stop_on_request_error', False) and not block_collect:
                raise RuntimeError('Proxy collection stopped after rank request failure')
            update(50, '分组已读取，部分积分榜暂未获取，继续读取妖盟战力')

        # 209502 already carries the latest settled group rank and city score
        # for every collected half.  209507 adds the month's weekly records
        # for alliances whose cumulative score was not covered by this role's
        # own 209517 leaderboard (the other three halves of a block).  It is
        # supplementary: a failed lookup keeps the 209502 evidence and only
        # adds one bounded warning instead of failing the whole capture.
        history_points: dict[int, dict[str, Any]] = {}
        history_targets: list[tuple[int, int, str]] = []
        seen_history_unions: set[int] = set()
        event_month, _schedule_week = event_schedule()
        for group in groups:
            group_type = clean_int(group.get('gameType'))
            if group_type not in (1, 2):
                continue
            for item in group.get('groupInfo') or []:
                union_id = clean_int(item.get('unionId'))
                if union_id <= 0 or union_id in seen_history_unions:
                    continue
                rank_row = ranks.get(union_id) or {}
                if optional_int(rank_row.get('unionScore')) is not None:
                    continue
                seen_history_unions.add(union_id)
                history_targets.append((union_id, group_type, event_month))
        history_sleep = max(
            request_sleep,
            JIUYOU_GROUP_POINT_HISTORY_SLEEP_SECONDS if block_collect else 0.0,
        )
        history_stopped = False
        history_consecutive_failures = 0
        for index, (union_id, group_type, month) in enumerate(history_targets, 1):
            if history_stopped:
                break
            response: dict[str, Any] | None = None
            succeeded = False
            for attempt in range(JIUYOU_GROUP_POINT_HISTORY_RETRIES + 1):
                try:
                    if block_collect:
                        response = await request_with_session_recovery(
                            holy.S_HOLY_LAND_UNION_GROUP_POINT_INFO,
                            holy.request_group_point_info, union_id,
                        )
                    else:
                        response = await holy.request_group_point_info(
                            ws, player_id, union_id, args.timeout, raw_frames
                        )
                except (JiuyouBusinessRequestError, holy.LoginStageError):
                    raise
                except Exception as error:
                    add_collection_warning(
                        collection_warnings, phase='group_point_history', error=error,
                    )
                    response = None
                    break
                if response.get('ret') == 0:
                    succeeded = True
                    break
                if (
                    attempt < JIUYOU_GROUP_POINT_HISTORY_RETRIES
                    and response.get('ret') == 30
                ):
                    await asyncio.sleep(BUSINESS_SESSION_RECOVERY_DELAY)
                    continue
                add_collection_warning(collection_warnings, phase='group_point_history')
                response = None
                break
            if succeeded and response is not None:
                summary = summarize_group_point_history(
                    response, game_type=group_type, event_month=month,
                )
                if summary is not None:
                    history_points[union_id] = summary
                history_consecutive_failures = 0
            else:
                # A single bad/timeout lookup must not discard every remaining
                # sibling-half score. Skip it and stop only after repeated
                # consecutive failures indicate the session itself is unusable.
                history_consecutive_failures += 1
                if history_consecutive_failures >= JIUYOU_GROUP_POINT_HISTORY_MAX_CONSECUTIVE_FAILURES:
                    history_stopped = True
            update(
                50 + round(8 * index / len(history_targets)),
                f'已补全组内积分记录 {index}/{len(history_targets)}',
            )
            if not history_stopped:
                await asyncio.sleep(history_sleep)

        union_ids = []
        for group in groups:
            for item in group.get('groupInfo') or []:
                union_id = clean_int(item.get('unionId'))
                if union_id and union_id not in union_ids:
                    union_ids.append(union_id)
        powers: dict[int, str | None] = {}
        member_collection_stopped = False
        power_collected_count = 0
        # Batch block captures read hundreds of member rosters in one shot;
        # tolerate an isolated dropped/timed-out 209503 instead of discarding
        # the whole block. Non-block captures keep the fail-fast strict path.
        tolerate_member_failures = block_collect and bool(getattr(args, 'stop_on_request_error', False))
        member_consecutive_failures = 0
        for index, union_id in enumerate(union_ids, 1):
            response: dict[str, Any] = {'ret': None, 'joinMemberList': []}
            member_request_error: BaseException | None = None
            if not member_collection_stopped:
                for attempt in range(1 if getattr(args, 'stop_on_request_error', False) else 2):
                    try:
                        response = await request_with_session_recovery(
                            holy.S_HOLY_LAND_UNION_GET_MEMBER_LIST,
                            holy.request_member_list, union_id,
                        )
                        member_request_error = None
                    except (JiuyouBusinessRequestError, holy.LoginStageError):
                        raise
                    except Exception as error:
                        member_request_error = error
                        response = {'ret': None, 'joinMemberList': []}
                        if tolerate_member_failures:
                            break
                    if response.get('ret') == 0:
                        member_request_error = None
                        break
                    if getattr(args, 'stop_on_request_error', False):
                        if tolerate_member_failures:
                            break
                        raise RuntimeError('Proxy collection stopped after member request failure')
                    if attempt == 0:
                        try:
                            await ws.close()
                        except Exception:
                            pass
                        await asyncio.sleep(retry_delay)
                        try:
                            ws, player_id, raw_frames = await reconnect(args)
                        except Exception as error:
                            # Do not discard all previously collected groups when
                            # a post-group reconnect fails.  Remaining rows stay
                            # deliberately empty and the reviewer can import them.
                            add_collection_warning(collection_warnings, phase='member_power', error=error)
                            member_collection_stopped = True
                            response = {'ret': None, 'joinMemberList': []}
                            break
            if (
                tolerate_member_failures
                and not member_collection_stopped
                and response.get('ret') != 0
            ):
                # One in-place retry for the failed lookup before leaving its
                # power empty and moving on to the next alliance.
                await asyncio.sleep(JIUYOU_MEMBER_POWER_RETRY_DELAY_SECONDS)
                try:
                    response = await request_with_session_recovery(
                        holy.S_HOLY_LAND_UNION_GET_MEMBER_LIST,
                        holy.request_member_list, union_id,
                    )
                    member_request_error = None
                except (JiuyouBusinessRequestError, holy.LoginStageError):
                    raise
                except Exception as error:
                    member_request_error = error
                    response = {'ret': None, 'joinMemberList': []}
            if response.get('ret') == 0:
                member_consecutive_failures = 0
                power = 0
                members = response.get('joinMemberList')
                valid_member_count = 0
                invalid_member_count = 0
                if isinstance(members, list):
                    for member in members:
                        if not isinstance(member, dict):
                            invalid_member_count += 1
                            continue
                        try:
                            value = holy.base.fight_to_int(member.get('fightValue'))
                        except Exception:
                            value = None
                        if value is None or value < 0:
                            invalid_member_count += 1
                            continue
                        valid_member_count += 1
                        power += value
                if valid_member_count and not invalid_member_count:
                    # An explicit numeric zero is a real value. Empty,
                    # partial, and fully invalid rosters cannot establish a
                    # complete alliance total.
                    powers[union_id] = str(power)
                    power_collected_count += 1
                else:
                    powers[union_id] = None
                    add_collection_warning(collection_warnings, phase='member_power')
            else:
                powers[union_id] = None
                add_collection_warning(
                    collection_warnings, phase='member_power', error=member_request_error,
                )
                if tolerate_member_failures:
                    member_consecutive_failures += 1
                    if member_consecutive_failures >= JIUYOU_MEMBER_POWER_MAX_CONSECUTIVE_FAILURES:
                        raise RuntimeError('九幽妖盟战力请求连续失败，已停止采集')
            update(
                58 + round(37 * index / max(1, len(union_ids))),
                f'已处理妖盟战力请求 {index}/{len(union_ids)}，已获取 {power_collected_count}/{len(union_ids)}',
            )
            if not member_collection_stopped:
                await asyncio.sleep(member_sleep)
        try:
            capture = build_capture(
                base_info,
                groups,
                ranks,
                powers,
                account_id=str(getattr(args, 'account_id', '') or '') or None,
                history_points=history_points,
            )
            capture = finalize_capture_scope(capture)
        except CaptureBuildError:
            raise
        except Exception as error:
            raise CaptureBuildError('九幽分组整理失败') from error
        if collection_warnings:
            capture['collectionWarnings'] = collection_warnings
        holy.record_runtime_stage(args, 'business', 'passed')
        capture['loginDiagnostics'] = holy.sanitize_diagnostics(getattr(args, '_login_diagnostics', None))
        return capture
    except Exception as error:
        detail = holy.failure_details(error, 'business')
        holy.record_runtime_stage(args, detail['phase'], detail['status'], code=detail['code'])
        raise
    finally:
        try:
            await ws.close()
        except Exception:
            pass
        holy.record_runtime_stage(args, 'connection', 'closed')
        holy.persist_login_evidence(args)


def build_holy_args(
    account_id: str = '',
    login_json: str = '',
    network_profiles_json: str = '',
    network_profile_id: str = '',
) -> argparse.Namespace:
    parser = holy.build_arg_parser()
    if bool(account_id) == bool(login_json):
        raise RuntimeError('必须且只能指定一个登录源：--account-id 或 --login-json')
    args = [
        '--no-include-rank',
        '--no-include-members',
    ]
    if account_id:
        args.extend(['--account-id', account_id])
    else:
        args.extend(['--login-json', login_json])
    if network_profiles_json or network_profile_id:
        if not network_profiles_json or not network_profile_id:
            raise RuntimeError('分段采集缺少网络 profile 配置')
        args.extend([
            '--network-profiles-json', network_profiles_json,
            '--network-profile-id', network_profile_id,
        ])
    parsed = parser.parse_args(args)
    parsed.record_account_diagnostics = bool(account_id)
    return parsed


def safe_failure_details(
    error: BaseException,
    *,
    before_group_read: bool = False,
) -> dict[str, str]:
    if isinstance(error, AccountBusy):
        return {"code": "account_busy", "message": str(error)}
    text = holy._redact_error(error)
    lowered = text.lower()
    if isinstance(error, JiuyouBusinessRequestError):
        return {'code': 'collection_runtime_error',
                'message': f'九幽业务请求未完成（请求 {error.request_id}，返回码 {error.ret}），已停止受限重试'}
    if isinstance(error, holy.LoginStageError) and not isinstance(error, holy.WebSocketLoginError):
        if error.phase == 'captcha':
            # Do not turn a failed/unknown challenge into more password logins
            # on the remaining pool. Exact cause remains in phase diagnostics.
            return {'code': 'risk_control_or_captcha', 'message': '验证码阶段未完成，已停止本批，不继续尝试其他账号'}
        if error.phase == 'wss_login' and error.status == 'expired' and error.numeric_code == 30:
            return {'code': 'game_session_expired', 'message': '游戏会话已失效，本次采集已停止，请待管理员确认后再试'}
        if error.status in {'risk_control', 'captcha_required'}:
            return {'code': 'risk_control_or_captcha', 'message': f"{error.phase}：{holy.MESSAGES[error.status]}"}
        if error.status == 'network_error':
            return {'code': 'network_error', 'message': f"{error.phase}：连接失败，认证状态未知"}
        if error.status == 'storage_error':
            return {'code': 'account_library_sync_error', 'message': '本地材料/账号库保存失败，不能据此判断认证失败'}
        return {'code': 'game_session_error' if error.phase.startswith('wss') else 'server_verification',
                'message': f"{error.phase}：{holy.MESSAGES[error.status]}"}
    websocket_login_error = getattr(holy, 'WebSocketLoginError', None)
    if isinstance(websocket_login_error, type) and isinstance(error, websocket_login_error):
        reason = str(getattr(error, 'reason', '') or '')
        if reason == 'session_expired' and getattr(error, 'numeric_ret', None) == 30:
            return {
                'code': 'game_session_expired',
                'message': '游戏会话已失效，本次采集已停止，请待管理员确认后再试',
            }
        return {
            'code': 'game_session_error',
            'message': '采集账号暂无法建立游戏会话，请待管理员确认后再处理',
        }
    if isinstance(error, GroupDataEmptyError):
        return {
            'code': 'group_data_error',
            'message': '九幽分组响应未包含有效妖盟，采集已停止，请待管理员确认后再试',
        }
    # asyncio/websocket connection timeouts commonly carry an empty message.
    # Classify them before matching text so the admin is not left with a
    # misleading generic error while no credentials or protocol details leak.
    if isinstance(error, TimeoutError) or 'timeout' in type(error).__name__.lower():
        return {
            'code': 'network_error',
            'message': '连接游戏服务失败，采集已停止，请检查本机网络后由管理员重试',
        }
    if '验证码' in text or '防刷' in text or 'captcha' in lowered:
        return {
            'code': 'risk_control_or_captcha',
            'message': '采集账号遇到验证码或防刷限制，已停止重试',
        }
    if any(marker in lowered for marker in (
        '未找到跨区账号', '账号密码为空', '账号或密码为空', '私密 csv',
        'cross_accounts.local.json', '账号池',
    )):
        return {
            'code': 'account_configuration',
            'message': '采集账号配置不可用，请核对账号库后再试',
        }
    if 'createplayer=true' in lowered:
        return {
            'code': 'account_role_not_found',
            'message': '所选跨服未找到该账号的角色，请核对账号归属或重新选择跨服',
        }
    if any(marker in lowered for marker in (
        '候选区服', '目标区服', 'serverid', 'server_id', 'createplayer',
        '服号不匹配', 'player/login', '服段过大',
    )):
        return {
            'code': 'server_verification',
            'message': '游戏区服验证失败，请核对账号归属后再试',
        }
    if '未返回九幽决赛分组' in text:
        return {
            'code': 'jiuyou_data_unavailable',
            'message': '当前账号角色未进入九幽决赛，未获取到决赛分组',
        }
    if any(marker in lowered for marker in (
        '九幽基础信息', '未返回可查询的九幽分组',
    )):
        return {
            'code': 'jiuyou_data_unavailable',
            'message': '当前未返回九幽分组数据，请在活动开放后由管理员重试',
        }
    if '分组查询返回' in text:
        return {
            'code': 'group_data_error',
            'message': '九幽分组响应异常，采集已停止，请待管理员确认后再试',
        }
    if '妖盟战力请求连续失败' in text:
        return {
            'code': 'collection_runtime_error',
            'message': '妖盟战力请求连续失败，已停止本账号采集，请稍后重试',
        }
    if any(marker in lowered for marker in (
        '网络错误', 'connection', 'connect', 'timeout', 'timed out', '超时',
        'websocket', 'wss', 'dns', 'ssl', 'http ', '远程主机强迫关闭',
        '远程主机关闭', '连接被强制关闭', '连接已关闭', '连接重置',
    )):
        return {
            'code': 'network_error',
            'message': '连接游戏服务失败，采集已停止，请检查本机网络后由管理员重试',
        }
    # The credential refresher may have completed channel/player login and
    # then fail while persisting the refreshed material back to the account
    # library.  Its stable, credential-free marker must win over the generic
    # ``登录材料`` match below; otherwise a local XLSX/CSV sync failure is
    # incorrectly reported as a game-session failure.
    if any(marker in lowered for marker in (
        '账号库 xlsx 同步失败',
        '账号库xlsx同步失败',
        '账号库同步失败',
        '登录材料持久化失败',
        '登录材料保存失败',
        '登录 json 持久化失败',
        '登录 json 保存失败',
        '登录json持久化失败',
        '登录json保存失败',
    )):
        return {
            'code': 'account_library_sync_error',
            'message': '登录材料或账号库同步失败，采集已停止，请检查账号库文件是否被占用后再试',
        }
    if any(marker in lowered for marker in (
        '渠道登录', '登录材料', 'ws 登录', '游戏会话', 'app_pst', 'uid', 'uname',
    )):
        return {
            'code': 'game_session_error',
            'message': '采集账号暂无法建立游戏会话，请待管理员确认后再处理',
        }
    if isinstance(error, CaptureBuildError):
        return {
            'code': 'capture_build_error',
            'message': '九幽分组已读取，但整理审核数据时失败，请由管理员重新采集',
        }
    if isinstance(error, LocalExportWriteError):
        return {
            'code': 'local_export_write_error',
            'message': '九幽分组已读取，但本机采集包写入失败，请检查本机可用空间后重新采集',
        }
    if before_group_read:
        return {
            'code': 'game_session_error',
            'message': '账号库登录材料或游戏 WSS 会话未完成，采集已停止，请检查该账号和本机网络后稍后重试',
        }
    return {
        'code': 'collection_runtime_error',
        'message': '九幽采集遇到运行异常，已停止继续尝试，请由管理员重新采集',
    }


def safe_settlement_failure_details(error: BaseException) -> dict[str, str] | None:
    # Map only the collector's stable validation text; never expose raw details.
    if not isinstance(error, ValueError):
        return None
    known_failures = {
        '缺少要结算的九幽分组记录': (
            'settlement_target_required',
            '缺少要结算的九幽分组记录，请刷新页面后重试',
        ),
        '九幽分组记录格式无效': (
            'settlement_record_invalid',
            '目标九幽分组记录暂不可用，本次未修改记录，请联系管理员检查',
        ),
        '未找到要结算的九幽分组记录': (
            'settlement_target_not_found',
            '要结算的九幽分组记录不存在或不可用，请刷新页面后重试',
        ),
        '采集账号未返回有效的九幽结算结果': (
            'settlement_result_invalid',
            '采集账号未返回可用于结算的九幽结果，本次未修改记录',
        ),
        '采集账号返回的战区或半区与要结算的记录不一致': (
            'settlement_scope_mismatch',
            '采集结果的战区或半区与目标记录不一致，本次未修改记录',
        ),
        '采集结果周与要结算记录的赛程周不一致': (
            'settlement_week_mismatch',
            '采集结果赛程周与目标记录不一致，本次未修改记录',
        ),
        '决赛结果尚未达到可结算时间或赛程周不一致': (
            'settlement_final_not_ready',
            '决赛结果尚未到可结算时间或赛程周不匹配，本次未修改记录',
        ),
        '采集结果与要结算记录没有可靠的分组身份匹配': (
            'settlement_group_mismatch',
            '采集结果与目标记录没有可靠的妖盟身份匹配，本次未修改记录',
        ),
    }
    failure = known_failures.get(str(error))
    if failure is None:
        return {
            'code': 'settlement_runtime_error',
            'message': '九幽结算遇到运行异常，记录未修改，请由管理员检查后重试',
        }
    return {'code': failure[0], 'message': failure[1]}


def safe_failure_stage(progress: int, *, settlement: bool = False) -> str:
    if settlement:
        return 'settlement'
    if progress < 15:
        return 'session'
    if progress < 40:
        return 'group'
    if progress < 50:
        return 'rank_snapshot'
    if progress < 96:
        return 'member_power'
    return 'finalize'


def safe_failure_type(error: BaseException) -> str:
    websocket_login_error = getattr(holy, 'WebSocketLoginError', None)
    if isinstance(websocket_login_error, type) and isinstance(error, websocket_login_error):
        return 'WebSocketLoginError'
    if isinstance(error, GroupDataEmptyError):
        return 'GroupDataEmptyError'
    if isinstance(error, TimeoutError):
        return 'TimeoutError'
    if isinstance(error, LocalExportWriteError):
        return 'LocalExportWriteError'
    if isinstance(error, CaptureBuildError):
        return 'CaptureBuildError'
    if isinstance(error, OSError):
        return 'OSError'
    if isinstance(error, ValueError):
        return 'ValueError'
    if isinstance(error, RuntimeError):
        return 'RuntimeError'
    return 'Exception'


def safe_failure_message(error: BaseException) -> str:
    return safe_failure_details(error)['message']


def parse_cli_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='管理员九幽分组采集')
    login_source = parser.add_mutually_exclusive_group(required=True)
    login_source.add_argument('--account-id', default='')
    login_source.add_argument('--login-json', default='')
    parser.add_argument('--job-id')
    parser.add_argument('--settlement-capture-id')
    parser.add_argument('--export-file')
    parser.add_argument('--network-profiles-json', default='')
    parser.add_argument('--network-profile-id', default='')
    parser.add_argument(
        '--block-collect', action='store_true',
        help='一次读取周赛角色所在区块（两个战区、四个半区）的全部分组',
    )
    cli = parser.parse_args(argv)
    if not cli.job_id and not cli.export_file:
        parser.error('需要 --job-id 或 --export-file')
    if cli.export_file and cli.settlement_capture_id:
        parser.error('--export-file 不能与 --settlement-capture-id 同时使用')
    return cli


def main(argv: list[str] | None = None) -> int:
    cli = parse_cli_args(argv)
    job_id = cli.job_id or str(uuid.uuid4())
    job_type = (
        'jiuyou-local-export'
        if cli.export_file
        else 'jiuyou-settlement'
        if cli.settlement_capture_id
        else 'jiuyou-group-capture'
    )
    created_at = now_iso()
    account_id = str(cli.account_id or '') or None
    write_progress = progress_writer(
        job_id, created_at, job_type, account_id,
        str(cli.settlement_capture_id or '') or None,
    )
    group_read_started = False
    settlement_started = False
    last_progress = 1
    holy_args = None

    def update(percent: int, message: str) -> None:
        nonlocal group_read_started, last_progress
        if percent >= 15:
            group_read_started = True
        last_progress = max(0, min(100, clean_int(percent)))
        write_progress(percent, message)

    update(1, '九幽分组采集任务已启动')
    try:
        holy_args = build_holy_args(
            str(cli.account_id or ''), cli.login_json,
            cli.network_profiles_json, cli.network_profile_id,
        )
        if cli.block_collect:
            holy_args.block_collect = True
        capture = asyncio.run(collect_live(holy_args, update))
        if cli.export_file:
            export_path = pathlib.Path(cli.export_file).expanduser().resolve()
            if export_path.suffix.lower() != '.json':
                raise LocalExportWriteError('本地采集包必须使用 .json 文件')
            try:
                export_filename = local_export_filename(capture)
                final_export_path = local_export_path(export_path, capture)
                if final_export_path != export_path:
                    export_metadata = write_local_capture_package(capture, export_path.parent, export_path.stem)
                else:
                    # Keep explicit, non-UUID CLI output paths compatible.
                    atomic_write_json(final_export_path, build_local_import_package(capture))
                    export_metadata = {}
            except Exception as error:
                raise LocalExportWriteError('本地采集包写入失败') from error
            collection_summary = capture_collection_summary(capture)
            local_settlement_summary = settlement_summary([capture])
            write_job(job_id, {
                'id': job_id,
                'accountId': account_id,
                'type': 'jiuyou-local-export',
                'status': 'success',
                'createdAt': created_at,
                'finishedAt': now_iso(),
                'message': (
                    f"{partial_export_message(collection_summary)}；"
                    f"{settlement_status_message(local_settlement_summary, scores_read=capture.get('hasSettledScores') is True)}"
                ),
                'progress': 100,
                'groupCount': len(capture['groups']),
                'hasSettledScores': capture['hasSettledScores'],
                'partial': collection_summary['partial'],
                'requiresAdminAttention': collection_summary['requiresAdminAttention'],
                'warningCount': collection_summary['warningCount'],
                'powerCollectedCount': collection_summary['powerCollectedCount'],
                'powerMissingCount': collection_summary['powerMissingCount'],
                'missingPowerCount': collection_summary['missingPowerCount'],
                'missingRankCount': collection_summary['missingRankCount'],
                'collectionWarnings': collection_summary['collectionWarnings'],
                **settlement_job_fields(local_settlement_summary),
                'exportFileName': export_filename,
                'storedExportFileName': final_export_path.name,
                **export_metadata,
            })
            return 0
        if cli.settlement_capture_id:
            settlement_started = True
            summary = settle_capture(cli.settlement_capture_id, capture)
            status_message = settlement_status_message(
                summary, scores_read=capture.get('hasSettledScores') is True
            )
            details: list[str] = []
            if summary.get('scoreUpdateCount'):
                details.append(f"已更新{summary['scoreUpdateCount']}个妖盟累计积分/总榜")
            details.append(status_message)
            suffix = f"；{'，'.join(details)}"
            write_job(job_id, {
                'id': job_id,
                'accountId': account_id,
                'type': 'jiuyou-settlement',
                'status': 'success',
                'createdAt': created_at,
                'finishedAt': now_iso(),
                'message': (
                    f"{'已读取赛后积分' if capture.get('hasSettledScores') is True else '已读取九幽分组结果'}{suffix}"
                ),
                'progress': 100,
                'captureId': cli.settlement_capture_id,
                'scoreUpdateCount': summary.get('scoreUpdateCount', 0),
                'settledGroupCount': summary.get('settledGroupCount', 0),
                **settlement_job_fields(summary),
                'updated': summary.get('updated', False),
            })
            return 0
        created, duplicate_id, summary = save_capture(capture, detailed=True)
        collection_summary = capture_collection_summary(capture)
        added_group_count = optional_int(summary.get('addedGroupCount'))
        if added_group_count is None:
            added_group_count = len(capture.get('groups') or []) if created else 0
        capture_ids = summary.get('captureIDs')
        if not isinstance(capture_ids, list):
            capture_ids = [capture['id']] if created and capture.get('id') else []
        capture_ids = [str(value) for value in capture_ids if str(value or '').strip()]
        missing_power_count = collection_summary['powerMissingCount']
        if created:
            if missing_power_count:
                rank_note = '；部分积分或排名也暂未获取' if collection_summary['missingRankCount'] else ''
                message = (
                    f'分组已保存，但{missing_power_count}个妖盟战力未获取'
                    f'{rank_note}；等待管理员审核'
                )
            elif collection_summary['partial']:
                message = '分组已保存，但部分积分或排名未获取；等待管理员审核'
            elif added_group_count < len(capture.get('groups') or []):
                message = f'分组已保存，新增{added_group_count}个待审核分组'
            else:
                message = '分组已采集，等待管理员审核'
            settlement_note = settlement_status_message(
                summary, scores_read=capture.get('hasSettledScores') is True
            )
            message = f'{message}；{settlement_note}'
        if not created:
            details: list[str] = []
            if summary.get('scoreUpdateCount'):
                details.append(f"已更新{summary['scoreUpdateCount']}个妖盟积分/总榜")
            if summary.get('settledGroupCount'):
                details.append(f"本次自动结算{summary['settledGroupCount']}个分组")
            source_registration_count = clean_int(
                summary.get('settlementSourceRegistrationCount')
            )
            if source_registration_count:
                details.append(f'本次账号已登记为{source_registration_count}个分组的结算来源')
            state = summary.get('settlementState', 'unsettled')
            if state in ('settled', 'partial'):
                details.append(settlement_status_message(summary))
            if details:
                duplicate_message = f"同月同周的相同分组已存在，原审核数据未覆盖；{'，'.join(details)}"
                if state == 'unsettled':
                    duplicate_message += '；若要读取赛后结果，请从已有记录触发专用结算动作'
            elif source_registration_count:
                duplicate_message = (
                    '普通九幽分组采集重复：同月同周的相同分组已存在，原审核、发布、阵营和战力数据未覆盖；'
                    '本次账号已登记为结算来源，若要读取赛后结果请从已有记录触发专用结算动作'
                )
            else:
                duplicate_message = (
                    '普通九幽分组采集重复：同月同周的相同分组已存在，原记录未改动；'
                    '若要读取赛后结果，请从已有记录触发专用结算动作'
                )
            if state == 'unsettled':
                duplicate_message += '；' + settlement_status_message(
                    summary, scores_read=capture.get('hasSettledScores') is True
                )
            if missing_power_count:
                rank_note = '；部分积分或排名也暂未获取' if collection_summary['missingRankCount'] else ''
                duplicate_message = (
                    f'已有分组，本次{missing_power_count}个妖盟战力未获取'
                    f'{rank_note}；'
                    f'{duplicate_message}'
                )
            elif collection_summary['partial']:
                duplicate_message = f'已有分组，本次部分积分或排名未获取；{duplicate_message}'
            write_job(job_id, {
                'id': job_id,
                'accountId': account_id,
                'type': 'jiuyou-group-capture',
                'status': 'duplicate',
                'createdAt': created_at,
                'finishedAt': now_iso(),
                'message': duplicate_message,
                'progress': 100,
                'duplicateCaptureId': duplicate_id,
                'groupCount': len(capture.get('groups') or []),
                'addedGroupCount': 0,
                'captureIDs': [],
                'scoreUpdateCount': summary.get('scoreUpdateCount', 0),
                'settledGroupCount': summary.get('settledGroupCount', 0),
                **settlement_job_fields(summary),
                'updatedCount': summary.get('updatedCount', summary.get('updatedCaptureCount', 0)),
                'updated': summary.get('updated', False),
                'partial': collection_summary['partial'],
                'requiresAdminAttention': collection_summary['requiresAdminAttention'],
                'warningCount': collection_summary['warningCount'],
                'powerCollectedCount': collection_summary['powerCollectedCount'],
                'powerMissingCount': collection_summary['powerMissingCount'],
                'missingPowerCount': collection_summary['missingPowerCount'],
                'missingRankCount': collection_summary['missingRankCount'],
                'collectionWarnings': collection_summary['collectionWarnings'],
            })
            return 0
        write_job(job_id, {
            'id': job_id,
            'accountId': account_id,
            'type': 'jiuyou-group-capture',
            'status': 'success',
            'createdAt': created_at,
            'finishedAt': now_iso(),
            'message': message,
            'progress': 100,
            'captureId': capture_ids[0] if capture_ids else capture.get('id'),
            'captureIDs': capture_ids,
            'groupCount': len(capture.get('groups') or []),
            'addedGroupCount': added_group_count,
            'hasSettledScores': capture['hasSettledScores'],
            'scoreUpdateCount': summary.get('scoreUpdateCount', 0),
            'settledGroupCount': summary.get('settledGroupCount', 0),
            **settlement_job_fields(summary),
            'updatedCount': summary.get('updatedCount', summary.get('updatedCaptureCount', 0)),
            'updated': summary.get('updated', False),
            'partial': collection_summary['partial'],
            'requiresAdminAttention': collection_summary['requiresAdminAttention'],
            'warningCount': collection_summary['warningCount'],
            'powerCollectedCount': collection_summary['powerCollectedCount'],
            'powerMissingCount': collection_summary['powerMissingCount'],
            'missingPowerCount': collection_summary['missingPowerCount'],
            'missingRankCount': collection_summary['missingRankCount'],
            'collectionWarnings': collection_summary['collectionWarnings'],
        })
        return 0
    except Exception as error:
        failure = (
            safe_settlement_failure_details(error)
            if settlement_started else None
        )
        if failure is None:
            failure = safe_failure_details(error, before_group_read=not group_read_started)
            if settlement_started and failure['code'] == 'collection_runtime_error':
                failure = {
                    'code': 'settlement_runtime_error',
                    'message': '九幽结算遇到运行异常，记录未修改，请由管理员检查后重试',
                }
        failure_payload = {
            'id': job_id,
            'accountId': account_id,
            'type': job_type,
            'status': 'failed',
            'createdAt': created_at,
            'finishedAt': now_iso(),
            'message': failure['message'],
            'failureCode': failure['code'],
            'loginDiagnostics': holy.sanitize_diagnostics(getattr(holy_args, '_login_diagnostics', None)),
            'failureStage': safe_failure_stage(
                last_progress, settlement=settlement_started
            ),
            'failureType': safe_failure_type(error),
            'progress': last_progress,
            'settlementState': 'unsettled',
            'fullySettledGroupCount': 0,
            'partialSettlementGroupCount': 0,
            'pendingSettlementGroupCount': 0,
            'settlementWarnings': [],
            'requiresAdminAttention': True,
        }
        if cli.settlement_capture_id:
            failure_payload['captureId'] = cli.settlement_capture_id
        write_job(job_id, failure_payload)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
