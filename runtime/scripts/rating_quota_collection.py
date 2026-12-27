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
import time
from account_task_lock import storage_lock

from rating_quota_values import collected_grade_values, reject_constant, strict_pairs, timestamp
from rating_merge_epochs import get_rating_cutoff


# Daily collection produces several ordinary snapshots (including partial
# runs), not a single cumulative file. Keep the per-file and file count
# limits, with enough total headroom for a full month of these snapshots.
MAX_QUOTA_INVENTORY_BYTES = 256 * 1024**2


def _grade_rows(values):
    limits, current = values
    return [dict(rate=rate, current=count, limit=cap)
            for rate, count, cap in zip((4, 3, 2, 1), current, limits)]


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
    row['grade_list'] = _grade_rows(values)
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


def iter_quota_artifact_rows(outputs, month, *, accept_row=None):
    """Yield exact-month observations from the bounded legacy artifact inventory."""
    if not isinstance(month, str) or not re.fullmatch(r'[0-9]{4}-(?:0[1-9]|1[0-2])', month):
        raise ValueError('quota_month_invalid')
    root = Path(outputs) / 'full_union_pool'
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
            if not isinstance(row, dict) or row.get('status') != 'success' or 'grade_list' not in row:
                continue
            if accept_row is not None and not accept_row(row):
                continue
            if timestamp(row.get('queried_at')).strftime('%Y-%m') == month:
                yield row


def _quota_identity_int(value):
    if isinstance(value, str) and re.fullmatch(r'[1-9][0-9]{0,18}', value):
        value = int(value)
    return value if type(value) is int and 0 < value <= 2**63 - 1 else None


def persist_quota_observations(db_path, rows, *, connection=None):
    """Upsert game observations by actual timestamp. Caller owns its transaction."""
    now = dt.datetime.now(dt.timezone.utc)
    records = {}
    for row in rows:
        if not isinstance(row, dict) or row.get('status') != 'success' or 'grade_list' not in row:
            continue
        normalized = quota_observation(
            _quota_identity_int(row.get('source_region_id')), str(row.get('union_id', '')).strip(),
            _quota_identity_int(row.get('server_id')), row.get('member_count'), row['grade_list'],
            row.get('queried_at'), row.get('query_method'), retain_invalid=True,
        )
        if normalized is None:
            continue
        at = timestamp(normalized['queried_at'])
        if at > now:
            continue
        key = (at.strftime('%Y-%m'), normalized['union_id'], normalized['server_id'], normalized['source_region_id'])
        stored_at = at.isoformat(timespec='microseconds')
        grade_json = json.dumps(normalized['grade_list'], separators=(',', ':')) if normalized['grade_list'] else None
        record = (stored_at, normalized['member_count'] if grade_json is not None else None, grade_json)
        previous = records.get(key)
        if previous is None or stored_at > previous[0]:
            records[key] = record
        elif stored_at == previous[0] and grade_json != previous[2]:
            records[key] = (stored_at, None, None)

    if not records:
        return 0

    def write_records(conn):
        if not conn.in_transaction:
            conn.execute('BEGIN')
        conn.execute('''
            CREATE TABLE IF NOT EXISTS union_rating_quota_observations (
                rating_month TEXT NOT NULL,
                union_id TEXT NOT NULL,
                server_id INTEGER NOT NULL,
                source_region_id INTEGER NOT NULL,
                observed_at TEXT NOT NULL,
                member_count INTEGER,
                grade_list_json TEXT,
                PRIMARY KEY (rating_month, union_id, server_id, source_region_id)
            ) WITHOUT ROWID
        ''')
        return conn.executemany('''
            INSERT INTO union_rating_quota_observations
              (rating_month, union_id, server_id, source_region_id, observed_at, member_count, grade_list_json)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (rating_month, union_id, server_id, source_region_id) DO UPDATE SET
                observed_at = excluded.observed_at,
                member_count = CASE WHEN excluded.observed_at > observed_at THEN excluded.member_count END,
                grade_list_json = CASE WHEN excluded.observed_at > observed_at THEN excluded.grade_list_json END
            WHERE excluded.observed_at > observed_at
                OR (excluded.observed_at = observed_at AND grade_list_json IS NOT NULL
                    AND excluded.grade_list_json IS NOT grade_list_json)
        ''', ((*key, *record) for key, record in records.items())).rowcount

    if connection is not None:
        # Caller owns the transaction and commit.
        return write_records(connection)
    # Multiple block workers may finish at the same time. Retry lock contention
    # and start with BEGIN IMMEDIATE so SQLite uses busy_timeout instead of
    # failing immediately on a deferred read-to-write upgrade.
    attempts = 0
    while True:
        conn = None
        try:
            conn = sqlite3.connect(db_path, timeout=60)
            conn.execute('PRAGMA busy_timeout = 60000')
            conn.execute('BEGIN IMMEDIATE')
            result = write_records(conn)
            conn.commit()
            return result
        except sqlite3.OperationalError as error:
            if conn is not None:
                try:
                    conn.rollback()
                except sqlite3.Error:
                    pass
            message = str(error).lower()
            if ('locked' not in message and 'busy' not in message) or attempts >= 6:
                raise
            attempts += 1
            time.sleep(min(4.0, 0.25 * (2 ** attempts)))
        finally:
            if conn is not None:
                conn.close()


def _database_rows(conn, month, by_id):
    if conn.execute('''
        SELECT 1 FROM sqlite_master WHERE type='table' AND name='union_rating_quota_observations'
    ''').fetchone() is None:
        return
    union_ids = tuple(by_id)
    for start in range(0, len(union_ids), 300):
        batch = union_ids[start:start + 300]
        placeholders = ','.join('?' for _ in batch)
        for uid, home, source, at, member_count, grade_json in conn.execute(f'''
            SELECT union_id, server_id, source_region_id, observed_at, member_count, grade_list_json
            FROM union_rating_quota_observations
            WHERE rating_month = ? AND union_id IN ({placeholders})
        ''', (month, *batch)):
            grades = json.loads(grade_json, object_pairs_hook=strict_pairs, parse_constant=reject_constant) if grade_json is not None else None
            yield dict(union_id=uid, server_id=home, source_region_id=source, queried_at=at, member_count=member_count,
                       grade_list=grades, query_method='union_database_observation')


def quota_coverage(conn, outputs, month, targets, *, as_of=None, include_grades=False):
    """Read game quota evidence with exact identity, observation time, and merge cutoff."""
    def answer(state):
        result = {'state': state, 'limits': None, 'observedAt': None}
        if include_grades:
            result['grades'] = None
        return result

    by_id = {str(target['unionId']): target for target in targets}
    states = {uid: answer('missing' if type(t.get('homeServerId')) is int and t['homeServerId'] > 0
                          and t.get('sourceRegionIds') else 'unknown') for uid, t in by_id.items()}
    if not states:
        return states
    latest = {}

    identities = {
        uid: (str(t['homeServerId']), set(map(str, t['sourceRegionIds'])))
        for uid, t in by_id.items() if states[uid]['state'] != 'unknown'
    }

    def exact_target(row):
        identity = identities.get(str(row.get('union_id', '')).strip())
        return (identity is not None and str(row.get('server_id')) == identity[0]
                and str(row.get('source_region_id')) in identity[1])

    def ingest(rows, now, trusted_methods):
        for row in rows:
            if not exact_target(row):
                continue
            uid = str(row.get('union_id', '')).strip()
            at = timestamp(row.get('queried_at'))
            if at.strftime('%Y-%m') != month or at > now:
                continue
            value = collected_grade_values(row) if row.get('query_method') in trusted_methods else None
            previous = latest.get(uid)
            if previous is None or at > previous[0]:
                latest[uid] = (at, value)
            elif at == previous[0] and previous[1] != value:
                latest[uid] = (at, None)

    try:
        now = timestamp(as_of) if as_of is not None else dt.datetime.now(dt.timezone.utc)
        ingest(_database_rows(conn, month, by_id), now, ('union_database_observation',))
        if outputs is not None:
            ingest(iter_quota_artifact_rows(outputs, month, accept_row=exact_target), now,
                   ('union_list_exact', 'union_detail_sum'))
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
                if include_grades:
                    states[uid]['grades'] = _grade_rows(value)
        return states
    except (OSError, EOFError, ValueError, TypeError, OverflowError, sqlite3.Error):
        return {uid: answer('unknown') for uid in by_id}
