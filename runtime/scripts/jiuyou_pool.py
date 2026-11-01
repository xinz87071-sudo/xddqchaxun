"""Monthly Jiuyou coverage and concurrent manual-scope collection from a shared CSV."""
from __future__ import annotations

import argparse
import csv
from datetime import datetime, timedelta, timezone
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import uuid

from account_pool_lock import pool_lock
from jiuyou_scope_schedule import execute_manual_scope_jobs

CHINA = timezone(timedelta(hours=8))
JIUYOU_ZONE_COUNT = 20
DEFAULT_POOL = pathlib.Path('D:/桌面/问鼎台5199/runtime/secrets/cross_accounts.private.csv')

# These failures are emitted while obtaining a proxy, before an account has
# reached the game login flow.  Continuing the batch after one of them would
# send the same unavailable provider request once per account.  Keep the
# values explicit and map them to one generic, non-sensitive run reason below;
# never put provider URLs, response bodies, or credentials in the persisted
# state.
PROXY_PROVIDER_STOP_CODES = frozenset({
    'proxy_order_invalid',
    'proxy_api_whitelist',
    'proxy_provider_rate_limited',
    'proxy_provider_rejected',
})
PROXY_PROVIDER_STOP_REASON = 'proxy_provider_unavailable'


class WorkerInterpreterConfigError(ValueError):
    """Raised when an explicit worker Python interpreter is unusable.

    The exception deliberately contains no path or environment value.  Its
    message may be surfaced by a caller, so configuration diagnostics must not
    disclose filesystem layout or other process configuration.
    """

    code = 'invalid_worker_interpreter'

    def __init__(self):
        super().__init__('invalid worker interpreter configuration')


def resolve_worker_python(environment=None):
    """Resolve the interpreter used to launch the Jiuyou worker.

    Production may invoke this coordinator with a system Python while the
    worker dependencies are installed in a dedicated virtual environment.
    An explicit ``XDDQ_PYTHON`` therefore takes precedence, but it must be an
    absolute executable file.  If the variable is absent, retain the historic
    ``sys.executable`` behavior for local and test runners.
    """

    environment = os.environ if environment is None else environment
    configured = environment.get('XDDQ_PYTHON')
    if configured is None:
        return sys.executable
    value = str(configured).strip()
    if not value:
        raise WorkerInterpreterConfigError()
    try:
        candidate = pathlib.Path(value)
        valid = candidate.is_absolute() and candidate.is_file() and os.access(str(candidate), os.X_OK)
    except (OSError, ValueError):
        valid = False
    if not valid:
        raise WorkerInterpreterConfigError()
    return str(candidate)


def stamp():
    return datetime.now(CHINA).isoformat(timespec='seconds')


def atomic_json(path, data):
    path = pathlib.Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.tmp')
    try:
        temp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def load_accounts(path):
    path = pathlib.Path(path).resolve()
    with path.open(encoding='utf-8-sig', newline='') as f:
        reader = csv.DictReader(f)
        if not {'account_id', 'account', 'password'}.issubset(reader.fieldnames or []):
            raise ValueError('Shared CSV is missing required headers')
        rows = list(reader)
    result, seen = [], set()
    for row in rows:
        if not any(str(v or '').strip() for v in row.values()):
            continue
        account_id = str(row.get('account_id') or '').strip()
        if not account_id or account_id in seen:
            raise ValueError('Shared CSV contains missing or duplicate account_id')
        seen.add(account_id)
        material = str(row.get('login_material_path') or '').strip()
        material_path = pathlib.Path(material) if material else None
        if material_path is not None and not material_path.is_absolute():
            material_path = path.parent.parent / material_path
        status = str(row.get('token_status') or '').strip().lower()
        result.append({'accountId': account_id, 'tokenStatus': status,
                       'hasCredentials': bool(row.get('account', '').strip() and row.get('password', '').strip()),
                       'loginMaterialPath': str(material_path) if material_path and material_path.is_file() else None})
    return sorted(result, key=lambda row: row['accountId'])


def empty_state(month):
    return {'version': 1, 'eventMonth': month, 'accounts': {}, 'collections': {}, 'schedule': {}}


def eligible_accounts(accounts, refresh_login=False, allow_missing_material_refresh=False):
    """Return accounts safe for this mode without exposing credential fields.

    A credential refresh gets a fresh proxy and a new login attempt, so a
    previous ``error`` status is not a reason to skip that account.  An
    explicit ``disabled`` status remains a hard exclusion in every mode.
    """
    usable, excluded = [], {'accountError': 0, 'missingMaterial': 0, 'missingCredentials': 0}
    for account in accounts:
        status = account['tokenStatus']
        if status == 'disabled':
            excluded['accountError'] += 1
        elif refresh_login:
            if not account['hasCredentials']:
                excluded['missingCredentials'] += 1
            else:
                usable.append(account)
        elif status == 'error':
            excluded['accountError'] += 1
        elif status != 'valid' and not allow_missing_material_refresh:
            excluded['accountError'] += 1
        elif not account['loginMaterialPath']:
            # A missing/expired-on-disk login JSON is recoverable when the
            # shared pool still has credentials.  Mark the row so the worker
            # refreshes this account instead of trying to open a missing file.
            if account['hasCredentials']:
                refreshed = dict(account)
                refreshed['needsRefresh'] = True
                usable.append(refreshed)
            else:
                excluded['missingMaterial'] += 1
        else:
            usable.append(account)
    return usable, excluded


MANUAL_SCOPE_PATTERN = re.compile(r'([1-9]\d?):(upper|lower|final)')
MANUAL_HALF_ORDER = {'upper': 0, 'lower': 1, 'final': 2}


def _manual_scope_sort_key(scope):
    match = MANUAL_SCOPE_PATTERN.fullmatch(str(scope))
    if not match:
        raise ValueError('Invalid manual scope')
    return int(match.group(1)), MANUAL_HALF_ORDER[match.group(2)]


def plan_manual_collection(accounts, selection, disabled_accounts=None, event_month=None, force_refresh=False):
    """Build exactly the configured manual-schedule jobs.

    Manual mode intentionally does not consult discovery state and never adds
    backup accounts.  A configured scope is a locked assignment: unknown,
    disabled or unusable accounts fail the plan instead of silently
    disappearing or being replaced. A historical token error is diagnostic,
    not an administrative disable or a ban on a new login attempt.
    """
    if not isinstance(selection, dict):
        raise ValueError('Invalid manual primary account map')
    if not selection:
        raise ValueError('Manual schedule requires at least one selected scope')
    disabled = {str(account_id) for account_id in (disabled_accounts or [])}
    by_id = {account['accountId']: account for account in accounts}
    jobs = []
    for raw_scope in sorted(selection, key=_manual_scope_sort_key):
        scope = str(raw_scope)
        match = MANUAL_SCOPE_PATTERN.fullmatch(scope)
        account_id = str(selection[raw_scope] or '').strip()
        if not account_id:
            raise ValueError(f'Missing selected primary account for {scope}')
        account = by_id.get(account_id)
        if account is None:
            raise ValueError(f'Unknown selected primary account: {account_id}')
        if account_id in disabled or account.get('tokenStatus') == 'disabled':
            raise ValueError(f'Selected primary account is disabled: {account_id}')
        if not account.get('loginMaterialPath'):
            if not account.get('hasCredentials'):
                raise ValueError(f'Selected primary account has no login material or credentials: {account_id}')
        elif force_refresh and not account.get('hasCredentials'):
            raise ValueError(f'Selected primary account cannot refresh without credentials: {account_id}')
        job = dict(account)
        if force_refresh or (not account.get('loginMaterialPath') and account.get('hasCredentials')):
            job['needsRefresh'] = True
        job.update({
            'scopeKey': scope,
            'eventMonth': event_month,
            'zone': int(match.group(1)),
            'half': match.group(2),
        })
        jobs.append(job)
    return jobs


def plan_discovery(accounts, state, retry_failed=False):
    result = []
    for account in accounts:
        previous = state['accounts'].get(account['accountId'])
        if previous:
            classified = (previous.get('status') == 'success'
                          and previous.get('half') in ('upper', 'lower', 'final')
                          and isinstance(previous.get('zone'), int)
                          and 1 <= previous['zone'] <= JIUYOU_ZONE_COUNT)
            if classified or (previous.get('status') != 'success' and not retry_failed):
                continue
        result.append(dict(account))
    return result


def plan_collection(accounts, state, selection=None):
    selection = selection or {}
    groups = {}
    for account in accounts:
        saved = state['accounts'].get(account['accountId'], {})
        if saved.get('status') != 'success' or saved.get('half') not in ('upper', 'lower', 'final'):
            continue
        key = f"{saved['zone']}:{saved['half']}"
        groups.setdefault(key, []).append(account)
    result = []
    for key, candidates in sorted(groups.items()):
        preferred = selection.get(key)
        if preferred and preferred not in {a['accountId'] for a in candidates}:
            raise ValueError('Selected primary account is not verified for this scope')
        primary = next((a for a in candidates if a['accountId'] == preferred), candidates[0])
        result.append({**primary, 'scopeKey': key, 'eventMonth': state['eventMonth'],
                       'zone': int(key.split(':')[0]), 'half': key.split(':')[1],
                       'backups': [a['accountId'] for a in candidates if a != primary]})
    return result


def _classified(saved):
    return (saved.get('status') == 'success'
            and saved.get('half') in ('upper', 'lower', 'final')
            and isinstance(saved.get('zone'), int)
            and 1 <= saved['zone'] <= JIUYOU_ZONE_COUNT)


def proxy_provider_stop_reason(result):
    """Return a safe batch-stop reason for provider-level proxy failures.

    A provider failure is deliberately different from account risk control:
    the former makes every remaining account use the same broken dependency,
    while the latter should still be recorded and (when requested) allow the
    rest of the batch to run.  Only the worker's structured stage/code pair
    can trigger this guard, and the returned reason is a fixed safe label.
    """
    if (result.get('stage') == 'proxy_extract'
            and result.get('failureCode') in PROXY_PROVIDER_STOP_CODES):
        return PROXY_PROVIDER_STOP_REASON
    return None


def plan_auto(accounts, state, selection=None, retry_failed=False):
    """Choose exactly one phase for a manual one-shot launcher.

    Discovery is deliberately a separate phase.  A first ``auto`` run never
    starts collection immediately after discovery, which makes a partial
    account pool visible and avoids collecting with an incomplete scope map.
    Failed or interrupted rows require an explicit ``--retry-failed``; they
    must not silently turn into a collection run.
    """
    pending = []
    blocked = []
    for account in accounts:
        saved = state['accounts'].get(account['accountId'], {})
        if _classified(saved):
            continue
        if saved.get('status') == 'running' or (saved.get('status') == 'failed' and not retry_failed):
            blocked.append(account['accountId'])
            continue
        pending.append(account)
    if blocked:
        return {'phase': 'blocked', 'reason': 'manual_review_required', 'blockedAccounts': blocked, 'jobs': []}
    if pending:
        return {'phase': 'discover', 'jobs': plan_discovery(accounts, state, retry_failed=retry_failed)}
    return {'phase': 'collect', 'jobs': plan_collection(accounts, state, selection)}


def _safe_label(value):
    label = re.sub(r'[^\w.-]+', '_', str(value or '')).strip('._')
    return label[:80] or 'item'


def run_folder_name(started_at=None):
    current = started_at or datetime.now(CHINA)
    return current.strftime('%Y%m%d_%H%M%S_%f')[:-3]


def allocate_run_folder(output_root, started_at=None):
    root = pathlib.Path(output_root)
    root.mkdir(parents=True, exist_ok=True)
    base = root / run_folder_name(started_at)
    candidate = base
    suffix = 2
    while candidate.exists():
        candidate = root / f'{base.name}_{suffix:02d}'
        suffix += 1
    candidate.mkdir()
    return candidate


def job_output_path(output_root, run_folder, index, mode, job):
    if mode == 'discover':
        suffix = _safe_label(job['accountId'])
    else:
        suffix = f"{_safe_label(job.get('zone'))}-{_safe_label(job.get('half'))}-{_safe_label(job['accountId'])}"
    return pathlib.Path(output_root) / run_folder / f'{index + 1:03d}-{mode}-{suffix}.json'


def execute_jobs(mode, jobs, state, state_path, output_root, worker, interval=10, continue_on_error=False):
    run_id = uuid.uuid4().hex
    started_at = datetime.now(CHINA)
    run_folder = allocate_run_folder(output_root, started_at)
    run = {'id': run_id, 'mode': mode, 'startedAt': started_at.isoformat(timespec='seconds'),
           'outputDirectory': str(run_folder), 'ok': True, 'completed': False,
           'failedCount': 0, 'results': []}
    stopped_reason = None
    for index, job in enumerate(jobs):
        key = job['accountId'] if mode == 'discover' else job['scopeKey']
        bucket = state['accounts'] if mode == 'discover' else state['collections']
        output = job_output_path(output_root, run_folder.name, index, mode, job)
        bucket[key] = {'status': 'running', 'accountId': job['accountId'], 'startedAt': stamp()}
        atomic_json(state_path, state)
        try:
            response = worker(job, output)
            scope = response.get('scope') or {}
            if response.get('ok') and mode == 'discover':
                if (scope.get('eventMonth') != state['eventMonth'] or scope.get('half') not in ('upper', 'lower', 'final')
                        or not isinstance(scope.get('zone'), int) or not 1 <= scope['zone'] <= JIUYOU_ZONE_COUNT):
                    response = {'ok': False, 'failureCode': 'scope_mismatch'}
            if response.get('ok'):
                scope_fields = {k: scope[k] for k in ('zone', 'half', 'groupCount') if k in scope}
                saved = {'status': 'success', 'accountId': job['accountId'], 'finishedAt': stamp(),
                         'output': str(output), **scope_fields}
                database_import = response.get('databaseImport')
                if mode == 'collect' and isinstance(database_import, dict):
                    status = database_import.get('status')
                    score_updates = database_import.get('scoreUpdateCount')
                    settled_groups = database_import.get('settledGroupCount')
                    if (status in ('created', 'updated', 'duplicate')
                            and isinstance(score_updates, int) and score_updates >= 0
                            and isinstance(settled_groups, int) and settled_groups >= 0):
                        saved['databaseImport'] = {
                            'status': status,
                            'scoreUpdateCount': score_updates,
                            'settledGroupCount': settled_groups,
                        }
            else:
                saved = {'status': 'failed', 'accountId': job['accountId'], 'finishedAt': stamp(),
                         'failureCode': str(response.get('failureCode', 'worker_failed'))[:80],
                         'stage': str(response.get('stage', 'worker'))[:80]}
        except Exception:
            saved = {'status': 'failed', 'accountId': job['accountId'], 'finishedAt': stamp(), 'failureCode': 'worker_failed'}
        bucket[key] = saved
        run['results'].append(saved)
        run['ok'] = run['ok'] and saved['status'] == 'success'
        if saved['status'] != 'success':
            run['failedCount'] += 1
        stop_reason = proxy_provider_stop_reason(saved)
        if stop_reason:
            stopped_reason = stop_reason
            run['stoppedReason'] = stop_reason
        state['lastRun'] = run
        atomic_json(state_path, state)
        if stop_reason:
            # Do not treat this as a permanent halt.  The explicit state above
            # is enough for a later run to retry after the provider is fixed;
            # stopping here only prevents redundant calls in this batch.
            break
        if not run['ok'] and not continue_on_error:
            break
        if index + 1 < len(jobs):
            time.sleep(interval)
    run['finishedAt'] = stamp()
    run['completed'] = stopped_reason is None and len(run['results']) == len(jobs)
    state['lastRun'] = run
    atomic_json(state_path, state)
    atomic_json(run_folder / 'job.json', run)
    return run


def due_actions(config, state, now):
    if config.get('enabled') is not True:
        return []
    local = now.astimezone(CHINA)
    if config.get('scheduleMode', 'legacy') == 'manual':
        collection_at = str(config.get('collectionAt') or '').strip()
        current_month = local.strftime('%Y-%m')
        # Manual plans are one-shot Beijing-local slots.  A monthly state
        # reset must never replay a slot belonging to a previous month.
        if (not collection_at or state.get('eventMonth') != current_month
                or collection_at[:7] != current_month):
            return []
        current_slot = local.strftime('%Y-%m-%dT%H:%M')
        if current_slot >= collection_at and collection_at not in state['schedule'].get('collectionAttempts', []):
            return ['collect']
        return []
    day, clock = local.day, local.strftime('%H:%M')
    actions = []
    if day >= config.get('discoveryDay', 5) and clock >= config.get('discoveryTime', '10:00'):
        if not state['schedule'].get('discoveryAttempted'):
            actions.append('discover')
    date = local.strftime('%Y-%m-%d')
    collection_at = str(config.get('collectionAt') or '').strip()
    if collection_at:
        current_slot = local.strftime('%Y-%m-%dT%H:%M')
        if current_slot >= collection_at and collection_at not in state['schedule'].get('collectionAttempts', []):
            actions.append('collect')
    elif local.isoweekday() in config.get('collectionWeekdays', []) and clock >= config.get('collectionTime', '21:30'):
        if date not in state['schedule'].get('collectionAttempts', []):
            actions.append('collect')
    return actions


def validate_config(config):
    import re
    schedule_mode = config.get('scheduleMode', 'legacy')
    if schedule_mode not in ('legacy', 'manual'):
        raise ValueError('Invalid schedule mode')
    enabled = config.get('enabled', False)
    if type(enabled) is not bool:
        raise ValueError('Invalid schedule switch')
    if schedule_mode == 'legacy':
        for field in ('discoveryTime', 'collectionTime'):
            if not re.fullmatch(r'(?:[01]\d|2[0-3]):[0-5]\d', str(config.get(field, ''))):
                raise ValueError('Invalid schedule time')
    collection_at = str(config.get('collectionAt') or '')
    if collection_at and not re.fullmatch(r'\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d', collection_at):
        raise ValueError('Invalid collection datetime')
    if collection_at:
        try:
            datetime.strptime(collection_at, '%Y-%m-%dT%H:%M')
        except ValueError as error:
            raise ValueError('Invalid collection datetime') from error
    if schedule_mode == 'manual' and enabled and not collection_at:
        raise ValueError('Manual schedule requires collection datetime')
    if schedule_mode == 'legacy':
        if type(config.get('discoveryDay')) is not int or not 1 <= config['discoveryDay'] <= 28:
            raise ValueError('Invalid discovery day')
        if not isinstance(config.get('collectionWeekdays'), list) or any(type(d) is not int or not 1 <= d <= 7 for d in config['collectionWeekdays']):
            raise ValueError('Invalid weekdays')
    for field in ('disabledAccounts',):
        if not isinstance(config.get(field, []), list):
            raise ValueError('Invalid disabled account list')
    if not isinstance(config.get('primaryAccounts', {}), dict):
        raise ValueError('Invalid primary account map')
    scope_pattern = MANUAL_SCOPE_PATTERN if schedule_mode == 'manual' else re.compile(r'\d+:(?:upper|lower|final)')
    if schedule_mode == 'manual' and enabled and not config.get('primaryAccounts'):
        raise ValueError('Manual schedule requires at least one selected scope')
    for scope in config.get('primaryAccounts', {}):
        if not scope_pattern.fullmatch(str(scope)):
            raise ValueError('Invalid primary account scope')
    if type(config.get('refreshLogin', False)) is not bool:
        raise ValueError('Invalid schedule switch')
    return config


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['auto', 'plan', 'discover', 'collect', 'tick', 'resume'])
    parser.add_argument('--pool', type=pathlib.Path, default=DEFAULT_POOL)
    parser.add_argument('--config', type=pathlib.Path)
    parser.add_argument('--state-dir', type=pathlib.Path)
    parser.add_argument('--account-id', action='append', default=[])
    parser.add_argument('--limit', type=int, default=0)
    parser.add_argument('--execute', action='store_true')
    parser.add_argument('--retry-failed', action='store_true')
    parser.add_argument('--continue-on-error', action='store_true',
                        help='完成本轮剩余账号后再返回失败状态；auto 默认开启')
    parser.add_argument('--refresh-login', action='store_true')
    parser.add_argument('--interval', type=float, default=10)
    args = parser.parse_args(argv)
    try:
        if args.limit < 0 or args.interval < 0:
            raise ValueError('Negative limit or interval')
        runtime = args.pool.resolve().parent.parent
        state_dir = args.state_dir or runtime / 'outputs' / 'jiuyou_pool'
        config_path = args.config or runtime / 'config' / 'jiuyou_schedule.json'
        config = validate_config(json.loads(config_path.read_text(encoding='utf-8-sig'))) if config_path.exists() else {
            'enabled': False, 'scheduleMode': 'legacy', 'discoveryDay': 5, 'discoveryTime': '10:00',
            'collectionWeekdays': [6], 'collectionTime': '21:30'}
        # Manual scopes now run in-process. Honor the pre-existing configured
        # worker interpreter before taking the pool lock, including venv deps.
        if (args.execute and config.get('scheduleMode') == 'manual'
                and (args.action != 'tick' or config.get('enabled'))
                and os.environ.get('XDDQ_JIUYOU_REEXEC') != '1'):
            worker_python = resolve_worker_python()
            if pathlib.Path(worker_python).resolve() != pathlib.Path(sys.executable).resolve():
                command = [worker_python, str(pathlib.Path(__file__).resolve()), *(sys.argv[1:] if argv is None else argv)]
                return subprocess.run(command, env=dict(os.environ, XDDQ_JIUYOU_REEXEC='1')).returncode
        with pool_lock(runtime / "locks" / "jiuyou-scheduler" / "sentinel"):
            now = datetime.now(CHINA)
            month = now.strftime('%Y-%m')
            state_path = state_dir / f'{month}.json'
            state = json.loads(state_path.read_text(encoding='utf-8')) if state_path.exists() else empty_state(month)
            if state.get('version') != 1 or state.get('eventMonth') != month:
                raise ValueError('Invalid month state')
            interrupted = any(row.get('status') == 'running'
                              for field in ('accounts', 'collections') for row in state[field].values())
            accounts = load_accounts(args.pool)
            known = {a['accountId'] for a in accounts}
            if set(args.account_id) - known:
                raise ValueError('Unknown account selection')
            schedule_mode = config.get('scheduleMode', 'legacy')
            manual_mode = schedule_mode == 'manual'
            accounts = [a for a in accounts if (not args.account_id or a['accountId'] in args.account_id)]
            if not manual_mode:
                accounts = [a for a in accounts if a['accountId'] not in config.get('disabledAccounts', [])]
            # ``auto`` is the password-refresh launcher: every account gets a
            # fresh proxy and one login attempt, including historical errors.
            refresh_login = (args.refresh_login or args.action == 'auto'
                             or (args.action == 'tick' and config.get('refreshLogin') is True))
            usable, excluded = eligible_accounts(
                accounts,
                refresh_login,
                allow_missing_material_refresh=manual_mode,
            )
            if args.action == 'resume':
                if not args.execute:
                    print(json.dumps({'ok': True, 'dryRun': True, 'halted': state.get('halted', False)}))
                    return 0
                state['halted'] = False
                for field in ('accounts', 'collections'):
                    for row in state[field].values():
                        if row.get('status') == 'running':
                            row.update(status='failed', failureCode='interrupted')
                atomic_json(state_path, state)
                print(json.dumps({'ok': True, 'halted': False, 'failedAccountsRetained': True}))
                return 0
            is_auto = args.action == 'auto'
            # A full auto pass must not lose the remaining pool because one
            # account is under risk control. Each failed account is still only
            # attempted once in this run and remains recorded for the next pass.
            continue_on_error = args.continue_on_error or is_auto or manual_mode
            retry_failed = args.retry_failed or is_auto
            mode = 'discover' if args.action == 'plan' else args.action
            auto_plan = None
            if is_auto:
                if state.get('halted') or interrupted:
                    auto_plan = {'phase': 'blocked', 'reason': 'manual_review_required', 'blockedAccounts': [], 'jobs': []}
                else:
                    auto_plan = plan_auto(usable, state, config.get('primaryAccounts'), retry_failed)
                if auto_plan['phase'] == 'blocked':
                    result = {'ok': False, 'dryRun': not args.execute, 'eventMonth': month,
                              'reason': auto_plan['reason'],
                              'blockedAccounts': auto_plan.get('blockedAccounts', [])}
                    print(json.dumps(result, ensure_ascii=False))
                    return 0 if not args.execute else 1
                mode = auto_plan['phase']
                actions = [mode]
            else:
                actions = due_actions(config, state, now) if mode == 'tick' else [mode]
            if mode == 'tick' and (state.get('halted') or interrupted):
                print(json.dumps({'ok': False, 'halted': True, 'reason': 'manual_review_required'}))
                return 1
            plans = {}
            if is_auto:
                jobs = auto_plan['jobs']
                if args.limit:
                    jobs = jobs[:args.limit]
                plans[mode] = jobs
            else:
                for action in actions:
                    if manual_mode:
                        if action != 'collect':
                            raise ValueError('Manual schedule does not support discovery')
                        jobs = plan_manual_collection(
                            accounts,
                            config.get('primaryAccounts'),
                            config.get('disabledAccounts'),
                            event_month=month,
                            force_refresh=refresh_login,
                        )
                    else:
                        jobs = (plan_discovery(usable, state, retry_failed) if action == 'discover'
                                else plan_collection(usable, state, config.get('primaryAccounts')))
                    if args.limit:
                        jobs = jobs[:args.limit]
                    plans[action] = jobs
            if not args.execute:
                print(json.dumps({'ok': True, 'dryRun': True, 'eventMonth': month, 'poolCount': len(accounts),
                                  'eligibleCount': len(usable), 'excluded': excluded,
                                  'autoPhase': mode if is_auto else None,
                                  'plans': {k: [{f: v for f, v in j.items() if f != 'loginMaterialPath'} for j in jobs] for k, jobs in plans.items()}}, ensure_ascii=False))
                return 0
            if args.action == 'plan':
                raise ValueError('Plan is read-only')
            # Resolve and validate the worker interpreter before mutating the
            # schedule or starting the first subprocess.  An invalid explicit
            # setting must never be misreported as a worker JSON parse error.
            worker_python = resolve_worker_python() if any(plans.values()) else None
            for action, jobs in plans.items():
                if mode == 'tick' and action == 'collect':
                    jobs = (plan_manual_collection(
                                accounts,
                                config.get('primaryAccounts'),
                                config.get('disabledAccounts'),
                                event_month=month,
                                force_refresh=refresh_login,
                            ) if manual_mode else plan_collection(usable, state, config.get('primaryAccounts')))
                    if args.limit:
                        jobs = jobs[:args.limit]
                if not jobs:
                    continue
                if mode == 'tick':
                    if action == 'discover':
                        state['schedule']['discoveryAttempted'] = stamp()
                    else:
                        attempt_key = str(config.get('collectionAt') or '').strip() or now.strftime('%Y-%m-%d')
                        state['schedule'].setdefault('collectionAttempts', []).append(attempt_key)
                    atomic_json(state_path, state)
                if manual_mode and action == 'collect':
                    result = execute_manual_scope_jobs(jobs, state, state_path, runtime, pool_file=args.pool.resolve())
                    print(json.dumps(result, ensure_ascii=False))
                    if not result['ok']:
                        return 1
                    continue
                def worker(job, output):
                    command = [worker_python, str(pathlib.Path(__file__).with_name('jiuyou_proxy_runner.py')),
                               '--mode', action, '--output', str(output)]
                    if refresh_login or job.get('needsRefresh'):
                        if not job['hasCredentials']:
                            return {'ok': False, 'failureCode': 'missing_credentials'}
                        command += ['--account-id', job['accountId'], '--private-csv', str(args.pool.resolve())]
                    else:
                        if not job['loginMaterialPath']:
                            return {'ok': False, 'failureCode': 'missing_login_material'}
                        command += ['--login-json', job['loginMaterialPath']]
                    if action == 'collect':
                        command += ['--expected-month', month, '--expected-zone', str(job['zone']), '--expected-half', job['half']]
                    env = dict(os.environ, XDDQ_RUNTIME_ROOT=str(runtime), XDDQ_PRIVATE_CSV_AUTHORITATIVE='1', PYTHONIOENCODING='utf-8')
                    child = subprocess.run(command, env=env, capture_output=True, text=True, encoding='utf-8', timeout=900)
                    try:
                        result = json.loads(child.stdout.strip().splitlines()[-1])
                    except (ValueError, IndexError):
                        return {'ok': False, 'failureCode': 'invalid_worker_response'}
                    if child.returncode != 0:
                        result['ok'] = False
                    if result.get('ok'):
                        payload = json.loads(output.read_text(encoding='utf-8'))
                        if action == 'discover':
                            result['scope'] = payload
                        elif payload.get('format') != 'wendingtai-jiuyou-import' or (
                            payload.get('capture', {}).get('eventMonth'), payload.get('capture', {}).get('zone'),
                            payload.get('capture', {}).get('half')) != (month, job['zone'], job['half']):
                            return {'ok': False, 'failureCode': 'invalid_collection_artifact'}
                    return result
                result = execute_jobs(action, jobs, state, state_path, state_dir / 'runs', worker,
                                      args.interval, continue_on_error=continue_on_error)
                print(json.dumps(result, ensure_ascii=False))
                if not result['ok']:
                    # A provider-level proxy stop is a transient dependency
                    # guard, not an account/manual-review halt.  Leave the
                    # month eligible for an explicit retry after the provider
                    # is repaired; normal non-continuable failures retain the
                    # existing halt behavior.
                    state['halted'] = (False if result.get('stoppedReason') == PROXY_PROVIDER_STOP_REASON
                                       else not continue_on_error)
                    atomic_json(state_path, state)
                    return 1
            return 0
    except WorkerInterpreterConfigError as error:
        print(json.dumps({'ok': False, 'errorType': 'configuration_error',
                          'failureCode': error.code, 'reason': 'configuration_error'}))
        return 1
    except ValueError as error:
        # Manual selections are user-authored configuration.  Return a stable
        # safe reason so unknown/disabled/missing assignments are visible
        # instead of being mistaken for an empty plan.
        print(json.dumps({'ok': False, 'errorType': 'configuration_error',
                          'reason': str(error)[:160]}))
        return 1
    except Exception as error:
        print(json.dumps({'ok': False, 'errorType': type(error).__name__, 'reason': 'configuration_or_pool_busy'}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
