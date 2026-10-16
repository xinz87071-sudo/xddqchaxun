import argparse
import asyncio
import json
import pathlib
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, patch

import game_ws_session as session
import login_diagnostics as diagnostics


class SharedGameSessionTests(unittest.IsolatedAsyncioTestCase):
    def protocol(self, response=None, *, recv=None):
        ws = argparse.Namespace(send=AsyncMock(), close=AsyncMock())
        protocol = argparse.Namespace(
            websockets=argparse.Namespace(connect=AsyncMock(return_value=ws)),
            build_packet=Mock(return_value=b'fixture-packet'), payload_login=Mock(return_value=b'fixture-login'),
            S_PLAYER_LOGIN=20001, R_PLAYER_LOGIN=1, S_PLAYER_PING=20003, R_PLAYER_PING=3,
            recv_until=recv or AsyncMock(return_value=(1, b'fixture', [])),
            decode_rsp_login=Mock(return_value=response if response is not None else {'ret': 0}),
        )
        return protocol, ws

    async def open(self, protocol, owner):
        return await session.open_authenticated_websocket(protocol, owner, ws_url='wss://fixture.invalid',
            player_id=1234560001, token='PRIVATE-FIXTURE', login_timeout=1)

    async def test_exact_ret0_uses_the_returned_socket_once(self):
        protocol, ws = self.protocol()
        owner = argparse.Namespace()
        result, response, _frames = await self.open(protocol, owner)
        self.assertIs(result, ws)
        self.assertEqual(response, {'ret': 0})
        protocol.websockets.connect.assert_awaited_once()
        ws.send.assert_awaited_once()
        self.assertEqual(owner._login_diagnostics['stages']['wss_login']['code'], 0)
        await session.close_game_websocket(ws, owner)
        self.assertEqual(owner._login_diagnostics['stages']['connection']['status'], 'closed')
        self.assertNotIn('PRIVATE', json.dumps(owner._login_diagnostics))

    async def test_rejections_and_invalid_ret_are_not_success_or_network_errors(self):
        for ret, status in ((30, 'expired'), (9999, 'rejected'), (None, 'invalid_response'),
                            (False, 'invalid_response'), ('0', 'invalid_response')):
            with self.subTest(ret=ret):
                protocol, ws = self.protocol({'ret': ret})
                owner = argparse.Namespace()
                with self.assertRaises(diagnostics.LoginStageError) as ctx:
                    await self.open(protocol, owner)
                self.assertEqual(ctx.exception.status, status)
                self.assertEqual(owner._login_diagnostics['lastFailure']['status'], status)
                self.assertNotIn('passed', [owner._login_diagnostics['stages']['wss_login']['status']])
                ws.close.assert_awaited_once()

    async def test_timeout_and_missing_ack_are_unknown_not_expiry(self):
        for recv in (AsyncMock(side_effect=TimeoutError()), AsyncMock(return_value=(None, None, []))):
            protocol, ws = self.protocol(recv=recv)
            owner = argparse.Namespace()
            with self.assertRaises(diagnostics.LoginStageError) as ctx:
                await self.open(protocol, owner)
            self.assertEqual(ctx.exception.status, 'no_response')
            self.assertFalse(diagnostics.is_explicit_session_expiry(ctx.exception))
            ws.close.assert_awaited_once()

    async def test_connect_http_rejection_and_network_error_keep_their_stage(self):
        for error, expected, http in ((TimeoutError('PRIVATE'), 'network_error', None),
                                     (type('Reject', (Exception,), {'status_code': 403})('PRIVATE'), 'rejected', 403)):
            protocol, ws = self.protocol()
            protocol.websockets.connect.side_effect = error
            owner = argparse.Namespace()
            with self.assertRaises(diagnostics.LoginStageError) as ctx:
                await self.open(protocol, owner)
            self.assertEqual((ctx.exception.phase, ctx.exception.status, ctx.exception.http_status),
                             ('wss_connect', expected, http))
            self.assertNotIn('PRIVATE', str(ctx.exception))
            ws.send.assert_not_awaited()

    async def test_post_auth_heartbeat_error_does_not_turn_login_success_into_failure(self):
        protocol, ws = self.protocol(recv=AsyncMock(side_effect=[(1, b'fixture', []), ConnectionError('PRIVATE')]))
        owner = argparse.Namespace()
        with self.assertRaises(diagnostics.LoginStageError):
            await session.open_authenticated_websocket(protocol, owner, ws_url='wss://fixture.invalid',
                player_id=1, token='PRIVATE', ping=True)
        self.assertEqual(owner._login_diagnostics['stages']['wss_login']['status'], 'passed')
        self.assertEqual(owner._login_diagnostics['lastFailure']['phase'], 'business')
        ws.close.assert_awaited_once()

    async def test_cancelled_handshake_closes_socket_without_fabricating_success(self):
        protocol, ws = self.protocol(recv=AsyncMock(side_effect=asyncio.CancelledError()))
        owner = argparse.Namespace()
        with self.assertRaises(asyncio.CancelledError):
            await self.open(protocol, owner)
        self.assertNotIn('wss_login', owner._login_diagnostics['stages'])
        ws.close.assert_awaited_once()


class SessionEntrypointCoverageTests(unittest.IsolatedAsyncioTestCase):
    async def test_ordinary_cli_entrypoints_delegate_to_the_strict_handshake(self):
        import direct_activity_union_list_ws as activity
        import direct_member_attrs_ws as members
        import direct_cross_top_unions_ws as cross
        for module, name in ((activity, 'ws_connect_and_login'), (members, 'ws_login'), (cross, 'ws_connect_and_login')):
            with self.subTest(module=module.__name__):
                owner = argparse.Namespace(login_json='fixture.json', login_player_id=0, token='', ws_url='',
                    language='zh_cn', login_timeout=1, send_ping=False, ping_wait=1)
                ws = argparse.Namespace(send=AsyncMock(), close=AsyncMock())
                with patch.object(module.base, 'load_login_material', return_value={
                    'playerId': 1, 'token': 'PRIVATE', 'wsAddress': 'wss://fixture.invalid'}), \
                     patch.object(module.base.websockets, 'connect', AsyncMock(return_value=ws)), \
                     patch.object(module.base, 'recv_until', AsyncMock(return_value=(1, b'', []))), \
                     patch.object(module.base, 'decode_rsp_login', return_value={'ret': False}):
                    with self.assertRaises(diagnostics.LoginStageError):
                        await getattr(module, name)(owner)
                ws.close.assert_awaited_once()

    def test_all_raw_wss_login_implementations_are_audited(self):
        # Guard against a future sibling bypassing the common handshake. Guixu
        # is intentionally custom because it must cache pre-login group pushes.
        root = pathlib.Path(__file__).resolve().parent
        raw = {path.name for path in root.glob('*.py') if not path.name.startswith('test_')
               and 'websockets.connect(' in path.read_text(encoding='utf-8-sig')}
        self.assertEqual(raw, {'game_ws_session.py', 'direct_guixu_ws.py'})


class BoundEvidenceTests(unittest.TestCase):
    def test_catalog_write_is_opt_in_and_cannot_attach_old_material_proof(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            catalog = root / 'accounts.json'
            material = root / 'fixture.json'
            catalog.write_text(json.dumps([{'id': 'fixture', 'loginMaterialPath': 'fixture.json'}]), encoding='utf-8')
            evidence = diagnostics.mark_stage(None, 'wss_connect', 'passed')
            evidence = diagnostics.mark_stage(evidence, 'wss_login', 'passed', code=0)
            owner = argparse.Namespace(account_id='fixture', accounts_file=str(catalog),
                _resolved_login_material_path=str(material), _login_diagnostics=evidence)
            before = catalog.read_bytes()
            diagnostics.persist_account_evidence(owner)
            self.assertEqual(catalog.read_bytes(), before)
            owner.record_account_diagnostics = True
            diagnostics.persist_account_evidence(owner)
            saved = json.loads(catalog.read_text(encoding='utf-8'))[0]
            self.assertEqual(saved['loginDiagnostics']['stages']['wss_login']['code'], 0)
            self.assertTrue(saved['lastVerifiedAt'])
            owner._resolved_login_material_path = str(root / 'old.json')
            before = catalog.read_bytes()
            diagnostics.persist_account_evidence(owner)
            self.assertEqual(catalog.read_bytes(), before)


if __name__ == '__main__':
    unittest.main()
