"""Track confirmed cross-region upgrades and month-rating freshness cutoffs.

This module deliberately consumes only the game's direct ``crossServers``
response (or historical ``collection_runs.snapshot_json`` baselines).  It does
not read current-region inference/projection state.

All helpers operate on the supplied SQLite connection and never commit it.
Callers that record live observations should wrap schema setup, baseline
seeding, and observation handling in their own transaction.
"""

from __future__ import annotations

import calendar
import datetime as dt
import hashlib
import json
import re
import sqlite3
import uuid
from collections.abc import Iterable, Mapping
from typing import Any


_MONTH_RE = re.compile(r"^([0-9]{4})-([0-9]{2})$")
_TIMESTAMP_FORMAT = "%Y-%m-%d %H:%M:%S"
_SERVER_ID_RE = re.compile(r"^[0-9]{6,7}$")
_SHANGHAI_TZ = dt.timezone(dt.timedelta(hours=8), "Asia/Shanghai")


def _current_shanghai_month() -> str:
    """Return the current calendar month in Shanghai's UTC+08:00 timezone."""
    return dt.datetime.now(_SHANGHAI_TZ).strftime("%Y-%m")


def _validated_month_end(rating_month: str) -> str:
    match = _MONTH_RE.fullmatch(str(rating_month or ""))
    if not match:
        raise ValueError("rating_month must use YYYY-MM format")
    year, month = (int(part) for part in match.groups())
    if year < 1 or not 1 <= month <= 12:
        raise ValueError("rating_month must be a valid calendar month")
    final_day = calendar.monthrange(year, month)[1]
    return f"{year:04d}-{month:02d}-{final_day:02d} 23:59:59"


def _valid_timestamp(value: Any) -> str | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = dt.datetime.strptime(value, _TIMESTAMP_FORMAT)
    except ValueError:
        return None
    if parsed.strftime(_TIMESTAMP_FORMAT) != value:
        return None
    return value


def _valid_region_id(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value > 0


def _canonical_server_ids(values: Any) -> tuple[int, ...] | None:
    if isinstance(values, (str, bytes, bytearray)) or not isinstance(values, Iterable):
        return None
    result: set[int] = set()
    try:
        for raw in values:
            if isinstance(raw, bool):
                return None
            if isinstance(raw, int):
                text = str(raw)
            elif isinstance(raw, str):
                text = raw.strip()
            else:
                return None
            if not _SERVER_ID_RE.fullmatch(text):
                return None
            server_id = int(text)
            if server_id <= 0:
                return None
            result.add(server_id)
    except (TypeError, ValueError):
        return None
    if not result:
        return None
    return tuple(sorted(result))


def _table_exists(conn: sqlite3.Connection, table: str) -> bool:
    return conn.execute(
        "select 1 from sqlite_master where type='table' and name=? limit 1",
        (table,),
    ).fetchone() is not None


def init_rating_merge_schema(conn: sqlite3.Connection) -> None:
    """Create merge/archival/check tables; never commit the caller's transaction."""
    if not conn.in_transaction:
        conn.execute("begin")
    conn.execute(
        """
        create table if not exists rating_merge_invalidations (
          region_id integer not null,
          invalidated_at text not null,
          event_key text not null,
          primary key (region_id, invalidated_at, event_key)
        )
        """
    )
    conn.execute(
        """
        create table if not exists rating_merge_server_invalidations (
          server_id integer not null,
          invalidated_at text not null,
          event_key text not null,
          primary key (server_id, invalidated_at, event_key)
        )
        """
    )
    conn.execute(
        "create index if not exists idx_rating_merge_invalidation_region_time "
        "on rating_merge_invalidations(region_id, invalidated_at)"
    )
    conn.execute(
        "create index if not exists idx_rating_merge_invalidation_server_time "
        "on rating_merge_server_invalidations(server_id, invalidated_at)"
    )
    conn.execute(
        """
        create table if not exists rating_merge_events (
          event_key text primary key,
          region_id integer not null,
          recorded_at text not null,
          old_server_ids_json text not null,
          new_server_ids_json text not null,
          merge_size integer not null,
          source_path text not null default ''
        )
        """
    )
    conn.execute(
        "create index if not exists idx_rating_merge_events_region_time "
        "on rating_merge_events(region_id, recorded_at)"
    )
    conn.execute(
        """
        create table if not exists rating_merge_region_baselines (
          region_id integer primary key,
          server_ids_json text not null,
          observed_at text not null,
          merge_size integer not null,
          source_path text not null default '',
          event_key text
        )
        """
    )
    conn.execute(
        """
        create table if not exists member_monthly_ratings_merge_archive (
          archive_id integer primary key autoincrement,
          rating_month text not null,
          region_id integer not null,
          union_id text not null,
          player_id text not null,
          rate integer not null,
          first_success_at text not null,
          source text,
          server_id integer,
          archived_at text not null,
          invalidated_at text not null,
          event_key text not null default ''
        )
        """
    )
    conn.execute(
        """
        create table if not exists member_monthly_rating_checks (
          rating_month text not null,
          region_id integer not null,
          union_id text not null,
          player_id text not null,
          last_success_at text not null,
          last_rate integer not null,
          source text not null,
          primary key (rating_month, region_id, union_id, player_id)
        )
        """
    )
    conn.execute(
        "create index if not exists idx_rating_merge_archive_member "
        "on member_monthly_ratings_merge_archive(rating_month, region_id, union_id, player_id, archived_at)"
    )


def ensure_rating_merge_schema(conn: sqlite3.Connection) -> None:
    """Compatibility alias for callers that prefer an ensure-style name."""
    init_rating_merge_schema(conn)


def _parse_baseline_row(row: Any) -> tuple[int, tuple[int, ...], str, str, str | None] | None:
    try:
        region_id = int(row[0])
        ids_raw = json.loads(str(row[1]))
        observed_at = _valid_timestamp(row[2])
        merge_size = int(row[3])
        source_path = str(row[4] or "")
        event_key = None if row[5] in (None, "") else str(row[5])
    except (TypeError, ValueError, json.JSONDecodeError, IndexError):
        return None
    server_ids = _canonical_server_ids(ids_raw)
    if (
        region_id <= 0
        or observed_at is None
        or server_ids is None
        or merge_size != len(server_ids)
    ):
        return None
    return region_id, server_ids, observed_at, source_path, event_key


def seed_rating_merge_baselines_from_collection_runs(conn: sqlite3.Connection) -> int:
    """Seed missing source-region baselines from each region's newest exact snapshot.

    This is a one-time observation baseline only: it never creates events or
    invalidations and it ignores any inferred/projection tables.
    """
    if not _table_exists(conn, "collection_runs"):
        return 0
    if not conn.in_transaction:
        conn.execute("begin")
    init_rating_merge_schema(conn)
    # First find only source region identities which do not already have a
    # confirmed baseline. The region/recorded_at/source index makes this a
    # covered identity scan; importantly, snapshot_json is only read in the
    # second query and only for those missing regions. A direct observation is
    # recorded frequently, while the historical snapshots are immutable and
    # already-baselined regions never need their JSON re-parsed.
    missing_regions = conn.execute(
        """
        select distinct runs.region_id
        from collection_runs as runs
        where not exists (
          select 1 from rating_merge_region_baselines as baselines
          where baselines.region_id = runs.region_id
        )
        order by runs.region_id
        """
    ).fetchall()
    inserted = 0
    for region_row in missing_regions:
        try:
            region_id = int(region_row[0])
        except (TypeError, ValueError, IndexError):
            continue
        if not _valid_region_id(region_id):
            continue
        rows = conn.execute(
            """
            select region_id, recorded_at, source_path, snapshot_json
            from collection_runs
            where region_id = ?
            order by recorded_at desc, source_path desc
            """,
            (region_id,),
        )
        for row in rows:
            try:
                observed_at = _valid_timestamp(row[1])
                snapshot = json.loads(str(row[3] or ""))
                if not isinstance(snapshot, Mapping):
                    continue
                server_ids = _canonical_server_ids(snapshot.get("crossServers"))
            except (TypeError, ValueError, json.JSONDecodeError, IndexError):
                continue
            if observed_at is None or server_ids is None:
                continue
            cursor = conn.execute(
                """
                insert or ignore into rating_merge_region_baselines (
                  region_id, server_ids_json, observed_at, merge_size, source_path, event_key
                ) values (?, ?, ?, ?, ?, null)
                """,
                (
                    region_id,
                    json.dumps(server_ids, separators=(",", ":")),
                    observed_at,
                    len(server_ids),
                    str(row[2] or ""),
                ),
            )
            inserted += max(0, cursor.rowcount)
            # The rows are newest-first; retain the newest exact topology, and
            # do not scan older snapshots once it is established.
            if cursor.rowcount:
                break
    return inserted


def seed_rating_merge_baseline(
    conn: sqlite3.Connection,
    *,
    region_id: int,
    server_ids: Any,
    recorded_at: str,
    source_path: str = "",
) -> bool:
    """Explicitly seed one baseline without generating invalidations."""
    if not _valid_region_id(region_id):
        raise ValueError("region_id must be a positive integer")
    ids = _canonical_server_ids(server_ids)
    timestamp = _valid_timestamp(recorded_at)
    if ids is None or timestamp is None:
        return False
    if not conn.in_transaction:
        conn.execute("begin")
    init_rating_merge_schema(conn)
    current = conn.execute(
        "select observed_at from rating_merge_region_baselines where region_id=?",
        (region_id,),
    ).fetchone()
    if current is not None:
        return False
    conn.execute(
        """
        insert into rating_merge_region_baselines (
          region_id, server_ids_json, observed_at, merge_size, source_path, event_key
        ) values (?, ?, ?, ?, ?, null)
        """,
        (region_id, json.dumps(ids, separators=(",", ":")), timestamp, len(ids), str(source_path or "")),
    )
    return True


def _event_key(
    *, region_id: int, recorded_at: str, old_server_ids: tuple[int, ...],
    new_server_ids: tuple[int, ...], source_path: str,
) -> str:
    material = json.dumps(
        [region_id, recorded_at, old_server_ids, new_server_ids, source_path],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def _write_baseline(
    conn: sqlite3.Connection,
    *, region_id: int, server_ids: tuple[int, ...], recorded_at: str,
    source_path: str, event_key: str | None,
) -> None:
    conn.execute(
        """
        insert into rating_merge_region_baselines (
          region_id, server_ids_json, observed_at, merge_size, source_path, event_key
        ) values (?, ?, ?, ?, ?, ?)
        on conflict(region_id) do update set
          server_ids_json=excluded.server_ids_json,
          observed_at=excluded.observed_at,
          merge_size=excluded.merge_size,
          source_path=excluded.source_path,
          event_key=excluded.event_key
        where excluded.observed_at > rating_merge_region_baselines.observed_at
        """,
        (
            region_id,
            json.dumps(server_ids, separators=(",", ":")),
            recorded_at,
            len(server_ids),
            source_path,
            event_key,
        ),
    )


def _savepoint_name() -> str:
    return "rating_merge_" + uuid.uuid4().hex


def record_cross_region_observation(
    conn: sqlite3.Connection,
    *,
    region_id: int,
    server_ids: Any,
    recorded_at: str,
    response_ret: int = 0,
    source_path: str = "",
    invalidate_ratings: bool = True,
) -> dict[str, Any]:
    """Record a successful direct response and invalidate confirmed upgrades.

    The function does not commit ``conn``. Reordered/duplicate IDs canonicalize
    to the same set. Shrinks, partial overlaps, failed/empty responses and
    stale timestamps preserve the last monotonic baseline and never trigger.
    Automatic collectors pass invalidate_ratings=False: exact topology remains
    available as a reference, but member observations own automatic epochs.
    """
    if not _valid_region_id(region_id):
        raise ValueError("region_id must be a positive integer")
    if not isinstance(invalidate_ratings, bool):
        raise ValueError("invalidate_ratings must be a boolean")
    timestamp = _valid_timestamp(recorded_at)
    if timestamp is None:
        raise ValueError("recorded_at must use YYYY-MM-DD HH:MM:SS")
    if isinstance(response_ret, bool) or not isinstance(response_ret, int) or response_ret != 0:
        return {"status": "ignored", "reason": "unsuccessful_response", "regionId": region_id}
    new_ids = _canonical_server_ids(server_ids)
    if new_ids is None:
        return {"status": "ignored", "reason": "invalid_or_empty_server_ids", "regionId": region_id}

    if not conn.in_transaction:
        conn.execute("begin")
    init_rating_merge_schema(conn)
    savepoint = _savepoint_name()
    conn.execute(f"savepoint {savepoint}")
    try:
        seed_rating_merge_baselines_from_collection_runs(conn)
        rows = conn.execute(
            """
            select region_id, server_ids_json, observed_at, merge_size, source_path, event_key
            from rating_merge_region_baselines
            """
        ).fetchall()
        baselines = [baseline for row in rows if (baseline := _parse_baseline_row(row)) is not None]
        current = next((baseline for baseline in baselines if baseline[0] == region_id), None)

        if current is not None and timestamp <= current[2]:
            conn.execute(f"release savepoint {savepoint}")
            return {
                "status": "ignored", "reason": "stale_observation", "regionId": region_id,
                "serverIds": list(new_ids),
            }

        exact_matches = [baseline for baseline in baselines if baseline[1] == new_ids]
        new_set = set(new_ids)
        overlapping = [baseline for baseline in baselines if new_set.intersection(baseline[1])]
        if any(new_set < set(baseline[1]) for baseline in overlapping):
            # A direct response that falls back to a strict subset of a known
            # topology is a shrink/stale scope, not a partial merge candidate.
            # Preserve the larger baseline rather than letting it regress.
            conn.execute(f"release savepoint {savepoint}")
            return {
                "status": "ignored", "reason": "shrink_or_disjoint_change", "regionId": region_id,
                "serverIds": list(new_ids),
            }
        partial_overlaps = [baseline for baseline in overlapping if not set(baseline[1]).issubset(new_set)]
        if partial_overlaps:
            conn.execute(f"release savepoint {savepoint}")
            return {
                "status": "ignored", "reason": "partial_overlap", "regionId": region_id,
                "serverIds": list(new_ids),
            }

        included = [
            baseline for baseline in overlapping
            if set(baseline[1]) < new_set and set(baseline[1]).issubset(new_set)
        ]
        if not included:
            if exact_matches:
                # An already-known superset alone does not invalidate anything;
                # this is an alias/region-id migration, not a new epoch.
                _write_baseline(
                    conn, region_id=region_id, server_ids=new_ids, recorded_at=timestamp,
                    source_path=str(source_path or ""), event_key=exact_matches[0][4],
                )
                conn.execute(f"release savepoint {savepoint}")
                return {
                    "status": "same_topology", "reason": "exact_set_already_known", "regionId": region_id,
                    "serverIds": list(new_ids), "affectedRegionIds": [], "mergeSize": len(new_ids),
                }
            if current is None:
                _write_baseline(
                    conn, region_id=region_id, server_ids=new_ids, recorded_at=timestamp,
                    source_path=str(source_path or ""), event_key=None,
                )
                status, reason = "baseline", "no_prior_confirmed_scope"
            else:
                # Shrinkage or a disjoint replacement is not evidence of an
                # upgrade, so never overwrite the last known larger topology.
                status, reason = "ignored", "shrink_or_disjoint_change"
            conn.execute(f"release savepoint {savepoint}")
            return {
                "status": status, "reason": reason, "regionId": region_id,
                "serverIds": list(new_ids), "affectedRegionIds": [], "mergeSize": len(new_ids),
            }

        if any(baseline[2] >= timestamp for baseline in included) or any(
            baseline[2] >= timestamp for baseline in exact_matches
        ):
            conn.execute(f"release savepoint {savepoint}")
            return {
                "status": "ignored", "reason": "stale_against_known_scope", "regionId": region_id,
                "serverIds": list(new_ids),
            }

        included.sort(key=lambda item: item[0])
        if not invalidate_ratings:
            _write_baseline(
                conn, region_id=region_id, server_ids=new_ids, recorded_at=timestamp,
                source_path=str(source_path or ""), event_key=None,
            )
            conn.execute(f"release savepoint {savepoint}")
            return {
                "status": "reference_updated", "reason": "member_observations_own_rating_epochs",
                "regionId": region_id, "serverIds": list(new_ids),
                "affectedRegionIds": [], "mergeSize": len(new_ids), "ratingsInvalidated": False,
            }
        old_ids = included[0][1]
        key = _event_key(
            region_id=region_id, recorded_at=timestamp, old_server_ids=old_ids,
            new_server_ids=new_ids, source_path=str(source_path or ""),
        )
        affected_region_ids = sorted({region_id, *(baseline[0] for baseline in included)})
        conn.execute(
            """
            insert or ignore into rating_merge_events (
              event_key, region_id, recorded_at, old_server_ids_json,
              new_server_ids_json, merge_size, source_path
            ) values (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                key,
                region_id,
                timestamp,
                json.dumps(old_ids, separators=(",", ":")),
                json.dumps(new_ids, separators=(",", ":")),
                len(new_ids),
                str(source_path or ""),
            ),
        )
        for affected_region_id in affected_region_ids:
            conn.execute(
                """
                insert or ignore into rating_merge_invalidations(region_id, invalidated_at, event_key)
                values (?, ?, ?)
                """,
                (affected_region_id, timestamp, key),
            )
        for server_id in new_ids:
            conn.execute(
                """
                insert or ignore into rating_merge_server_invalidations(server_id, invalidated_at, event_key)
                values (?, ?, ?)
                """,
                (server_id, timestamp, key),
            )
        for baseline in included:
            _write_baseline(
                conn, region_id=baseline[0], server_ids=new_ids, recorded_at=timestamp,
                source_path=f"{source_path}#included-by-event" if source_path else "included-by-event",
                event_key=key,
            )
        _write_baseline(
            conn, region_id=region_id, server_ids=new_ids, recorded_at=timestamp,
            source_path=str(source_path or ""), event_key=key,
        )
        conn.execute(f"release savepoint {savepoint}")
        return {
            "status": "upgrade", "reason": "direct_server_set_strict_superset", "regionId": region_id,
            "serverIds": list(new_ids), "affectedRegionIds": affected_region_ids,
            "invalidatedServerIds": list(new_ids), "mergeSize": len(new_ids), "eventKey": key,
        }
    except Exception:
        conn.execute(f"rollback to savepoint {savepoint}")
        conn.execute(f"release savepoint {savepoint}")
        raise


def _cutoff_rows(
    conn: sqlite3.Connection,
    *, region_id: int,
    month_end: str,
    server_id: int | None = None,
) -> list[tuple[str, str]]:
    rows: list[tuple[str, str]] = []
    if _table_exists(conn, "rating_merge_invalidations"):
        rows.extend(
            (str(row[0]), str(row[1]))
            for row in conn.execute(
                """
                select invalidated_at, event_key from rating_merge_invalidations
                where region_id=? and invalidated_at<=?
                """,
                (region_id, month_end),
            ).fetchall()
        )
    if server_id is not None and _table_exists(conn, "rating_merge_server_invalidations"):
        rows.extend(
            (str(row[0]), str(row[1]))
            for row in conn.execute(
                """
                select invalidated_at, event_key from rating_merge_server_invalidations
                where server_id=? and invalidated_at<=?
                """,
                (server_id, month_end),
            ).fetchall()
        )
    return rows


def get_rating_cutoff(
    conn: sqlite3.Connection,
    region_id: int,
    rating_month: str,
    server_id: int | None = None,
) -> str | None:
    """Return the latest applicable cutoff on or before this month's end."""
    # region_id=0 is a read-only sentinel used by fallback rating readers that
    # have no stable source-region identity. It deliberately matches no
    # region marker, while still allowing a precise server_id cutoff lookup.
    if not (isinstance(region_id, int) and not isinstance(region_id, bool) and region_id >= 0):
        raise ValueError("region_id must be a non-negative integer")
    if server_id is not None and not _valid_region_id(server_id):
        raise ValueError("server_id must be a positive integer")
    month_end = _validated_month_end(rating_month)
    rows = _cutoff_rows(conn, region_id=region_id, month_end=month_end, server_id=server_id)
    return max((row[0] for row in rows), default=None)


def rating_validity_sql(
    conn: sqlite3.Connection,
    region_expr: str,
    timestamp_expr: str,
    rating_month: str,
    server_expr: str | None = None,
) -> str:
    """Return a SQLite boolean expression with no bind parameters.

    Missing marker tables preserve legacy reads when no applicable marker
    source remains. Existing cutoffs are bounded by the requested rating
    month's end, so a future merge cannot hide a historical month's rating.
    """
    month_end = _validated_month_end(rating_month)
    region_value = str(region_expr).strip()
    timestamp_value = str(timestamp_expr).strip()
    if not region_value or not timestamp_value:
        raise ValueError("region_expr and timestamp_expr are required SQL expressions")
    cutoff_terms: list[str] = []
    if _table_exists(conn, "rating_merge_invalidations"):
        cutoff_terms.append(
            "select invalidated_at from rating_merge_invalidations "
            f"where region_id=({region_value}) and invalidated_at<='{month_end}'"
        )
    if _table_exists(conn, "rating_merge_server_invalidations") and server_expr is not None and str(server_expr).strip():
        cutoff_terms.append(
            "select invalidated_at from rating_merge_server_invalidations "
            f"where server_id=({str(server_expr).strip()}) and invalidated_at<='{month_end}'"
        )
    if not cutoff_terms:
        return "1"
    cutoff_sql = "select max(invalidated_at) from (" + " union all ".join(cutoff_terms) + ")"
    return (
        f"(({cutoff_sql}) is null or "
        f"(({timestamp_value}) is not null and cast(({timestamp_value}) as text) >= ({cutoff_sql})))"
    )


def _cutoff_event_keys(
    conn: sqlite3.Connection,
    *, region_id: int,
    server_id: int | None,
    cutoff: str,
    month_end: str,
) -> str:
    keys = sorted({
        key
        for stamp, key in _cutoff_rows(conn, region_id=region_id, month_end=month_end, server_id=server_id)
        if stamp == cutoff and key
    })
    return ",".join(keys)


def _write_monthly_rating_check(
    conn: sqlite3.Connection,
    *,
    rating_month: str,
    region_id: int,
    union_id: str,
    player_id: str,
    success_at: str,
    rate: int,
    source: str,
) -> bool:
    """Advance one member's current-month successful-rating watermark."""
    updated = conn.execute(
        """
        insert into member_monthly_rating_checks (
          rating_month, region_id, union_id, player_id,
          last_success_at, last_rate, source
        ) values (?, ?, ?, ?, ?, ?, ?)
        on conflict(rating_month, region_id, union_id, player_id) do update set
          last_success_at=excluded.last_success_at,
          last_rate=excluded.last_rate,
          source=excluded.source
        where excluded.last_success_at > member_monthly_rating_checks.last_success_at
        """,
        (rating_month, region_id, union_id, player_id, success_at, rate, source),
    ).rowcount
    return updated == 1


def store_monthly_rating(
    conn: sqlite3.Connection,
    *,
    rating_month: str,
    region_id: int,
    union_id: str | int,
    player_id: str | int,
    rate: int,
    first_success_at: str,
    source: str,
    server_id: int | None = None,
    refresh_current: bool = False,
) -> int:
    """Insert a monthly rating, replacing only an expired or current-month row.

    The original row is copied to the append-only archive immediately before
    each accepted replacement. With ``refresh_current=True``, a changed
    observation can also replace an older value for the current Shanghai
    month, provided its timestamp is strictly newer than that member's
    accepted-rating watermark. Same-rate observations advance that watermark
    without changing the monthly snapshot. The caller retains transaction
    ownership.
    The returned row count is 1 only for an insert/replacement.
    """
    month_end = _validated_month_end(rating_month)
    if not _valid_region_id(region_id):
        raise ValueError("region_id must be a positive integer")
    if server_id is not None and not _valid_region_id(server_id):
        raise ValueError("server_id must be a positive integer")
    if isinstance(rate, bool) or not isinstance(rate, int) or not 0 <= rate <= 4:
        raise ValueError("rate must be an integer from 0 to 4")
    normalized_at = _valid_timestamp(first_success_at)
    if normalized_at is None:
        raise ValueError("first_success_at must use YYYY-MM-DD HH:MM:SS")
    normalized_union = str(union_id or "").strip()
    normalized_player = str(player_id or "").strip()
    normalized_source = str(source or "").strip()
    if not normalized_union or not normalized_player or not normalized_source:
        raise ValueError("union_id, player_id, and source are required")
    if not isinstance(refresh_current, bool):
        raise ValueError("refresh_current must be a boolean")
    if normalized_at[:7] != rating_month:
        raise ValueError("first_success_at must fall within rating_month")
    if not _table_exists(conn, "member_monthly_ratings"):
        raise RuntimeError("member_monthly_ratings schema is unavailable")
    refresh_enabled = refresh_current and rating_month == _current_shanghai_month()

    if not conn.in_transaction:
        conn.execute("begin")
    if (
        not _table_exists(conn, "member_monthly_ratings_merge_archive")
        or not _table_exists(conn, "member_monthly_rating_checks")
    ):
        init_rating_merge_schema(conn)
    cutoff = get_rating_cutoff(conn, region_id, rating_month, server_id)
    if cutoff is not None and normalized_at < cutoff:
        return 0

    savepoint = _savepoint_name()
    conn.execute(f"savepoint {savepoint}")
    try:
        existing = conn.execute(
            """
            select rate, first_success_at, source
            from member_monthly_ratings
            where rating_month=? and region_id=? and union_id=? and player_id=?
            """,
            (rating_month, region_id, normalized_union, normalized_player),
        ).fetchone()
        existing_at = _valid_timestamp(existing[1]) if existing is not None else None
        stale_existing = cutoff is not None and (existing_at is None or existing_at < cutoff)
        if refresh_enabled:
            check = conn.execute(
                """
                select last_success_at
                from member_monthly_rating_checks
                where rating_month=? and region_id=? and union_id=? and player_id=?
                """,
                (rating_month, region_id, normalized_union, normalized_player),
            ).fetchone()
            watermark_at = _valid_timestamp(check[0]) if check is not None else None
            # Before this watermark existed, the immutable monthly snapshot's
            # first successful rating is the only valid fallback watermark.
            if existing_at is not None and (watermark_at is None or existing_at > watermark_at):
                watermark_at = existing_at
            if watermark_at is not None and normalized_at <= watermark_at:
                conn.execute(f"release savepoint {savepoint}")
                return 0

        if existing is None:
            inserted = conn.execute(
                """
                insert or ignore into member_monthly_ratings (
                  rating_month, region_id, union_id, player_id, rate, first_success_at, source
                ) values (?, ?, ?, ?, ?, ?, ?)
                """,
                (rating_month, region_id, normalized_union, normalized_player, rate, normalized_at, normalized_source),
            ).rowcount
            if inserted and refresh_enabled and not _write_monthly_rating_check(
                conn,
                rating_month=rating_month,
                region_id=region_id,
                union_id=normalized_union,
                player_id=normalized_player,
                success_at=normalized_at,
                rate=rate,
                source=normalized_source,
            ):
                conn.execute(f"rollback to savepoint {savepoint}")
                conn.execute(f"release savepoint {savepoint}")
                return 0
            conn.execute(f"release savepoint {savepoint}")
            return max(0, inserted)

        if refresh_enabled and not stale_existing and rate == existing[0]:
            advanced = _write_monthly_rating_check(
                conn,
                rating_month=rating_month,
                region_id=region_id,
                union_id=normalized_union,
                player_id=normalized_player,
                success_at=normalized_at,
                rate=rate,
                source=normalized_source,
            )
            if not advanced:
                conn.execute(f"release savepoint {savepoint}")
                return 0
            # Rating success is real and advances replay protection, but the
            # monthly snapshot keeps its original first-success time/source.
            conn.execute(f"release savepoint {savepoint}")
            return 0

        refresh_existing = (
            refresh_enabled
            and existing_at is not None
            and normalized_at > existing_at
            and rate != existing[0]
        )
        if not stale_existing and not refresh_existing:
            conn.execute(f"release savepoint {savepoint}")
            return 0

        if stale_existing:
            # Confirmed merge invalidation keeps precedence over ordinary
            # current-month revision so archive provenance remains factual.
            event_keys = _cutoff_event_keys(
                conn, region_id=region_id, server_id=server_id,
                cutoff=cutoff or "", month_end=month_end,
            )
            invalidated_at = cutoff or ""
        else:
            event_keys = "rating-refresh"
            invalidated_at = normalized_at
        conn.execute(
            """
            insert into member_monthly_ratings_merge_archive (
              rating_month, region_id, union_id, player_id, rate, first_success_at,
              source, server_id, archived_at, invalidated_at, event_key
            ) values (?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), ?, ?)
            """,
            (
                rating_month, region_id, normalized_union, normalized_player,
                int(existing[0]), str(existing[1] or ""), existing[2], server_id,
                invalidated_at, event_keys,
            ),
        )
        replacement_conditions: list[str] = []
        replacement_params: list[Any] = []
        if cutoff is not None:
            replacement_conditions.append("(first_success_at is null or first_success_at < ?)")
            replacement_params.append(cutoff)
        if refresh_existing:
            replacement_conditions.append(
                "(rate <> ? and first_success_at = ? and ? > first_success_at)"
            )
            replacement_params.extend((rate, existing_at, normalized_at))
        # Include the read row's values in the atomic predicate so a concurrent
        # writer cannot cause us to archive one value and overwrite another.
        replacement_predicate = " or ".join(replacement_conditions)
        updated = conn.execute(
            f"""
            update member_monthly_ratings
            set rate=?, first_success_at=?, source=?
            where rating_month=? and region_id=? and union_id=? and player_id=?
              and rate is ? and first_success_at is ? and source is ?
              and ({replacement_predicate})
            """,
            (
                rate, normalized_at, normalized_source,
                rating_month, region_id, normalized_union, normalized_player,
                existing[0], existing[1], existing[2],
                *replacement_params,
            ),
        ).rowcount
        if updated != 1:
            raise RuntimeError("expired monthly rating changed during replacement")
        if refresh_enabled and not _write_monthly_rating_check(
            conn,
            rating_month=rating_month,
            region_id=region_id,
            union_id=normalized_union,
            player_id=normalized_player,
            success_at=normalized_at,
            rate=rate,
            source=normalized_source,
        ):
            conn.execute(f"rollback to savepoint {savepoint}")
            conn.execute(f"release savepoint {savepoint}")
            return 0
        conn.execute(f"release savepoint {savepoint}")
        return 1
    except Exception:
        conn.execute(f"rollback to savepoint {savepoint}")
        conn.execute(f"release savepoint {savepoint}")
        raise
