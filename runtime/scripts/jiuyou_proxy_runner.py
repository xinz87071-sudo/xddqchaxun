"""One-account Jiuyou run over one KDL whitelist proxy; no direct fallback."""
from __future__ import annotations

import argparse
import asyncio
import contextlib
import datetime as dt
import ipaddress
import json
import os
import pathlib
import re
import tempfile
import urllib.parse
import urllib.request

import collect_jiuyou_admin_groups as collector
import network_profiles
import network_transport
from login_diagnostics import failure_details, record_runtime_stage


DEFAULT_API_URL_FILE = pathlib.Path('D:/桌面/问鼎台5199/runtime/secrets/jiuyou_proxy_api.url')


class ProxyProviderError(RuntimeError):
    """A provider rejection represented only by a stable, safe category."""

    def __init__(self, failure_code: str):
        self.failure_code = failure_code
        # Never include the provider response, request URL, endpoint, or
        # account context in the exception text.  ``main`` serializes only
        # stable metadata from this exception on the failure path.
        super().__init__('Proxy provider rejected the extraction request')


def provider_failure_code(provider_code: object) -> str:
    """Map KDL response codes to credential-free, stable failure categories."""
    return {
        -131: 'proxy_order_invalid',
        -102: 'proxy_order_invalid',
        -108: 'proxy_api_whitelist',
        -120: 'proxy_provider_rate_limited',
    }.get(provider_code, 'proxy_provider_rejected')


def validate_provider_url(url: str) -> str:
    parsed = urllib.parse.urlsplit(url)
    query = urllib.parse.parse_qs(parsed.query)
    if (parsed.scheme != 'https' or parsed.netloc != 'dps.kdlapi.com'
            or parsed.path != '/api/getdps/' or query.get('num') != ['1']
            or query.get('format') != ['json']):
        raise ValueError('Expected KDL HTTPS JSON extraction URL with num=1')
    return url


def default_api_url_file() -> pathlib.Path:
    runtime_root = os.environ.get('XDDQ_RUNTIME_ROOT', '').strip()
    if runtime_root:
        return pathlib.Path(runtime_root).resolve() / 'secrets' / 'jiuyou_proxy_api.url'
    return DEFAULT_API_URL_FILE


def load_provider_url(api_url_env: str = 'WENDINGTAI_KDL_API_URL', api_url_file: pathlib.Path | str | None = None) -> str:
    """Load the provider URL without ever logging or embedding its secret.

    A one-shot environment variable remains the highest-priority override.
    The ignored local file is for unattended daily runs on the same machine.
    """
    value = os.environ.get(api_url_env, '').strip()
    if not value:
        path = pathlib.Path(api_url_file) if api_url_file else default_api_url_file()
        try:
            value = path.read_text(encoding='utf-8-sig').strip()
        except FileNotFoundError:
            value = ''
    if not value:
        raise ValueError('KDL API URL is not configured')
    return validate_provider_url(value)


def parse_proxy_response(response: dict) -> tuple[str, int]:
    if response.get('code') != 0:
        raise ProxyProviderError(provider_failure_code(response.get('code')))
    rows = response.get('data', {}).get('proxy_list', [])
    if not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], str):
        raise RuntimeError('Expected exactly one proxy endpoint')
    match = re.match(r'^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})(?=$|[,;\s])', rows[0])
    if not match:
        raise RuntimeError('Unrecognized proxy endpoint format')
    host = str(ipaddress.IPv4Address(match[1]))
    port = int(match[2])
    if not 1 <= port <= 65535:
        raise RuntimeError('Invalid proxy port')
    return host, port


def persist_collection_capture(capture: dict) -> dict | None:
    """Persist a completed pool capture only when an explicit DB is configured.

    Pool collectors still write a credential-free import package first.  On
    the production scheduler, ``XDDQ_JIUYOU_DB`` makes the existing collector
    transaction merge the valid score fields into the authoritative SQLite
    store.  This uses the exact same Node-compatible schema and merge rules as
    normal admin capture, and intentionally returns aggregate metadata only.
    """
    if not os.environ.get('XDDQ_JIUYOU_DB', '').strip():
        return None
    created, _duplicate_id, summary = collector.save_capture(capture, detailed=True)
    if created:
        status = 'created'
    elif summary.get('updated'):
        status = 'updated'
    else:
        status = 'duplicate'
    return {
        'status': status,
        'scoreUpdateCount': int(summary.get('scoreUpdateCount') or 0),
        'settledGroupCount': int(summary.get('settledGroupCount') or 0),
    }


async def discover(args: argparse.Namespace) -> dict:
    ws = None
    try:
        ws, player_id, _, _, frames = await collector.holy.ws_connect_and_login(args)
        info = await collector.holy.request_base_info(ws, player_id, args.timeout, frames)
        if info.get('ret') != 0:
            raise RuntimeError(f'Jiuyou base info ret={info.get("ret")}')
        targets = collector.group_targets(info)
        if not targets:
            raise RuntimeError('No active Jiuyou groups')
        locations = [
            ({'zone': collector.classify_group_id(group, kind)['zone'],
              'half': 'final' if kind in (3, 4) else collector.classify_group_id(group, kind)['half']})
            for kind, group in targets
        ]
        scopes = {(location['zone'], location['half']) for location in locations}
        if len(scopes) != 1:
            raise RuntimeError('Ambiguous Jiuyou zone/half; no assignment saved')
        zone, half = next(iter(scopes))
        month, week = collector.event_schedule(dt.datetime.now(collector.CHINA_TZ))
        record_runtime_stage(args, 'business', 'passed')
        return {'eventMonth': month, 'weekIndex': week, 'zone': zone, 'half': half,
                'groupCount': len(targets), 'gameTypes': sorted({kind for kind, _ in targets})}
    except Exception as exc:
        detail = failure_details(exc, 'business')
        record_runtime_stage(args, detail['phase'], detail['status'], code=detail['code'])
        raise
    finally:
        if ws is not None:
            await ws.close()
            record_runtime_stage(args, 'connection', 'closed')
        collector.holy.persist_login_evidence(args)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument('--account-id')
    source.add_argument('--login-json', type=pathlib.Path)
    parser.add_argument('--mode', choices=['discover', 'collect'], default='discover')
    parser.add_argument('--api-url-env', default='WENDINGTAI_KDL_API_URL')
    parser.add_argument('--api-url-file', type=pathlib.Path)
    parser.add_argument('--output', type=pathlib.Path, required=True)
    parser.add_argument('--expected-month')
    parser.add_argument('--expected-zone', type=int)
    parser.add_argument('--expected-half', choices=['upper', 'lower', 'final'])
    parser.add_argument('--private-csv', type=pathlib.Path)
    cli = parser.parse_args(argv)
    stage = 'configuration'
    try:
        # Fail before spending an IP or refreshing an account on unsupported runtimes.
        import inspect
        if 'proxy' not in inspect.signature(collector.holy.base.websockets.connect).parameters:
            raise RuntimeError('Requires websockets >= 15')
        url = load_provider_url(cli.api_url_env, cli.api_url_file)
        if cli.output.exists():
            raise RuntimeError('Output already exists; choose a new output path')
        stage = 'proxy_extract'
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        with opener.open(url, timeout=20) as response:
            host, port = parse_proxy_response(json.load(response))
        profile = {'type': 'http', 'host': host, 'port': port, 'authMode': 'whitelist', 'enabled': True}
        stage = 'proxy_https'
        transport = network_transport.build_transport(network_profiles.parse_profile('jiuyou-task', profile))
        with transport.opener.open('https://httpbin.org/ip', timeout=20) as response:
            if not json.load(response).get('origin'):
                raise RuntimeError('Proxy exit check failed')
        # Only the temporary endpoint is written, never the extraction secret.
        with tempfile.TemporaryDirectory(prefix='jiuyou-proxy-') as folder:
            config = pathlib.Path(folder) / 'network.json'
            config.write_text(json.dumps({'profiles': {'jiuyou-task': profile}}), encoding='utf-8')
            args = collector.build_holy_args(cli.account_id or '', str(cli.login_json or ''), str(config), 'jiuyou-task')
            args.no_probe = True
            args.stop_on_request_error = True
            if cli.private_csv:
                args.private_csv = str(cli.private_csv.resolve())
            args.expected_jiuyou_scope = (cli.expected_month, cli.expected_zone, cli.expected_half)
            stage = 'game_discovery' if cli.mode == 'discover' else 'game_collection'
            # Legacy refresh helpers may log raw URLs. Do not propagate those logs.
            with open(os.devnull, 'w') as sink, contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                if cli.mode == 'discover':
                    data = asyncio.run(discover(args))
                else:
                    expected = (cli.expected_month, cli.expected_zone, cli.expected_half)
                    capture = asyncio.run(collector.collect_live(args, lambda *_: None))
                    if any(value is not None for value in expected) and expected != (capture['eventMonth'], capture['zone'], capture['half']):
                        raise RuntimeError('Jiuyou scope changed during collection')
                    data = collector.build_local_import_package(capture)
        cli.output.parent.mkdir(parents=True, exist_ok=True)
        with cli.output.open('x', encoding='utf-8') as handle:
            json.dump(data, handle, ensure_ascii=False, indent=2)
        database_import = persist_collection_capture(capture) if cli.mode == 'collect' else None
        print(json.dumps({'ok': True, 'mode': cli.mode, 'proxyUsed': True,
                          'accountId': cli.account_id, 'output': str(cli.output),
                          'scope': data if cli.mode == 'discover' else None,
                          'databaseImport': database_import}, ensure_ascii=False))
        return 0
    except Exception as error:
        if stage == 'proxy_extract' and isinstance(error, ProxyProviderError):
            failure_code = error.failure_code
        else:
            failure_code = collector.safe_failure_details(error)['code']
        print(json.dumps({'ok': False, 'stage': stage, 'errorType': type(error).__name__,
                          'failureCode': failure_code,
                          'retryAttempted': False, 'directFallback': False}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
