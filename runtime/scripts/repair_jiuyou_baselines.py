#!/usr/bin/env python3
"""Plan/apply evidence-backed, complete-group historical baseline repairs.

No game/network calls. Only four derived fields may change. Apply requires an
exact dry-run plan hash and creates an integrity-checked SQLite backup first.
"""
from __future__ import annotations

import argparse
import copy
import hashlib
import json
import os
import pathlib
import re
import sqlite3
from contextlib import closing
from typing import Any

import collect_jiuyou_admin_groups as collector

FIELDS = ('finalRank', 'weeklyPoints', 'settlementBaselineScore', 'settlementBaselineSource')


def _digest(value: Any) -> str:
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(',', ':'), ensure_ascii=True).encode()).hexdigest()


def plan_repair(captures: list[dict[str, Any]], month: str, week: int) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    """Return a public-field-only plan and cloned replacement payloads."""
    updated = copy.deepcopy(captures)
    changes: list[dict[str, Any]] = []
    skipped: list[dict[str, Any]] = []
    examined = eligible = 0
    for target in updated:
        if (target.get('eventMonth') != month or target.get('weekIndex') != week
                or target.get('resultWeekIndex') != week or target.get('half') not in ('upper', 'lower')
                or target.get('hasSettledScores') is not True):
            continue
        current = collector._build_rank_map(target)
        for group in target.get('groups') or []:
            examined += 1
            scope = {'captureId': target['id'], 'zone': target.get('zone'), 'half': target.get('half'),
                     'gameType': group.get('gameType'), 'groupId': group.get('groupId'),
                     'label': group.get('groupLabel')}
            rows = group.get('alliances') or []
            ids = [collector._row_union_id(row) for row in rows]
            reason = None
            if not 1 <= len(rows) <= 12 or len(set(ids)) != len(rows) or not all(ids):
                reason = 'incomplete_or_ambiguous_group'
            sources: dict[str, dict[str, Any]] = {}
            baseline = collector._snapshot_baseline_scores(updated, target, group, sources=sources)
            deltas = {uid: current[uid]['score'] - baseline[uid] for uid in ids
                      if uid in current and current[uid].get('score') is not None and uid in baseline}
            if reason is None and (len(sources) != len(ids) or any(
                    value.get('kind') not in ('pre_match', 'previous_result')
                    or value.get('resultWeekIndex') != week - 1 for value in sources.values())):
                reason = 'missing_period_backed_baseline'
            if reason is None and (len(deltas) != len(ids) or any(
                    delta < 1 or delta > 12 for delta in deltas.values())
                    or len(set(deltas.values())) != len(deltas)):
                reason = 'non_unique_or_out_of_range_delta'
            if reason:
                skipped.append({**scope, 'reason': reason, 'rowCount': len(rows)})
                continue
            eligible += 1
            proposed = [{**row, 'weeklyPoints': deltas[uid], 'finalRank': 13 - deltas[uid],
                         'settlementBaselineScore': baseline[uid], 'settlementBaselineSource': sources[uid]}
                        for row, uid in zip(rows, ids)]
            # Do not rewrite already correct groups just to add provenance.
            if not any(any(row.get(key) != after.get(key) for key in FIELDS[:3])
                       for row, after in zip(rows, proposed)):
                continue
            row_changes = []
            for row, after in zip(rows, proposed):
                old_fields = {key: copy.deepcopy(row[key]) for key in FIELDS if key in row}
                new_fields = {key: copy.deepcopy(after[key]) for key in FIELDS}
                if old_fields != new_fields:
                    row_changes.append({'unionId': collector._row_union_id(row), 'name': row.get('name'),
                                        'before': old_fields, 'after': new_fields})
                for key in FIELDS:
                    row[key] = after[key]
            changes.append({**scope, 'rows': row_changes})
    changes.sort(key=lambda item: (item['captureId'], item['gameType'], item['groupId']))
    flat = [row for group in changes for row in group['rows']]
    report = {
        'eventMonth': month, 'weekIndex': week, 'examinedGroupCount': examined,
        'eligibleGroupCount': eligible, 'changedGroupCount': len(changes),
        'changedCaptureCount': len({item['captureId'] for item in changes}),
        'filledRowCount': sum(row['before'].get('finalRank') is None for row in flat),
        'correctedRowCount': sum(row['before'].get('finalRank') is not None and (
            row['before'].get('finalRank') != row['after']['finalRank']
            or row['before'].get('weeklyPoints') != row['after']['weeklyPoints']) for row in flat),
        'baselineChangedRowCount': sum(row['before'].get('settlementBaselineScore') != row['after']['settlementBaselineScore'] for row in flat),
        'planSha256': _digest(changes), 'changes': changes, 'skipped': skipped,
    }
    return report, updated


def _backup(path: pathlib.Path, directory: pathlib.Path) -> dict[str, Any]:
    directory.mkdir(mode=0o700, parents=False, exist_ok=False)
    file = directory / 'jiuyou-before.sqlite3'
    with closing(sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)) as source, closing(sqlite3.connect(file)) as target:
        source.backup(target)
        if target.execute('PRAGMA integrity_check').fetchone() != ('ok',):
            raise ValueError('Jiuyou backup integrity check failed')
    file.chmod(0o600)
    result = {'file': str(file), 'bytes': file.stat().st_size,
              'sha256': hashlib.sha256(file.read_bytes()).hexdigest(), 'integrity': 'ok'}
    (directory / 'manifest.json').write_text(json.dumps(result, indent=2), encoding='utf8')
    return result


def repair(month: str, week: int, *, apply: bool = False, expected_plan: str | None = None,
           backup_dir: pathlib.Path | None = None) -> dict[str, Any]:
    if not re.fullmatch(r'\d{4}-(?:0[1-9]|1[0-2])', month) or week not in (2, 3):
        raise ValueError('A valid event month and non-final week 2 or 3 are required')
    raw_path = os.environ.get('XDDQ_JIUYOU_DB', '').strip()
    if not raw_path:
        raise ValueError('XDDQ_JIUYOU_DB is required')
    path = pathlib.Path(raw_path).resolve()
    if not path.is_file():
        raise ValueError('Explicit Jiuyou database is unavailable')
    if apply and (not expected_plan or not re.fullmatch(r'[0-9a-f]{64}', expected_plan)
                  or backup_dir is None or not backup_dir.is_absolute()):
        raise ValueError('Apply requires the exact dry-run hash and a new absolute backup directory')
    conn = sqlite3.connect(path.as_uri() + ('?mode=rw' if apply else '?mode=ro'), uri=True,
                           timeout=30, isolation_level=None)
    try:
        if apply:
            conn.execute('BEGIN IMMEDIATE')
        entries = conn.execute('SELECT id,payload FROM jiuyou_captures ORDER BY created_at,id').fetchall()
        captures = [json.loads(raw) for _id, raw in entries]
        if any(not isinstance(c, dict) or c.get('id') != row_id for (row_id, _raw), c in zip(entries, captures)):
            raise ValueError('Capture identity mismatch')
        report, replacements = plan_repair(captures, month, week)
        report['dryRun'] = not apply
        if apply:
            if expected_plan != report['planSha256']:
                raise ValueError('Repair plan changed; generate and inspect a new dry run')
            if report['changedCaptureCount']:
                report['backup'] = _backup(path, backup_dir)
                changed_ids = {group['captureId'] for group in report['changes']}
                for (row_id, old), replacement in zip(entries, replacements):
                    if row_id not in changed_ids:
                        continue
                    # Structural guard: no identity, score, power, publication,
                    # faction, account or other metadata may change.
                    original = json.loads(old)
                    masked = copy.deepcopy(replacement)
                    for old_group, new_group in zip(original['groups'], masked['groups']):
                        for old_row, new_row in zip(old_group['alliances'], new_group['alliances']):
                            for field in FIELDS:
                                new_row.pop(field, None)
                                if field in old_row:
                                    new_row[field] = old_row[field]
                    if original != masked:
                        raise ValueError('Repair attempted to change a non-derived field')
                    changed = conn.execute('UPDATE jiuyou_captures SET payload=? WHERE id=? AND payload=?',
                                           (json.dumps(replacement, ensure_ascii=False, separators=(',', ':')), row_id, old))
                    if changed.rowcount != 1:
                        raise ValueError('Capture changed during repair')
            conn.execute('COMMIT')
        return report
    except BaseException:
        if conn.in_transaction:
            conn.execute('ROLLBACK')
        raise
    finally:
        conn.close()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--event-month', required=True)
    parser.add_argument('--week-index', required=True, type=int)
    parser.add_argument('--apply', action='store_true')
    parser.add_argument('--expected-plan-sha256')
    parser.add_argument('--backup-dir', type=pathlib.Path)
    args = parser.parse_args()
    try:
        result = repair(args.event_month, args.week_index, apply=args.apply,
                        expected_plan=args.expected_plan_sha256, backup_dir=args.backup_dir)
    except (ValueError, sqlite3.Error, OSError, json.JSONDecodeError):
        print(json.dumps({'ok': False, 'error': 'repair_not_applied_check_scope_plan_and_backup'}))
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
