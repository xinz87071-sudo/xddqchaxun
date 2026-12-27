#!/usr/bin/env python3
"""Independent, scoped game-rating backfill collector.

This module deliberately does not reuse or modify the existing monthly rating
job.  Task planning, artifacts, diagnostics, and long-term coverage state are
kept under their own schema.  The actual WSS executor is added separately; the
helpers in this file are intentionally deterministic and offline-testable.
"""

from __future__ import annotations

from account_task_lock import AccountBusy, account_keys, task_lease, storage_transaction
from rating_quota_collection import detail_quota_observation, persist_quota_observations, save_quota_observations

import argparse
import asyncio
import dataclasses
import datetime as dt
import hashlib
import json
import os
import pathlib
import re
import sqlite3
import sys
import tempfile
from typing import Any, Awaitable, Callable, Iterable, Mapping, Sequence
from login_diagnostics import (
    LoginStageError, failure_details, record_runtime_stage, sanitize_diagnostics, persist_account_evidence,
)


SCHEMA_VERSION = 2
CROSS_REQUEST_ID = 22106
CROSS_RESPONSE_ID = 2106
GROUP_REQUEST_ID = 201604
GROUP_RESPONSE_ID = 1604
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
    'queryMethod',
    'requestSent',
    'requestCount',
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
    'quotaOnly',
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
    home_region_id: int | None = None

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


ConnectAndLogin = Callable[[argparse.Namespace, bool], Awaitable[tuple[Any, int, str, dict[str, Any], list[dict[str, Any]]]]]
RequestUnionDetail = Callable[[Any, int, int, int, float, list[dict[str, Any]]], Awaitable[dict[str, Any]]]
TopologyRecorder = Callable[..., Awaitable[dict[str, Any]]]
PersistRatings = Callable[..., dict[str, int]]
Sleep = Callable[[float], Awaitable[None]]
MANUAL_RATING_TOPOLOGY_SOURCE_PATH = 'manual-rating-backfill#201651'


@dataclasses.dataclass
class _ManualTopologyCandidate:
    region_id: Any
    player_id: int


@dataclasses.dataclass
class _ManualTopologySession:
    """Minimal adapter for the shared logged-in-session topology recorder."""

    candidate: _ManualTopologyCandidate
    websocket: Any
    rating_topology_attempted: bool = False
    rating_topology_result: dict[str, Any] | None = None
    rating_topology_lock: asyncio.Lock = dataclasses.field(
        default_factory=asyncio.Lock, repr=False,
    )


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
        if not isinstance(parsed, dict) or type(parsed.get('ret')) is not int or parsed['ret'] != 0:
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
    account_id: str = '',
    ignore_saved_scope: bool = False,
) -> list[EligibleManualAccount]:
    """Return only accounts that can execute the new manual job right now.

    Block launcher jobs select an account by its verified home-server block and
    pass ``ignore_saved_scope`` with an explicit account id; that explicit
    responsibility is the requested range, never a silent fallback for a stale
    saved scope.
    """

    requested_range = _range(requested)
    if requested_range is None:
        raise ValueError('requested mountain range is invalid')
    base_dir = pathlib.Path(accounts_base_dir) if accounts_base_dir is not None else None
    selected: list[EligibleManualAccount] = []
    seen_ids: set[str] = set()
    explicit_account_id = _text(account_id)
    if ignore_saved_scope and not explicit_account_id:
        raise ValueError('ignoring saved scope requires an explicit account id')
    for account in accounts:
        if not isinstance(account, Mapping):
            continue
        row_account_id = _text(account.get('id'))
        scope = parse_manual_scope(account)
        use_requested_scope = ignore_saved_scope and row_account_id == explicit_account_id
        responsibility = requested_range if use_requested_scope else intersect_scope(scope, requested_range)
        raw_path = _text(account.get('loginMaterialPath'))
        if (
            not row_account_id
            or row_account_id in seen_ids
            or (explicit_account_id and row_account_id != explicit_account_id)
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
        home_region_id = account.get('regionId')
        if not _is_int(home_region_id) or home_region_id < 1:
            home_region_id = None
        selected.append(EligibleManualAccount(
            account_id=row_account_id,
            account_label=_text(account.get('label')) or row_account_id,
            home_mountain_sid=home_sid,
            responsibility_min_sid=responsibility['minSid'],
            responsibility_max_sid=responsibility['maxSid'],
            login_material_path=material_path,
            login_player_id=login['playerId'],
            token=login['token'],
            ws_address=login['wsAddress'],
            home_region_id=home_region_id,
        ))
        seen_ids.add(row_account_id)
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
        'requestSentCount': 0,
        'successWithoutRateCount': 0,
        'serverRejectedCount': 0,
        'suspectedRateLimitCount': 0,
        'notExecutedAfterStopCount': 0,
        'loginUnavailableCount': 0,
        'validMemberRatingCount': 0,
        'persistedMemberRatingCount': 0,
        'completeMissingMountainRanges': [],
        'noTargetMountainRanges': [],
        'unassignedMountainRanges': [],
        'participatingAccountCount': len(participating),
        'participatingAccounts': participating,
    }


def normalize_game_rate(value: Any) -> int | None:
    if _is_int(value) and 0 <= value <= 4:
        return value
    if isinstance(value, str) and value.strip() in {'0', '1', '2', '3', '4'}:
        return int(value.strip())
    return None


def valid_game_rate(value: Any) -> bool:
    return normalize_game_rate(value) is not None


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
        rate = normalize_game_rate(member.get('rate'))
        if player_id is None or rate is None:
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
        rate = normalize_game_rate(member.get('rate'))
        if player_id is None or rate is None:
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


def _now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).astimezone().isoformat(timespec='seconds')


def _attempt_payload(
    *,
    job_id: str,
    item: ManualRatingWorkItem,
    started_at: str,
    finished_at: str,
    classification: Mapping[str, Any],
    request_id: int | None = None,
    response_id: int | None = None,
    query_method: str = '',
    request_sent: bool = False,
    request_count: int = 0,
) -> dict[str, Any]:
    target = item.target
    account = item.account
    return {
        'jobId': job_id,
        'attemptSequence': item.attempt_sequence,
        'accountId': account.account_id,
        'accountLabel': account.account_label,
        'homeMountainSid': account.home_mountain_sid,
        'responsibilityMinSid': account.responsibility_min_sid,
        'responsibilityMaxSid': account.responsibility_max_sid,
        'targetSid': target['targetSid'],
        'targetRegionId': target['targetRegionId'],
        'targetUnionId': target['targetUnionId'],
        'targetServerId': target['targetServerId'],
        'unionName': target['unionName'],
        'requestId': request_id,
        'responseId': response_id,
        'queryMethod': query_method,
        'requestSent': request_sent,
        'requestCount': max(0, int(request_count)),
        'ret': classification.get('ret'),
        'memberCount': classification.get('memberCount', 0),
        'validRateCount': classification.get('validRateCount', 0),
        'startedAt': started_at,
        'finishedAt': finished_at,
        'status': classification.get('status', 'unknown_error'),
        'errorCategory': classification.get('errorCategory', 'unknown_error'),
        'message': classification.get('message', ''),
        'members': list(classification.get('members') or []),
        'persisted': False,
        'persistedMemberRatingCount': 0,
    }


def _exception_category(error: BaseException, *, login_stage: bool) -> str:
    if isinstance(error, LoginStageError) and error.status in {'no_response', 'network_error'}:
        return 'timeout' if error.status == 'no_response' else 'login_unavailable' if login_stage else 'protocol_error'
    message = f'{type(error).__name__}: {error}'.lower()
    if isinstance(error, (asyncio.TimeoutError, TimeoutError)) or 'timeout' in message or '超时' in message:
        return 'timeout'
    if login_stage:
        return 'login_unavailable'
    if isinstance(error, (ValueError, TypeError, RuntimeError)):
        return 'protocol_error'
    return 'unknown_error'


def _failure_attempts(
    job_id: str,
    items: Sequence[ManualRatingWorkItem],
    *,
    error: str,
    error_category: str,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for item in items:
        now = _now_iso()
        classification = classify_rating_response(error=error, error_category=error_category)
        rows.append(_attempt_payload(
            job_id=job_id,
            item=item,
            started_at=now,
            finished_at=now,
            classification=classification,
        ))
    return rows


def _not_executed_attempts(
    job_id: str,
    items: Sequence[ManualRatingWorkItem],
    *,
    message: str,
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for item in items:
        now = _now_iso()
        rows.append(_attempt_payload(
            job_id=job_id,
            item=item,
            started_at=now,
            finished_at=now,
            classification={
                'status': 'not_executed_after_stop',
                'errorCategory': 'account_stopped',
                'message': message,
                'ret': None,
                'memberCount': 0,
                'validRateCount': 0,
                'members': [],
            },
        ))
    return rows


@task_lease(lambda b: account_keys(b["account"].account_id, accounts_file=b["accounts_file"]))
async def collect_account_targets(
    account: EligibleManualAccount,
    work_items: Sequence[ManualRatingWorkItem],
    *,
    job_id: str,
    request_timeout: float,
    connect_and_login: ConnectAndLogin,
    db_path: pathlib.Path | str | None = None,
    topology_recorder: TopologyRecorder | None = None,
    topology_results: list[dict[str, Any]] | None = None,
    login_diagnostics_results: list[dict[str, Any]] | None = None,
    accounts_file: pathlib.Path | str | None = None,
    request_union_detail: RequestUnionDetail | None = None,
    request_union_detail_cross: RequestUnionDetail | None = None,
    request_union_detail_in_group: RequestUnionDetail | None = None,
    request_sleep: float = 0,
    sleep: Sleep = asyncio.sleep,
    quota_only_keys: frozenset[tuple[int, str]] = frozenset(),
) -> list[dict[str, Any]]:
    """Collect one account's frozen targets over one serial WSS session."""

    items = sorted(
        [item for item in work_items if item.account.account_id == account.account_id],
        key=lambda item: item.attempt_sequence,
    )
    if not items:
        return []
    cross_request = request_union_detail_cross or request_union_detail
    group_request = request_union_detail_in_group or request_union_detail
    if cross_request is None or group_request is None:
        raise ValueError('both union-detail requesters are required')
    if request_sleep < 0:
        raise ValueError('request_sleep must not be negative')
    # The file can disappear or be replaced after planning, so validate it at
    # execution time instead of trusting the in-memory eligibility projection.
    login = _load_login_material(account.login_material_path)
    if login is None:
        return _failure_attempts(
            job_id,
            items,
            error='登录材料在任务执行时不可用',
            error_category='login_unavailable',
        )

    connection_args = argparse.Namespace(
        login_json=str(account.login_material_path),
        login_player_id=login['playerId'],
        token=login['token'],
        ws_url=login['wsAddress'],
        language='zh_cn',
        login_timeout=max(1.0, float(request_timeout)),
        ping_wait=1.0,
        send_ping=False,
        record_account_diagnostics=accounts_file is not None,
        accounts_file=str(accounts_file or ''),
        account_id=account.account_id,
        _resolved_login_material_path=str(account.login_material_path),
    )
    ws: Any = None

    def publish_login_evidence() -> None:
        evidence = sanitize_diagnostics(getattr(connection_args, '_login_diagnostics', None))
        if login_diagnostics_results is not None:
            login_diagnostics_results.append({'accountId': account.account_id, 'loginDiagnostics': evidence})
        persist_account_evidence(connection_args)

    async def connect_session() -> tuple[Any, int, list[dict[str, Any]], _ManualTopologySession]:
        connected_ws, connected_player_id, _ws_url, _login_rsp, connected_frames = await connect_and_login(
            connection_args, False,
        )
        topology_session = _ManualTopologySession(
            candidate=_ManualTopologyCandidate(
                region_id=account.home_region_id,
                player_id=connected_player_id,
            ),
            websocket=connected_ws,
        )
        return connected_ws, connected_player_id, connected_frames, topology_session

    async def observe_session_topology(topology_session: _ManualTopologySession) -> None:
        if topology_recorder is None:
            return
        home_region_id = account.home_region_id
        if not _is_int(home_region_id) or home_region_id <= 0:
            observation: dict[str, Any] = {
                'confirmed': False,
                'recorded': False,
                'status': 'invalid_home_region_id',
            }
        elif db_path is None:
            observation = {
                'confirmed': False,
                'recorded': False,
                'status': 'db_path_unavailable',
            }
        else:
            try:
                observation = await topology_recorder(
                    topology_session,
                    db_path=db_path,
                    timeout=float(request_timeout),
                    source_path=MANUAL_RATING_TOPOLOGY_SOURCE_PATH,
                )
            except Exception:
                # Topology is supplementary evidence; never break an otherwise
                # valid rating session and never serialize raw exception text.
                observation = {
                    'confirmed': False,
                    'recorded': False,
                    'status': 'collector_error',
                }
        if topology_results is not None:
            raw_status = observation.get('status') if isinstance(observation, Mapping) else None
            safe_statuses = {
                'baseline', 'upgrade', 'same_topology', 'request_failed',
                'invalid_home_region_id', 'invalid_login_player_id',
                'invalid_timeout', 'ledger_write_failed', 'collector_error', 'ignored',
                'db_path_unavailable', 'already_attempted',
            }
            status = raw_status if isinstance(raw_status, str) and raw_status in safe_statuses else 'unknown'
            region_id = observation.get('regionId') if isinstance(observation, Mapping) else None
            if not _is_int(region_id) or region_id <= 0:
                region_id = home_region_id if _is_int(home_region_id) and home_region_id > 0 else None
            server_count = observation.get('serverCount') if isinstance(observation, Mapping) else None
            topology_results.append({
                'accountId': account.account_id,
                'regionId': region_id,
                'sourcePath': MANUAL_RATING_TOPOLOGY_SOURCE_PATH,
                'confirmed': observation.get('confirmed') is True if isinstance(observation, Mapping) else False,
                'recorded': observation.get('recorded') is True if isinstance(observation, Mapping) else False,
                'status': status,
                'serverCount': server_count if _is_int(server_count) and server_count > 0 else None,
            })

    async def close_session(current_ws: Any) -> None:
        if current_ws is None:
            return
        try:
            await current_ws.close()
        except Exception:
            pass

    try:
        ws, login_player_id, raw_frames, topology_session = await connect_session()
        await observe_session_topology(topology_session)
    except BaseException as error:  # account-level failure must not cancel peers
        if isinstance(error, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
            raise
        detail = failure_details(error, 'wss_login')
        record_runtime_stage(connection_args, detail['phase'], detail['status'], code=detail['code'],
                             http_status=detail.get('httpStatus'))
        publish_login_evidence()
        category = _exception_category(error, login_stage=True)
        return _failure_attempts(
            job_id,
            items,
            error=f'{type(error).__name__}: {error}',
            error_category=category,
        )

    results: list[dict[str, Any]] = []
    sent_request_count = 0

    async def send_request(
        requester: RequestUnionDetail,
        item: ManualRatingWorkItem,
        *,
        pace: bool = True,
    ) -> dict[str, Any]:
        nonlocal sent_request_count
        if pace and sent_request_count > 0 and request_sleep > 0:
            await sleep(float(request_sleep))
        sent_request_count += 1
        return await requester(
            ws,
            login_player_id,
            int(item.target['targetUnionId']),
            int(item.target['targetServerId']),
            float(request_timeout),
            raw_frames,
        )

    try:
        for index, item in enumerate(items):
            quota_only = (item.target['targetRegionId'], item.target['targetUnionId']) in quota_only_keys
            started_at = _now_iso()
            item_request_count = 0
            request_id = CROSS_REQUEST_ID
            response_id = CROSS_RESPONSE_ID
            query_method = 'union_detail'
            try:
                item_request_count += 1
                response = await send_request(cross_request, item)
                classification = classify_rating_response(response)
                if classification.get('ret') == 30:
                    # This is a business-response retry, NOT login expiry.
                    # Reuse the same material once; never call SDK refresh or
                    # mark tokenStatus expired from a union-detail return code.
                    await close_session(ws)
                    ws = None
                    if request_sleep > 0:
                        await sleep(float(request_sleep))
                    ws, login_player_id, raw_frames, topology_session = await connect_session()
                    await observe_session_topology(topology_session)
                    item_request_count += 1
                    response = await send_request(cross_request, item, pace=False)
                    classification = classify_rating_response(response)
                if (
                    not quota_only and classification.get('status') == 'success_without_rate'
                    and account.home_region_id is not None
                    and item.target.get('targetRegionId') == account.home_region_id
                ):
                    request_id = GROUP_REQUEST_ID
                    response_id = GROUP_RESPONSE_ID
                    query_method = 'union_detail_in_group_fallback'
                    item_request_count += 1
                    response = await send_request(group_request, item)
                    classification = classify_rating_response(response)
            except BaseException as error:  # a broken session ends only this account
                if isinstance(error, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
                    raise
                category = _exception_category(error, login_stage=False)
                classification = classify_rating_response(
                    error=f'{type(error).__name__}: {error}',
                    error_category=category,
                )
                finished_at = _now_iso()
                results.append(_attempt_payload(
                    job_id=job_id,
                    item=item,
                    started_at=started_at,
                    finished_at=finished_at,
                    classification=classification,
                    request_id=request_id if item_request_count else None,
                    response_id=response_id if item_request_count else None,
                    query_method=query_method if item_request_count else '',
                    request_sent=item_request_count > 0,
                    request_count=item_request_count,
                ))
                remaining = items[index + 1:]
                if remaining:
                    results.extend(_not_executed_attempts(
                        job_id,
                        remaining,
                        message='账号会话在前一目标异常后停止，未继续发送请求',
                    ))
                break
            finished_at = _now_iso()
            attempt = _attempt_payload(
                job_id=job_id,
                item=item,
                started_at=started_at,
                finished_at=finished_at,
                classification=classification,
                request_id=request_id,
                response_id=response_id,
                query_method=query_method,
                request_sent=True,
                request_count=item_request_count,
            )
            attempt['_quota'] = detail_quota_observation(
                response, item.target['targetRegionId'], item.target['targetUnionId'],
                item.target['targetServerId'], finished_at,
            )
            if quota_only:
                # The existing detail response can include a member list. It
                # must not be normalized into new rating writes for this mode.
                attempt.update(members=[], validRateCount=0, quotaOnly=True)
                if attempt['_quota'] is not None and not attempt['_quota'].get('quota_error'):
                    attempt.update(status='success', errorCategory='', message='取得妖盟名额上限')
                elif attempt.get('status') == 'success':
                    attempt.update(status='failed', errorCategory='quota_missing',
                                   message='待评级补全：未取得完整妖盟名额上限')
            results.append(attempt)
            ret = classification.get('ret')
            if ret == 1654 or (ret == 30 and item_request_count >= 2):
                remaining = items[index + 1:]
                if remaining:
                    results.extend(_not_executed_attempts(
                        job_id,
                        remaining,
                        message=(
                            '触发疑似限流，当前账号已停止，后续目标未发送'
                            if ret == 1654
                            else '重建会话后仍返回 ret=30，当前账号已停止，后续目标未发送'
                        ),
                    ))
                break
    finally:
        record_runtime_stage(connection_args, 'business',
            'passed' if len(results) == len(items) and all(row.get('status') == 'success' for row in results) else 'failed')
        await close_session(ws)
        record_runtime_stage(connection_args, 'connection', 'closed')
        publish_login_evidence()
    return results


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


def summarize_current_month_rating_coverage(
    targets: Iterable[Mapping[str, Any]],
    rated_members: Mapping[tuple[int, str, str], int],
    requested: Mapping[str, Any],
) -> dict[str, Any]:
    """Derive cumulative month coverage from durable ratings, not this job's attempts."""
    normalized_targets = _targets_in_range(targets, requested)
    target_union_keys = {
        (target['targetRegionId'], target['targetUnionId'])
        for target in normalized_targets
    }
    rated_union_keys = {
        (region_id, union_id)
        for (region_id, union_id, _player_id), rate in rated_members.items()
        if (region_id, union_id) in target_union_keys
        and _normalize_stored_game_rate(rate) is not None
    }
    missing = calculate_complete_missing_ranges(
        normalized_targets,
        rated_union_keys,
        requested,
    )
    return {
        'status': 'available',
        'targetUnionTotal': len(target_union_keys),
        'targetUnionRated': len(target_union_keys & rated_union_keys),
        'targetUnionMissing': len(target_union_keys - rated_union_keys),
        'ratedMemberCount': sum(
            1
            for (region_id, union_id, _player_id), rate in rated_members.items()
            if (region_id, union_id) in target_union_keys
            and _normalize_stored_game_rate(rate) is not None
        ),
        'completeMissingMountainRanges': missing['completeMissingMountainRanges'],
        'noTargetMountainRanges': missing['noTargetMountainRanges'],
        'mountains': missing['mountains'],
    }


def _normalize_stored_game_rate(value: Any) -> int | None:
    if _is_int(value) and 0 <= value <= 4:
        return value
    return None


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


def mark_job_failed(
    path: pathlib.Path | str,
    job_id: str,
    error: BaseException,
    *,
    now: str | None = None,
) -> dict[str, Any]:
    """Preserve durable progress while transitioning an interrupted job."""

    destination = pathlib.Path(path)
    current: dict[str, Any] = {}
    try:
        loaded = json.loads(destination.read_text(encoding='utf-8-sig'))
        if isinstance(loaded, dict) and _text(loaded.get('jobId')) == _text(job_id):
            current = loaded
    except (FileNotFoundError, OSError, UnicodeError, json.JSONDecodeError):
        pass
    finished_at = now or _now_iso()
    failed = {
        'schemaVersion': SCHEMA_VERSION,
        'type': 'manual-rating-backfill',
        **current,
        'jobId': _text(job_id),
        'status': 'failed',
        'phase': _text(current.get('phase')) or 'planning',
        'updatedAt': finished_at,
        'finishedAt': finished_at,
        # Persist only the exception class. Raw exception text may contain a
        # token, URL, cookie, login path, or decoded protocol material.
        'message': f'采集器异常退出：{type(error).__name__}',
    }
    atomic_write_json(destination, failed)
    return failed


def append_attempt_record(path: pathlib.Path | str, record: Mapping[str, Any]) -> dict[str, Any]:
    destination = pathlib.Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    payload = {field: record.get(field) for field in ATTEMPT_FIELDS if field in record}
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


def _rating_month(value: Any) -> str:
    parsed = _parse_checked_at(value)
    if parsed is None:
        return ''
    return parsed.astimezone(dt.timezone(dt.timedelta(hours=8))).strftime('%Y-%m')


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


@storage_transaction(lambda b: b["path"])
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
        if not isinstance(current, dict) or current.get('schemaVersion') not in (1, SCHEMA_VERSION):
            return False
    else:
        current = {'schemaVersion': SCHEMA_VERSION, 'updatedAt': '', 'currentMonth': '', 'months': {}, 'mountains': {}}
    month = _rating_month(checked_at)
    if not month:
        return False
    if current.get('schemaVersion') == 1:
        # Migrate each legacy row into its Beijing month instead of carrying it
        # into every future month.
        migrated: dict[str, dict[str, Any]] = {}
        for sid, row in (current.get('mountains') or {}).items():
            if not isinstance(row, dict):
                continue
            legacy_month = _rating_month(row.get('checkedAt'))
            if legacy_month:
                migrated.setdefault(legacy_month, {'updatedAt': '', 'mountains': {}})['mountains'][sid] = row
        current = {'schemaVersion': SCHEMA_VERSION, 'updatedAt': _text(current.get('updatedAt')), 'currentMonth': '', 'months': migrated, 'mountains': {}}
    months = current.get('months') if isinstance(current.get('months'), dict) else {}
    month_entry = months.get(month) if isinstance(months.get(month), dict) else {}
    mountains = month_entry.get('mountains') if isinstance(month_entry.get('mountains'), dict) else {}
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
    next_months = dict(months)
    next_months[month] = {'updatedAt': updated_at, 'mountains': next_mountains}
    atomic_write_json(destination, {
        'schemaVersion': SCHEMA_VERSION,
        'updatedAt': updated_at,
        'currentMonth': month,
        'months': next_months,
        # Compatibility for older local tooling; monthly readers use months.
        'mountains': next_mountains,
    })
    return True


def _unassigned_ranges(
    accounts: Sequence[EligibleManualAccount],
    requested: Mapping[str, Any],
) -> list[dict[str, int]]:
    requested_range = _range(requested)
    if requested_range is None:
        return []
    assigned: set[int] = set()
    for account in accounts:
        start = max(requested_range['minSid'], account.responsibility_min_sid)
        end = min(requested_range['maxSid'], account.responsibility_max_sid)
        if start <= end:
            assigned.update(range(start, end + 1))
    return compact_sid_ranges(
        sid
        for sid in range(requested_range['minSid'], requested_range['maxSid'] + 1)
        if sid not in assigned
    )


def _safe_persist_count(result: Mapping[str, Any], key: str) -> int:
    value = result.get(key)
    return value if _is_int(value) and value >= 0 else 0


def _attempt_statistics(rows: Iterable[Mapping[str, Any]]) -> dict[str, int]:
    materialized = list(rows)
    return {
        'requestSentCount': sum(
            max(0, int(row.get('requestCount') or 0))
            for row in materialized
        ),
        'successWithoutRateCount': sum(row.get('status') == 'success_without_rate' for row in materialized),
        'serverRejectedCount': sum(row.get('status') == 'server_rejected' for row in materialized),
        'suspectedRateLimitCount': sum(row.get('status') == 'suspected_rate_limit' for row in materialized),
        'notExecutedAfterStopCount': sum(row.get('status') == 'not_executed_after_stop' for row in materialized),
        'loginUnavailableCount': sum(row.get('status') == 'login_unavailable' for row in materialized),
    }


def combined_target_coverage(db_path, month, targets, output_root):
    from query_rating_management import query_rating_management
    result = query_rating_management(db_path, month, [
        {'unionId': target['targetUnionId'], 'sourceRegionIds': [target['targetRegionId']],
         'homeServerId': target['targetServerId']}
        for target in targets
    ], evidence_root=output_root)
    return {row['unionId']: row for row in result['rows']}


async def run_manual_rating_backfill(
    *,
    job: Mapping[str, Any],
    snapshot: Mapping[str, Any],
    accounts: Sequence[EligibleManualAccount],
    work_items: Sequence[ManualRatingWorkItem],
    db_path: pathlib.Path | str,
    job_path: pathlib.Path | str,
    attempts_path: pathlib.Path | str,
    state_path: pathlib.Path | str,
    max_account_concurrency: int,
    request_timeout: float,
    request_sleep: float = 0,
    accounts_file: pathlib.Path | str | None = None,
    connect_and_login: ConnectAndLogin | None = None,
    request_union_detail: RequestUnionDetail | None = None,
    request_union_detail_cross: RequestUnionDetail | None = None,
    request_union_detail_in_group: RequestUnionDetail | None = None,
    topology_recorder: TopologyRecorder | None = None,
    persist_ratings: PersistRatings | None = None,
    quota_output_root: pathlib.Path | str | None = None,
    sleep: Sleep = asyncio.sleep,
) -> dict[str, Any]:
    """Execute account workers and serialize every database write by sequence."""

    if max_account_concurrency < 1 or request_timeout <= 0 or request_sleep < 0:
        raise ValueError('concurrency and timeout must be positive; request sleep must not be negative')
    use_default_connector = connect_and_login is None
    if (
        connect_and_login is None
        or (request_union_detail is None and request_union_detail_cross is None)
        or (request_union_detail is None and request_union_detail_in_group is None)
    ):
        from direct_cross_top_unions_ws import (  # local verified protocol module
            request_union_detail_cross as protocol_request_union_detail_cross,
            request_union_detail_in_group as protocol_request_union_detail_in_group,
            ws_connect_and_login as protocol_connect_and_login,
        )
        connect_and_login = connect_and_login or protocol_connect_and_login
        request_union_detail_cross = (
            request_union_detail_cross
            or request_union_detail
            or protocol_request_union_detail_cross
        )
        request_union_detail_in_group = (
            request_union_detail_in_group
            or request_union_detail
            or protocol_request_union_detail_in_group
        )
    else:
        request_union_detail_cross = request_union_detail_cross or request_union_detail
        request_union_detail_in_group = request_union_detail_in_group or request_union_detail
    if use_default_connector and topology_recorder is None:
        # Only the production default WSS connector enables the real 201651
        # observation. Injected offline/test connectors stay network-free.
        from collect_full_union_pool import record_session_rating_topology
        topology_recorder = record_session_rating_topology
    if persist_ratings is None:
        from history_db import persist_game_ratings
        persist_ratings = persist_game_ratings

    mutable_job = dict(job)
    job_id = _text(mutable_job.get('jobId'))
    if not job_id:
        raise ValueError('jobId is required')
    expected_sequences = sorted(item.attempt_sequence for item in work_items)
    if expected_sequences != list(range(1, len(work_items) + 1)):
        raise ValueError('work item attemptSequence must be contiguous from 1')
    requested = {
        'minSid': snapshot.get('requestedMinSid'),
        'maxSid': snapshot.get('requestedMaxSid'),
    }
    if _range(requested) is None:
        raise ValueError('snapshot requested range is invalid')

    coverage_targets = _targets_in_range(snapshot.get('targets') or [], requested)
    quota_only_keys = frozenset()
    if quota_output_root is not None:
        before = combined_target_coverage(db_path, _rating_month(_now_iso()), coverage_targets, quota_output_root)
        quota_only_keys = frozenset((t['targetRegionId'], t['targetUnionId']) for t in coverage_targets
                                    if before.get(t['targetUnionId'], {}).get('backfillReason') == 'quota_missing')

    mutable_job.update({
        'status': 'running',
        'phase': 'collecting',
        'updatedAt': _now_iso(),
        'attemptTotal': len(work_items),
    })
    atomic_write_json(job_path, mutable_job)

    items_by_account: dict[str, list[ManualRatingWorkItem]] = {}
    account_by_id = {account.account_id: account for account in accounts}
    for item in work_items:
        items_by_account.setdefault(item.account.account_id, []).append(item)
    semaphore = asyncio.Semaphore(max_account_concurrency)
    topology_observations: list[dict[str, Any]] = []
    login_observations: list[dict[str, Any]] = []

    async def account_worker(account_id: str) -> list[dict[str, Any]]:
        account = account_by_id.get(account_id)
        items = items_by_account[account_id]
        if account is None:
            return _failure_attempts(
                job_id,
                items,
                error='规划账号在执行账号集合中不存在',
                error_category='login_unavailable',
            )
        async with semaphore:
            try:
                return await collect_account_targets(
                    account,
                    items,
                    job_id=job_id,
                    request_timeout=request_timeout,
                    request_sleep=request_sleep,
                    connect_and_login=connect_and_login,
                    db_path=db_path,
                    topology_recorder=topology_recorder,
                    topology_results=topology_observations,
                    login_diagnostics_results=login_observations,
                    accounts_file=accounts_file,
                    request_union_detail_cross=request_union_detail_cross,
                    request_union_detail_in_group=request_union_detail_in_group,
                    sleep=sleep,
                    quota_only_keys=quota_only_keys,
                )
            except asyncio.CancelledError:
                raise
            except AccountBusy as error:
                return _failure_attempts(job_id, items, error=str(error), error_category='account_busy')
            except Exception as error:
                return _failure_attempts(
                    job_id,
                    items,
                    error=f'{type(error).__name__}: {error}',
                    error_category='unknown_error',
                )

    collected_groups = await asyncio.gather(*(
        account_worker(account_id)
        for account_id in sorted(items_by_account)
    ))
    collected = sorted(
        [row for group in collected_groups for row in group],
        key=lambda row: row.get('attemptSequence', 0),
    )
    by_sequence = {
        row.get('attemptSequence'): row
        for row in collected
        if _is_int(row.get('attemptSequence'))
    }
    for item in work_items:
        if item.attempt_sequence not in by_sequence:
            by_sequence[item.attempt_sequence] = _failure_attempts(
                job_id,
                [item],
                error='账号 worker 未返回本次计划尝试',
                error_category='unknown_error',
            )[0]
    collected = [by_sequence[sequence] for sequence in expected_sequences]

    if topology_recorder is not None:
        mutable_job['ratingTopology'] = {
            'sourcePath': MANUAL_RATING_TOPOLOGY_SOURCE_PATH,
            'observationCount': len(topology_observations),
            'confirmedCount': sum(item['confirmed'] for item in topology_observations),
            'recordedCount': sum(item['recorded'] for item in topology_observations),
            'observations': topology_observations,
        }
    mutable_job['loginDiagnosticsByAccount'] = login_observations
    mutable_job.update({'phase': 'persisting', 'updatedAt': _now_iso()})
    atomic_write_json(job_path, mutable_job)
    processed: list[dict[str, Any]] = []
    valid_member_count = 0
    persisted_member_count = 0
    quota_rows = []
    for row in collected:
        quota = row.pop('_quota', None)
        if quota is not None:
            quota_rows.append(quota)
        valid_member_count += max(0, int(row.get('validRateCount') or 0))
        if (row.get('targetRegionId'), row.get('targetUnionId')) in quota_only_keys:
            if row.get('status') == 'success' and quota is not None:
                row['quotaOnly'] = True
        elif row.get('status') == 'success' and row.get('members'):
            try:
                persist_result = persist_ratings(
                    row['members'],
                    region_id=int(row['targetRegionId']),
                    union_id=str(row['targetUnionId']),
                    recorded_at=str(row['finishedAt']),
                    job_id=job_id,
                    attempt_sequence=int(row['attemptSequence']),
                    db_path=db_path,
                )
                observed = _safe_persist_count(persist_result, 'observed')
                if observed < 1:
                    failure = classify_rating_response(
                        error='评级事务已完成，但没有匹配到当前在盟成员',
                        error_category='persist_failed',
                    )
                    row.update({
                        'status': failure['status'],
                        'errorCategory': failure['errorCategory'],
                        'message': failure['message'],
                        'persisted': False,
                        'persistedMemberRatingCount': 0,
                    })
                else:
                    row['persisted'] = True
                    row['persistedMemberRatingCount'] = observed
                    persisted_member_count += observed
            except Exception as error:
                failure = classify_rating_response(
                    error=f'{type(error).__name__}: {error}',
                    error_category='persist_failed',
                )
                row.update({
                    'status': failure['status'],
                    'errorCategory': failure['errorCategory'],
                    'message': failure['message'],
                    'persisted': False,
                    'persistedMemberRatingCount': 0,
                })
        processed.append(row)
        append_attempt_record(attempts_path, row)
        mutable_job.update({
            'attemptCompleted': len(processed),
            **_attempt_statistics(processed),
            'validMemberRatingCount': valid_member_count,
            'persistedMemberRatingCount': persisted_member_count,
            'updatedAt': _now_iso(),
        })
        atomic_write_json(job_path, mutable_job)

    merged = merge_target_attempts(processed)
    successful_keys = {
        (row['targetRegionId'], row['targetUnionId'])
        for row in merged
        if row['status'] == 'success'
    }
    missing = calculate_complete_missing_ranges(
        snapshot.get('targets') or [],
        successful_keys,
        requested,
    )
    target_total = len(_targets_in_range(snapshot.get('targets') or [], requested))
    success_total = len(successful_keys)
    attempt_had_failure = any(
        row.get('status') != 'success' or (row.get('persisted') is not True and row.get('quotaOnly') is not True)
        for row in processed
    )
    final_status = (
        'completed'
        if target_total == success_total and not attempt_had_failure
        else 'completed_with_failures'
    )
    quota_write_failed = False
    quota_database_write_failed = False
    if quota_output_root is not None:
        try:
            save_quota_observations(quota_output_root, quota_rows)
        except (OSError, ValueError, KeyError, TypeError):
            quota_write_failed = True
        else:
            try:
                persist_quota_observations(db_path, quota_rows)
            except (OSError, sqlite3.Error, ValueError, KeyError, TypeError):
                quota_database_write_failed = True
    finished_at = _now_iso()
    rating_month = _rating_month(finished_at)
    monthly_coverage: dict[str, Any]
    monthly_mountains: list[dict[str, Any]] | None = None
    try:
        from history_db import query_monthly_rated_members_from_db

        rated_members = query_monthly_rated_members_from_db(db_path, rating_month)
        monthly_coverage = summarize_current_month_rating_coverage(
            snapshot.get('targets') or [],
            rated_members,
            requested,
        )
        monthly_coverage['ratingMonth'] = rating_month
        if quota_output_root is not None:
            target_ids = {target['targetUnionId'] for target in coverage_targets}
            by_id = combined_target_coverage(db_path, rating_month, coverage_targets, quota_output_root)
            by_reason = {reason: 0 for reason in ('complete', 'rating_missing', 'quota_missing', 'both_missing', 'unknown')}
            for uid in target_ids:
                by_reason[by_id.get(uid, {}).get('backfillReason', 'unknown')] += 1
            mutable_job['backfillCounts'] = by_reason
            success_total = by_reason['complete']
            final_status = (
                'completed'
                if target_total == success_total and not (
                    attempt_had_failure or quota_write_failed or quota_database_write_failed
                )
                else 'completed_with_failures'
            )
            complete_keys = {(t['targetRegionId'], t['targetUnionId']) for t in coverage_targets
                             if by_id.get(t['targetUnionId'], {}).get('backfillReason') == 'complete'}
            missing = calculate_complete_missing_ranges(coverage_targets, complete_keys, requested)
            monthly_mountains = missing['mountains'] if by_reason['unknown'] == 0 else None
        else:
            monthly_mountains = monthly_coverage['mountains']
        # The independent state file is cumulative month evidence; keep the
        # fields below as this run's request/attempt diagnostics.
        monthly_coverage = {key: value for key, value in monthly_coverage.items() if key != 'mountains'}
    except Exception:
        if quota_output_root is not None:
            success_total = 0
            final_status = 'completed_with_failures'
            mutable_job['backfillCounts'] = {'complete': 0, 'rating_missing': 0, 'quota_missing': 0, 'both_missing': 0, 'unknown': target_total}
        monthly_coverage = {
            'status': 'unknown',
            'ratingMonth': rating_month,
            'reason': 'monthly_rating_database_unavailable',
        }

    mutable_job.update({
        'status': final_status,
        'phase': 'summarizing',
        'updatedAt': finished_at,
        'finishedAt': finished_at,
        'targetUnionCompleted': target_total,
        'targetUnionSuccess': success_total,
        'targetUnionFailed': max(0, target_total - success_total),
        'attemptCompleted': len(processed),
        **_attempt_statistics(processed),
        'validMemberRatingCount': valid_member_count,
        'persistedMemberRatingCount': persisted_member_count,
        'completeMissingMountainRanges': missing['completeMissingMountainRanges'],
        'noTargetMountainRanges': missing['noTargetMountainRanges'],
        'unassignedMountainRanges': _unassigned_ranges(accounts, requested),
        'monthlyCoverage': monthly_coverage,
        **({'message': '名额写入未完成，请重试'} if quota_write_failed else {}),
        **({'quotaDatabaseWriteFailed': True, 'message': '名额已归档，数据库写入失败，可从归档回填'}
           if quota_database_write_failed else {}),
    })
    atomic_write_json(job_path, mutable_job)
    if monthly_mountains is not None:
        try:
            mutable_job['stateUpdated'] = update_manual_rating_backfill_state(
                state_path,
                mutable_job,
                monthly_mountains,
            )
        except Exception:
            mutable_job['stateUpdated'] = False
            mutable_job['stateUpdateError'] = '长期评级核查状态写入失败'
    else:
        mutable_job['stateUpdated'] = False
        mutable_job['stateUpdateError'] = '当月评级数据库不可用，累计状态未更新'
    atomic_write_json(job_path, mutable_job)
    return mutable_job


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
    parser.add_argument('--request-sleep', type=float, default=0.0)
    parser.add_argument('--account-id', default='')
    parser.add_argument(
        '--ignore-account-scope',
        action='store_true',
        help='仅与 --account-id 一起使用：以本次请求范围作为该账号责任范围（区块启动器不会改写账号已保存范围）',
    )
    return parser


def _read_json(path: pathlib.Path) -> Any:
    return json.loads(path.read_text(encoding='utf-8-sig'))


def _load_cli_plan(args: argparse.Namespace) -> tuple[
    dict[str, Any],
    list[EligibleManualAccount],
    list[ManualRatingWorkItem],
    dict[str, Any],
]:
    if args.max_account_concurrency < 1 or args.request_timeout <= 0 or args.request_sleep < 0:
        raise ValueError('concurrency and timeout must be positive; request sleep must not be negative')
    snapshot = _read_json(args.target_snapshot)
    raw_accounts = _read_json(args.accounts_file)
    if not isinstance(snapshot, dict) or not isinstance(raw_accounts, list):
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
    normalized_targets = _targets_in_range(snapshot.get('targets') or [], requested)
    if not normalized_targets:
        raise ValueError('目标快照没有可采集妖盟，任务未执行')
    ignore_saved_scope = bool(getattr(args, 'ignore_account_scope', False))
    if ignore_saved_scope and not _text(args.account_id):
        raise ValueError('--ignore-account-scope 需要显式 --account-id')
    eligible = eligible_manual_accounts(
        raw_accounts,
        requested,
        accounts_base_dir=args.accounts_file.parent,
        account_id=args.account_id,
        ignore_saved_scope=ignore_saved_scope,
    )
    if _text(args.account_id) and not eligible:
        raise ValueError('指定账号刷新后仍没有可用登录材料或有效责任范围')
    work_items = build_work_items(eligible, normalized_targets, requested)
    if not work_items:
        raise ValueError('没有可用账号覆盖目标妖盟，任务未执行')
    job = build_initial_job(args.job_id, snapshot, eligible, work_items)
    return snapshot, eligible, work_items, job


def prepare_offline_job(args: argparse.Namespace) -> dict[str, Any]:
    """Validate immutable inputs and write the initial independent job file."""

    _snapshot, _eligible, _work_items, job = _load_cli_plan(args)
    job_dir = args.output_root / args.job_id
    atomic_write_json(job_dir / 'job.json', job)
    return job


async def run_from_args(args: argparse.Namespace) -> dict[str, Any]:
    snapshot, accounts, work_items, job = _load_cli_plan(args)
    job_dir = args.output_root / args.job_id
    atomic_write_json(job_dir / 'job.json', job)
    return await run_manual_rating_backfill(
        job=job,
        snapshot=snapshot,
        accounts=accounts,
        work_items=work_items,
        db_path=args.db,
        job_path=job_dir / 'job.json',
        attempts_path=job_dir / 'attempts.jsonl',
        state_path=args.state_file,
        max_account_concurrency=args.max_account_concurrency,
        request_timeout=args.request_timeout,
        request_sleep=args.request_sleep,
        accounts_file=args.accounts_file,
        quota_output_root=args.output_root.parent,
    )


def main(argv: Sequence[str] | None = None) -> int:
    args = build_arg_parser().parse_args(argv)
    try:
        job = asyncio.run(run_from_args(args))
    except KeyboardInterrupt:
        return 130
    except Exception as error:
        try:
            mark_job_failed(
                args.output_root / args.job_id / 'job.json',
                args.job_id,
                error,
            )
        except Exception:
            pass
        print(json.dumps({'ok': False, 'jobId': _text(args.job_id), 'status': 'failed'}, ensure_ascii=False), file=sys.stderr)
        return 1
    print(json.dumps({
        'ok': job['status'] in FINAL_STATUSES,
        'jobId': job['jobId'],
        'status': job['status'],
        'targetUnionTotal': job['targetUnionTotal'],
        'attemptTotal': job['attemptTotal'],
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
