"""Fail-closed, read-only site inventory. No collectors, network or model defaults."""
from __future__ import annotations

import datetime as dt
import hashlib
import gzip
import json
import re
import sqlite3
import time
import sys
import argparse
from contextlib import closing
from collections import Counter
from pathlib import Path

from history_db import query_monthly_rated_members
from rating_merge_epochs import get_rating_cutoff

SHANGHAI = dt.timezone(dt.timedelta(hours=8))
MESSAGES = {
    'stale_snapshot': '所选范围缺少当天完整快照',
    'scope_unresolved': '实际服范围尚无法唯一确认',
    'pool_incomplete': '已知妖盟目录或成员列表尚不完整',
    'roster_mismatch': '成员、战力或实测来源存在缺失或冲突',
    'rating_missing': '缺少当月真实游戏评级',
    'rating_invalidated': '部分评级已因合区失效',
    'quota_unknown': '当前四档名额尚未确认',
    'snapshot_changed': '读取期间数据版本发生变化',
    'rating_model_unavailable': '共享区域没有足够的实采至尊样本',
}


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True,
                                     separators=(',', ':')).encode()).hexdigest()


def integer(value, minimum=0):
    return isinstance(value, int) and not isinstance(value, bool) and value >= minimum


def timestamp(value):
    if not isinstance(value, str):
        raise ValueError('planner_invalid_input')
    result = dt.datetime.fromisoformat(value)
    return result.replace(tzinfo=SHANGHAI) if result.tzinfo is None else result.astimezone(SHANGHAI)


def validate_scope(scope):
    if not isinstance(scope, dict) or set(scope) - {'referenceGuilds'} != {
        'target', 'asOfDay', 'ratingMonth', 'catalogVersion', 'scopeKey',
        'physicalBounds', 'sourceRegionIds', 'guilds', 'currentQuota', 'populationEvidence', 'issues',
    }:
        raise ValueError('planner_invalid_input')
    day = scope['asOfDay']
    reference = scope.get('referenceGuilds', [])
    if (not isinstance(reference, list) or len(reference) > 1000
            or any(not isinstance(r, list) or len(r) != 3 or not valid_id(r[0])
                   or not integer(r[1], 1) or not integer(r[2], r[1]) for r in reference)
            or len({r[0] for r in reference}) != len(reference)):
        raise ValueError('planner_invalid_input')
    if not isinstance(day, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', day):
        raise ValueError('planner_invalid_input')
    dt.date.fromisoformat(day)
    if scope['ratingMonth'] != day[:7]:
        raise ValueError('planner_invalid_input')
    target = scope['target']
    if (not isinstance(target, dict) or set(target) != {'regionId', 'unionId'}
            or not integer(target['regionId'], 1) or not valid_id(target['unionId'])):
        raise ValueError('planner_invalid_input')
    if any(not isinstance(scope[key], str) or not 1 <= len(scope[key]) <= 256
           for key in ('catalogVersion', 'scopeKey')):
        raise ValueError('planner_invalid_input')
    def regions(value):
        return isinstance(value, list) and len(value) <= 500 and all(integer(x, 1) for x in value) and len(set(value)) == len(value)
    if not regions(scope['sourceRegionIds']):
        raise ValueError('planner_invalid_input')
    bounds = scope['physicalBounds']
    if bounds is not None and (not isinstance(bounds, dict)
            or set(bounds) != {'sequenceKey', 'bid', 'eid'}
            or not isinstance(bounds['sequenceKey'], str) or not bounds['sequenceKey']
            or not integer(bounds['bid'], 1) or not integer(bounds['eid'], bounds['bid'])):
        raise ValueError('planner_invalid_input')
    guilds = scope['guilds']
    if not isinstance(guilds, list) or len(guilds) > 1000:
        raise ValueError('planner_invalid_input')
    for guild in guilds:
        if (not isinstance(guild, dict) or set(guild) != {'unionId', 'sourceRegionIds', 'homeServerId',
                'expectedMembers', 'disposition', 'queriedAt'} or not valid_id(guild['unionId'])
                or not regions(guild['sourceRegionIds'])
                or not set(guild['sourceRegionIds']) <= set(scope['sourceRegionIds'])
                or guild['disposition'] not in ('active', 'failed', 'unavailable')
                or (guild['expectedMembers'] is not None and not integer(guild['expectedMembers']))
                or (guild['homeServerId'] is not None and not integer(guild['homeServerId'], 1))):
            raise ValueError('planner_invalid_input')
        if guild['queriedAt'] is not None:
            timestamp(guild['queriedAt'])
    quota = scope['currentQuota']
    if quota is not None and (not isinstance(quota, list) or len(quota) != 4 or not all(integer(x) for x in quota)):
        raise ValueError('planner_invalid_input')
    if scope['populationEvidence'] not in ('known-catalog-only', 'game-total-confirmed', 'unresolved'):
        raise ValueError('planner_invalid_input')
    if not isinstance(scope['issues'], list) or any(not isinstance(i, dict) or i.get('code') not in MESSAGES for i in scope['issues']):
        raise ValueError('planner_invalid_input')


def valid_id(value):
    return isinstance(value, str) and 0 < len(value) <= 128 and value == value.strip() and not any(ord(c) < 32 for c in value)


def open_readonly(db_path: Path) -> sqlite3.Connection:
    resolved = Path(db_path).resolve()
    if not resolved.is_file():
        raise FileNotFoundError('planner_database_unavailable')
    conn = sqlite3.connect(resolved.as_uri() + '?mode=ro', uri=True, timeout=3)
    try:
        conn.row_factory = sqlite3.Row
        conn.execute('PRAGMA query_only=ON')
        # Connection-local page cache, not a persisted DB setting. Keep the
        # shared segment's index pages across the bounded membership batches.
        conn.execute('PRAGMA cache_size=-32768')
        conn.execute('BEGIN')
        return conn
    except BaseException:
        conn.close()
        raise


def deadline(conn, seconds):
    end = time.monotonic() + seconds
    conn.set_progress_handler(lambda: int(time.monotonic() >= end), 1000)


def tables(conn):
    return {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def active_members(conn, region_ids, union_id):
    if not region_ids:
        return []
    marks = ','.join('?' for _ in region_ids)
    return [dict(row) for row in conn.execute(f'''SELECT player_id,server_id,region_id,union_id,player_name,last_power,last_seen_at
        FROM member_union_status WHERE region_id IN ({marks}) AND union_id=? AND departed_at IS NULL
        ORDER BY player_id,region_id''', [*region_ids, union_id])]


def classify_point(*, backfilled: bool, projected: bool, observed: bool) -> str:
    if backfilled:
        return 'backfill'
    if projected:
        return 'projection'
    return 'observed' if observed else 'unproven'


def eligible_growth_intervals(points: list[dict]) -> list[dict]:
    ordered = sorted(points, key=lambda p: (p['playerId'], timestamp(p['at'])))
    occurrences = Counter((p['playerId'], timestamp(p['at'])) for p in ordered)
    result = []
    for left, right in zip(ordered, ordered[1:]):
        if (occurrences[(left['playerId'], timestamp(left['at']))] != 1
                or occurrences[(right['playerId'], timestamp(right['at']))] != 1
                or left['playerId'] != right['playerId'] or left['source'] != 'observed'
                or right['source'] != 'observed' or left['scopeKey'] != right['scopeKey']):
            continue
        elapsed = (timestamp(right['at']) - timestamp(left['at'])).total_seconds()
        if any(not isinstance(p['power'], str) or not re.fullmatch(r'0|[1-9][0-9]*', p['power']) for p in (left, right)):
            raise ValueError('planner_invalid_power')
        delta = int(right['power']) - int(left['power'])
        if elapsed <= 0 or elapsed != int(elapsed) or delta < 0:
            continue
        result.append({'playerId': left['playerId'], 'startAt': left['at'], 'endAt': right['at'],
                       'startPower': left['power'], 'deltaPower': str(delta), 'elapsedSeconds': int(elapsed),
                       'scopeKey': left['scopeKey']})
    return result


def point_key(row):
    return (str(row['player_id']), timestamp(row['recorded_at']).isoformat(), row['fight_power'],
            row['region_id'], str(row['union_id']), row['server_id'])


def _collection_window(file, artifact, day):
    # Only the collector's compact roster receipts describe a batch. A file
    # timestamp, completion timestamp alone, or arbitrary full JSON does not.
    if not file.name.startswith('full_member_proof_') or artifact.get('mode') not in (
            'all-existing', 'only-pending-today', 'only-pending-levels'):
        return None
    try:
        start, end = timestamp(artifact.get('startedAt')), timestamp(artifact.get('completedAt'))
    except ValueError:
        return None
    if start.date().isoformat() == end.date().isoformat() == day and start <= end:
        return start, end, artifact['mode']
    return None


def observation_proofs(evidence_root, as_of_day, *, union_ids=None, batches=None):
    """Only fixed, bounded local artifact names; legacy rows lacking time abstain."""
    root = Path(evidence_root).resolve()
    if not root.is_dir():
        return set(), []
    proofs, versions, total = set(), [], 0
    stamp = as_of_day.replace('-', '')
    patterns = []
    for prefix in (f'full_member_data_{stamp}', f'full_member_proof_{stamp}'):
        patterns.extend([prefix + '*.json', prefix + '*.json.gz'])
    patterns.extend(['full_member_data_latest.json', 'full_member_data_latest.json.gz',
                     'full_member_proof_latest.json', 'full_member_proof_latest.json.gz'])
    files = sorted(
        set(file for pattern in patterns for file in root.glob(pattern)),
        key=lambda file: (0 if 'full_member_proof_' in file.name else 1, file.name),
    )
    # No recursive scan. Excess inventory cannot produce an implicit clean bill.
    if len(files) > 64:
        return set(), ['evidence-inventory-over-limit']
    for file in files:
        if not file.resolve().is_relative_to(root):
            raise ValueError('planner_evidence_unavailable')
        before = file.stat()
        limit = 32 * 1024 * 1024
        if before.st_size > limit:
            versions.append([file.name, 'oversize'])
            continue
        # ISIZE is the last gzip member's uncompressed size modulo 2^32.
        # Only use it to reject oversized payloads, never to relax the read cap.
        if file.suffix == '.gz' and before.st_size >= 18:
            with file.open('rb') as compressed:
                compressed.seek(-4, 2)
                if int.from_bytes(compressed.read(4), 'little') > limit:
                    versions.append([file.name, 'oversize'])
                    continue
        with (gzip.open(file, 'rb') if file.suffix == '.gz' else file.open('rb')) as stream:
            raw = stream.read(limit + 1)
        if len(raw) > limit:
            # Historical full payloads can exceed the per-file budget. They are
            # ignored individually (compact proof sidecars carry the same
            # observations) instead of vetoing every other proof file.
            versions.append([file.name, 'oversize'])
            continue
        if total + len(raw) > 64 * 1024 * 1024:
            versions.append([file.name, 'total-over-limit'])
            break
        total += len(raw)
        after = file.stat()
        if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
            raise ValueError('planner_snapshot_changed')
        versions.append([file.name, hashlib.sha256(raw).hexdigest()])
        artifact = json.loads(raw)
        if not isinstance(artifact, dict) or artifact.get('status') not in ('complete', 'partial'):
            continue
        window = _collection_window(file, artifact, as_of_day) if batches is not None else None
        groups = {}
        for row in artifact.get('members', []):
            if not isinstance(row, dict) or not row.get('recorded_at'):
                continue
            if union_ids is not None and str(row.get('union_id')) not in union_ids:
                continue
            try:
                key = point_key(row)
                if isinstance(key[2], str) and re.fullmatch(r'0|[1-9][0-9]*', key[2]):
                    proofs.add(key)
                    if window and integer(key[3], 1) and integer(key[5], 1):
                        groups.setdefault((key[3], key[4]), []).append(key)
            except (KeyError, ValueError, TypeError):
                continue
        if window:
            # The dated receipt and its latest copy are often identical.
            batches[versions[-1][1]] = (*window, groups)
    return proofs, versions


def confirmed_batch_points(conn, day, batches):
    """Link observation time to the later DB commit only for a whole, unique roster."""
    retries = [(start, end) for start, end, mode, _ in batches.values() if mode.startswith('only-pending-')]
    has_attrs = bool(retries) and 'member_latest_attributes' in tables(conn)
    for start, end, mode, groups in batches.values():
        if mode == 'only-pending-levels':
            continue
        for (region, union), observations in groups.items():
            times = {point[1] for point in observations}
            if len(times) != 1:
                continue
            observed = timestamp(next(iter(times)))
            if not start <= observed <= end:
                continue
            runs = conn.execute('''SELECT recorded_at,member_count FROM member_union_collection_runs
                WHERE region_id=? AND union_id=? AND recorded_at BETWEEN ? AND ? LIMIT 2''',
                (region, union, start.strftime('%Y-%m-%d %H:%M:%S'), end.strftime('%Y-%m-%d %H:%M:%S'))).fetchall()
            if len(runs) != 1 or runs[0]['member_count'] != len(observations):
                continue
            written = timestamp(runs[0]['recorded_at'])
            if not observed <= written <= end:
                continue
            roster = active_members(conn, [region], union)
            expected = {(m['player_id'], observed.isoformat(), m['last_power'], region, union, m['server_id'])
                        for m in roster if timestamp(m['last_seen_at']) == written}
            if len(roster) != len(observations) or len(expected) != len(roster) or expected != set(observations):
                continue
            for row in conn.execute('''SELECT player_id,recorded_at,fight_power,region_id,union_id,server_id
                    FROM member_daily_history WHERE region_id=? AND union_id=? AND recorded_day=?''',
                    (region, union, day)):
                key = point_key(row)
                if (key[0], observed.isoformat(), *key[2:]) not in expected:
                    continue
                daily = timestamp(row['recorded_at'])
                if daily == written:
                    yield key
                elif (has_attrs and daily > written and any(end < a <= daily <= b for a,b in retries)
                      and conn.execute('''SELECT 1 FROM member_latest_attributes WHERE player_id=? AND region_id=?
                            AND union_id=? AND server_id=? AND updated_at=?''',
                            (key[0], region, union, key[5], row['recorded_at'])).fetchone()):
                    # Attribute-only retries re-stamp the daily row but are not
                    # new roster/power observations. Require the matching write.
                    yield key


def derived_keys(conn, table, day_column, day, player_ids):
    if table not in tables(conn):
        return set()
    columns = {row[1]: row for row in conn.execute(f'PRAGMA table_info({table})')}
    if not {'player_id', day_column} <= columns.keys():
        raise sqlite3.OperationalError('planner_schema_unsupported')
    # Projection audit uses PK (migration_id, player_id). Enumerate the leading
    # keys from the audit index itself, never assume every run has metadata.
    # Older/nullable schemas must still match records with no migration id.
    migration = columns.get('migration_id')
    by_run = ''
    if migration and migration[3] and migration[5] == 1:
        # Seek to the next distinct run on the composite primary key rather
        # than scanning every historical player for every 800-member batch.
        by_run = f''' AND migration_id IN (
            WITH RECURSIVE runs(id) AS (
              SELECT min(migration_id) FROM {table}
              UNION ALL
              SELECT (SELECT min(migration_id) FROM {table} WHERE migration_id > runs.id)
              FROM runs WHERE id IS NOT NULL
            ) SELECT id FROM runs WHERE id IS NOT NULL)'''
    matches = set()
    for i in range(0, len(player_ids), 800):
        batch = player_ids[i:i+800]
        marks = ','.join('?' for _ in batch)
        matches.update((r[0], r[1]) for r in conn.execute(
            f'SELECT player_id,{day_column} FROM {table} WHERE {day_column}=? AND player_id IN ({marks}){by_run}',
            [day, *batch]))
    return matches


def growth_hints(conn, as_of, members):
    """Median simple monthly growth from at least two clean lookbacks.

    Sensitivity only unless a separate, approved out-of-time evaluation passes.
    """
    ids = [m['playerId'] for m in members]
    current = {m['playerId']: m for m in members}
    samples = {mid: [] for mid in ids}
    for days in (7, 14, 30):
        day = (dt.date.fromisoformat(as_of) - dt.timedelta(days=days)).isoformat()
        excluded = derived_keys(conn, 'member_daily_backfill_provenance', 'recorded_day', day, ids)
        excluded |= derived_keys(conn, 'member_daily_projection_audit', 'target_day', day, ids)
        for i in range(0, len(ids), 800):
            batch = ids[i:i+800]
            marks = ','.join('?' for _ in batch)
            for mid, region, server, at, power in conn.execute(
                    f'''SELECT player_id,region_id,server_id,recorded_at,fight_power FROM member_daily_history
                        WHERE player_id IN ({marks}) AND recorded_day=?''', [*batch, day]):
                m = current[mid]
                if ((mid, day) in excluded or region != m['regionId'] or server != m['serverId']
                        or not str(at).startswith(day) or not str(power).isdigit() or int(power) <= 0):
                    continue
                change = (int(m['power']) - int(power)) * 300000 // (int(power) * days)
                if 0 <= change <= 10000:
                    samples[mid].append(change)
    for mid, values in samples.items():
        if len(values) >= 2:
            current[mid]['growthBps'] = sorted(values)[1] if len(values) == 3 else sum(values) // 2


def had_invalidated_game_rating(conn, aliases, union, player, month, server):
    existing = tables(conn)
    for region in aliases:
        cutoff = get_rating_cutoff(conn, region, month, server)
        if not cutoff:
            continue
        old = list(conn.execute('''SELECT first_success_at FROM member_monthly_ratings
            WHERE rating_month=? AND region_id=? AND union_id=? AND player_id=? AND source IN ('full-member','game')''',
            (month, region, union, player)))
        old.extend(conn.execute('''SELECT recorded_at FROM member_rating_observations
            WHERE region_id=? AND union_id=? AND player_id=?''', (region, union, player)))
        if 'member_monthly_ratings_merge_archive' in existing:
            old.extend(conn.execute('''SELECT first_success_at FROM member_monthly_ratings_merge_archive
                WHERE rating_month=? AND region_id=? AND union_id=? AND player_id=? AND source IN ('full-member','game')''',
                (month, region, union, player)))
        if any(timestamp(row[0]).strftime('%Y-%m') == month and timestamp(row[0]) < timestamp(cutoff) for row in old):
            return True
    return False


def shared_supreme_estimate(powers, observed):
    """First 64-merge scenario: retain 7/15 to 1/2 of the actual shared sample."""
    if observed < 1 or observed > len(powers):
        return None
    ordered = sorted(powers, reverse=True)
    low = max(1, (observed * 7 + 7) // 15)
    middle = max(1, (observed * 29 + 30) // 60)
    high = (observed + 1) // 2
    return dict(observed=observed, low=low, middle=middle, high=high,
                lowerPower=str(ordered[high-1]), power=str(ordered[middle-1]), upperPower=str(ordered[low-1]))


def shared_reference(conn, scope, proofs):
    # Extra guilds provide anonymous statistics only; they are not recruits.
    day, month = scope['asOfDay'], scope['ratingMonth']
    bounds = {union: (bid, eid) for union, bid, eid in scope['referenceGuilds']}
    # Only a point in this proof set can survive the exact daily match below.
    wanted = {(region, union, player) for player, at, _, region, union, server in proofs
              if union in bounds and at.startswith(day) and integer(server, 1)
              and bounds[union][0] <= server <= bounds[union][1]}
    rates = query_monthly_rated_members(conn, month, required_keys=wanted)
    rows = {key: (rate, *bounds[key[1]]) for key, rate in rates.items() if rate in (3, 4)}
    # Match the roster gate: manual monthly rows are never rescued by observations.
    guilds = sorted({key[1] for key in rows})
    for i in range(0, len(guilds), 400):
        batch = guilds[i:i+400]
        marks = ','.join('?' for _ in batch)
        for record in conn.execute(f"""SELECT region_id,union_id,player_id FROM member_monthly_ratings
                WHERE rating_month=? AND union_id IN ({marks}) AND (source IS NULL OR source NOT IN ('full-member','game'))""",
                                   [month, *batch]):
            rows.pop((record[0], str(record[1]), str(record[2])), None)
    players = sorted({key[2] for key in rows})
    excluded = derived_keys(conn, 'member_daily_backfill_provenance', 'recorded_day', day, players)
    excluded |= derived_keys(conn, 'member_daily_projection_audit', 'target_day', day, players)
    sample, ambiguous = {}, set()
    for i in range(0, len(players), 700):
        batch = players[i:i+700]
        marks = ','.join('?' for _ in batch)
        for row in conn.execute(f'''SELECT player_id,recorded_at,fight_power,region_id,union_id,server_id
                FROM member_daily_history WHERE recorded_day=? AND player_id IN ({marks})''', [day,*batch]):
            player = str(row['player_id'])
            matched = rows.get((row['region_id'], str(row['union_id']), player))
            if (not matched or (player, day) in excluded or not integer(row['server_id'], 1)
                    or not matched[1] <= row['server_id'] <= matched[2]
                    or not re.fullmatch(r'[1-9][0-9]{0,79}', str(row['fight_power']))
                    or point_key(row) not in proofs):
                continue
            value = matched[0], int(row['fight_power'])
            if player in sample and sample[player] != value:
                ambiguous.add(player)
            sample[player] = value
    values = [value for player, value in sample.items() if player not in ambiguous]
    return shared_supreme_estimate([power for _, power in values], sum(rate == 4 for rate, _ in values))


def audit_scope(db_path: Path, scope: dict, evidence_root: Path, *, timeout_seconds: float = 28.0,
                include_snapshot: bool = False) -> dict:
    validate_scope(scope)
    counts = dict(expectedGuilds=None, completeGuilds=0, activeMembers=0, ratedMembers=0,
                  ownMembers=0, backfillPoints=0, projectedPoints=0, unprovenPoints=0)
    issues = {i['code']: {'code': i['code'], 'message': MESSAGES[i['code']]} for i in scope['issues']}
    def block(code):
        issues[code] = {'code': code, 'message': MESSAGES[code]}
    guilds, bounds = scope['guilds'], scope['physicalBounds']
    if not bounds or not scope['sourceRegionIds']:
        block('scope_unresolved')
    if not guilds or scope['populationEvidence'] == 'unresolved':
        block('pool_incomplete')
    else:
        counts['expectedGuilds'] = len(guilds)
    if scope['currentQuota'] is None:
        block('quota_unknown')
    if not any(g['unionId'] == scope['target']['unionId'] for g in guilds):
        block('pool_incomplete')
    days, version_rows, seen, snapshot_rows = [], [], set(), []
    missing, reserved_own = 0, 0
    reserved_tiers = [0]*5
    batches = {}
    estimate = None
    try:
        proofs, proof_versions = observation_proofs(evidence_root, scope['asOfDay'], batches=batches,
                                                   union_ids={g['unionId'] for g in guilds} |
                                                   {r[0] for r in scope.get('referenceGuilds', [])}) if guilds else (set(), [])
    except ValueError as error:
        if str(error) != 'planner_snapshot_changed':
            raise
        proofs, proof_versions = set(), ['snapshot_changed']
        batches.clear()
        block('snapshot_changed')
    with closing(open_readonly(db_path)) as conn:
        deadline(conn, timeout_seconds)
        required = {'member_union_status', 'member_daily_history', 'member_union_collection_runs',
                    'member_monthly_ratings', 'member_rating_observations'}
        if not required <= tables(conn):
            raise sqlite3.OperationalError('planner_schema_unsupported')
        proofs.update(confirmed_batch_points(conn, scope['asOfDay'], batches))
        batches.clear()
        rosters = [active_members(conn, g['sourceRegionIds'], g['unionId'])
                   if g['disposition'] != 'unavailable' else [] for g in guilds]
        players = [m['player_id'] for members in rosters for m in members]
        backfilled = derived_keys(conn, 'member_daily_backfill_provenance', 'recorded_day', scope['asOfDay'], players)
        projected = derived_keys(conn, 'member_daily_projection_audit', 'target_day', scope['asOfDay'], players)
        for guild, members in zip(guilds, rosters):
            ids, union = guild['sourceRegionIds'], guild['unionId']
            own = union == scope['target']['unionId']
            expected = guild['expectedMembers']
            if guild['disposition'] == 'unavailable' and not own and expected is not None:
                # Missing counts are informational, never a minimum coverage threshold.
                missing += expected
                continue
            if not ids:
                block('pool_incomplete')
                continue
            marks = ','.join('?' for _ in ids)
            rated = query_monthly_rated_members(conn, scope['ratingMonth'], union_id=union)
            # Keep the game-only rule even when an observation could rescue a manual row.
            for row in conn.execute('''SELECT region_id,union_id,player_id FROM member_monthly_ratings
                WHERE rating_month=? AND union_id=? AND (source IS NULL OR source NOT IN ('full-member','game'))''',
                (scope['ratingMonth'], union)):
                rated.pop((row[0], row[1], row[2]), None)
            run = conn.execute(f'''SELECT recorded_at,member_count FROM member_union_collection_runs
                WHERE region_id IN ({marks}) AND union_id=? ORDER BY recorded_at DESC LIMIT 1''', [*ids, union]).fetchone()
            version_rows.append([guild, tuple(run) if run else None, members])
            if run:
                days.append(timestamp(run['recorded_at']).date().isoformat())
            current = (guild['queriedAt'] is not None and
                       timestamp(guild['queriedAt']).date().isoformat() == scope['asOfDay'])
            if not current or not run or timestamp(run['recorded_at']).date().isoformat() != scope['asOfDay']:
                block('stale_snapshot')
            if (guild['disposition'] != 'active' or expected is None or not current or not run
                    or not integer(run['member_count']) or timestamp(run['recorded_at']).date().isoformat() != scope['asOfDay']):
                block('pool_incomplete')
                continue
            start = len(snapshot_rows)
            skipped = set()
            counts['activeMembers'] += len(members)
            if own:
                counts['ownMembers'] += len(members)
            for member in members:
                player = member['player_id']
                if player in seen:
                    block('roster_mismatch')
                seen.add(player)
                daily = conn.execute('SELECT * FROM member_daily_history WHERE player_id=? AND recorded_day=?',
                                     (player, scope['asOfDay'])).fetchone()
                last_day = timestamp(member['last_seen_at']).date().isoformat()
                days.append(last_day)
                candidate_rates = {rated[(alias, union, player)] for alias in ids if (alias, union, player) in rated}
                effective_rate = next(iter(candidate_rates)) if len(candidate_rates) == 1 else None
                if len(candidate_rates) > 1:
                    block('roster_mismatch')
                # Preserve only a current, identified occupant's actual grade.
                # No surrogate power, new actor or retirement candidate.
                known_seat = (own and effective_rate is not None and last_day == scope['asOfDay']
                              and integer(member['server_id'], 1) and bounds
                              and bounds['bid'] <= member['server_id'] <= bounds['eid'])
                if last_day < scope['asOfDay'] or daily is None:
                    if known_seat:
                        reserved_tiers[4-effective_rate] += 1
                    skipped.add('stale_snapshot')
                    version_rows.append(['missing-day', player, last_day])
                    continue
                if last_day != scope['asOfDay']:
                    block('stale_snapshot')
                power = member['last_power']
                if (player == '' or not integer(member['server_id'], 1) or not bounds
                        or not bounds['bid'] <= member['server_id'] <= bounds['eid']
                        or daily['region_id'] != member['region_id'] or daily['union_id'] != union
                        or daily['server_id'] != member['server_id']):
                    block('roster_mismatch')
                # The importer uses "0" for a missing measurement. This is
                # different from two conflicting positive observations.
                if power in (None, '', '0') or daily['fight_power'] in (None, '', '0'):
                    if known_seat:
                        reserved_tiers[4-effective_rate] += 1
                    counts['unprovenPoints'] += 1
                    skipped.add('roster_mismatch')
                    version_rows.append(['missing-power', dict(daily)])
                    continue
                if (not isinstance(power, str) or not re.fullmatch(r'[1-9][0-9]{0,79}', power)
                        or daily['fight_power'] != power):
                    block('roster_mismatch')
                version_rows.append([dict(daily), effective_rate])
                source_key = (player, scope['asOfDay'])
                source = classify_point(backfilled=source_key in backfilled, projected=source_key in projected,
                                        observed=point_key(daily) in proofs)
                version_rows.append(source)
                if source != 'observed':
                    counts[{'backfill': 'backfillPoints', 'projection': 'projectedPoints', 'unproven': 'unprovenPoints'}[source]] += 1
                    if known_seat:
                        reserved_tiers[4-effective_rate] += 1
                    # An unverified power is not a rankable observation. Exclude this
                    # member, not the rest of the roster; reserve home seats below.
                    skipped.add('roster_mismatch')
                    continue
                if effective_rate is not None:
                    counts['ratedMembers'] += 1
                    snapshot_rows.append({'playerId': player, 'regionId': member['region_id'],
                        'unionId': union, 'serverId': member['server_id'], 'name': str(member.get('player_name') or '')[:100],
                        'power': power, 'rate': effective_rate,
                        'own': union == scope['target']['unionId']})
                else:
                    skipped.add('rating_missing')
                    if had_invalidated_game_rating(conn, ids, union, player, scope['ratingMonth'], member['server_id']):
                        block('rating_invalidated')
            available = len(snapshot_rows) - start
            reported = max(run['member_count'], len(members))
            gap = max(expected, reported) - available
            missing += gap
            if not gap:
                counts['completeGuilds'] += 1
            if own:
                # A later full roster supersedes the earlier directory headcount.
                # Otherwise unknown occupants keep their seats and are not selectable.
                if timestamp(run['recorded_at']) <= timestamp(guild['queriedAt']):
                    reported = max(expected, reported)
                reserved_own = reported - available
                if not available:
                    # No target roster is different from a partial one.
                    block('pool_incomplete')
                    for code in sorted(skipped):
                        block(code)
        if any(reserved_tiers):
            version_rows.append(['reserved-tiers', reserved_tiers])
        if missing:
            counts.update(missingMembers=missing, reservedOwn=reserved_own)
            if not issues:
                counts.update(activeMembers=len(snapshot_rows), ownMembers=sum(m['own'] for m in snapshot_rows))
        if not issues and snapshot_rows:
            growth_hints(conn, scope['asOfDay'], snapshot_rows)
            version_rows.append(['growth-hints-v1', [m.get('growthBps') for m in snapshot_rows]])
            if 'referenceGuilds' in scope:
                estimate = shared_reference(conn, scope, proofs)
                if not estimate:
                    block('rating_model_unavailable')
                version_rows.append(['shared-64-v1', estimate])
        conn.rollback()
    audit = {'schemaVersion': 1, 'dataDay': max(days, default=None), 'snapshotVersion': digest([scope, version_rows, proof_versions]),
             'dataState': 'blocked' if issues else 'ready', 'counts': counts, 'issues': list(issues.values())}
    if not include_snapshot:
        return audit
    return {'audit': audit, 'snapshot': None if issues else {
        'asOfDay': scope['asOfDay'], 'ratingMonth': scope['ratingMonth'], 'scopeKey': scope['scopeKey'],
        'catalogVersion': scope['catalogVersion'], 'target': scope['target'],
        'currentQuota': scope['currentQuota'], 'populationEvidence': scope['populationEvidence'],
        'snapshotVersion': audit['snapshotVersion'], 'members': snapshot_rows,
        **({'reservedTiers': reserved_tiers} if any(reserved_tiers) else {}),
        **({'estimate': estimate} if estimate else {})}}


def simulation_roster(db_path, scope, evidence_root, *, include_analysis=True):
    """Read-only comparison, not admission planning. Never invent quotas or missing grades."""
    day, month = scope['asOfDay'], scope['ratingMonth']
    batches, proofs = {}, set()
    if include_analysis and scope.get('referenceGuilds'):
        proofs, _ = observation_proofs(evidence_root, day, batches=batches,
                                       union_ids={r[0] for r in scope['referenceGuilds']})
    members = {}
    ambiguous = set()
    with closing(open_readonly(db_path)) as conn:
        deadline(conn, 25)
        for guild in scope['guilds']:
            if guild['disposition'] != 'active':
                continue
            union = guild['unionId']
            for row in active_members(conn, guild['sourceRegionIds'], union):
                player = row['player_id']
                try:
                    seen = timestamp(row['last_seen_at']).date().isoformat()
                except ValueError:
                    continue
                if (seen != day or not valid_id(player) or not integer(row['server_id'], 1)
                        or not re.fullmatch(r'[1-9][0-9]{0,79}', row['last_power'] or '')):
                    continue
                if player in members:
                    ambiguous.add(player)
                    continue
                members[player] = dict(playerId=player, name=str(row['player_name'] or '')[:100],
                    regionId=row['region_id'], unionId=union, serverId=row['server_id'], power=row['last_power'])
        for player in ambiguous:
            del members[player]
        if not include_analysis:
            return {'day': day, 'members': list(members.values())}
        # Query attributes in batches, never one request per player. A player who
        # changed guild/server must not inherit fields from the previous roster.
        ids = sorted(members)
        tomorrow = (dt.date.fromisoformat(day) + dt.timedelta(days=1)).isoformat()
        for member in members.values():
            member.update(damageBuff=None, damageReduction=None, strongHeal=None, weakHeal=None)
        for i in range(0, len(ids), 500):
            batch = ids[i:i+500]
            marks = ','.join('?' for _ in batch)
            for row in conn.execute(f'''SELECT player_id,region_id,union_id,server_id,damage_buff,
                        damage_reduction,strong_heal,weak_heal FROM member_latest_attributes
                    WHERE player_id IN ({marks}) AND updated_at>=? AND updated_at<? AND COALESCE(last_error,'')='' ''',
                    [*batch, day, tomorrow]):
                member = members[row['player_id']]
                if (row['region_id'], row['union_id'], row['server_id']) == (
                        member['regionId'], member['unionId'], member['serverId']):
                    member.update(damageBuff=row['damage_buff'], damageReduction=row['damage_reduction'],
                                  strongHeal=row['strong_heal'], weakHeal=row['weak_heal'])
        wanted = {(m['regionId'], m['unionId'], p) for p, m in members.items()}
        ratings = query_monthly_rated_members(conn, month, required_keys=wanted)
        for guild in scope['guilds']:
            for row in conn.execute("""SELECT region_id,union_id,player_id FROM member_monthly_ratings
                    WHERE rating_month=? AND union_id=? AND (source IS NULL OR source NOT IN ('full-member','game'))""",
                    (month,guild['unionId'])):
                ratings.pop(tuple(row), None)
        for region, union, player in wanted:
            members[player]['rate'] = ratings.get((region,union,player))
        estimate = None
        if scope.get('referenceGuilds'):
            proofs.update(confirmed_batch_points(conn, day, batches))
            estimate = shared_reference(conn, scope, proofs)
        return {'day':day,'members':list(members.values()),'estimate':estimate}


def summary_inventory(db_path: Path) -> dict:
    with closing(open_readonly(db_path)) as conn:
        deadline(conn, 28)
        rows = conn.execute('SELECT count(*),count(distinct player_id),min(recorded_day),max(recorded_day) FROM member_daily_history').fetchone()
        months = [dict(row) for row in conn.execute('SELECT rating_month,count(*) AS count FROM member_monthly_ratings GROUP BY rating_month ORDER BY rating_month')]
        derived = {}
        for table, column in [('member_daily_backfill_provenance', 'recorded_day'),
                              ('member_daily_projection_audit', 'target_day')]:
            derived[table] = conn.execute(f'SELECT count(*) FROM (SELECT DISTINCT player_id,{column} FROM {table})').fetchone()[0] if table in tables(conn) else None
        return {'reportKind': 'inventory-audit', 'dailyRows': rows[0], 'distinctPlayers': rows[1],
                'firstDay': rows[2], 'lastDay': rows[3], 'ratingMonths': months, 'derivedPoints': derived}


def strict_pairs(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('planner_invalid_input')
        result[key] = value
    return result


def reject_constant(value):
    raise ValueError('planner_invalid_input')


class SafeParser(argparse.ArgumentParser):
    def error(self, message):
        raise ValueError('planner_invalid_input')


def main(argv: list[str] | None = None) -> int:
    def emit(kind, value):
        print(json.dumps({'type': kind, 'value' if kind == 'result' else 'code': value},
                         ensure_ascii=True, allow_nan=False, separators=(',', ':')), flush=True)
    try:
        parser = SafeParser(add_help=False)
        parser.add_argument('operation', choices=('summary', 'scope-audit', 'scope-snapshot', 'scope-simulation', 'scope-candidates'))
        parser.add_argument('--db', required=True)
        parser.add_argument('--evidence-root')
        args = parser.parse_args(argv)
        request = None
        if args.operation != 'summary':
            if not args.evidence_root:
                raise ValueError('planner_invalid_input')
            raw = sys.stdin.buffer.read(65537)
            if len(raw) > 65536:
                raise ValueError('planner_invalid_input')
            request = json.loads(raw, object_pairs_hook=strict_pairs, parse_constant=reject_constant)
            if (not isinstance(request, dict) or set(request) != {'schemaVersion', 'operation', 'scope'}
                    or type(request['schemaVersion']) is not int or request['schemaVersion'] != 1
                    or request['operation'] != args.operation):
                raise ValueError('planner_invalid_input')
            validate_scope(request['scope'])
    except (ValueError, TypeError, KeyError, UnicodeError):
        emit('error', 'planner_invalid_input')
        return 2
    try:
        if sys.version_info < (3, 12):
            raise RuntimeError('planner_python_unavailable')
        if args.operation == 'summary':
            result = summary_inventory(Path(args.db))
        elif args.operation in ('scope-simulation', 'scope-candidates'):
            result = simulation_roster(Path(args.db), request['scope'], Path(args.evidence_root),
                                       include_analysis=args.operation == 'scope-simulation')
        else:
            result = audit_scope(Path(args.db), request['scope'], Path(args.evidence_root),
                                 include_snapshot=args.operation == 'scope-snapshot')
        emit('result', result)
        return 0
    except sqlite3.OperationalError as exc:
        # The read-only connection's progress handler interrupts long queries
        # before the outer process deadline. Report both as the same timeout.
        timed_out = getattr(exc, 'sqlite_errorcode', None) == sqlite3.SQLITE_INTERRUPT
        emit('error', 'planner_timeout' if timed_out else 'planner_unavailable')
        return 1
    except Exception:
        emit('error', 'planner_unavailable')
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
