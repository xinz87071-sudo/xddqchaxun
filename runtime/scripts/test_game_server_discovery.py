import gzip
import io
import json
import unittest
import urllib.error
import urllib.request

from login_diagnostics import LoginStageError
from game_server_discovery import (
    SERVER_LIST_URL, ServerListRedirectGuard, ServerSelectionError,
    fetch_role_servers, parse_role_servers, select_role_server,
)


class Response:
    def __init__(self, body, *, status=200, headers=None, url=SERVER_LIST_URL):
        self.body, self.status, self.headers, self.url = body, status, headers or {}, url
    def __enter__(self): return self
    def __exit__(self, *_args): pass
    def read(self, size): return self.body[:size]
    def geturl(self): return self.url


class Opener:
    def __init__(self, response): self.response, self.requests, self.handlers = response, [], []
    def add_handler(self, handler): self.handlers.append(handler)
    def open(self, request, timeout):
        self.requests.append(request)
        if isinstance(self.response, Exception): raise self.response
        return self.response


class ServerDiscoveryTests(unittest.TestCase):
    def test_json_only_single_request_uses_current_uid_transport_and_user_agent(self):
        opener = Opener(Response(json.dumps({'playerServerList': [311183, '3105596', 311183]}).encode()))
        self.assertEqual(fetch_role_servers('fixture-uid', opener=opener, user_agent='fixture-UA'), [311183, 3105596])
        self.assertEqual(len(opener.requests), 1)
        request = opener.requests[0]
        self.assertEqual(request.full_url, SERVER_LIST_URL)
        self.assertEqual(request.get_method(), 'POST')
        self.assertEqual(request.get_header('Content-type'), 'application/json')
        self.assertEqual(request.get_header('User-agent'), 'fixture-UA')
        self.assertEqual(json.loads(request.data)['openId'], 'fixture-uid')
        self.assertNotIn('fixture-uid', request.full_url)

    def test_schema_empty_dedup_and_seven_digit_ids(self):
        self.assertEqual(parse_role_servers({'playerServerList': []}), [])
        self.assertEqual(parse_role_servers({'ret': 0, 'playerServerList': [3105596, '311183', 3105596]}), [3105596, 311183])
        for raw in ({}, [], {'playerServerList': None}, {'playerServerList': [True]},
                    {'playerServerList': [311183.5]}, {'playerServerList': ['PRIVATE']},
                    {'playerServerList': [99999]}, {'playerServerList': [10_000_000]},
                    {'playerServerList': [311183] * 257}, {'ret': False, 'playerServerList': []}):
            with self.subTest(raw=raw), self.assertRaises(LoginStageError) as ctx:
                parse_role_servers(raw)
            self.assertEqual(ctx.exception.phase, 'server_list')
            self.assertNotIn('PRIVATE', str(ctx.exception))

    def test_zero_multiple_out_of_scope_and_explicit_selection(self):
        self.assertEqual(select_role_server([311183]), 311183)
        self.assertEqual(select_role_server([311183, 3105596], preferred=3105596), 3105596)
        self.assertEqual(select_role_server([311183, 3105596], server_range=(3105500, 3105600)), 3105596)
        for servers, options, code in (
            ([], {}, 'server_no_roles'),
            ([311183, 311184], {}, 'server_selection_required'),
            ([311183], {'server_range': (3105500, 3105600)}, 'server_scope_mismatch'),
            ([311183], {'preferred': 311184}, 'server_selection_required'),
        ):
            with self.subTest(code=code), self.assertRaises(ServerSelectionError) as ctx:
                select_role_server(servers, **options)
            self.assertEqual(ctx.exception.error_code, code)
            self.assertEqual(ctx.exception.phase, 'server_list')

    def test_compressed_response_and_bad_payloads_are_bounded(self):
        body = json.dumps({'playerServerList': [311183]}).encode()
        opener = Opener(Response(gzip.compress(body), headers={'Content-Encoding': 'gzip'}))
        self.assertEqual(fetch_role_servers('fixture', opener=opener), [311183])
        for response in (
            Response(b'not json PRIVATE'), Response(b'\xff'),
            Response(b'x' * 524_289),
            Response(gzip.compress(b'A' * 600_000), headers={'Content-Encoding': 'gzip'}),
            Response(body, url='https://evil.invalid/'),
        ):
            opener = Opener(response)
            with self.assertRaises(LoginStageError) as ctx:
                fetch_role_servers('fixture', opener=opener)
            self.assertEqual(ctx.exception.phase, 'server_list')
            self.assertEqual(ctx.exception.status, 'invalid_response')
            self.assertNotIn('PRIVATE', str(ctx.exception))
            self.assertEqual(len(opener.requests), 1)

    def test_429_415_5xx_and_timeout_never_fallback_to_form_get_or_another_identity(self):
        for failure, expected in (
            (urllib.error.HTTPError(SERVER_LIST_URL, 429, 'PRIVATE', {}, io.BytesIO(b'PRIVATE')), 'risk_control'),
            (urllib.error.HTTPError(SERVER_LIST_URL, 415, 'PRIVATE', {}, io.BytesIO(b'PRIVATE')), 'rejected'),
            (urllib.error.HTTPError(SERVER_LIST_URL, 503, 'PRIVATE', {}, io.BytesIO(b'PRIVATE')), 'network_error'),
            (TimeoutError('PRIVATE'), 'network_error'),
        ):
            opener = Opener(failure)
            with self.assertRaises(LoginStageError) as ctx:
                fetch_role_servers('fixture', opener=opener)
            self.assertEqual(ctx.exception.status, expected)
            self.assertEqual(len(opener.requests), 1)
            self.assertNotIn('PRIVATE', str(ctx.exception))

    def test_redirect_is_blocked_before_follow_without_affecting_other_requests(self):
        request = urllib.request.Request(SERVER_LIST_URL, data=b'fixture')
        request._xddq_server_list_request = True
        with self.assertRaises(LoginStageError):
            ServerListRedirectGuard().redirect_request(request, None, 307, '', {}, 'https://evil.invalid/')
        ordinary = urllib.request.Request('https://mysdk.37.com/')
        result = ServerListRedirectGuard().redirect_request(ordinary, None, 302, '', {}, 'https://h5.37.com/')
        self.assertIsNone(result)
        # Prove the real handler ordering blocks before urllib's default follows.
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        opener.add_handler(ServerListRedirectGuard())
        with self.assertRaises(LoginStageError):
            opener.error('http', request, io.BytesIO(b''), 302, 'Found', {'location': 'https://evil.invalid/'})

    def test_missing_identity_and_cancellation_do_not_send_request(self):
        for uid, cancel in (('', lambda: False), ('fixture', lambda: True)):
            opener = Opener(Response(b'{}'))
            with self.assertRaises(LoginStageError):
                fetch_role_servers(uid, opener=opener, cancelled=cancel)
            self.assertEqual(opener.requests, [])


if __name__ == '__main__': unittest.main()
