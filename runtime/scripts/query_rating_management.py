#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Read-only monthly rating coverage aggregation for the admin planner.

The request contains only current target union ids and their explicit source
region aliases.  The response contains aggregate counts only: no player ids,
names, raw database rows, credentials, or writes are emitted/performed.
"""

from __future__ import annotations

import argparse
from contextlib import closing
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from functools import lru_cache
import json
import pathlib
import re
import sqlite3
import sys
from typing import Any

from rating_merge_epochs import get_rating_cutoff, rating_validity_sql
from rating_quota_collection import completion_reason, quota_coverage


MAX_STDIN_BYTES = 2 * 1024 * 1024
MAX_TARGETS = 20_000
MAX_SOURCE_IDS_PER_TARGET = 128
RATING_MONTH_RE = re.compile(r"^(\d{4})-(\d{2})$")
SHANGHAI = timezone(timedelta(hours=8))
TRANSFER_RATING_SOURCES = ("game", "full-member", "game-refresh-backfill")


@dataclass(frozen=True)
class RosterMember:
    server_id: int | None
    observed_at: str
    source_ids: tuple[int, ...]


@dataclass(frozen=True)
class TransferRating:
    union_id: str
    recorded_at: str
    recorded_key: datetime
    previous_roster_key: datetime


def _month_bounds(value: str) -> tuple[str, str] | None:
    match = RATING_MONTH_RE.fullmatch(value)
    if not match:
        return None
    year, month = int(match.group(1)), int(match.group(2))
    if year < 1 or month < 1 or month > 12:
        return None
    next_year = year + (1 if month == 12 else 0)
    next_month = 1 if month == 12 else month + 1
    return f"{value}-01", f"{next_year:04d}-{next_month:02d}-01"


def _positive_int(value: Any) -> int | None:
    kind = type(value)
    if kind is int:
        return value if value > 0 else None
    if kind is str and value and value.isascii() and value.isdigit() and value[0] != "0":
        return int(value)
    if isinstance(value, bool):
        return None
    try:
        parsed = int(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if parsed <= 0 or str(parsed) != str(value).strip():
        return None
    return parsed


def _normalize_targets(value: Any) -> tuple[list[dict[str, Any]], set[str]] | None:
    if not isinstance(value, list) or len(value) > MAX_TARGETS:
        return None
    normalized: dict[str, dict[str, Any]] = {}
    conflicted: set[str] = set()
    for raw in value:
        if not isinstance(raw, dict):
            return None
        raw_union_id = raw.get("unionId")
        if not isinstance(raw_union_id, (str, int)) or isinstance(raw_union_id, bool):
            return None
        union_id = str(raw_union_id).strip()
        if not union_id or len(union_id) > 32:
            return None
        raw_sources = raw.get("sourceRegionIds")
        if not isinstance(raw_sources, list) or len(raw_sources) > MAX_SOURCE_IDS_PER_TARGET:
            return None
        source_ids: set[int] = set()
        for source in raw_sources:
            parsed = _positive_int(source)
            if parsed is None:
                return None
            source_ids.add(parsed)
        home = _positive_int(raw.get("homeServerId"))
        previous = normalized.get(union_id)
        if previous is None:
            normalized[union_id] = {"unionId": union_id, "sourceRegionIds": sorted(source_ids), "homeServerId": home}
        elif previous["sourceRegionIds"] != sorted(source_ids) or previous["homeServerId"] != home:
            # The caller contract requires unique current union ids. If an
            # accidental duplicate disagrees about aliases, do not choose one.
            conflicted.add(union_id)
    return [normalized[key] for key in sorted(normalized)], conflicted


@lru_cache(maxsize=262144)
def _parse_timestamp_key(text: str, default_timezone: timezone) -> datetime | None:
    normalized = text[:-1] + "+00:00" if text.endswith("Z") else text
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=default_timezone)
    return parsed.astimezone(timezone.utc)


def _timestamp_key(value: Any, default_timezone: timezone = timezone.utc) -> datetime | None:
    text = value.strip() if type(value) is str else str(value or "").strip()
    if not text:
        return None
    return _parse_timestamp_key(text, default_timezone)


def _valid_rate(value: Any) -> bool:
    # history_db.py persists game ratings as INTEGER after rejecting booleans
    # and non-int payloads. SQLite's INTEGER affinity returns Python int for
    # those rows; do not coerce REAL (including 4.0) or textual lookalikes.
    if type(value) is int:
        return 0 <= value <= 4
    return isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 4


def _safe_unknown_row(union_id: str) -> dict[str, Any]:
    return {
        "unionId": union_id,
        "rosterKnown": False,
        "totalMembers": 0,
        "ratedMembers": 0,
        "missingMembers": 0,
        "lastRatedAt": None,
    }


def _table_names(db: sqlite3.Connection) -> set[str]:
    rows = db.execute(
        "select name from sqlite_master where type='table'",
    ).fetchall()
    return {str(row[0]) for row in rows}


def _table_columns(db: sqlite3.Connection, table: str) -> set[str]:
    # Table names passed here are fixed internal identifiers. PRAGMA does not
    # accept a value placeholder, so keep this helper private and literal-only.
    return {str(row[1]) for row in db.execute(f"pragma table_info({table})")}


def _query_latest_roster(
    db: sqlite3.Connection,
    union_id: str,
    source_region_ids: list[int],
    *,
    status_has_server_id: bool = False,
) -> dict[str, RosterMember] | None:
    """Return the latest source-snapshot roster, or None when ambiguous/unknown."""
    if not source_region_ids:
        return None
    placeholders = ",".join("?" for _ in source_region_ids)
    runs = db.execute(
        f"""
        select region_id, recorded_at, member_count
        from member_union_collection_runs
        where union_id = ? and region_id in ({placeholders})
        """,
        (union_id, *source_region_ids),
    ).fetchall()
    if not runs:
        return None

    parsed_runs: list[tuple[int, str, int, datetime]] = []
    for row in runs:
        source_id = _positive_int(row[0])
        recorded_at = str(row[1] or "").strip()
        member_count = row[2]
        try:
            count = int(member_count)
        except (TypeError, ValueError, OverflowError):
            return None
        parsed_at = _timestamp_key(recorded_at)
        if source_id is None or not recorded_at or parsed_at is None or count < 0:
            # Do not silently prefer a parseable, potentially older run over
            # a malformed row whose chronology cannot be established.
            return None
        parsed_runs.append((source_id, recorded_at, count, parsed_at))

    latest_key = max(row[3] for row in parsed_runs)
    latest_runs = [row for row in parsed_runs if row[3] == latest_key]
    snapshots: list[dict[str, int | None]] = []
    server_select = "server_id" if status_has_server_id else "null"
    for source_id, recorded_at, member_count, _ in latest_runs:
        # No member rows cannot be treated as a known-empty roster. Exact
        # last_seen_at ties the active list to the selected complete run and
        # prevents stale active rows from an older source alias being revived.
        if member_count <= 0:
            return None
        members = db.execute(
            f"""
            select player_id, {server_select}
            from member_union_status
            where region_id = ? and union_id = ?
              and departed_at is null and last_seen_at = ?
            """,
            (source_id, union_id, recorded_at),
        ).fetchall()
        roster = {
            str(row[0]).strip(): _positive_int(row[1])
            for row in members if str(row[0] or "").strip()
        }
        if len(roster) != member_count:
            return None
        snapshots.append(roster)

    first = snapshots[0]
    if any(snapshot.keys() != first.keys() for snapshot in snapshots[1:]):
        # Equal-time alias snapshots that disagree are ambiguous; never union
        # them, since doing so could resurrect a departed member.
        return None
    source_ids = tuple(sorted({row[0] for row in latest_runs}))
    return {
        player_id: RosterMember(
            server_id if all(snapshot[player_id] == server_id for snapshot in snapshots) else None,
            latest_runs[0][1],
            source_ids,
        )
        for player_id, server_id in first.items()
    }


def _query_monthly_rates(
    db: sqlite3.Connection,
    union_id: str,
    source_region_ids: list[int],
    rating_month: str,
    month_start: str,
    month_end: str,
    tables: set[str],
    *,
    status_has_server_id: bool = False,
) -> tuple[dict[str, str], dict[str, str]]:
    monthly_entries: dict[str, tuple[str, datetime]] = {}
    observation_entries: dict[str, tuple[str, datetime]] = {}
    if not source_region_ids:
        return {}, {}
    placeholders = ",".join("?" for _ in source_region_ids)
    server_lookup_monthly = (
        "(select status.server_id from member_union_status status "
        "where status.region_id = monthly.region_id "
        "and status.union_id = monthly.union_id "
        "and status.player_id = monthly.player_id "
        "limit 1)"
        if status_has_server_id else None
    )
    server_lookup_observation = (
        "(select status.server_id from member_union_status status "
        "where status.region_id = observations.region_id "
        "and status.union_id = observations.union_id "
        "and status.player_id = observations.player_id "
        "limit 1)"
        if status_has_server_id else None
    )
    if "member_monthly_ratings" in tables:
        validity = rating_validity_sql(
            db,
            "monthly.region_id",
            "monthly.first_success_at",
            rating_month,
            server_lookup_monthly,
        )
        rows = db.execute(
            f"""
            select monthly.player_id, monthly.rate, monthly.first_success_at
            from member_monthly_ratings monthly
            where monthly.rating_month = ? and monthly.union_id = ?
              and monthly.region_id in ({placeholders})
              and ({validity})
            """,
            (rating_month, union_id, *source_region_ids),
        ).fetchall()
        for row in rows:
            player_id = str(row[0] or "").strip()
            recorded_at = str(row[2] or "").strip()
            recorded_key = _timestamp_key(recorded_at)
            if not player_id or not _valid_rate(row[1]) or recorded_key is None:
                continue
            previous = monthly_entries.get(player_id)
            if previous is None or recorded_key > previous[1]:
                monthly_entries[player_id] = (recorded_at, recorded_key)

    if "member_rating_observations" in tables:
        validity = rating_validity_sql(
            db,
            "observations.region_id",
            "observations.recorded_at",
            rating_month,
            server_lookup_observation,
        )
        rows = db.execute(
            f"""
            select observations.player_id, observations.rate, observations.recorded_at
            from member_rating_observations observations
            where observations.union_id = ? and observations.region_id in ({placeholders})
              and observations.recorded_at >= ? and observations.recorded_at < ?
              and ({validity})
            """,
            (union_id, *source_region_ids, month_start, month_end),
        ).fetchall()
        for row in rows:
            player_id = str(row[0] or "").strip()
            recorded_at = str(row[2] or "").strip()
            recorded_key = _timestamp_key(recorded_at)
            if not player_id or not _valid_rate(row[1]) or recorded_key is None:
                continue
            previous = observation_entries.get(player_id)
            if previous is None or recorded_key > previous[1]:
                observation_entries[player_id] = (recorded_at, recorded_key)
    return (
        {player: entry[0] for player, entry in monthly_entries.items()},
        {player: entry[0] for player, entry in observation_entries.items()},
    )


class SameServerTransferRatings:
    """Fallback for already rated players who changed guilds within a current scope."""

    def __init__(self, db: sqlite3.Connection, rating_month: str, bounds: tuple[str, str]) -> None:
        self.db = db
        self.rating_month = rating_month
        self.start, self.end = (_timestamp_key(bound, SHANGHAI) for bound in bounds)
        assert self.start is not None and self.end is not None
        self.by_source: dict[int, dict[tuple[str, int], list[TransferRating]]] = {}
        self.cutoffs: dict[tuple[int, int], datetime | None] = {}

    def _source(self, source_id: int) -> dict[tuple[str, int], list[TransferRating]]:
        if source_id in self.by_source:
            return self.by_source[source_id]
        candidates: dict[tuple[str, int], list[TransferRating]] = {}
        trusted = ",".join("?" for _ in TRANSFER_RATING_SOURCES)
        rows = self.db.execute(
            f"""
            select monthly.player_id, monthly.union_id, monthly.rate,
                   monthly.first_success_at, status.server_id, status.last_seen_at
            from member_monthly_ratings monthly
            join member_union_status status
              on status.region_id=monthly.region_id and status.union_id=monthly.union_id
              and status.player_id=monthly.player_id
            where monthly.rating_month=? and monthly.region_id=?
              and monthly.source in ({trusted})
            """,
            (self.rating_month, source_id, *TRANSFER_RATING_SOURCES),
        )
        for player, union, rate, at, server, seen_at in rows:
            server_id = _positive_int(server)
            recorded_key = _timestamp_key(at, SHANGHAI)
            previous_roster_key = _timestamp_key(seen_at, SHANGHAI)
            if (
                not player or not union or server_id is None or not _valid_rate(rate)
                or recorded_key is None or previous_roster_key is None
                or not self.start <= recorded_key < self.end
                or not self._valid_at(source_id, server_id, recorded_key)
            ):
                continue
            candidates.setdefault((str(player), server_id), []).append(
                TransferRating(str(union), str(at), recorded_key, previous_roster_key),
            )
        self.by_source[source_id] = candidates
        return candidates

    def _valid_at(self, source_id: int, server_id: int, at: datetime) -> bool:
        key = (source_id, server_id)
        if key not in self.cutoffs:
            cutoff = get_rating_cutoff(self.db, source_id, self.rating_month, server_id)
            self.cutoffs[key] = _timestamp_key(cutoff, SHANGHAI)
        bound = self.cutoffs[key]
        return bound is None or at >= bound

    def find(self, union_id: str, player_id: str, member: RosterMember, allowed_sources: list[int]) -> str | None:
        server_id = member.server_id
        roster_at = _timestamp_key(member.observed_at, SHANGHAI)
        if server_id is None or roster_at is None:
            return None
        eligible = (
            row for source in allowed_sources
            for row in self._source(source).get((player_id, server_id), ())
            if row.union_id != union_id
            # A newer or simultaneous old-guild roster is conflicting evidence.
            and max(row.recorded_key, row.previous_roster_key) < roster_at
            and all(self._valid_at(current, server_id, row.recorded_key) for current in member.source_ids)
        )
        latest = max(eligible, key=lambda row: row.recorded_key, default=None)
        return latest.recorded_at if latest else None


def query_rating_management(
    db_path: pathlib.Path | str,
    rating_month: str,
    targets: Any,
    *,
    evidence_root: pathlib.Path | str | None = None,
) -> dict[str, Any]:
    bounds = _month_bounds(str(rating_month))
    if bounds is None:
        return {"dataAvailable": False, "message": "invalid_rating_month", "rows": []}
    # The public helper is also used directly by fixture tests. Require a
    # bounded materialized collection rather than blindly consuming an
    # arbitrary iterable (or raising on None).
    if not isinstance(targets, (list, tuple)):
        return {"dataAvailable": False, "message": "invalid_targets", "rows": []}
    normalized = _normalize_targets(list(targets))
    if normalized is None:
        return {"dataAvailable": False, "message": "invalid_targets", "rows": []}
    rows, conflicted = normalized

    try:
        db_file = pathlib.Path(db_path)
        if not db_file.is_file():
            return {"dataAvailable": False, "message": "history_database_unavailable", "rows": []}
        uri = db_file.resolve().as_uri() + "?mode=ro"
        db = sqlite3.connect(uri, uri=True, timeout=5)
        db.row_factory = sqlite3.Row
        db.execute("pragma query_only = on")
        db.execute("pragma busy_timeout = 5000")
        db.execute("begin")
    except (OSError, sqlite3.Error, ValueError):
        return {"dataAvailable": False, "message": "history_database_unavailable", "rows": []}

    try:
        tables = _table_names(db)
        required = {"member_union_status", "member_union_collection_runs"}
        rating_sources = {"member_monthly_ratings", "member_rating_observations"} & tables
        if not required.issubset(tables):
            return {"dataAvailable": False, "message": "rating_roster_tables_unavailable", "rows": []}
        if not rating_sources:
            return {"dataAvailable": False, "message": "rating_month_sources_unavailable", "rows": []}

        status_has_server_id = "server_id" in _table_columns(db, "member_union_status")
        month_start, month_end = bounds
        transfer_ratings = (
            SameServerTransferRatings(db, str(rating_month), bounds)
            if status_has_server_id and "member_monthly_ratings" in tables
            and "source" in _table_columns(db, "member_monthly_ratings") else None
        )
        aggregate: list[dict[str, Any]] = []
        for target in rows:
            union_id = target["unionId"]
            source_ids = target["sourceRegionIds"]
            if union_id in conflicted:
                aggregate.append(_safe_unknown_row(union_id))
                continue
            roster = _query_latest_roster(db, union_id, source_ids, status_has_server_id=status_has_server_id)
            if not roster:
                # Empty and unavailable rosters are deliberately both unknown;
                # a zero-member row must never look like a complete rating.
                aggregate.append(_safe_unknown_row(union_id))
                continue
            monthly, observations = _query_monthly_rates(
                db,
                union_id,
                source_ids,
                str(rating_month),
                month_start,
                month_end,
                tables,
                status_has_server_id=status_has_server_id,
            )
            rated = 0
            last_rated_at: str | None = None
            last_rated_key: datetime | None = None
            for player_id, member in roster.items():
                # A valid monthly snapshot wins. An in-month observation only
                # fills a member not already represented in that table.
                recorded_at = monthly.get(player_id) or observations.get(player_id)
                if not recorded_at and transfer_ratings is not None:
                    recorded_at = transfer_ratings.find(union_id, player_id, member, source_ids)
                if recorded_at:
                    rated += 1
                    recorded_key = _timestamp_key(recorded_at)
                    if recorded_key is not None and (last_rated_key is None or recorded_key > last_rated_key):
                        last_rated_key = recorded_key
                        last_rated_at = recorded_at
            aggregate.append({
                "unionId": union_id,
                "rosterKnown": True,
                "totalMembers": len(roster),
                "ratedMembers": rated,
                "missingMembers": max(0, len(roster) - rated),
                "lastRatedAt": last_rated_at,
            })
        if evidence_root is not None:
            quotas = quota_coverage(db, evidence_root, str(rating_month), [
                target for target in rows if target['unionId'] not in conflicted
            ])
            for item in aggregate:
                quota = quotas.get(item['unionId'], {'state': 'unknown', 'limits': None, 'observedAt': None})
                rating_complete = item['missingMembers'] == 0 if item['rosterKnown'] else None
                item.update(quotaStatus=quota['state'], quotaLimits=quota['limits'], quotaObservedAt=quota['observedAt'],
                            backfillReason=completion_reason(rating_complete, quota['state']))
        return {"dataAvailable": True, "message": None, "rows": aggregate}
    except sqlite3.Error:
        return {"dataAvailable": False, "message": "rating_query_failed", "rows": []}
    finally:
        try:
            db.rollback()
        except sqlite3.Error:
            pass
        db.close()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Read-only monthly rating management aggregate")
    parser.add_argument("--db-path", required=True)
    parser.add_argument("--rating-month", required=True)
    parser.add_argument("--evidence-root")
    args = parser.parse_args(argv)
    try:
        raw = sys.stdin.buffer.read(MAX_STDIN_BYTES + 1)
        if len(raw) > MAX_STDIN_BYTES:
            result = {"dataAvailable": False, "message": "input_too_large", "rows": []}
        else:
            payload = json.loads(raw.decode("utf-8"))
            if not isinstance(payload, dict):
                result = {"dataAvailable": False, "message": "invalid_targets", "rows": []}
            else:
                result = query_rating_management(
                    args.db_path,
                    args.rating_month,
                    payload.get("targets"),
                    evidence_root=args.evidence_root,
                )
    except (UnicodeDecodeError, json.JSONDecodeError):
        result = {"dataAvailable": False, "message": "invalid_targets", "rows": []}
    except Exception:
        # Never turn an unexpected runtime detail into a path, SQL, or raw-row
        # leak at the admin boundary.
        result = {"dataAvailable": False, "message": "rating_query_failed", "rows": []}
    sys.stdout.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
