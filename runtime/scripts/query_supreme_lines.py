#!/usr/bin/env python3
"""Read-only, scope-bound estimate of the Supreme power line.

This is an estimator, not an official game rule or a replacement for a
player's actual monthly rating. It deliberately abstains when the current
physical stage, label support, data freshness, separation, or growth support is
not adequate.
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import re
import sqlite3
import time
from dataclasses import dataclass
from fractions import Fraction
from contextlib import closing
from pathlib import Path
from typing import Any, Iterable


SHANGHAI = dt.timezone(dt.timedelta(hours=8), "Asia/Shanghai")
TRUSTED_SOURCES = frozenset({"full-member", "game"})
POWER_RE = re.compile(r"^[0-9]+$")
INT_RE = re.compile(r"^-?[0-9]+$")

# Conservative gates. They are modeling policy, not claimed game rules.
MIN_CLASS_SAMPLES = 8
MIN_GROWTH_SAMPLES = 8
LABEL_WINDOW_DAYS = 7
MAX_BOUNDARY_POWER_AGE_HOURS = 72
MAX_MERGE_POWER_LABEL_DISTANCE_HOURS = 24
RECENT_GROWTH_WINDOW_DAYS = 10
MAX_LINE_RANGE_RATIO = Fraction(1, 5)
SQL_CHUNK_SIZE = 400
QUERY_TIMEOUT_SECONDS = 12.0
MAX_EVENT_ROWS = 256


@dataclass(frozen=True)
class Scope:
    public: dict[str, Any]
    bid: int
    eid: int
    source_region_ids: tuple[int, ...]


@dataclass(frozen=True)
class Rating:
    region_id: int
    union_id: str
    player_id: str
    rate: int
    first_success_at: dt.datetime
    source: str

    @property
    def identity(self) -> tuple[int, str, str]:
        return (self.region_id, self.union_id, self.player_id)


@dataclass(frozen=True)
class Power:
    identity: tuple[int, str, str]
    player_id: str
    recorded_at: dt.datetime
    recorded_day: dt.date
    server_id: int
    value: int


@dataclass(frozen=True)
class MergeEvent:
    event_key: str
    invalidated_at: dt.datetime
    new_server_ids: tuple[int, ...] | None
    old_server_ids: tuple[int, ...] | None
    merge_size: int | None


def _integer(value: Any, *, positive: bool = False) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        number = value
    elif isinstance(value, str) and INT_RE.fullmatch(value.strip()):
        try:
            number = int(value.strip())
        except ValueError:
            return None
    else:
        return None
    if positive and number <= 0:
        return None
    return number


def _exact_power(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value if value > 0 else None
    if isinstance(value, str):
        text = value.strip()
        if not POWER_RE.fullmatch(text):
            return None
        try:
            number = int(text)
        except ValueError:
            return None
        return number if number > 0 else None
    return None


def _db_datetime(value: Any) -> dt.datetime | None:
    """Parse stored timestamps as Shanghai time; naive history is Shanghai-local."""
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not text:
        return None
    normalized = text.replace("T", " ", 1)
    if normalized.endswith("Z"):
        normalized = normalized[:-1] + "+00:00"
    try:
        parsed = dt.datetime.fromisoformat(normalized)
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=SHANGHAI)
    return parsed.astimezone(SHANGHAI)


def _db_text(value: dt.datetime) -> str:
    local = value.astimezone(SHANGHAI).replace(tzinfo=None)
    return local.strftime("%Y-%m-%d %H:%M:%S")


def _as_of(value: str | dt.datetime) -> dt.datetime:
    if isinstance(value, dt.datetime):
        parsed = value
    elif isinstance(value, str):
        try:
            parsed = dt.datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
        except ValueError as error:
            raise ValueError("--as-of must be an ISO date-time with an explicit UTC offset") from error
    else:
        raise ValueError("--as-of must be an ISO date-time with an explicit UTC offset")
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        raise ValueError("--as-of must include an explicit UTC offset")
    return parsed.astimezone(SHANGHAI)


def _scope(raw: dict[str, Any] | None) -> Scope | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError("scope-json must be an object or null")
    scope_id = _integer(raw.get("id"), positive=True)
    merge_size = _integer(raw.get("mergeSize"), positive=True)
    bid = _integer(raw.get("bid"), positive=True)
    eid = _integer(raw.get("eid"), positive=True)
    name = raw.get("name")
    region_ids_raw = raw.get("sourceRegionIds")
    if scope_id is None or merge_size is None or bid is None or eid is None:
        raise ValueError("scope id, mergeSize, bid, and eid must be positive integers")
    if not isinstance(name, str) or not name.strip():
        raise ValueError("scope name must be a non-empty string")
    if eid < bid or eid - bid + 1 != merge_size:
        raise ValueError("scope mergeSize must match its contiguous bid/eid bounds")
    if not isinstance(region_ids_raw, list) or not region_ids_raw:
        raise ValueError("scope sourceRegionIds must be a non-empty array")
    region_ids: set[int] = set()
    for value in region_ids_raw:
        number = _integer(value, positive=True)
        if number is None:
            raise ValueError("scope sourceRegionIds must contain positive integers")
        region_ids.add(number)
    if len(region_ids) > 900:
        raise ValueError("scope sourceRegionIds exceeds the supported query bound")
    return Scope(
        public={"id": scope_id, "name": name.strip(), "mergeSize": merge_size},
        bid=bid,
        eid=eid,
        source_region_ids=tuple(sorted(region_ids)),
    )


def _month_start(as_of: dt.datetime) -> dt.datetime:
    return dt.datetime(as_of.year, as_of.month, 1, tzinfo=SHANGHAI)


def _next_month_start(as_of: dt.datetime) -> dt.datetime:
    if as_of.month == 12:
        return dt.datetime(as_of.year + 1, 1, 1, tzinfo=SHANGHAI)
    return dt.datetime(as_of.year, as_of.month + 1, 1, tzinfo=SHANGHAI)


def _date_text(value: dt.date) -> str:
    return value.isoformat()


def _status_line(target_date: str, status: str, message: str) -> dict[str, Any]:
    return {
        "targetDate": target_date,
        "power": None,
        "range": None,
        "status": status,
        "message": message,
    }


def _empty_result(
    *,
    scope_public: dict[str, Any] | None,
    as_of: dt.datetime,
    status: str = "insufficient",
    message: str = "所选范围或有效样本不足，暂不提供数值估算。",
    latest_power_at: str | None = None,
    anchor_at: str | None = None,
    anchor_kind: str | None = None,
) -> dict[str, Any]:
    today = _status_line(_date_text(as_of.date()), status, message)
    next_month = _status_line(_date_text(_next_month_start(as_of).date()), status, message)
    return {
        "scope": scope_public,
        "asOfDay": _date_text(as_of.date()),
        "latestPowerAt": latest_power_at,
        "anchorAt": anchor_at,
        "anchorKind": anchor_kind,
        "sampleCount": 0,
        "supremeCount": 0,
        "growthSampleCount": 0,
        "today": today,
        "nextMonth": next_month,
        "assumptions": None,
    }


def _table_exists(conn: sqlite3.Connection, name: str) -> bool:
    return conn.execute(
        "select 1 from sqlite_master where type='table' and name=? limit 1", (name,)
    ).fetchone() is not None


def _connect_readonly(db_path: str | Path) -> sqlite3.Connection:
    path = Path(db_path).expanduser()
    if not path.is_absolute():
        raise ValueError("--db-path must be an absolute path")
    if not path.is_file():
        raise FileNotFoundError("database file was not found")
    uri = path.resolve().as_uri() + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    conn.row_factory = sqlite3.Row
    conn.execute("pragma query_only=on")
    conn.execute("pragma busy_timeout=5000")
    deadline = time.monotonic() + QUERY_TIMEOUT_SECONDS
    conn.set_progress_handler(lambda: 1 if time.monotonic() > deadline else 0, 10_000)
    return conn


def _chunks(values: list[str], size: int = SQL_CHUNK_SIZE) -> Iterable[list[str]]:
    for offset in range(0, len(values), size):
        yield values[offset : offset + size]


def _load_ratings(
    conn: sqlite3.Connection, scope: Scope, month: str, as_of: dt.datetime
) -> list[Rating]:
    if not _table_exists(conn, "member_monthly_ratings"):
        return []
    placeholders = ",".join("?" for _ in scope.source_region_ids)
    rows = conn.execute(
        f"""select region_id,union_id,player_id,rate,first_success_at,source
            from member_monthly_ratings
            where rating_month=? and region_id in ({placeholders})""",
        (month, *scope.source_region_ids),
    ).fetchall()
    result: list[Rating] = []
    for row in rows:
        region_id = _integer(row["region_id"], positive=True)
        rate = _integer(row["rate"])
        union_id = row["union_id"]
        player_id = row["player_id"]
        first_at = _db_datetime(row["first_success_at"])
        source = row["source"]
        if (
            region_id is None or rate is None or rate < 0 or rate > 4
            or not isinstance(union_id, str) or not union_id
            or not isinstance(player_id, str) or not player_id
            or first_at is None or first_at > as_of
            or not isinstance(source, str)
        ):
            continue
        result.append(Rating(region_id, union_id, player_id, rate, first_at, source))
    return result


def _load_powers(
    conn: sqlite3.Connection,
    scope: Scope,
    ratings: list[Rating],
    *,
    day_floor: dt.date,
    as_of: dt.datetime,
) -> tuple[dict[tuple[int, str, str], list[Power]], Power | None]:
    if not ratings or not _table_exists(conn, "member_daily_history"):
        return {}, None
    player_ids = sorted({rating.player_id for rating in ratings})
    regions = scope.source_region_ids
    region_placeholders = ",".join("?" for _ in regions)
    all_powers: dict[tuple[int, str, str], list[Power]] = {}
    latest: Power | None = None
    start_text = _db_text(dt.datetime.combine(day_floor, dt.time.min, tzinfo=SHANGHAI))
    end_text = _db_text(as_of)
    for chunk in _chunks(player_ids):
        player_placeholders = ",".join("?" for _ in chunk)
        rows = conn.execute(
            f"""select player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power
                from member_daily_history
                where player_id in ({player_placeholders})
                  and region_id in ({region_placeholders})
                  and server_id between ? and ?
                  and recorded_day>=? and recorded_day<=?
                  and recorded_at>=? and recorded_at<=?
                order by player_id,recorded_day,recorded_at""",
            (
                *chunk,
                *regions,
                scope.bid,
                scope.eid,
                day_floor.isoformat(),
                as_of.date().isoformat(),
                start_text,
                end_text,
            ),
        ).fetchall()
        for row in rows:
            player_id = row["player_id"]
            union_id = row["union_id"]
            region_id = _integer(row["region_id"], positive=True)
            server_id = _integer(row["server_id"], positive=True)
            recorded_at = _db_datetime(row["recorded_at"])
            power = _exact_power(row["fight_power"])
            try:
                recorded_day = dt.date.fromisoformat(str(row["recorded_day"]))
            except ValueError:
                continue
            if (
                not isinstance(player_id, str) or region_id is None
                or region_id not in regions or not isinstance(union_id, str)
                or not union_id or server_id is None
                or not scope.bid <= server_id <= scope.eid
                or recorded_at is None or recorded_at > as_of
                or power is None
            ):
                continue
            identity = (region_id, union_id, player_id)
            item = Power(identity, player_id, recorded_at, recorded_day, server_id, power)
            all_powers.setdefault(identity, []).append(item)
            if latest is None or item.recorded_at > latest.recorded_at:
                latest = item
    for values in all_powers.values():
        values.sort(key=lambda item: (item.recorded_at, item.recorded_day))
    return all_powers, latest


def _json_ids(value: Any) -> tuple[int, ...] | None:
    try:
        parsed = json.loads(value) if isinstance(value, str) else None
    except (TypeError, json.JSONDecodeError):
        return None
    if not isinstance(parsed, list):
        return None
    ids: list[int] = []
    for raw in parsed:
        value_int = _integer(raw, positive=True)
        if value_int is None:
            return None
        ids.append(value_int)
    if not ids or len(set(ids)) != len(ids):
        return None
    return tuple(sorted(ids))


def _load_merge_events(
    conn: sqlite3.Connection, scope: Scope, as_of: dt.datetime
) -> list[MergeEvent]:
    """Load merge history for historical diagnostics; the estimator does not call this."""
    required = {
        "rating_merge_events",
        "rating_merge_invalidations",
        "rating_merge_server_invalidations",
    }
    if not all(_table_exists(conn, name) for name in required):
        # A missing piece is not evidence of a merge event. The monthly model
        # remains available, but its merge history is unknown in this schema.
        return []
    as_of_text = _db_text(as_of)
    candidates: dict[str, tuple[sqlite3.Row, str]] = {}
    server_rows = conn.execute(
        """select i.invalidated_at,i.event_key,e.region_id,e.recorded_at,
                  e.old_server_ids_json,e.new_server_ids_json,e.merge_size
           from rating_merge_server_invalidations as i
           join rating_merge_events as e on e.event_key=i.event_key
           where i.server_id between ? and ? and i.invalidated_at<=?
           order by i.invalidated_at desc limit ?""",
        (scope.bid, scope.eid, as_of_text, MAX_EVENT_ROWS),
    ).fetchall()
    for row in server_rows:
        key = str(row["event_key"])
        old = candidates.get(key)
        if old is None or str(row["invalidated_at"]) > str(old[0]["invalidated_at"]):
            candidates[key] = (row, "server")

    region_placeholders = ",".join("?" for _ in scope.source_region_ids)
    region_rows = conn.execute(
        f"""select i.invalidated_at,i.event_key,e.region_id,e.recorded_at,
                  e.old_server_ids_json,e.new_server_ids_json,e.merge_size
           from rating_merge_invalidations as i
           join rating_merge_events as e on e.event_key=i.event_key
           where i.region_id in ({region_placeholders}) and i.invalidated_at<=?
           order by i.invalidated_at desc limit ?""",
        (*scope.source_region_ids, as_of_text, MAX_EVENT_ROWS),
    ).fetchall()
    for row in region_rows:
        key = str(row["event_key"])
        old = candidates.get(key)
        if old is None or str(row["invalidated_at"]) > str(old[0]["invalidated_at"]):
            candidates[key] = (row, "region")

    requested = set(range(scope.bid, scope.eid + 1))
    relevant: list[MergeEvent] = []
    for key, (row, _source) in candidates.items():
        new_ids = _json_ids(row["new_server_ids_json"])
        old_ids = _json_ids(row["old_server_ids_json"])
        if new_ids is not None and not (requested.intersection(new_ids) or (old_ids and requested.intersection(old_ids))):
            # Same source-region but a physically independent event is not a
            # stage reset for this selected cross-server scope.
            continue
        invalidated_at = _db_datetime(row["invalidated_at"])
        if invalidated_at is None or invalidated_at > as_of:
            continue
        merge_size = _integer(row["merge_size"], positive=True)
        relevant.append(MergeEvent(key, invalidated_at, new_ids, old_ids, merge_size))
    relevant.sort(key=lambda event: (event.invalidated_at, event.event_key))
    return relevant


def _exact_scope_event(event: MergeEvent, scope: Scope) -> bool:
    expected = tuple(range(scope.bid, scope.eid + 1))
    return (
        event.new_server_ids == expected
        and event.merge_size == scope.public["mergeSize"]
        and len(event.new_server_ids or ()) == scope.public["mergeSize"]
    )


def _trusted_rating(rating: Rating, *, anchor_at: dt.datetime, as_of: dt.datetime) -> bool:
    return (
        rating.source in TRUSTED_SOURCES
        and rating.rate in (3, 4)
        # Monthly labels must land at/after the first-of-month cutoff and
        # within the existing label-quality window.
        and anchor_at <= rating.first_success_at <= as_of
        and rating.first_success_at < anchor_at + dt.timedelta(days=LABEL_WINDOW_DAYS)
    )


def _closest_boundary_power(
    powers: list[Power], *, month_start: dt.datetime, boundary_floor: dt.datetime | None = None
) -> Power | None:
    earliest = month_start - dt.timedelta(hours=MAX_BOUNDARY_POWER_AGE_HOURS)
    candidates = [
        power for power in powers
        if earliest <= power.recorded_at <= month_start
        and (boundary_floor is None or power.recorded_at >= boundary_floor)
    ]
    if not candidates:
        return None
    # Prefer the observation closest to cutoff; ties choose the earlier row.
    return min(candidates, key=lambda power: (month_start - power.recorded_at, power.recorded_at))


def _closest_merge_power(
    powers: list[Power], *, event_at: dt.datetime, label_at: dt.datetime
) -> Power | None:
    max_distance = dt.timedelta(hours=MAX_MERGE_POWER_LABEL_DISTANCE_HOURS)
    candidates = [
        power for power in powers
        if power.recorded_at >= event_at and abs(power.recorded_at - label_at) <= max_distance
    ]
    if not candidates:
        return None
    return min(candidates, key=lambda power: (abs(power.recorded_at - label_at), power.recorded_at))


def _sample_pairs(
    ratings: list[Rating],
    powers: dict[tuple[int, str, str], list[Power]],
    *,
    month_start: dt.datetime,
    as_of: dt.datetime,
    anchor_kind: str,
    anchor_at: dt.datetime,
    prior_merge_floor: dt.datetime | None,
) -> list[tuple[Rating, Power]]:
    result: list[tuple[Rating, Power]] = []
    for rating in ratings:
        if not _trusted_rating(rating, anchor_at=anchor_at, as_of=as_of):
            continue
        values = powers.get(rating.identity, [])
        if anchor_kind == "monthly":
            sample_power = _closest_boundary_power(
                values,
                month_start=month_start,
                boundary_floor=prior_merge_floor,
            )
        else:
            sample_power = _closest_merge_power(
                values, event_at=anchor_at, label_at=rating.first_success_at
            )
        if sample_power is not None:
            result.append((rating, sample_power))
    return result


def _quantile_nearest_rank(values: list[int], numerator: int, denominator: int) -> int:
    ordered = sorted(values)
    rank = max(1, (numerator * len(ordered) + denominator - 1) // denominator)
    return ordered[rank - 1]


def _threshold_range(
    samples: list[tuple[Rating, Power]],
) -> tuple[int, int, int] | tuple[None, None, None]:
    non_supreme = [power.value for rating, power in samples if rating.rate == 3]
    supreme = [power.value for rating, power in samples if rating.rate == 4]
    if len(non_supreme) < MIN_CLASS_SAMPLES or len(supreme) < MIN_CLASS_SAMPLES:
        return None, None, None
    # Use the central class-edge quantiles instead of allowing one extreme
    # member to determine the cutoff. This is still a scenario boundary, not a
    # statistically calibrated confidence interval.
    lower = _quantile_nearest_rank(non_supreme, 4, 5) + 1
    upper = _quantile_nearest_rank(supreme, 1, 5)
    if lower > upper:
        return None, None, None
    center = (lower + upper) // 2
    width = upper - lower
    if Fraction(width, max(center, 1)) > MAX_LINE_RANGE_RATIO:
        return None, None, None
    return lower, upper, center


def _near_boundary_identities(
    samples: list[tuple[Rating, Power]],
) -> list[tuple[int, str, str]]:
    non = sorted(
        ((power.value, rating.identity) for rating, power in samples if rating.rate == 3),
        key=lambda item: (item[0], item[1]),
    )
    supreme = sorted(
        ((power.value, rating.identity) for rating, power in samples if rating.rate == 4),
        key=lambda item: (item[0], item[1]),
    )
    non_count = max(1, (len(non) + 1) // 2)
    supreme_count = max(1, (len(supreme) + 1) // 2)
    identities = [identity for _, identity in non[-non_count:]]
    identities.extend(identity for _, identity in supreme[:supreme_count])
    return identities


def _fraction_median(values: list[Fraction]) -> Fraction | None:
    if not values:
        return None
    ordered = sorted(values)
    middle = len(ordered) // 2
    if len(ordered) % 2:
        return ordered[middle]
    return (ordered[middle - 1] + ordered[middle]) / 2


def _round_fraction(value: Fraction) -> int:
    # Round half away from zero using integer arithmetic.
    sign = -1 if value < 0 else 1
    absolute = abs(value)
    quotient, remainder = divmod(absolute.numerator, absolute.denominator)
    if 2 * remainder >= absolute.denominator:
        quotient += 1
    return sign * quotient


def _slope(power_a: Power, power_b: Power) -> Fraction | None:
    seconds = int((power_b.recorded_at - power_a.recorded_at).total_seconds())
    if seconds <= 0:
        return None
    return Fraction((power_b.value - power_a.value) * 86400, seconds)


def _median_and_mad(values: list[Fraction]) -> tuple[Fraction, Fraction] | None:
    median = _fraction_median(values)
    if median is None:
        return None
    deviations = [abs(value - median) for value in values]
    mad = _fraction_median(deviations)
    return median, (mad or Fraction(0))


def _current_growth_slopes(
    identities: list[tuple[int, str, str]],
    samples: list[tuple[Rating, Power]],
    powers: dict[tuple[int, str, str], list[Power]],
    *,
    as_of: dt.datetime,
) -> list[Fraction]:
    sample_by_id = {rating.identity: anchor_power for rating, anchor_power in samples}
    slopes: list[Fraction] = []
    for identity in identities:
        anchor_power = sample_by_id.get(identity)
        values = powers.get(identity, [])
        if anchor_power is None:
            continue
        latest = max(values, key=lambda item: item.recorded_at, default=None)
        if (
            latest is None
            or latest.recorded_at <= anchor_power.recorded_at
            or latest.recorded_day != as_of.date()
            or latest.recorded_at > as_of
        ):
            continue
        slope = _slope(anchor_power, latest)
        if slope is not None:
            slopes.append(slope)
    return slopes


def _recent_growth_slopes(
    identities: list[tuple[int, str, str]],
    powers: dict[tuple[int, str, str], list[Power]],
    *,
    as_of: dt.datetime,
    stage_start: dt.datetime,
) -> list[Fraction]:
    floor = max(stage_start, as_of - dt.timedelta(days=RECENT_GROWTH_WINDOW_DAYS))
    slopes: list[Fraction] = []
    for identity in identities:
        values = [
            item for item in powers.get(identity, [])
            if floor <= item.recorded_at <= as_of
        ]
        if len(values) < 2:
            continue
        first = values[0]
        last = values[-1]
        if last.recorded_day <= first.recorded_day:
            continue
        slope = _slope(first, last)
        if slope is not None:
            slopes.append(slope)
    return slopes


def _format_line(
    *, target_date: str, low: int, high: int, center: int, status: str, message: str
) -> dict[str, Any]:
    return {
        "targetDate": target_date,
        "power": str(center),
        "range": {"lower": str(low), "upper": str(high)},
        "status": status,
        "message": message,
    }


def _result_with_lines(
    *,
    scope_public: dict[str, Any],
    as_of: dt.datetime,
    latest_power_at: str | None,
    anchor_at: dt.datetime,
    anchor_kind: str,
    samples: list[tuple[Rating, Power]],
    today: dict[str, Any],
    next_month: dict[str, Any],
    assumptions: str | None,
    growth_sample_count: int,
) -> dict[str, Any]:
    return {
        "scope": scope_public,
        "asOfDay": _date_text(as_of.date()),
        "latestPowerAt": latest_power_at,
        "anchorAt": _db_text(anchor_at),
        "anchorKind": anchor_kind,
        "sampleCount": len(samples),
        "supremeCount": sum(1 for rating, _ in samples if rating.rate == 4),
        "growthSampleCount": growth_sample_count,
        "today": today,
        "nextMonth": next_month,
        "assumptions": assumptions,
    }


def estimate_supreme_lines(
    *, db_path: str | Path, as_of: str | dt.datetime, scope: dict[str, Any] | None
) -> dict[str, Any]:
    """Estimate today's and next month's Supreme power line from read-only history."""
    local_as_of = _as_of(as_of)
    validated_scope = _scope(scope)
    if validated_scope is None:
        return _empty_result(scope_public=None, as_of=local_as_of)
    month_start = _month_start(local_as_of)
    next_month_start = _next_month_start(local_as_of)
    target_today = _date_text(local_as_of.date())
    target_next = _date_text(next_month_start.date())
    month = month_start.strftime("%Y-%m")

    with closing(_connect_readonly(db_path)) as conn:
        try:
            ratings = _load_ratings(conn, validated_scope, month, local_as_of)
            lookback_start = month_start - dt.timedelta(hours=MAX_BOUNDARY_POWER_AGE_HOURS)
            powers, latest_power = _load_powers(
                conn,
                validated_scope,
                ratings,
                day_floor=lookback_start.date(),
                as_of=local_as_of,
            )
        except sqlite3.OperationalError as error:
            if "interrupted" in str(error).lower():
                raise TimeoutError("read-only history query exceeded its time limit") from error
            raise

    latest_power_at = _db_text(latest_power.recorded_at) if latest_power else None
    # The caller supplies the catalog-inferred physical scope. Game merge and
    # invalidation records are deliberately not consulted: tier labels and
    # boundary pairing are anchored to the first of the month, not to a daily
    # game observation. The boundary quality window itself remains bounded by
    # MAX_BOUNDARY_POWER_AGE_HOURS in _closest_boundary_power.
    anchor_at = month_start
    anchor_kind = "monthly"
    stage_start = month_start

    samples = _sample_pairs(
        ratings,
        powers,
        month_start=month_start,
        as_of=local_as_of,
        anchor_kind=anchor_kind,
        anchor_at=anchor_at,
        prior_merge_floor=None,
    )
    supreme_count = sum(1 for rating, _ in samples if rating.rate == 4)
    base = _threshold_range(samples)
    if base[0] is None:
        status = "insufficient"
        message = "当前月初可信评级/边界战力不足、两类分离不佳或可行阈值范围过宽。"
        today = _status_line(target_today, status, message)
        next_month = _status_line(target_next, status, message)
        return _result_with_lines(
            scope_public=validated_scope.public,
            as_of=local_as_of,
            latest_power_at=latest_power_at,
            anchor_at=anchor_at,
            anchor_kind=anchor_kind,
            samples=samples,
            today=today,
            next_month=next_month,
            assumptions=None,
            growth_sample_count=0,
        )

    base_lower, base_upper, base_center = base
    assert base_lower is not None and base_upper is not None and base_center is not None
    boundary_identities = _near_boundary_identities(samples)
    current_slopes = _current_growth_slopes(
        boundary_identities, samples, powers, as_of=local_as_of
    )
    growth_sample_count = len(current_slopes)

    if latest_power is None or latest_power.recorded_day != local_as_of.date():
        status = "stale" if latest_power is not None else "insufficient"
        message = (
            "所选范围最新有效战力未覆盖 as-of 当日；仅报告数据截至时间，不把旧战力外推为今日线。"
            if latest_power is not None
            else "所选范围没有可用的正整数战力记录。"
        )
        today = _status_line(target_today, status, message)
        next_month = _status_line(target_next, status, "当日数据不新鲜，暂停下一月外推。" if status == "stale" else message)
        return _result_with_lines(
            scope_public=validated_scope.public,
            as_of=local_as_of,
            latest_power_at=latest_power_at,
            anchor_at=anchor_at,
            anchor_kind=anchor_kind,
            samples=samples,
            today=today,
            next_month=next_month,
            assumptions=None,
            growth_sample_count=growth_sample_count,
        )

    current_growth = _median_and_mad(current_slopes)
    anchor_horizon_days = Fraction(
        int((local_as_of - anchor_at).total_seconds()), 86400
    )
    if (
        current_growth is None
        or growth_sample_count < MIN_GROWTH_SAMPLES
        or anchor_horizon_days <= 0
    ):
        message = "当日战力虽已更新，但同身份边界成长配对或未来经过时长不足；不做无依据外推。"
        today = _status_line(target_today, "insufficient", message)
        next_month = _status_line(target_next, "insufficient", message)
        return _result_with_lines(
            scope_public=validated_scope.public,
            as_of=local_as_of,
            latest_power_at=latest_power_at,
            anchor_at=anchor_at,
            anchor_kind=anchor_kind,
            samples=samples,
            today=today,
            next_month=next_month,
            assumptions=None,
            growth_sample_count=growth_sample_count,
        )

    median_growth, growth_mad = current_growth
    today_center = base_center + _round_fraction(median_growth * anchor_horizon_days)
    today_low = base_lower + _round_fraction((median_growth - growth_mad) * anchor_horizon_days)
    today_high = base_upper + _round_fraction((median_growth + growth_mad) * anchor_horizon_days)
    if today_low > today_center:
        today_low = today_center
    if today_high < today_center:
        today_high = today_center
    if Fraction(max(0, today_high - today_low), max(today_center, 1)) > MAX_LINE_RANGE_RATIO:
        message = "当日成长差异导致可行范围过宽，暂不提供数值估算。"
        today = _status_line(target_today, "insufficient", message)
        next_month = _status_line(target_next, "insufficient", message)
        return _result_with_lines(
            scope_public=validated_scope.public,
            as_of=local_as_of,
            latest_power_at=latest_power_at,
            anchor_at=anchor_at,
            anchor_kind=anchor_kind,
            samples=samples,
            today=today,
            next_month=next_month,
            assumptions=None,
            growth_sample_count=growth_sample_count,
        )

    today_message = (
        "按同身份、月初边界战力配对的稳健日成长平移得到；范围是敏感性情景，不是统计置信区间或官方规则。"
    )
    today = _format_line(
        target_date=target_today,
        low=today_low,
        high=today_high,
        center=today_center,
        status="estimated",
        message=today_message,
    )

    recent_slopes = _recent_growth_slopes(
        boundary_identities, powers, as_of=local_as_of, stage_start=stage_start
    )
    recent_growth = _median_and_mad(recent_slopes)
    forecast_horizon_days = Fraction(
        int((next_month_start - local_as_of).total_seconds()), 86400
    )
    assumptions = (
        "当月线仅由可信来源月度 rate=3（巅峰）与 rate=4（至尊）的同身份边界样本构造；"
        "今日平移使用近阈值身份的配对成长。下一月仅在所选物理范围保持不变时成立；情景范围不是置信区间，"
        "跨月校准样本有限，估算不替代实际评级，也不声称是游戏官方规则。"
    )
    if recent_growth is None or len(recent_slopes) < MIN_GROWTH_SAMPLES or forecast_horizon_days <= 0:
        next_month = _status_line(
            target_next,
            "insufficient",
            "当前阶段近10日同身份日成长支持不足，暂停下一月外推。",
        )
        return _result_with_lines(
            scope_public=validated_scope.public,
            as_of=local_as_of,
            latest_power_at=latest_power_at,
            anchor_at=anchor_at,
            anchor_kind=anchor_kind,
            samples=samples,
            today=today,
            next_month=next_month,
            assumptions=assumptions,
            growth_sample_count=growth_sample_count,
        )

    recent_median, recent_mad = recent_growth
    next_center = today_center + _round_fraction(recent_median * forecast_horizon_days)
    next_low = today_low + _round_fraction((recent_median - recent_mad) * forecast_horizon_days)
    next_high = today_high + _round_fraction((recent_median + recent_mad) * forecast_horizon_days)
    if next_low > next_center:
        next_low = next_center
    if next_high < next_center:
        next_high = next_center
    if Fraction(max(0, next_high - next_low), max(next_center, 1)) > MAX_LINE_RANGE_RATIO:
        next_month = _status_line(
            target_next,
            "insufficient",
            "近10日成长情景范围过宽，暂停下一月外推。",
        )
    else:
        next_month = _format_line(
            target_date=target_next,
            low=next_low,
            high=next_high,
            center=next_center,
            status="estimated",
            message=(
                "以当前线和近10日稳健日成长外推；假设所选物理范围延续，"
                "范围是成长情景而非统计置信区间。"
            ),
        )
    return _result_with_lines(
        scope_public=validated_scope.public,
        as_of=local_as_of,
        latest_power_at=latest_power_at,
        anchor_at=anchor_at,
        anchor_kind=anchor_kind,
        samples=samples,
        today=today,
        next_month=next_month,
        assumptions=assumptions,
        growth_sample_count=growth_sample_count,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--db-path", required=True, help="absolute path to local history SQLite database")
    parser.add_argument("--as-of", required=True, help="ISO date-time with explicit UTC offset")
    parser.add_argument("--scope-json", required=True, help="JSON object with exact current scope and physical bounds")
    args = parser.parse_args(argv)
    try:
        scope_value = json.loads(args.scope_json)
        result = estimate_supreme_lines(db_path=args.db_path, as_of=args.as_of, scope=scope_value)
    except (ValueError, OSError, sqlite3.Error, TimeoutError, json.JSONDecodeError) as error:
        print(json.dumps({"error": str(error)}, ensure_ascii=False))
        return 2
    print(json.dumps(result, ensure_ascii=False, separators=(",", ":")))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
