"""Shared login boundary. No retries, queue replay, credential logging or game actions.

Legacy refresh/capture entry points delegate here. Private results may carry a
material pointer in-process/on disk; only the v2 projection is public API data.
"""
from __future__ import annotations

import argparse
from contextlib import contextmanager
from datetime import datetime, timezone
import json
import os
from pathlib import Path
import re
import threading
from typing import Any, Mapping
import uuid

from account_pool_lock import pool_lock
from account_task_lock import AccountBusy, AccountLease, account_lease
from login_diagnostics import LoginStageError, mark_failure, mark_stage, material_ready, sanitize_diagnostics
from runtime_paths import runtime_root

_LOCK = threading.RLock()
_LOCAL = threading.local()


class GatewayBusy(LoginStageError):
    def __init__(self):
        super().__init__('channel', 'failed', message='登录网关正在处理其他登录，本次未开始')


@contextmanager
def login_lock():
    """Serialize SDK/capture work, not entire collection jobs; not a job queue."""
    with _LOCK:
        if getattr(_LOCAL, 'depth', 0):
            yield
            return
        try:
            with pool_lock(runtime_root(__file__) / 'locks' / 'login-gateway' / 'sentinel'):
                _LOCAL.depth = 1
                try:
                    yield
                finally:
                    _LOCAL.depth = 0
        except RuntimeError as exc:
            if str(exc) == 'Shared account pool is busy':
                raise GatewayBusy() from None
            raise


def _server_id(value):
    return value if type(value) is int and 100_000 <= value <= 9_999_999 else None


def _candidates(value):
    if not isinstance(value, (list, tuple)) or len(value) > 256 or any(_server_id(v) is None for v in value):
        return []
    return list(dict.fromkeys(value))


def decorate_job(value: Mapping[str, Any], *, source: str = 'pool') -> dict[str, Any]:
    """Add v2 fields while retaining the legacy private job/result contract."""
    result = dict(value)
    diagnostic = sanitize_diagnostics(value.get('loginDiagnostics'))
    evidence = diagnostic.get('lastFailure') or next(({'phase': p, **diagnostic['stages'][p]}
        for p in ('wss_login', 'material', 'player_login', 'server_list', 'captcha', 'channel')
        if p in diagnostic['stages']), {})
    status = value.get('status')
    if status not in {'running', 'success', 'failed'}:
        status = 'success' if value.get('ok') is True else 'failed'
    selection = value.get('errorCode') == 'server_selection_required'
    state = 'needs_selection' if selection else {'running': 'running', 'success': 'succeeded', 'failed': 'failed'}[status]
    sid = _server_id(value.get('serverId'))
    player = str(value.get('playerId') or '')
    masked = player[:3] + '***' + player[-2:] if re.fullmatch(r'[0-9]{6,20}', player) else None
    result.update({
        'schemaVersion': 2, 'type': 'login-gateway', 'source': source,
        'id': value.get('id') or value.get('jobId'), 'status': status, 'state': state,
        'loginDiagnostics': diagnostic,
        'login': {key: evidence.get(key) for key in ('phase', 'status', 'code', 'substage')},
        'server': {'selection': 'required' if selection else 'discovered' if sid and
                   diagnostic['stages'].get('server_list', {}).get('status') == 'passed' else 'known' if sid else 'none',
                   'serverId': sid, 'candidates': _candidates(value.get('serverCandidates'))},
        'material': {'playerIdMasked': masked, 'materialPathPresent': bool(value.get('loginMaterialPath'))},
    })
    return result


def _save_job(job_id: str, directory: Path, payload):
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / f'{job_id}.json'
    temp = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.tmp')
    try:
        temp.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)


def _jobs_directory():
    return Path(os.environ.get('XDDQ_OUTPUTS_ROOT') or runtime_root(__file__) / 'outputs') / 'collection_jobs'


def run_pool_refresh(implementation, account_id: str, **kwargs):
    job_id = kwargs.get('job_id') or str(uuid.uuid4())
    if not isinstance(job_id, str) or not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', job_id):
        raise ValueError('Invalid login job id')
    directory = Path(kwargs.get('jobs_dir') or _jobs_directory())
    kwargs.update(job_id=job_id, jobs_dir=directory)
    started = datetime.now(timezone.utc).isoformat()
    try:
        from refresh_login_material_from_credentials import ACCOUNTS_FILE, PRIVATE_CSV
        with account_lease(account_id, accounts_file=kwargs.get('accounts_file', ACCOUNTS_FILE),
                           private_csv=kwargs.get('private_csv', PRIVATE_CSV)):
            result = implementation(account_id, **kwargs)
    except AccountBusy as exc:
        result = {'ok': False, 'jobId': job_id, 'accountId': account_id, 'errorCode': 'account_busy',
                  'skipped': True, 'error': str(exc), 'message': str(exc)}
    result = decorate_job(result)
    # The backend's own job includes progress, timestamps and safe fixed errors.
    # Preserve it rather than replacing it with the smaller private return value.
    existing = {}
    path = directory / f'{job_id}.json'
    if path.exists():
        try:
            existing = json.loads(path.read_text(encoding='utf-8'))
            if not isinstance(existing, dict):
                existing = {}
        except (OSError, ValueError):
            existing = {}
    _save_job(job_id, directory, decorate_job({'createdAt': started,
        'finishedAt': datetime.now(timezone.utc).isoformat(), **existing, **result}))
    return result


def refresh_pool(account_id: str, **kwargs):
    # The compatibility wrapper supplies its own implementation, including for
    # modules imported under aliases. This avoids duplicating backend state.
    from refresh_login_material_from_credentials import refresh_account_login_material
    return refresh_account_login_material(account_id, **kwargs)


def capture_current(implementation, *args, **kwargs):
    with AccountLease(['device:mumu']):
        return implementation(*args, **kwargs)


def credentials_material(username: str, password: str, *, server_id: int | None,
                         region_id: int = 0, dependencies: Mapping[str, Any] | None = None):
    """Ephemeral overview credentials: never add them to the account library."""
    import channel_login
    import game_session
    import game_server_discovery
    import http.cookiejar
    import urllib.request
    from network_profiles import DIRECT_PROFILE
    deps = dict(dependencies or {})
    diagnostic = sanitize_diagnostics(None)
    def record(phase, status, code):
        nonlocal diagnostic
        diagnostic = mark_stage(diagnostic, phase, status, code=code)
    with AccountLease(['37:' + username.strip().casefold()]):
        phase = 'account_storage'
        try:
            context_path = deps.get('sdk_context_path') or (
                Path(os.environ['XDDQ_SECRETS_ROOT']) / 'channel_sdk_context.local.json'
                if os.environ.get('XDDQ_SECRETS_ROOT') else channel_login.DEFAULT_CONTEXT_PATH)
            context = deps.get('sdk_context_loader', channel_login.load_sdk_context)(Path(context_path), allow_mumu=False)
            opener = urllib.request.build_opener(urllib.request.ProxyHandler({}),
                                                 urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
            phase = 'channel'
            record(phase, 'checking', None)
            sdk = deps.get('channel_login', channel_login.channel_login)(
                account=username, password=password, sdk_context=context, timeout=20., opener=opener, on_stage=record,
                network_profile=DIRECT_PROFILE)
            if not isinstance(sdk, Mapping) or sdk.get('ok') is not True:
                raise LoginStageError('channel', 'invalid_response')
            record('channel', 'passed', sdk.get('responseCode'))
            if server_id is None:
                phase = 'server_list'
                record(phase, 'checking', None)
                servers = game_server_discovery.fetch_role_servers(str(sdk.get('uid') or ''), opener=opener,
                    user_agent=channel_login.context_value(context, 'captcha_user_agent', default=game_server_discovery.DEFAULT_USER_AGENT))
                server_id = game_server_discovery.select_role_server(servers)
                record('server_list', 'passed', None)
            if _server_id(server_id) is None:
                raise LoginStageError('server_list', 'invalid_response')
            phase = 'player_login'
            record(phase, 'checking', None)
            payload = game_session.build_player_login_payload(
                app_pst=str(sdk.get('app_pst') or ''), uid=str(sdk.get('uid') or ''),
                uname=str(sdk.get('uname') or ''), client_id=str(sdk.get('client_id') or context.get('client_id') or ''),
                android_id=str(context.get('ue_androidid') or context.get('android_id') or ''),
                model=str(context.get('phone_model') or context.get('phone_model_name') or ''),
                package_id=str(context.get('package_id') or '35003001'))
            # Legacy dependency-injection fixtures have no opener parameter.
            player_fn = deps.get('player_login', game_session.post_player_login)
            raw = player_fn(server_id, payload, timeout=15., **({} if 'player_login' in deps else {'opener': opener}))
            material = game_session.normalize_player_login_response(raw)
            if material.get('createPlayer') in (True, 'true', '1', 1) or not str(material['playerId']).startswith(str(server_id)):
                raise LoginStageError('player_login', 'invalid_response')
            return material, context, material_ready(diagnostic)
        except Exception as exc:
            failure = exc if isinstance(exc, LoginStageError) else LoginStageError(phase,
                'storage_error' if phase == 'account_storage' else 'network_error' if isinstance(exc, OSError) else 'failed')
            failure.login_diagnostics = mark_failure(diagnostic, failure)
            raise failure from None


def failure_receipt(exc: Exception, *, source: str, account_id: str, job_id: str, created_at: str):
    """Only publish classified evidence; arbitrary exceptions can contain private data."""
    payload = {'ok': False, 'id': job_id, 'accountId': account_id,
               'createdAt': created_at, 'finishedAt': datetime.now(timezone.utc).isoformat()}
    if isinstance(exc, LoginStageError):
        previous = sanitize_diagnostics(getattr(exc, 'login_diagnostics', None))
        payload['loginDiagnostics'] = mark_failure(previous, exc)
        payload['errorCode'] = f'{exc.phase}_{exc.status}'
    else:
        categories = (
            (PermissionError, 'gateway_permission_error'),
            (ImportError, 'gateway_component_error'),
            (FileNotFoundError, 'gateway_file_missing'),
            (TimeoutError, 'gateway_timeout'),
            (OSError, 'gateway_io_error'),
            ((TypeError, AttributeError), 'gateway_contract_error'),
            ((ValueError, KeyError), 'gateway_data_error'),
        )
        payload['errorCode'] = next((code for kind, code in categories if isinstance(exc, kind)),
                                    'gateway_internal_error')
    return decorate_job(payload, source=source)


def main():
    parser = argparse.ArgumentParser(description='Unified pool/current-MuMu login gateway (no automatic retries)')
    parser.add_argument('--source', choices=('pool', 'mumu'), default='pool')
    parser.add_argument('--account-id', default='')
    parser.add_argument('--job-id', default='')
    parser.add_argument('--server-id', type=int, default=0)
    parser.add_argument('--no-server-discovery', action='store_true')
    parser.add_argument('--region-id', type=int, default=0)
    parser.add_argument('--adb', default='')
    parser.add_argument('--serial', default='')
    parser.add_argument('--timeout', type=float, default=20)
    parser.add_argument('--login-provider', default='',
                        help='单任务覆盖登录方式：legacy 或 ni；缺省使用账号保存的 loginMethod，未配置时使用 ni')
    args = parser.parse_args()
    if args.job_id and not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', args.job_id):
        parser.error('invalid --job-id')
    if args.source == 'pool' and not args.account_id:
        parser.error('--account-id is required for pool')
    if args.source == 'mumu' and args.region_id <= 0:
        parser.error('--region-id is required for mumu')
    created_at = datetime.now(timezone.utc).isoformat()
    try:
        if args.source == 'pool':
            result = refresh_pool(args.account_id, job_id=args.job_id, explicit_server_id=args.server_id or None,
                                  auto_discover_server=not args.no_server_discovery, timeout=args.timeout,
                                  login_provider=args.login_provider)
        else:
            import capture_mumu_login_material as capture
            capture.ROOT = runtime_root(__file__)
            capture.SECRETS_DIR = capture.ROOT / 'secrets' / 'login_materials'
            capture.OUTPUT_DIR = _jobs_directory().parent / 'login_captures'
            args.uid, args.uname, args.package_id = '', '', '35003001'
            material = capture.capture(args, progress=lambda *_a, **_kw: None)
            result = decorate_job({'ok': True, 'id': args.job_id or str(uuid.uuid4()),
                                   'serverId': material.server_id, 'playerId': material.player_id,
                                   'loginMaterialPath': str(material.login_material_path),
                                   'loginDiagnostics': material_ready()}, source='mumu')
    except Exception as exc:
        result = failure_receipt(exc, source=args.source, account_id=args.account_id,
                                 job_id=args.job_id, created_at=created_at)
        if args.job_id:
            try:
                _save_job(args.job_id, _jobs_directory(), result)
            except OSError:
                pass  # Storage failure must not become an unhandled secret-bearing traceback.
    # CLI stdout is deliberately public too; material paths stay in private jobs.
    print(json.dumps({key: result.get(key) for key in ('schemaVersion', 'id', 'status', 'state', 'login', 'server', 'material', 'loginDiagnostics', 'errorCode')}, ensure_ascii=False))
    return 0 if result.get('ok') else 2 if result.get('state') == 'needs_selection' else 3


if __name__ == '__main__':
    raise SystemExit(main())
