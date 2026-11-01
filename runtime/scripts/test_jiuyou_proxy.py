import argparse
import asyncio
import io
import json
import os
import pathlib
import tempfile
import unittest
from unittest.mock import patch, AsyncMock

import network_profiles as profiles
import direct_holyland_union_list_ws as holy
import jiuyou_proxy_runner as runner


class JiuyouProxyTests(unittest.TestCase):
    def test_collection_rejects_wrong_half_before_reading_groups(self):
        args = argparse.Namespace(account_id='fixture-proxy', expected_jiuyou_scope=('2026-09', 2, 'lower'), timeout=1)
        ws = AsyncMock()
        collector = runner.collector
        with patch.object(collector, 'reconnect', new=AsyncMock(return_value=(ws, 1, []))), patch.object(
            collector.holy, 'request_base_info', new=AsyncMock(return_value={'ret': 0})
        ), patch.object(collector, 'group_targets', return_value=[(1, 100001)]), patch.object(
            collector, 'event_schedule', return_value=('2026-09', 1)
        ), patch.object(collector.holy, 'request_group', new=AsyncMock()) as group:
            with self.assertRaisesRegex(RuntimeError, 'scope changed'):
                asyncio.run(collector.collect_live(args, lambda *_: None))
            group.assert_not_called()
            ws.close.assert_awaited_once()

    def test_provider_parsing_supports_metadata_suffix_without_persisting_it(self):
        self.assertEqual(runner.parse_proxy_response({'code': 0, 'data': {
            'proxy_list': ['127.0.0.1:1234,region,120'],
        }}), ('127.0.0.1', 1234))

    def test_provider_error_code_maps_to_order_invalid_without_exposing_response(self):
        response = {
            'code': -131,
            'msg': 'secret-value https://dps.kdlapi.com/?signature=secret',
            'data': {'proxy_list': ['198.51.100.17:3128']},
            'account': 'private-account',
        }
        with self.assertRaises(runner.ProxyProviderError) as raised:
            runner.parse_proxy_response(response)
        self.assertEqual(raised.exception.failure_code, 'proxy_order_invalid')
        serialized = str(raised.exception)
        for private_value in ('secret-value', 'signature=secret', '198.51.100.17', 'private-account'):
            self.assertNotIn(private_value, serialized)

    def test_provider_failure_code_mapping_is_stable(self):
        cases = {
            -131: 'proxy_order_invalid',
            -102: 'proxy_order_invalid',
            -108: 'proxy_api_whitelist',
            -120: 'proxy_provider_rate_limited',
            -1: 'proxy_provider_rejected',
        }
        for provider_code, expected in cases.items():
            with self.subTest(provider_code=provider_code):
                self.assertEqual(runner.provider_failure_code(provider_code), expected)

    def test_runner_reports_safe_provider_failure_json_at_proxy_extract(self):
        provider_url = 'https://dps.kdlapi.com/api/getdps/?secret_id=private&signature=private'
        account_id = 'private-account-123'
        private_ip = '198.51.100.17'
        private_message = 'secret-value'

        class Response:
            def __enter__(self):
                return self

            def __exit__(self, *_):
                return False

            def read(self):
                return json.dumps({
                    'code': -131,
                    'msg': private_message,
                    'data': {'proxy_list': [f'{private_ip}:3128']},
                }).encode('utf-8')

        class Opener:
            def open(self, _url, timeout):
                self.timeout = timeout
                return Response()

        def websocket_connect(*, proxy=None):
            return proxy

        with tempfile.TemporaryDirectory() as folder, patch.object(
                runner, 'load_provider_url', return_value=provider_url), patch.object(
                runner.urllib.request, 'build_opener', return_value=Opener()), patch.object(
                runner.collector.holy.base.websockets, 'connect', websocket_connect), patch.object(
                __import__('sys'), 'stdout', new_callable=io.StringIO) as stdout:
            output = pathlib.Path(folder) / 'result.json'
            exit_code = runner.main(['--account-id', account_id, '--output', str(output)])

        self.assertEqual(exit_code, 1)
        result = json.loads(stdout.getvalue())
        self.assertEqual(result, {
            'ok': False,
            'stage': 'proxy_extract',
            'errorType': 'ProxyProviderError',
            'failureCode': 'proxy_order_invalid',
            'retryAttempted': False,
            'directFallback': False,
        })
        serialized = stdout.getvalue()
        for private_value in (provider_url, 'private', private_message, private_ip, account_id):
            self.assertNotIn(private_value, serialized)

    def test_collection_capture_only_merges_into_sqlite_when_explicitly_configured(self):
        capture = {'id': 'capture-test'}
        with patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(runner.persist_collection_capture(capture))

        summary = {'updated': True, 'scoreUpdateCount': 7, 'settledGroupCount': 2}
        with patch.dict(os.environ, {'XDDQ_JIUYOU_DB': '/private/runtime/data/jiuyou.sqlite3'}, clear=True), patch.object(
            runner.collector, 'save_capture', return_value=(False, 'internal-id', summary)
        ) as save:
            result = runner.persist_collection_capture(capture)

        save.assert_called_once_with(capture, detailed=True)
        self.assertEqual(result, {'status': 'updated', 'scoreUpdateCount': 7, 'settledGroupCount': 2})
        self.assertNotIn('internal-id', str(result))
        self.assertNotIn('jiuyou.sqlite3', str(result))

    def test_provider_url_rejects_non_provider_and_wrong_count(self):
        for url in ['http://dps.kdlapi.com/api/getdps/?num=1',
                    'https://example.com/api/getdps/?num=1',
                    'https://dps.kdlapi.com/api/getdps/?num=2']:
            with self.assertRaises(ValueError):
                runner.validate_provider_url(url)

    def test_provider_url_can_be_loaded_from_private_file(self):
        url = 'https://dps.kdlapi.com/api/getdps/?num=1&format=json'
        with tempfile.TemporaryDirectory() as folder:
            path = pathlib.Path(folder) / 'jiuyou_proxy_api.url'
            path.write_text(url, encoding='utf-8')
            with patch.dict(os.environ, {}, clear=True):
                self.assertEqual(runner.load_provider_url('WENDINGTAI_KDL_API_URL', path), url)

    def test_environment_provider_url_takes_precedence_over_private_file(self):
        file_url = 'https://dps.kdlapi.com/api/getdps/?num=1&format=json'
        env_url = 'https://dps.kdlapi.com/api/getdps/?num=1&format=json&sep=1'
        with tempfile.TemporaryDirectory() as folder:
            path = pathlib.Path(folder) / 'jiuyou_proxy_api.url'
            path.write_text(file_url, encoding='utf-8')
            with patch.dict(os.environ, {'WENDINGTAI_KDL_API_URL': env_url}, clear=True):
                self.assertEqual(runner.load_provider_url('WENDINGTAI_KDL_API_URL', path), env_url)

    def test_whitelist_requires_no_credentials(self):
        profile = profiles.parse_profile('trial', {
            'type': 'http', 'host': '127.0.0.1', 'port': 8080,
            'authMode': 'whitelist', 'enabled': True,
        })
        self.assertEqual(profile.credentials({}), ('', ''))

    def test_password_mode_still_requires_credentials(self):
        with self.assertRaises(RuntimeError):
            profiles.parse_profile('trial', {'host': '127.0.0.1', 'port': 8080})

    def test_websocket_uses_explicit_profile(self):
        profile = profiles.NetworkProfile('trial', host='127.0.0.1', port=8080,
                                          protocol='http', enabled=True, auth_mode='whitelist')
        args = argparse.Namespace(network_profiles_json='unused', network_profile_id='trial', account_id='a')
        with patch.object(holy.network_profiles, 'load_network_profiles', return_value=({'trial': profile}, {})):
            self.assertEqual(holy.websocket_proxy(args), 'http://127.0.0.1:8080')

    def test_disabled_proxy_cannot_fall_back(self):
        profile = profiles.NetworkProfile('trial', protocol='http', enabled=False)
        args = argparse.Namespace(network_profiles_json='unused', network_profile_id='trial', account_id='a')
        with patch.object(holy.network_profiles, 'load_network_profiles', return_value=({'trial': profile}, {})):
            with self.assertRaises(RuntimeError):
                holy.websocket_proxy(args)


if __name__ == '__main__':
    unittest.main()
