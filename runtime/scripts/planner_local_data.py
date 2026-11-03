"""Fail-closed, read-only site inventory. No collectors, network or model defaults."""
from __future__ import annotations

import datetime as dt
import hashlib
import json
import re
import sqlite3
import time
from contextlib import closing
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
    if not isinstance(scope, dict) or set(scope) != {
        'target', 'asOfDay', 'ratingMonth', 'catalogVersion', 'scopeKey',
        'physicalBounds', 'sourceRegionIds', 'guilds', 'currentQuota', 'populationEvidence', 'issues',
    }:
        raise ValueError('planner_invalid_input')
    day = scope['asOfDay']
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
    return [dict(row) for row in conn.execute(f'''SELECT player_id,server_id,region_id,union_id,last_power,last_seen_at
        FROM member_union_status WHERE region_id IN ({marks}) AND union_id=? AND departed_at IS NULL
        ORDER BY player_id,region_id''', [*region_ids, union_id])]


def audit_scope(db_path: Path, scope: dict, evidence_root: Path, *, timeout_seconds: float = 28.0) -> dict:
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
    days, version_rows, seen = [], [], set()
    with closing(open_readonly(db_path)) as conn:
        deadline(conn, timeout_seconds)
        required = {'member_union_status', 'member_daily_history', 'member_union_collection_runs',
                    'member_monthly_ratings', 'member_rating_observations'}
        if not required <= tables(conn):
            raise sqlite3.OperationalError('planner_schema_unsupported')
        rated = query_monthly_rated_members(conn, scope['ratingMonth'])
        # The shared reader applies merge cutoffs. This stricter consumer also
        # refuses labels/imports that do not identify direct game evidence.
        for row in conn.execute('''SELECT region_id,union_id,player_id FROM member_monthly_ratings
            WHERE rating_month=? AND (source IS NULL OR source NOT IN ('full-member','game'))''', (scope['ratingMonth'],)):
            rated.pop((row[0], row[1], row[2]), None)
        for guild in guilds:
            ids, union = guild['sourceRegionIds'], guild['unionId']
            if not ids:
                block('pool_incomplete')
                continue
            marks = ','.join('?' for _ in ids)
            run = conn.execute(f'''SELECT recorded_at,member_count FROM member_union_collection_runs
                WHERE region_id IN ({marks}) AND union_id=? ORDER BY recorded_at DESC LIMIT 1''', [*ids, union]).fetchone()
            members = active_members(conn, ids, union)
            version_rows.append([guild, tuple(run) if run else None, members])
            if run:
                days.append(timestamp(run['recorded_at']).date().isoformat())
            current = (guild['queriedAt'] is not None and
                       timestamp(guild['queriedAt']).date().isoformat() == scope['asOfDay'])
            if not current or not run or timestamp(run['recorded_at']).date().isoformat() != scope['asOfDay']:
                block('stale_snapshot')
            complete = (guild['disposition'] == 'active' and current and run is not None
                        and guild['expectedMembers'] is not None and len(members) == guild['expectedMembers']
                        and run['member_count'] == len(members)
                        and timestamp(run['recorded_at']).date().isoformat() == scope['asOfDay'])
            if not complete:
                block('pool_incomplete')
                if guild['disposition'] == 'active' and guild['expectedMembers'] is not None and len(members) != guild['expectedMembers']:
                    block('roster_mismatch')
            else:
                counts['completeGuilds'] += 1
            counts['activeMembers'] += len(members)
            if union == scope['target']['unionId']:
                counts['ownMembers'] += len(members)
            for member in members:
                player = member['player_id']
                key = (member['region_id'], union, player)
                if player in seen:
                    block('roster_mismatch')
                seen.add(player)
                daily = conn.execute('SELECT * FROM member_daily_history WHERE player_id=? AND recorded_day=?',
                                     (player, scope['asOfDay'])).fetchone()
                last_day = timestamp(member['last_seen_at']).date().isoformat()
                days.append(last_day)
                if last_day != scope['asOfDay'] or daily is None:
                    block('stale_snapshot')
                power = member['last_power']
                if (not isinstance(power, str) or not re.fullmatch(r'0|[1-9][0-9]*', power)
                        or player == '' or not integer(member['server_id'], 1) or not bounds
                        or not bounds['bid'] <= member['server_id'] <= bounds['eid']
                        or daily is None or daily['fight_power'] != power
                        or daily['region_id'] != member['region_id'] or daily['union_id'] != union
                        or daily['server_id'] != member['server_id']):
                    block('roster_mismatch')
                version_rows.append([dict(daily) if daily else None, rated.get(key)])
                if key in rated:
                    counts['ratedMembers'] += 1
                else:
                    block('rating_missing')
                    cutoff = get_rating_cutoff(conn, member['region_id'], scope['ratingMonth'], member['server_id'])
                    if cutoff:
                        block('rating_invalidated')
        conn.rollback()
    return {'schemaVersion': 1, 'dataDay': max(days, default=None), 'snapshotVersion': digest([scope, version_rows]),
            'dataState': 'blocked' if issues else 'ready', 'counts': counts, 'issues': list(issues.values())}


def summary_inventory(db_path: Path) -> dict:
    with closing(open_readonly(db_path)) as conn:
        deadline(conn, 28)
        rows = conn.execute('SELECT count(*),count(distinct player_id),min(recorded_day),max(recorded_day) FROM member_daily_history').fetchone()
        months = [dict(row) for row in conn.execute('SELECT rating_month,count(*) AS count FROM member_monthly_ratings GROUP BY rating_month ORDER BY rating_month')]
        return {'reportKind': 'inventory-audit', 'dailyRows': rows[0], 'distinctPlayers': rows[1],
                'firstDay': rows[2], 'lastDay': rows[3], 'ratingMonths': months}
