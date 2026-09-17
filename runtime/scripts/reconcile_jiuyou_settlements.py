#!/usr/bin/env python3
"""Safely backfill historical Jiuyou weekly settlements in SQLite.

This is intentionally a narrow, offline reconciliation tool.  It only considers
non-final captures whose ``weekIndex`` equals ``resultWeekIndex`` and that result
week is at least two. A target group must have 1-12 unique alliances; only
members whose cumulative-score delta is unique and within ``1..12`` are derived.

The authoritative database is selected *only* through ``XDDQ_JIUYOU_DB``.  A
normal invocation is a dry run; ``--apply`` is required before any payload is
updated.  The command's stdout is a small aggregate JSON object so it is safe to
use from an operator job without exposing account or capture details.
"""
from __future__ import annotations

import argparse
import copy
import datetime as dt
import json
import os
import pathlib
import re
import sqlite3
import sys
from typing import Any


SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import collect_jiuyou_admin_groups as collector  # noqa: E402


EVENT_MONTH_RE = re.compile(r"^\d{4}-(?:0[1-9]|1[0-2])$")


class ReconcileError(RuntimeError):
    """A safe, user-facing reconciliation error without private details."""


def _validate_event_month(value: str) -> str:
    month = str(value or "").strip()
    if not EVENT_MONTH_RE.fullmatch(month):
        raise ReconcileError("event month must use YYYY-MM")
    try:
        dt.datetime.strptime(month, "%Y-%m")
    except ValueError as exc:
        raise ReconcileError("event month is invalid") from exc
    return month


def _database_path() -> pathlib.Path:
    raw = os.environ.get("XDDQ_JIUYOU_DB", "").strip()
    if not raw:
        raise ReconcileError("XDDQ_JIUYOU_DB is required")
    return pathlib.Path(raw).expanduser()


def _open_database(path: pathlib.Path, *, writable: bool) -> sqlite3.Connection:
    """Open the explicit database without creating a new one during a dry run."""
    if not path.is_file():
        raise ReconcileError("Jiuyou database is unavailable")
    if writable:
        conn = sqlite3.connect(str(path), timeout=30, isolation_level=None)
    else:
        # Read-only mode avoids creating files or schemas during the default dry run.
        uri = f"file:{path.as_posix()}?mode=ro"
        conn = sqlite3.connect(uri, uri=True, timeout=30, isolation_level=None)
    conn.execute("PRAGMA busy_timeout = 30000")
    return conn


def _read_captures(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """Read Node-compatible payloads while retaining the row id for apply mode."""
    try:
        rows = conn.execute(
            """
            SELECT id, payload
            FROM jiuyou_captures
            ORDER BY created_at ASC, id ASC
            """
        ).fetchall()
    except sqlite3.Error as exc:
        raise ReconcileError("Jiuyou database schema is unavailable") from exc

    captures: list[dict[str, Any]] = []
    for row_id, raw_payload in rows:
        try:
            payload = json.loads(str(raw_payload))
        except (TypeError, json.JSONDecodeError):
            continue
        if not isinstance(payload, dict) or str(payload.get("id") or "") != str(row_id):
            continue
        # Keep the SQL identity private and separate from the JSON payload.
        captures.append({"_row_id": str(row_id), "payload": payload})
    return captures


def _integer(value: Any) -> int | None:
    if value is None or isinstance(value, bool):
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        return None


def _is_target_capture(capture: dict[str, Any], event_month: str) -> bool:
    if str(capture.get("eventMonth") or "") != event_month:
        return False
    if str(capture.get("half") or "") == "final":
        return False
    week_index = _integer(capture.get("weekIndex"))
    result_week_index = _integer(capture.get("resultWeekIndex"))
    return (
        week_index is not None
        and result_week_index is not None
        and week_index == result_week_index
        and result_week_index >= 2
    )


def _row_union_id(row: dict[str, Any]) -> str:
    value = row.get("unionId", row.get("union_id"))
    return "" if value is None else str(value)


def _row_score(row: dict[str, Any]) -> int | None:
    value = row.get("score", row.get("unionScore"))
    parsed = _integer(value)
    return parsed if parsed is not None and parsed >= 0 else None


def _group_identity(group: dict[str, Any]) -> tuple[int, int]:
    return (
        _integer(group.get("gameType")) or 0,
        _integer(group.get("groupId")) or 0,
    )


def _rows_by_union(group: dict[str, Any]) -> dict[str, dict[str, Any]]:
    result: dict[str, dict[str, Any]] = {}
    for row in group.get("alliances") or []:
        if not isinstance(row, dict):
            continue
        union_id = _row_union_id(row)
        if union_id and union_id not in result:
            result[union_id] = row
    return result


def _valid_target_group(group: dict[str, Any]) -> dict[str, dict[str, Any]] | None:
    rows = group.get("alliances") or []
    by_union = _rows_by_union(group)
    if not 1 <= len(rows) <= 12 or len(by_union) != len(rows):
        return None
    return by_union


def _valid_delta_settlement(
    captures: list[dict[str, Any]],
    target: dict[str, Any],
    target_group: dict[str, Any],
) -> tuple[dict[str, int], dict[str, int]] | None:
    """Return current scores and a unique, bounded delta subset when valid."""
    target_rows = _valid_target_group(target_group)
    if target_rows is None:
        return None

    current_map = collector._build_rank_map(target, complete_groups_only=False)
    current_scores: dict[str, int] = {}
    for union_id in target_rows:
        current = current_map.get(union_id)
        score = current.get("score") if current is not None else None
        if score is not None:
            current_scores[union_id] = score

    baseline = collector._snapshot_baseline_scores(captures, target, target_group)
    deltas = {
        union_id: current_scores[union_id] - baseline[union_id]
        for union_id in target_rows
        if union_id in current_scores and union_id in baseline
    }
    delta_counts = {
        delta: list(deltas.values()).count(delta)
        for delta in set(deltas.values())
    }
    deltas = {
        union_id: delta
        for union_id, delta in deltas.items()
        if 1 <= delta <= 12 and delta_counts[delta] == 1
    }
    if not deltas:
        return None
    return current_scores, deltas


def _reconcile_capture(
    captures: list[dict[str, Any]],
    target: dict[str, Any],
) -> tuple[bool, int, int]:
    """Mutate only valid target groups and return changed/settled/score counts."""
    before = copy.deepcopy(target)
    settled_group_count = 0
    score_update_count = 0

    for group in target.get("groups") or []:
        if not isinstance(group, dict):
            continue
        rows = _rows_by_union(group)
        result = _valid_delta_settlement(captures, target, group)
        current_scores, deltas = result if result is not None else ({}, {})
        current_map = collector._build_rank_map(target, complete_groups_only=False)
        group_changed = False
        for union_id, row in rows.items():
            if union_id not in deltas:
                if "weeklyPoints" in row or "finalRank" in row:
                    row.pop("weeklyPoints", None)
                    row.pop("finalRank", None)
                    group_changed = True
                continue
            current = current_map.get(union_id) or {}
            current_rank = current.get("overallRank")
            if row.get("score") != current_scores[union_id]:
                row["score"] = current_scores[union_id]
                score_update_count += 1
                group_changed = True
            if current_rank is not None and row.get("overallRank") != current_rank:
                row["overallRank"] = current_rank
                score_update_count += 1
                group_changed = True
            weekly_points = deltas[union_id]
            final_rank = 13 - weekly_points
            if row.get("weeklyPoints") != weekly_points or row.get("finalRank") != final_rank:
                row["weeklyPoints"] = weekly_points
                row["finalRank"] = final_rank
                group_changed = True
        if result is not None and group_changed:
            settled_group_count += 1

    return target != before, settled_group_count, score_update_count


def _summary(
    *,
    examined: int,
    changed: int,
    settled: int,
    score_updates: int,
    dry_run: bool,
) -> dict[str, Any]:
    return {
        "examinedCaptureCount": examined,
        "changedCaptureCount": changed,
        "settledGroupCount": settled,
        "scoreUpdateCount": score_updates,
        "dryRun": dry_run,
    }


def reconcile(event_month: str, *, apply: bool) -> dict[str, Any]:
    path = _database_path()
    conn = _open_database(path, writable=apply)
    try:
        if apply:
            conn.execute("BEGIN IMMEDIATE")
        entries = _read_captures(conn)
        payload_entries = [entry["payload"] for entry in entries]
        targets = [capture for capture in payload_entries if _is_target_capture(capture, event_month)]

        changed_capture_count = 0
        settled_group_count = 0
        score_update_count = 0
        updates: list[tuple[str, str]] = []
        for target in targets:
            changed, settled, score_updates = _reconcile_capture(payload_entries, target)
            if not changed:
                continue
            changed_capture_count += 1
            settled_group_count += settled
            score_update_count += score_updates
            updates.append(
                (
                    str(target.get("id") or ""),
                    json.dumps(target, ensure_ascii=False, separators=(",", ":")),
                )
            )

        if apply:
            for capture_id, payload in updates:
                cursor = conn.execute(
                    "UPDATE jiuyou_captures SET payload = ? WHERE id = ?",
                    (payload, capture_id),
                )
                if cursor.rowcount != 1:
                    raise ReconcileError("Jiuyou capture update failed")
            conn.execute("COMMIT")
        return _summary(
            examined=len(targets),
            changed=changed_capture_count,
            settled=settled_group_count,
            score_updates=score_update_count,
            dry_run=not apply,
        )
    except BaseException:
        if apply and conn.in_transaction:
            conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Reconcile historical Jiuyou settlements")
    parser.add_argument("--event-month", required=True, help="活动月份，格式 YYYY-MM")
    parser.add_argument(
        "--apply",
        action="store_true",
        help="写回完整且差分为 1..12 的历史结算；默认只预览",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    try:
        args = parse_args(argv)
        event_month = _validate_event_month(args.event_month)
        result = reconcile(event_month, apply=bool(args.apply))
    except ReconcileError as exc:
        print(f"reconcile failed: {exc}", file=sys.stderr)
        return 1
    except Exception:
        # Do not expose local paths, SQL, payloads, or account material.
        print("reconcile failed: internal error", file=sys.stderr)
        return 1
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
