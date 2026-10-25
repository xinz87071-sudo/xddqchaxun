"""Bridge scheduled manual scopes to the same concurrent core as the web UI."""
from __future__ import annotations

import asyncio
from contextlib import nullcontext
import datetime as dt
import os
import pathlib
import json
import tempfile
import uuid


def prepare_legacy_pool_network(runtime_root):
    """Keep the scheduler's one-KDL-proxy/no-direct-fallback contract.

    Called on a worker thread so provider/probe IO never serializes the async
    collectors. The caller owns and cleans the returned temporary directory.
    Only the temporary endpoint is stored, never the provider extraction URL.
    """
    import inspect
    import urllib.request
    import jiuyou_proxy_runner as proxy
    if 'proxy' not in inspect.signature(proxy.collector.holy.base.websockets.connect).parameters:
        raise RuntimeError('Requires websockets >= 15')
    url = proxy.load_provider_url(api_url_file=pathlib.Path(runtime_root) / 'secrets' / 'jiuyou_proxy_api.url')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(url, timeout=20) as response:
        host, port = proxy.parse_proxy_response(json.load(response))
    profile = {'type': 'http', 'host': host, 'port': port, 'authMode': 'whitelist', 'enabled': True}
    transport = proxy.network_transport.build_transport(proxy.network_profiles.parse_profile('jiuyou-task', profile))
    with transport.opener.open('https://httpbin.org/ip', timeout=20) as response:
        if not json.load(response).get('origin'):
            raise RuntimeError('Proxy exit check failed')
    folder = tempfile.TemporaryDirectory(prefix='jiuyou-proxy-')
    try:
        (pathlib.Path(folder.name) / 'network.json').write_text(json.dumps({'profiles': {'jiuyou-task': profile}}), encoding='utf-8')
        return folder
    except BaseException:
        folder.cleanup()
        raise


def execute_manual_scope_jobs(jobs, state, state_path, runtime_root, *, pool_file=None):
    previous_root = os.environ.get('XDDQ_RUNTIME_ROOT')
    os.environ['XDDQ_RUNTIME_ROOT'] = str(pathlib.Path(runtime_root).resolve())
    try:
        return _execute_manual_scope_jobs(jobs, state, state_path, runtime_root, pool_file=pool_file)
    finally:
        if previous_root is None:
            os.environ.pop('XDDQ_RUNTIME_ROOT', None)
        else:
            os.environ['XDDQ_RUNTIME_ROOT'] = previous_root


def _execute_manual_scope_jobs(jobs, state, state_path, runtime_root, *, pool_file=None):
    # Imported lazily: planning/dry-run never loads game/network helpers.
    import collect_jiuyou_all_groups as batch
    import collect_jiuyou_admin_groups as collector

    root = pathlib.Path(runtime_root)
    outputs = root / 'outputs'
    job_id = str(uuid.uuid4())
    started = dt.datetime.now(dt.timezone.utc).isoformat()
    accounts = [{
        'index': index + 1, 'accountId': job['accountId'], 'scopeKey': job['scopeKey'],
        'label': f"第 {job['scopeKey'].split(':')[0]} 战区 · {job['scopeKey'].split(':')[1]}",
        'status': 'queued', 'loginMode': 'refresh_credentials' if job.get('needsRefresh') else 'existing_json',
        # The old manual scheduler accepts configured CSV-only accounts. Keep
        # that compatibility without weakening web batch authorization.
        'legacyPool': True, 'privateCsv': str(pool_file or root / 'secrets' / 'cross_accounts.private.csv'),
        'accountsFile': str(root / 'secrets' / 'cross_accounts.local.json'),
    } for index, job in enumerate(jobs)]
    previous = (batch.JOBS_DIR, collector.JOBS_DIR, collector.OUTPUTS_ROOT, collector.CAPTURES_FILE)
    batch.JOBS_DIR = collector.JOBS_DIR = outputs / 'jiuyou_jobs'
    collector.OUTPUTS_ROOT = outputs
    collector.CAPTURES_FILE = outputs / 'jiuyou_admin' / 'captures.json'
    try:
        for job in jobs:
            state['collections'][job['scopeKey']] = {'status': 'running', 'accountId': job['accountId'], 'jobId': job_id, 'startedAt': started}
        collector.atomic_write_json(pathlib.Path(state_path), state)
        # Production's wrapper already holds the inherited flock. Direct CLI
        # callers still acquire the same daily-collection lock as the web UI.
        try:
            lock = nullcontext() if os.environ.get('XDDQ_COLLECTION_LOCK_HELD') == '1' else batch.collection_lock()
            with lock:
                result = asyncio.run(batch.run_batch(job_id, accounts, export_packages=True))
        except Exception:
            result = batch._interrupted_job(job_id, accounts, min(16, max(1, len(accounts))), 0)
            if result is None:
                result = collector.read_json(batch.JOBS_DIR / f'{job_id}.json', {})
        rows = result.get('accounts') or []
        saved_results = []
        by_scope = {row.get('scopeKey'): row for row in rows}
        for job in jobs:
            row = by_scope.get(job['scopeKey'], {})
            saved = {'status': row.get('status', 'failed'), 'accountId': job['accountId'], 'jobId': job_id,
                     'finishedAt': result.get('finishedAt'), 'zone': int(job['scopeKey'].split(':')[0]),
                     'half': job['scopeKey'].split(':')[1], 'groupCount': row.get('groupCount', 0)}
            if row.get('exportRelativePath'):
                saved['exportRelativePath'] = row['exportRelativePath']
                saved['output'] = str(outputs / 'jiuyou_admin' / 'exports' / row['exportRelativePath'])
            if row.get('failureCode'):
                saved['failureCode'] = row['failureCode']
            state['collections'][job['scopeKey']] = saved
            saved_results.append(saved)
        run = {'id': job_id, 'mode': 'collect', 'startedAt': started, 'finishedAt': result.get('finishedAt'),
               'ok': result.get('status') == 'success' and all(row['status'] == 'success' for row in saved_results),
               'completed': True, 'failedCount': sum(row['status'] != 'success' for row in saved_results), 'results': saved_results}
        state['lastRun'] = run
        collector.atomic_write_json(pathlib.Path(state_path), state)
        return run
    finally:
        batch.JOBS_DIR, collector.JOBS_DIR, collector.OUTPUTS_ROOT, collector.CAPTURES_FILE = previous
