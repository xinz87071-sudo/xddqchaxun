"""Infer rating epochs from real guild-member server observations.

Counts are lower bounds, not complete server topology. Follow the website's
1/4/8/16/32 member-count tiers, aligned using the same mountain catalog. Keep
this evidence separate from the exact crossServers baseline. Never commit.
"""
from __future__ import annotations

from collections import defaultdict
from functools import lru_cache
import json
import os
from pathlib import Path
import sqlite3
from typing import Any, Iterable

from rating_merge_epochs import (
    _event_key, _savepoint_name, _valid_timestamp, init_rating_merge_schema,
)


def _integer(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, str) and value.strip().isascii() and value.strip().isdigit():
        return int(value.strip())
    return None


def _slot(server: int) -> tuple[str, int]:
    return str(server)[:2], int(str(server)[2:])


@lru_cache(maxsize=4)
def _load_catalog(path: str, mtime_ns: int, size: int) -> tuple[dict[str, Any], ...]:
    document = json.loads(Path(path).read_text(encoding='utf-8-sig'))
    return tuple(document.get('mountains') or ())


def load_member_merge_mountains() -> tuple[dict[str, Any], ...]:
    configured = os.environ.get('XDDQ_MOUNTAIN_CATALOG_FILE')
    root = Path(__file__).resolve().parents[2]
    # Production shares runtime/scripts outside the versioned release. Use
    # the same active catalog as the website, not a missing/stale root copy.
    active_catalog = root / 'current' / 'samples' / 'mountains.json'
    path = Path(configured) if configured else (
        active_catalog if active_catalog.is_file() else root / 'samples' / 'mountains.json'
    )
    try:
        stat = path.stat()
        return _load_catalog(str(path), stat.st_mtime_ns, stat.st_size)
    except (OSError, ValueError, TypeError, AttributeError):
        return ()


def _mountain_grids(mountains: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    rows = []
    for row in mountains:
        if not isinstance(row, dict) or row.get('unnumbered'):
            continue
        sid, bid, eid = (_integer(row.get(key)) for key in ('sid', 'bid', 'eid'))
        if sid is None or bid is None or eid is None:
            continue
        if sid < 1 or bid < 100000 or eid < bid or len(str(bid)) not in (6, 7) or len(str(bid)) != len(str(eid)):
            continue
        # Gaps in the maintained physical index cannot prove a continuous merge.
        missing = row.get('missingServerIds', [])
        if not isinstance(missing, list) or any(type(k) is not int or not bid < k < eid for k in missing):
            continue
        if missing and (missing != sorted(set(missing)) or row.get('serverCount') != eid - bid + 1 - len(missing)):
            continue
        start = bid
        for stop in [*missing, eid + 1]:
            if start < stop:
                rows.append(dict(sid=sid, bid=start, eid=stop - 1))
            start = stop + 1
    rows.sort(key=lambda row: (row['bid'], row['eid'], row['sid']))
    previous = None
    sequence = -1
    for row in rows:
        if previous is None or len(str(previous['bid'])) != len(str(row['bid'])) or row['bid'] - previous['eid'] - 1 > 32:
            sequence += 1
            base = row['bid']
        row.update(sequence=sequence, base=base)
        previous = row

    # Same website rule: use ordinal 1 across six/seven-digit encodings only
    # if the sid-ordered catalog proves one continuous, unambiguous chain.
    by_sid = defaultdict(list)
    for row in rows:
        by_sid[row['sid']].append(row)
    if len(by_sid[1]) == 1:
        origin_family, origin = _slot(by_sid[1][0]['bid'])
        expected_sid, previous_end = 1, 0
        for sid in sorted(by_sid):
            candidates = by_sid[sid]
            if origin != 1 or sid != expected_sid or len(candidates) != 1:
                break
            row = candidates[0]
            family, start = _slot(row['bid'])
            end_family, end = _slot(row['eid'])
            if family != origin_family or end_family != family or start != previous_end + 1 or end < start:
                break
            row['base'] = int(f'{family}{1:0{len(str(row["bid"])) - 2}d}')
            expected_sid, previous_end = sid + 1, end
    return rows


def _tier(count: int) -> int:
    return 32 if count > 16 else 16 if count > 8 else 8 if count > 4 else 4 if count > 1 else 1


def infer_member_merge_scopes(
    members: Iterable[dict[str, Any]], mountains: Iterable[dict[str, Any]],
) -> list[dict[str, Any]]:
    grids = _mountain_grids(mountains)
    by_guild = defaultdict(set)
    for row in members:
        region = _integer(row.get('region_id') or row.get('regionId'))
        union = str(row.get('union_id') or row.get('unionId') or '').strip()
        server = _integer(row.get('server_id') or row.get('serverId'))
        if region and region > 0 and union and server and len(str(server)) in (6, 7):
            by_guild[region, union].add(server)
    scopes = []
    for (region, union), servers in sorted(by_guild.items()):
        if not union.isascii() or not union.isdigit() or len(union) < 10:
            continue
        home = int(union[:7 if len(union) >= 11 else 6])
        homes = [row for row in grids if row['bid'] <= home <= row['eid']]
        if len(homes) != 1:
            continue
        mountain = homes[0]
        ids = {server for server in servers if len(str(server)) == len(str(home))}
        count = max(sum(start <= server <= start + 31 for server in ids) for start in range(home - 31, home + 1))
        if not count:
            continue
        size = _tier(count)
        while True:
            bid = mountain['base'] + (home - mountain['base']) // size * size
            eid = bid + size - 1
            observed = sorted(server for server in ids if bid <= server <= eid)
            smaller = _tier(len(observed))
            if smaller >= size:
                break
            size = smaller
        if not observed:
            continue
        covering = sorted((row for row in grids if row['sequence'] == mountain['sequence'] and row['bid'] <= eid and row['eid'] >= bid), key=lambda row: row['bid'])
        next_id, previous_end, valid = bid, None, True
        for row in covering:
            if row['bid'] > next_id or (previous_end is not None and row['bid'] <= previous_end):
                valid = False
                break
            next_id, previous_end = max(next_id, row['eid'] + 1), row['eid']
        if not valid or next_id <= eid:
            continue
        scopes.append(dict(regionId=region, unionId=union, bid=bid, eid=eid,
                           mergeSize=size, observedServerIds=observed,
                           observedServerCount=len(observed)))
    return scopes


def record_member_merge_observations(
    conn: sqlite3.Connection, members: Iterable[dict[str, Any]], *,
    recorded_at: str, mountains: Iterable[dict[str, Any]],
    source_path: str = 'live-members', baseline_only: bool = False,
) -> list[dict[str, Any]]:
    timestamp = _valid_timestamp(recorded_at)
    if timestamp is None:
        raise ValueError('recorded_at must use YYYY-MM-DD HH:MM:SS')
    scopes = infer_member_merge_scopes(members, mountains)
    if not scopes:
        return []
    init_rating_merge_schema(conn)
    savepoint = _savepoint_name()
    conn.execute(f'savepoint {savepoint}')
    try:
        conn.execute('''create table if not exists rating_member_merge_baselines (
            bid integer not null, eid integer not null, region_id integer not null,
            observed_at text not null, last_observed_at text not null, source_path text not null,
            primary key (bid, eid))''')
        results = []
        # A batch may contain several guilds at different observed densities.
        # Seed the largest tier first; sparse siblings must not manufacture a
        # false transition on the following collection.
        for scope in sorted(scopes, key=lambda item: (-item['mergeSize'], item['bid'], item['unionId'])):
            bid, eid = scope['bid'], scope['eid']
            overlaps = conn.execute('''select bid,eid,region_id,last_observed_at
                from rating_member_merge_baselines where bid <= ? and eid >= ?''', (eid, bid)).fetchall()
            larger = [row for row in overlaps if row[0] <= bid and row[1] >= eid]
            if larger:
                if not baseline_only:
                    for row in larger:
                        conn.execute('''update rating_member_merge_baselines
                            set last_observed_at=max(last_observed_at,?) where bid=? and eid=?''',
                            (timestamp, row[0], row[1]))
                results.append({**scope, 'status': 'same_or_smaller_tier'})
                # Only the observation watermark advances. A late alias must
                # not move the epoch time or the stale-rating boundary.
                continue
            if any(row[3] >= timestamp for row in overlaps):
                results.append({**scope, 'status': 'ignored', 'reason': 'stale_observation'})
                continue
            included = [row for row in overlaps if bid <= row[0] and row[1] <= eid]
            if included and baseline_only:
                results.append({**scope, 'status': 'existing_baseline'})
                continue
            conn.execute('''insert into rating_member_merge_baselines
                (bid,eid,region_id,observed_at,last_observed_at,source_path) values (?,?,?,?,?,?)''',
                (bid, eid, scope['regionId'], timestamp, timestamp, source_path))
            status = 'baseline'
            if included and not baseline_only:
                new_ids = tuple(range(bid, eid + 1))
                old_ids = tuple(sorted({server for row in included for server in range(row[0], row[1] + 1)}))
                evidence_source = f'member-observation:{source_path}#{scope["unionId"]}#observed={scope["observedServerCount"]}'
                key = _event_key(region_id=scope['regionId'], recorded_at=timestamp,
                                 old_server_ids=old_ids, new_server_ids=new_ids,
                                 source_path=evidence_source)
                conn.execute('''insert or ignore into rating_merge_events
                    (event_key,region_id,recorded_at,old_server_ids_json,new_server_ids_json,merge_size,source_path)
                    values (?,?,?,?,?,?,?)''', (key, scope['regionId'], timestamp,
                    json.dumps(old_ids), json.dumps(new_ids), scope['mergeSize'], evidence_source))
                # Do not invalidate an entire routing region: it can contain
                # several independent live groups. The inferred block covers
                # unobserved slots as well as every guild within this group.
                conn.executemany('''insert or ignore into rating_merge_server_invalidations
                    (server_id,invalidated_at,event_key) values (?,?,?)''',
                    ((server, timestamp, key) for server in new_ids))
                status = 'upgrade'
            results.append({**scope, 'status': status})
        conn.execute(f'release savepoint {savepoint}')
        return results
    except Exception:
        conn.execute(f'rollback to savepoint {savepoint}')
        conn.execute(f'release savepoint {savepoint}')
        raise


def observe_collected_member_merges(
    conn: sqlite3.Connection, members: list[dict[str, Any]],
    successful_unions: list[dict[str, Any]], *, recorded_at: str,
) -> list[dict[str, Any]]:
    """Only complete real rosters participate; attribute-only retries do not."""
    mountains = load_member_merge_mountains()
    completed = {(_integer(row.get('region_id') or row.get('regionId')),
                  str(row.get('union_id') or row.get('unionId') or '').strip())
                 for row in successful_unions}
    eligible = [row for row in members if (
        _integer(row.get('region_id') or row.get('regionId')),
        str(row.get('union_id') or row.get('unionId') or '').strip(),
    ) in completed and str(row.get('player_id') or row.get('playerId') or '').strip()]
    # The previous successful roster is valid seed evidence for installations
    # that predate these baselines. It seeds only; it never creates an event.
    for region, union in sorted(completed, key=lambda item: (item[0] or 0, item[1])):
        if region is None or region <= 0 or not union:
            continue
        prior = conn.execute('''select max(recorded_at) from member_union_collection_runs
            where region_id=? and union_id=? and recorded_at<?''', (region, union, recorded_at)).fetchone()[0]
        if not prior:
            continue
        roster = [dict(region_id=region, union_id=union, server_id=row[0]) for row in conn.execute(
            '''select server_id from member_union_status where region_id=? and union_id=?
               and last_seen_at=? and departed_at is null''', (region, union, prior))]
        record_member_merge_observations(conn, roster, recorded_at=prior, mountains=mountains,
                                         source_path='previous-successful-roster', baseline_only=True)
    return record_member_merge_observations(conn, eligible, recorded_at=recorded_at, mountains=mountains)
