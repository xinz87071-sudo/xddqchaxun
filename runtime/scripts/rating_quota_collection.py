"""Offline validation and storage of game-observed guild rating caps."""
from __future__ import annotations

import datetime as dt
import gzip
import json
import os
from pathlib import Path
import re
import sqlite3
import tempfile
from account_task_lock import storage_lock

from rating_quota_values import collected_grade_values, reject_constant, strict_pairs, timestamp
from rating_merge_epochs import get_rating_cutoff


# Daily collection produces several ordinary snapshots (including partial
# runs), not a single cumulative file. Keep the per-file and file count
# limits, with enough total headroom for a full month of these snapshots.
MAX_QUOTA_INVENTORY_BYTES = 256 * 1024**2


def quota_observation(region_id, union_id, home, member_count, grades, observed_at, method,
                      *, retain_invalid=False):
    if (type(region_id) is not int or region_id <= 0 or type(home) is not int or home <= 0
            or not re.fullmatch(r'[1-9][0-9]{0,31}', str(union_id))
            or method not in ('union_list_exact', 'union_detail_sum')):
        return None
    try:
        observed_at = timestamp(observed_at).isoformat()
    except (ValueError, OverflowError):
        return None
    row = dict(status='success', union_id=str(union_id), server_id=home,
               source_region_id=region_id, member_count=member_count, grade_list=grades,
               queried_at=observed_at, query_method=method)
    values = collected_grade_values(row)
    if values is None:
        if not retain_invalid:
            return None
        # An exact successful response with absent/invalid caps is newer
        # evidence, not permission to reuse stale caps. Persist only a bounded
        # negative marker, never arbitrary response fields or invented limits.
        row.update(grade_list=[], member_count=member_count if type(member_count) is int else None,
                   quota_error='incomplete_or_invalid_grade_list')
        return row
    limits, current = values
    row['grade_list'] = [dict(rate=rate, current=count, limit=cap)
                         for rate, count, cap in zip((4, 3, 2, 1), current, limits)]
    row['member_count'] = int(member_count)
    return row


def save_quota_observations(outputs, rows):
    """Merge observations into one bounded daily sidecar, never the main pool."""
    groups = {}
    for row in rows:
        if row is not None:
            groups.setdefault(timestamp(row['queried_at']).strftime('%Y%m%d'), []).append(row)
    if not groups:
        return
    root = Path(outputs) / 'full_union_pool'
    root.mkdir(parents=True, exist_ok=True)
    if root.is_symlink():
        raise ValueError('quota_artifact_path_invalid')
    for day, batch in groups.items():
        path = root / f'full_union_data_{day}_rating_quota.json'
        with storage_lock(path):
            if path.is_symlink():
                raise ValueError('quota_artifact_path_invalid')
            prior = json.loads(path.read_text(encoding='utf-8'))['results'] if path.exists() else []
            records = {}
            for row in [*prior, *batch]:
                key = (row['source_region_id'], row['union_id'], row['server_id'])
                at = timestamp(row['queried_at'])
                previous = records.get(key, [])
                if not previous or at > timestamp(previous[0]['queried_at']):
                    records[key] = [row]
                elif at == timestamp(previous[0]['queried_at']) and row not in previous:
                    # Retain conflicting simultaneous observations rather than
                    # picking a winner based on which worker wrote last.
                    if len(previous) < 2:
                        previous.append(row)
            fd, tmp = tempfile.mkstemp(prefix='.rating-quota-', dir=root)
            try:
                with os.fdopen(fd, 'w', encoding='utf-8') as file:
                    json.dump({'status': 'partial', 'results': [row for group in records.values() for row in group]},
                              file, separators=(',', ':'), allow_nan=False)
                os.replace(tmp, path)
            finally:
                Path(tmp).unlink(missing_ok=True)


def completion_reason(rating_complete, quota_state):
    if rating_complete is None or quota_state not in ('complete', 'missing'):
        return 'unknown'
    if rating_complete:
        return 'complete' if quota_state == 'complete' else 'quota_missing'
    return 'rating_missing' if quota_state == 'complete' else 'both_missing'


def detail_quota_observation(response, region_id, union_id, home, observed_at):
    """Only use metadata belonging to the exact requested guild and home."""
    if not isinstance(response, dict) or type(response.get('ret')) is not int or response['ret'] != 0:
        return None
    data = response.get('otherUnionData')
    if not isinstance(data, dict) or not isinstance(data.get('baseData'), dict):
        return None
    identity = data['baseData']
    if str(identity.get('unionId')) != str(union_id) or identity.get('serverId') != home:
        return None
    return quota_observation(region_id, union_id, home, identity.get('memberNum', data.get('amount')),
                             data.get('gradeList'), observed_at, 'union_detail_sum', retain_invalid=True)


def rank_quota_observations(snapshot, region_id, expected_targets=None):
    """Project only confirmed ranking rows from a validated local snapshot."""
    if not isinstance(snapshot, dict) or type(snapshot.get('unionListRet')) is not int or snapshot['unionListRet'] != 0:
        return []
    result = []
    for item in snapshot.get('topUnions') or []:
        if not isinstance(item, dict):
            continue
        identity = item.get('baseData') or {}
        union_id, home = item.get('unionId'), item.get('serverId')
        if not isinstance(identity, dict) or str(identity.get('unionId')) != str(union_id) or identity.get('serverId') != home:
            continue
        if expected_targets is not None and expected_targets.get(str(union_id)) != home:
            continue
        row = quota_observation(region_id, union_id, home, item.get('amount'), item.get('gradeList'),
                                snapshot.get('createdAt'), 'union_list_exact', retain_invalid=True)
        if row is not None:
            result.append(row)
    return result


def snapshot_backfill(snapshot, region_id, db_path, outputs, month):
    """Assess the frozen guild set from the existing cross-region snapshot."""
    from query_rating_management import query_rating_management

    if not isinstance(snapshot, dict) or snapshot.get('unionListRet') != 0:
        return None
    targets = {}
    for item in snapshot.get('topUnions') or []:
        if not isinstance(item, dict) or type(item.get('serverId')) is not int or item['serverId'] <= 0:
            return None
        uid = str(item.get('unionId', ''))
        if not re.fullmatch(r'[1-9][0-9]{0,31}', uid) or uid in targets:
            return None
        targets[uid] = item['serverId']
    if not targets:
        return None
    result = query_rating_management(db_path, month, [
        {'unionId': uid, 'homeServerId': home, 'sourceRegionIds': [region_id]}
        for uid, home in targets.items()
    ], evidence_root=outputs)
    if not result['dataAvailable'] or len(result['rows']) != len(targets):
        return None
    return {row['unionId']: (targets[row['unionId']], row['backfillReason']) for row in result['rows']}


def quota_only_targets(coverage):
    if coverage and all(reason in ('complete', 'quota_missing') for _, reason in coverage.values()):
        return {uid: home for uid, (home, reason) in coverage.items() if reason == 'quota_missing'}
    return None


def quota_coverage(conn, outputs, month, targets, *, as_of=None):
    """One bounded inventory pass for all targets; exact home and current-month cutoff."""
    def answer(state):
        return {'state': state, 'limits': None, 'observedAt': None}

    by_id = {str(target['unionId']): target for target in targets}
    states = {uid: answer('missing' if type(t.get('homeServerId')) is int and t['homeServerId'] > 0
                          and t.get('sourceRegionIds') else 'unknown') for uid, t in by_id.items()}
    if not states:
        return states
    root = Path(outputs) / 'full_union_pool'
    latest = {}
    try:
        now = timestamp(as_of) if as_of is not None else dt.datetime.now(dt.timezone.utc)
        if root.is_symlink():
            raise ValueError('quota_artifact_path_invalid')
        month_prefix = month.replace('-', '')
        paths = sorted({*root.glob(f'full_union_data_{month_prefix}*.json'),
                        *root.glob(f'full_union_data_{month_prefix}*.json.gz'),
                        *root.glob('full_union_data_latest.json'), *root.glob('full_union_data_latest.json.gz')})
        if len(paths) > 256:
            raise ValueError('quota_inventory_over_limit')
        total = 0
        for path in paths:
            if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= 32 * 1024**2:
                raise ValueError('quota_artifact_path_invalid')
            with (gzip.open if path.suffix == '.gz' else open)(path, 'rb') as handle:
                raw = handle.read(32 * 1024**2 + 1)
            total += len(raw)
            if len(raw) > 32 * 1024**2 or total > MAX_QUOTA_INVENTORY_BYTES:
                raise ValueError('quota_inventory_over_limit')
            doc = json.loads(raw, object_pairs_hook=strict_pairs, parse_constant=reject_constant)
            if not isinstance(doc, dict) or doc.get('status') not in ('complete', 'partial') or not isinstance(doc.get('results'), list):
                raise ValueError('quota_artifact_invalid')
            for row in doc['results']:
                if not isinstance(row, dict):
                    continue
                uid = str(row.get('union_id', '')).strip()
                target = by_id.get(uid)
                if (target is None or states[uid]['state'] == 'unknown'
                        or row.get('status') != 'success' or 'grade_list' not in row
                        or str(row.get('server_id')) != str(target['homeServerId'])
                        or str(row.get('source_region_id')) not in set(map(str, target['sourceRegionIds']))):
                    continue
                at = timestamp(row.get('queried_at'))
                if at.strftime('%Y-%m') != month or at > now:
                    continue
                value = collected_grade_values(row) if row.get('query_method') in ('union_list_exact', 'union_detail_sum') else None
                previous = latest.get(uid)
                if previous is None or at > previous[0]:
                    latest[uid] = (at, value)
                elif at == previous[0] and previous[1] != value:
                    latest[uid] = (at, None)
        cutoffs = {}
        for uid, (at, value) in latest.items():
            if value is None:
                continue
            target = by_id[uid]
            valid = True
            for source in target['sourceRegionIds']:
                key = (source, target['homeServerId'])
                if key not in cutoffs:
                    cutoff = get_rating_cutoff(conn, source, month, key[1])
                    cutoffs[key] = timestamp(cutoff) if cutoff else None
                if cutoffs[key] is not None and at <= cutoffs[key]:
                    valid = False
            if valid:
                states[uid] = {'state': 'complete', 'limits': value[0], 'observedAt': at.isoformat()}
        return states
    except (OSError, EOFError, ValueError, TypeError, OverflowError, sqlite3.Error):
        return {uid: answer('unknown') for uid in by_id}
