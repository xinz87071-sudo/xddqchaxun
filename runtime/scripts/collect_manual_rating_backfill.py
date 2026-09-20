#!/usr/bin/env python3
"""Independent, scoped game-rating backfill collector.

This module deliberately does not reuse or modify the existing monthly rating
job.  Task planning, artifacts, diagnostics, and long-term coverage state are
kept under their own schema.  The actual WSS executor is added separately; the
helpers in this file are intentionally deterministic and offline-testable.
"""

from __future__ import annotations

import argparse
import dataclasses
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import tempfile
from typing import Any, Iterable, Mapping, Sequence


SCHEMA_VERSION = 1
REQUEST_ID = 201604
RESPONSE_ID = 1604
FINAL_STATUSES = frozenset({'completed', 'completed_with_failures'})
MOUNTAIN_STATUSES = frozenset({'complete_missing', 'has_success', 'no_target'})

ATTEMPT_FIELDS = (
    'accountId',
    'accountLabel',
    'homeMountainSid',
    'responsibilityMinSid',
    'responsibilityMaxSid',
    'targetSid',
    'targetRegionId',
    'targetUnionId',
    'requestId',
    'responseId',
    'ret',
    'memberCount',
    'validRateCount',
    'startedAt',
    'finishedAt',
    'status',
    'errorCategory',
    'message',
    'attemptSequence',
    'jobId',
)


@dataclasses.dataclass(frozen=True)
class EligibleManualAccount:
    """Strictly validated execution projection.

    Secret fields remain available only to the in-process WSS worker.  Callers
    must use :meth:`public_summary` for artifacts or API payloads.
    """

    account_id: str
    account_label: str
    home_mountain_sid: int | None
    responsibility_min_sid: int
    responsibility_max_sid: int
    login_material_path: pathlib.Path
    login_player_id: int
    token: str
    ws_address: str

    def public_summary(self, *, target_count: int = 0, attempt_count: int = 0) -> dict[str, Any]:
        return {
            'accountId': self.account_id,
            'accountLabel': self.account_label,
            'homeMountainSid': self.home_mountain_sid,
            'responsibilityMinSid': self.responsibility_min_sid,
            'responsibilityMaxSid': self.responsibility_max_sid,
            'targetUnionCount': max(0, int(target_count)),
            'attemptCount': max(0, int(attempt_count)),
        }


@dataclasses.dataclass(frozen=True)
class ManualRatingWorkItem:
    attempt_sequence: int
    account: EligibleManualAccount
    target: dict[str, Any]


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _positive_int(value: Any) -> int | None:
    if _is_int(value) and value > 0:
        return value
    if isinstance(value, str) and re.fullmatch(r'[1-9]\d*', value.strip()):
        return int(value.strip())
    return None


def _text(value: Any) -> str:
    return str(value).strip() if value is not None else ''


def _range(value: Mapping[str, Any] | None) -> dict[str, int] | None:
    if not isinstance(value, Mapping):
        return None
    min_sid = value.get('minSid')
    max_sid = value.get('maxSid')
    if not _is_int(min_sid) or not _is_int(max_sid) or min_sid < 1 or max_sid < min_sid:
        return None
    return {'minSid': min_sid, 'maxSid': max_sid}


def parse_manual_scope(account: Mapping[str, Any]) -> dict[str, int] | None:
    """Read the canonical persisted scope without coercing text or decimals."""

    if not isinstance(account, Mapping):
        return None
    return _range(account.get('manualRatingScope'))


def intersect_scope(
    account_scope: Mapping[str, Any] | None,
    requested: Mapping[str, Any] | None,
) -> dict[str, int] | None:
    left = _range(account_scope)
    right = _range(requested)
    if left is None or right is None:
        return None
    min_sid = max(left['minSid'], right['minSid'])
    max_sid = min(left['maxSid'], right['maxSid'])
    return {'minSid': min_sid, 'maxSid': max_sid} if min_sid <= max_sid else None


def _load_login_material(path: pathlib.Path) -> dict[str, Any] | None:
    try:
        document = json.loads(path.read_text(encoding='utf-8-sig'))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return None
    if not isinstance(document, dict):
        return None
    results = document.get('results')
    if not isinstance(results, list):
        return None
    for result in results:
        if not isinstance(result, dict):
            continue
        parsed = result.get('parsed')
        if not isinstance(parsed, dict) or parsed.get('ret') != 0:
            continue
        player_id = _positive_int(parsed.get('playerId'))
        token = _text(parsed.get('token'))
        ws_address = _text(parsed.get('wsAddress'))
        if player_id is None or not token or not ws_address:
            continue
        return {'playerId': player_id, 'token': token, 'wsAddress': ws_address}
    return None


def eligible_manual_accounts(
    accounts: Iterable[Mapping[str, Any]],
    requested: Mapping[str, Any],
    *,
    accounts_base_dir: pathlib.Path | str | None = None,
) -> list[EligibleManualAccount]:
    """Return only accounts that can execute the new manual job right now."""

    requested_range = _range(requested)
    if requested_range is None:
        raise ValueError('requested mountain range is invalid')
    base_dir = pathlib.Path(accounts_base_dir) if accounts_base_dir is not None else None
    selected: list[EligibleManualAccount] = []
    seen_ids: set[str] = set()
    for account in accounts:
        if not isinstance(account, Mapping):
            continue
        account_id = _text(account.get('id'))
        scope = parse_manual_scope(account)
        responsibility = intersect_scope(scope, requested_range)
        raw_path = _text(account.get('loginMaterialPath'))
        if (
            not account_id
            or account_id in seen_ids
            or account.get('ratingAccount') is not True
            or account.get('tokenStatus') != 'valid'
            or responsibility is None
            or not raw_path
        ):
            continue
        material_path = pathlib.Path(raw_path)
        if not material_path.is_absolute() and base_dir is not None:
            material_path = base_dir / material_path
        material_path = material_path.resolve()
        if not material_path.is_file():
            continue
        login = _load_login_material(material_path)
        if login is None:
            continue
        home_sid = account.get('homeMountainSid')
        if not _is_int(home_sid) or home_sid < 1:
            home_sid = None
        selected.append(EligibleManualAccount(
            account_id=account_id,
            account_label=_text(account.get('label')) or account_id,
            home_mountain_sid=home_sid,
            responsibility_min_sid=responsibility['minSid'],
            responsibility_max_sid=responsibility['maxSid'],
            login_material_path=material_path,
            login_player_id=login['playerId'],
            token=login['token'],
            ws_address=login['wsAddress'],
        ))
        seen_ids.add(account_id)
    return sorted(selected, key=lambda row: row.account_id)


def _normalize_target(value: Mapping[str, Any]) -> dict[str, Any] | None:
    if not isinstance(value, Mapping):
        return None
    target_sid = value.get('targetSid')
    region_id = value.get('targetRegionId')
    union_id = _text(value.get('targetUnionId'))
    server_id = value.get('targetServerId')
    if (
        not _is_int(target_sid)
        or target_sid < 1
        or not _is_int(region_id)
        or region_id < 1
        or not union_id
        or not _is_int(server_id)
        or server_id < 1
    ):
        return None
    return {
        'targetSid': target_sid,
        'targetRegionId': region_id,
        'targetUnionId': union_id,
        'targetServerId': server_id,
        'unionName': _text(value.get('unionName')),
    }


def _target_order(target: Mapping[str, Any]) -> tuple[Any, ...]:
    return (
        target['targetSid'],
        target['targetRegionId'],
        target['targetUnionId'],
        target['targetServerId'],
        target['unionName'],
    )


def _targets_in_range(
    targets: Iterable[Mapping[str, Any]],
    requested: Mapping[str, Any],
) -> list[dict[str, Any]]:
    requested_range = _range(requested)
    if requested_range is None:
        raise ValueError('requested mountain range is invalid')
    by_key: dict[tuple[int, str], dict[str, Any]] = {}
    for raw_target in targets:
        normalized = _normalize_target(raw_target)
        if normalized is None or not (
            requested_range['minSid'] <= normalized['targetSid'] <= requested_range['maxSid']
        ):
            continue
        key = (normalized['targetRegionId'], normalized['targetUnionId'])
        previous = by_key.get(key)
        if previous is None or _target_order(normalized) < _target_order(previous):
            by_key[key] = normalized
    return sorted(by_key.values(), key=_target_order)


def build_work_items(
    accounts: Sequence[EligibleManualAccount],
    targets: Iterable[Mapping[str, Any]],
    requested: Mapping[str, Any],
) -> list[ManualRatingWorkItem]:
    """Build account-target attempts, intentionally retaining overlap."""

    normalized_targets = _targets_in_range(targets, requested)
    work_items: list[ManualRatingWorkItem] = []
    sequence = 0
    for account in sorted(accounts, key=lambda row: row.account_id):
        for target in normalized_targets:
            if not (
                account.responsibility_min_sid
                <= target['targetSid']
                <= account.responsibility_max_sid
            ):
                continue
            sequence += 1
            work_items.append(ManualRatingWorkItem(
                attempt_sequence=sequence,
                account=account,
                target=dict(target),
            ))
    return work_items


def build_initial_job(
    job_id: str,
    snapshot: Mapping[str, Any],
    accounts: Sequence[EligibleManualAccount],
    work_items: Sequence[ManualRatingWorkItem],
    *,
    now: str | None = None,
) -> dict[str, Any]:
    normalized_job_id = _text(job_id)
    requested = {
        'minSid': snapshot.get('requestedMinSid'),
        'maxSid': snapshot.get('requestedMaxSid'),
    }
    requested_range = _range(requested)
    if not normalized_job_id or requested_range is None:
        raise ValueError('job id or requested mountain range is invalid')
    targets = _targets_in_range(snapshot.get('targets') or [], requested_range)
    created_at = now or dt.datetime.now(dt.timezone.utc).astimezone().isoformat(timespec='seconds')
    items_by_account: dict[str, list[ManualRatingWorkItem]] = {}
    for item in work_items:
        items_by_account.setdefault(item.account.account_id, []).append(item)
    participating = []
    for account in sorted(accounts, key=lambda row: row.account_id):
        account_items = items_by_account.get(account.account_id, [])
        if not account_items:
            continue
        participating.append(account.public_summary(
            target_count=len({
                (item.target['targetRegionId'], item.target['targetUnionId'])
                for item in account_items
            }),
            attempt_count=len(account_items),
        ))
    snapshot_sha = _text(snapshot.get('sha256'))
    return {
        'schemaVersion': SCHEMA_VERSION,
        'type': 'manual-rating-backfill',
        'jobId': normalized_job_id,
        'status': 'pending',
        'phase': 'planning',
        'createdAt': created_at,
        'updatedAt': created_at,
        'finishedAt': None,
        'requestedMinSid': requested_range['minSid'],
        'requestedMaxSid': requested_range['maxSid'],
        'targetSnapshot': 'target_snapshot.json',
        'targetSnapshotSha256': snapshot_sha,
        'targetMountainTotal': len({target['targetSid'] for target in targets}),
        'targetUnionTotal': len(targets),
        'targetUnionCompleted': 0,
        'targetUnionSuccess': 0,
        'targetUnionFailed': 0,
        'attemptTotal': len(work_items),
        'attemptCompleted': 0,
        'validMemberRatingCount': 0,
        'persistedMemberRatingCount': 0,
        'completeMissingMountainRanges': [],
        'noTargetMountainRanges': [],
        'unassignedMountainRanges': [],
        'participatingAccountCount': len(participating),
        'participatingAccounts': participating,
    }


def valid_game_rate(value: Any) -> bool:
    return _is_int(value) and 0 <= value <= 4


def normalize_rating_members(
    target: Mapping[str, Any] | None,
    response: Mapping[str, Any] | None,
) -> list[dict[str, Any]]:
    del target  # Target identity is carried by the surrounding work item.
    if not isinstance(response, Mapping) or response.get('ret') != 0:
        return []
    members = response.get('memberList')
    if not isinstance(members, list):
        return []
    by_player: dict[str, dict[str, Any]] = {}
    for member in members:
        if not isinstance(member, Mapping):
            continue
        player_data = member.get('playerData')
        if not isinstance(player_data, Mapping):
            continue
        raw_player_id = player_data.get('playerId')
        player_id = _positive_int(raw_player_id)
        rate = member.get('rate')
        if player_id is None or not valid_game_rate(rate):
            continue
        by_player[str(player_id)] = {'playerId': str(player_id), 'rate': rate}
    return [by_player[key] for key in sorted(by_player, key=lambda value: int(value))]


def _normalize_attempt_members(value: Any) -> list[dict[str, Any]]:
    if not isinstance(value, list):
        return []
    by_player: dict[str, dict[str, Any]] = {}
    for member in value:
        if not isinstance(member, Mapping):
            continue
        player_id = _positive_int(member.get('playerId'))
        rate = member.get('rate')
        if player_id is None or not valid_game_rate(rate):
            continue
        by_player[str(player_id)] = {'playerId': str(player_id), 'rate': rate}
    return [by_player[key] for key in sorted(by_player, key=lambda item: int(item))]


def merge_target_attempts(attempts: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """Merge attempts monotonically by target and legal member observation.

    A target is successful only after at least one valid rating transaction was
    reported as persisted.  Failed and unpersisted attempts remain diagnostic
    evidence but can never overturn that success.
    """

    groups: dict[tuple[int, str], dict[str, Any]] = {}
    for attempt in attempts:
        if not isinstance(attempt, Mapping):
            continue
        normalized_target = _normalize_target(attempt)
        sequence = attempt.get('attemptSequence')
        finished_at = _text(attempt.get('finishedAt'))
        if normalized_target is None or not _is_int(sequence) or sequence < 1 or not finished_at:
            continue
        key = (normalized_target['targetRegionId'], normalized_target['targetUnionId'])
        group = groups.setdefault(key, {
            'target': normalized_target,
            'attempts': [],
            'latestMembers': {},
        })
        group['attempts'].append(dict(attempt))
        if attempt.get('status') != 'success' or attempt.get('persisted') is not True:
            continue
        members = _normalize_attempt_members(attempt.get('members'))
        if not members:
            continue
        order = (finished_at, sequence)
        for member in members:
            current = group['latestMembers'].get(member['playerId'])
            if current is None or order > current['order']:
                group['latestMembers'][member['playerId']] = {'order': order, 'member': member}

    merged: list[dict[str, Any]] = []
    for group in groups.values():
        normalized_target = group['target']
        latest_members = group['latestMembers']
        members = [
            latest_members[player_id]['member']
            for player_id in sorted(latest_members, key=lambda item: int(item))
        ]
        merged.append({
            **normalized_target,
            'status': 'success' if members else 'failed',
            'attempts': sorted(
                group['attempts'],
                key=lambda attempt: (attempt.get('attemptSequence', 0), _text(attempt.get('finishedAt'))),
            ),
            'members': members,
        })
    return sorted(merged, key=_target_order)


def classify_rating_response(
    response: Mapping[str, Any] | None = None,
    *,
    error: str = '',
    error_category: str = '',
) -> dict[str, Any]:
    """Classify only observed facts; internal detail stays in errorCategory."""

    message = _text(error)
    if error_category:
        public_status = {
            'login_unavailable': 'login_unavailable',
            'timeout': 'timeout',
            'protocol_error': 'protocol_error',
            'no_valid_rating': 'success_without_rate',
            'persist_failed': 'unknown_error',
            'ret_error': 'server_rejected',
        }.get(error_category, 'unknown_error')
        return {
            'status': public_status,
            'errorCategory': error_category,
            'message': message,
            'ret': None,
            'memberCount': 0,
            'validRateCount': 0,
            'members': [],
        }
    if not isinstance(response, Mapping):
        return {
            'status': 'protocol_error',
            'errorCategory': 'protocol_error',
            'message': message or '响应不是对象',
            'ret': None,
            'memberCount': 0,
            'validRateCount': 0,
            'members': [],
        }
    ret = response.get('ret')
    member_list = response.get('memberList')
    member_count = len(member_list) if isinstance(member_list, list) else 0
    if not _is_int(ret):
        return {
            'status': 'protocol_error',
            'errorCategory': 'protocol_error',
            'message': '响应缺少合法 ret',
            'ret': ret if isinstance(ret, (str, int, float)) and not isinstance(ret, bool) else None,
            'memberCount': member_count,
            'validRateCount': 0,
            'members': [],
        }
    if ret != 0:
        return {
            'status': 'suspected_rate_limit' if ret == 1654 else 'server_rejected',
            'errorCategory': 'ret_error',
            'message': f'服务端返回 ret={ret}',
            'ret': ret,
            'memberCount': member_count,
            'validRateCount': 0,
            'members': [],
        }
    if not isinstance(member_list, list):
        return {
            'status': 'protocol_error',
            'errorCategory': 'protocol_error',
            'message': '协议成功响应缺少 memberList',
            'ret': 0,
            'memberCount': 0,
            'validRateCount': 0,
            'members': [],
        }
    members = normalize_rating_members(None, response)
    if not members:
        return {
            'status': 'success_without_rate',
            'errorCategory': 'no_valid_rating',
            'message': '协议成功但没有合法游戏评级',
            'ret': 0,
            'memberCount': member_count,
            'validRateCount': 0,
            'members': [],
        }
    return {
        'status': 'success',
        'errorCategory': '',
        'message': '已取得合法游戏评级',
        'ret': 0,
        'memberCount': member_count,
        'validRateCount': len(members),
        'members': members,
    }


def compact_sid_ranges(sids: Iterable[int]) -> list[dict[str, int]]:
    values = sorted({sid for sid in sids if _is_int(sid) and sid > 0})
    ranges: list[dict[str, int]] = []
    for sid in values:
        if ranges and sid == ranges[-1]['maxSid'] + 1:
            ranges[-1]['maxSid'] = sid
        else:
            ranges.append({'minSid': sid, 'maxSid': sid})
    return ranges


def _normalize_success_keys(values: Iterable[Any]) -> set[tuple[int, str]]:
    keys: set[tuple[int, str]] = set()
    for value in values:
        if isinstance(value, (tuple, list)) and len(value) == 2:
            region_id = value[0]
            union_id = _text(value[1])
            if _is_int(region_id) and region_id > 0 and union_id:
                keys.add((region_id, union_id))
    return keys


def calculate_complete_missing_ranges(
    targets: Iterable[Mapping[str, Any]],
    successful_union_keys: Iterable[Any],
    requested: Mapping[str, Any],
) -> dict[str, Any]:
    requested_range = _range(requested)
    if requested_range is None:
        raise ValueError('requested mountain range is invalid')
    normalized_targets = _targets_in_range(targets, requested_range)
    success_keys = _normalize_success_keys(successful_union_keys)
    by_sid: dict[int, set[tuple[int, str]]] = {}
    for target in normalized_targets:
        by_sid.setdefault(target['targetSid'], set()).add((
            target['targetRegionId'],
            target['targetUnionId'],
        ))
    rows: list[dict[str, Any]] = []
    missing_sids: list[int] = []
    no_target_sids: list[int] = []
    for sid in range(requested_range['minSid'], requested_range['maxSid'] + 1):
        target_keys = by_sid.get(sid, set())
        successful = target_keys & success_keys
        if not target_keys:
            status = 'no_target'
            no_target_sids.append(sid)
        elif successful:
            status = 'has_success'
        else:
            status = 'complete_missing'
            missing_sids.append(sid)
        rows.append({
            'sid': sid,
            'status': status,
            'targetUnionCount': len(target_keys),
            'successUnionCount': len(successful),
        })
    return {
        'completeMissingMountainRanges': compact_sid_ranges(missing_sids),
        'noTargetMountainRanges': compact_sid_ranges(no_target_sids),
        'mountains': rows,
    }


def stable_snapshot_sha256(snapshot: Mapping[str, Any]) -> str:
    payload = {key: value for key, value in snapshot.items() if key != 'sha256'}
    encoded = json.dumps(
        payload,
        ensure_ascii=False,
        sort_keys=True,
        separators=(',', ':'),
    ).encode('utf-8')
    return hashlib.sha256(encoded).hexdigest()


def atomic_write_json(path: pathlib.Path | str, value: Any) -> None:
    destination = pathlib.Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary_name: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode='w',
            encoding='utf-8',
            newline='\n',
            prefix=f'.{destination.name}.',
            suffix='.tmp',
            dir=destination.parent,
            delete=False,
        ) as stream:
            temporary_name = stream.name
            json.dump(value, stream, ensure_ascii=False, indent=2)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary_name, destination)
        temporary_name = None
    finally:
        if temporary_name:
            try:
                pathlib.Path(temporary_name).unlink()
            except FileNotFoundError:
                pass


def _sanitize_message(value: Any) -> str:
    message = _text(value)
    if not message:
        return ''
    patterns = (
        (r'(?i)authorization\s*[:=]\s*[^\s]+(?:\s+[^\s]+)?', 'Authorization=<redacted>'),
        (r'(?i)cookie\s*[:=]\s*[^\s]+', 'Cookie=<redacted>'),
        (r'(?i)(access[_-]?token|token|password)\s*[:=]\s*[^\s;]+', r'\1=<redacted>'),
        (r'(?i)wss?://[^\s;]+', '<redacted-ws-url>'),
        (r'(?i)\b[A-Z]:[\\/][^\s;]+', '<redacted-path>'),
        (r'(?i)(?<!:)\/(?:[^\s;/]+\/)+[^\s;]+\.json\b', '<redacted-path>'),
    )
    for pattern, replacement in patterns:
        message = re.sub(pattern, replacement, message)
    return message[:500]


def append_attempt_record(path: pathlib.Path | str, record: Mapping[str, Any]) -> dict[str, Any]:
    destination = pathlib.Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    payload = {field: record.get(field) for field in ATTEMPT_FIELDS if field in record}
    payload['requestId'] = REQUEST_ID
    payload['responseId'] = RESPONSE_ID
    payload['message'] = _sanitize_message(payload.get('message'))
    line = json.dumps(payload, ensure_ascii=False, separators=(',', ':'))
    with destination.open('a', encoding='utf-8', newline='\n') as stream:
        stream.write(line)
        stream.write('\n')
        stream.flush()
        os.fsync(stream.fileno())
    return payload


def _parse_checked_at(value: Any) -> dt.datetime | None:
    raw = _text(value)
    if not raw:
        return None
    try:
        parsed = dt.datetime.fromisoformat(raw.replace('Z', '+00:00'))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=dt.timezone.utc)
    return parsed.astimezone(dt.timezone.utc)


def _valid_mountain_row(value: Mapping[str, Any], min_sid: int, max_sid: int) -> dict[str, Any] | None:
    sid = value.get('sid')
    status = value.get('status')
    target_count = value.get('targetUnionCount')
    success_count = value.get('successUnionCount')
    if (
        not _is_int(sid)
        or sid < min_sid
        or sid > max_sid
        or status not in MOUNTAIN_STATUSES
        or not _is_int(target_count)
        or not _is_int(success_count)
        or target_count < 0
        or success_count < 0
        or success_count > target_count
    ):
        return None
    if status == 'no_target' and (target_count != 0 or success_count != 0):
        return None
    if status == 'complete_missing' and (target_count < 1 or success_count != 0):
        return None
    if status == 'has_success' and success_count < 1:
        return None
    return {
        'sid': sid,
        'status': status,
        'targetUnionCount': target_count,
        'successUnionCount': success_count,
    }


def update_manual_rating_backfill_state(
    path: pathlib.Path | str,
    job: Mapping[str, Any],
    mountain_rows: Iterable[Mapping[str, Any]],
) -> bool:
    """Update only this completed, summarized job's covered mountains."""

    if job.get('status') not in FINAL_STATUSES or job.get('phase') != 'summarizing':
        return False
    job_id = _text(job.get('jobId'))
    checked_at = _text(job.get('finishedAt') or job.get('updatedAt'))
    checked_dt = _parse_checked_at(checked_at)
    sha256 = _text(job.get('targetSnapshotSha256'))
    requested = _range({
        'minSid': job.get('requestedMinSid'),
        'maxSid': job.get('requestedMaxSid'),
    })
    if (
        not job_id
        or checked_dt is None
        or requested is None
        or re.fullmatch(r'[0-9a-f]{64}', sha256) is None
    ):
        return False
    normalized_rows: dict[int, dict[str, Any]] = {}
    for row in mountain_rows:
        if not isinstance(row, Mapping):
            return False
        normalized = _valid_mountain_row(row, requested['minSid'], requested['maxSid'])
        if normalized is None or normalized['sid'] in normalized_rows:
            return False
        normalized_rows[normalized['sid']] = normalized
    expected_sids = set(range(requested['minSid'], requested['maxSid'] + 1))
    if set(normalized_rows) != expected_sids:
        return False

    destination = pathlib.Path(path)
    if destination.exists():
        try:
            current = json.loads(destination.read_text(encoding='utf-8-sig'))
        except (OSError, UnicodeError, json.JSONDecodeError):
            return False
        if (
            not isinstance(current, dict)
            or current.get('schemaVersion') != SCHEMA_VERSION
            or not isinstance(current.get('mountains'), dict)
        ):
            return False
    else:
        current = {'schemaVersion': SCHEMA_VERSION, 'updatedAt': '', 'mountains': {}}
    mountains = current['mountains']
    next_mountains = dict(mountains)
    changed = False
    for sid in sorted(normalized_rows):
        current_row = mountains.get(str(sid))
        should_replace = True
        if isinstance(current_row, dict):
            current_dt = _parse_checked_at(current_row.get('checkedAt'))
            current_job_id = _text(current_row.get('jobId'))
            if current_dt is not None:
                should_replace = checked_dt > current_dt or (
                    checked_dt == current_dt and job_id > current_job_id
                )
        if not should_replace:
            continue
        row = normalized_rows[sid]
        next_mountains[str(sid)] = {
            'sid': sid,
            'status': row['status'],
            'jobId': job_id,
            'checkedAt': checked_at,
            'targetUnionCount': row['targetUnionCount'],
            'successUnionCount': row['successUnionCount'],
            'targetSnapshotSha256': sha256,
        }
        changed = True
    if not changed:
        return False
    current_updated_dt = _parse_checked_at(current.get('updatedAt'))
    updated_at = checked_at if current_updated_dt is None or checked_dt >= current_updated_dt else _text(current.get('updatedAt'))
    atomic_write_json(destination, {
        'schemaVersion': SCHEMA_VERSION,
        'updatedAt': updated_at,
        'mountains': next_mountains,
    })
    return True


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description='手动补采指定山头范围内的游戏评级')
    parser.add_argument('--job-id', required=True)
    parser.add_argument('--target-snapshot', type=pathlib.Path, required=True)
    parser.add_argument('--accounts-file', type=pathlib.Path, required=True)
    parser.add_argument('--db', type=pathlib.Path, required=True)
    parser.add_argument('--output-root', type=pathlib.Path, required=True)
    parser.add_argument('--state-file', type=pathlib.Path, required=True)
    parser.add_argument('--max-account-concurrency', type=int, default=3)
    parser.add_argument('--request-timeout', type=float, default=15.0)
    return parser


def _read_json(path: pathlib.Path) -> Any:
    return json.loads(path.read_text(encoding='utf-8-sig'))


def prepare_offline_job(args: argparse.Namespace) -> dict[str, Any]:
    """Validate immutable inputs and write the initial independent job file."""

    if args.max_account_concurrency < 1 or args.request_timeout <= 0:
        raise ValueError('concurrency and timeout must be positive')
    snapshot = _read_json(args.target_snapshot)
    accounts = _read_json(args.accounts_file)
    if not isinstance(snapshot, dict) or not isinstance(accounts, list):
        raise ValueError('snapshot must be an object and accounts must be an array')
    if _text(snapshot.get('jobId')) != _text(args.job_id):
        raise ValueError('snapshot jobId does not match --job-id')
    expected_sha = _text(snapshot.get('sha256'))
    if re.fullmatch(r'[0-9a-f]{64}', expected_sha) is None or stable_snapshot_sha256(snapshot) != expected_sha:
        raise ValueError('target snapshot sha256 mismatch')
    requested = {
        'minSid': snapshot.get('requestedMinSid'),
        'maxSid': snapshot.get('requestedMaxSid'),
    }
    eligible = eligible_manual_accounts(
        accounts,
        requested,
        accounts_base_dir=args.accounts_file.parent,
    )
    work_items = build_work_items(eligible, snapshot.get('targets') or [], requested)
    job = build_initial_job(args.job_id, snapshot, eligible, work_items)
    job_dir = args.output_root / args.job_id
    atomic_write_json(job_dir / 'job.json', job)
    return job


def main(argv: Sequence[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    job = prepare_offline_job(args)
    print(json.dumps({
        'ok': True,
        'jobId': job['jobId'],
        'targetUnionTotal': job['targetUnionTotal'],
        'attemptTotal': job['attemptTotal'],
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
