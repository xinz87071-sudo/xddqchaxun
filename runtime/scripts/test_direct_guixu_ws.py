from __future__ import annotations

import asyncio
import os
import pathlib
import tempfile
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import direct_guixu_ws as guixu


def _group_frame(player_id: int, group_id: int, joined: int = 1) -> bytes:
    payload = guixu.base.enc_int(1, group_id) + guixu.base.enc_int(6, joined)
    return guixu.base.build_packet(17500, player_id, payload)


def _login_frame(player_id: int, ret: int = 0) -> bytes:
    return guixu.base.build_packet(1, player_id, guixu.base.enc_int(1, ret))


def _name_list_frame(player_id: int, entries: list[tuple[str, int]]) -> bytes:
    payload = guixu.base.enc_int(1, 0)
    for name, server_id in entries:
        payload += guixu.base.enc_msg(8, guixu.base.enc_str(1, name) + guixu.base.enc_int(2, server_id))
    return guixu.base.build_packet(17501, player_id, payload)


def _map_list_frame(player_id: int, entries: list[tuple[int, str]]) -> bytes:
    payload = guixu.base.enc_int(1, 0)
    for union_id, name in entries:
        payload += guixu.base.enc_msg(6, guixu.base.enc_int(1, union_id) + guixu.base.enc_str(3, name))
    return guixu.base.build_packet(17503, player_id, payload)


class FakeWs:
    def __init__(self, frames: list[bytes]) -> None:
        self.frames = list(frames)
        self.sent: list[bytes] = []
        self.closed = False

    async def recv(self) -> bytes:
        if not self.frames:
            await asyncio.sleep(0)
            raise TimeoutError("fixture exhausted")
        return self.frames.pop(0)

    async def send(self, packet: bytes) -> None:
        self.sent.append(packet)

    async def close(self) -> None:
        self.closed = True


class PingGatedWs(FakeWs):
    """Offline fake server that withholds 17500 until game ping is sent."""

    def __init__(self, player_id: int, group_id: int) -> None:
        super().__init__([_login_frame(player_id)])
        self.player_id = player_id
        self.group_id = group_id

    async def send(self, packet: bytes) -> None:
        self.sent.append(packet)
        packets = list(guixu.base.split_packets(packet))
        if packets and packets[0][0] == guixu.base.S_PLAYER_PING:
            self.frames.extend([
                _group_frame(self.player_id, self.group_id),
                guixu.base.build_packet(guixu.base.R_PLAYER_PING, self.player_id, b""),
            ])


class DirectGuixuTests(unittest.TestCase):
    def test_synthetic_wire_decoder_preserves_group_fields_and_large_integer(self) -> None:
        player_id = 90071992547409931
        big_power = "900719925474099312345"
        member_payload = (
            guixu.base.enc_int(1, 0)
            + guixu.base.enc_msg(
                3,
                guixu.base.enc_msg(
                    1,
                    guixu.base.enc_int(1, player_id)
                    + guixu.base.enc_str(3, "测试成员")
                    + guixu.base.enc_str(5, big_power)
                    + guixu.base.enc_int(8, 311001)
                    + guixu.base.enc_str(11, "测试区"),
                )
                + guixu.base.enc_int(3, 0)
                + guixu.base.enc_int(4, 0)
                + guixu.base.enc_int(5, 1)
                + guixu.base.enc_int(6, 0),
            )
        )
        packet = guixu.base.build_packet(17575, 123456, member_payload)
        msg_id, header_player, payload, _full = next(iter(guixu.base.split_packets(packet)))
        self.assertEqual((msg_id, header_player), (17575, 123456))
        decoded = guixu.decode_generic(payload)
        member = guixu.parse_member_rows(decoded)[0]
        self.assertEqual(member["playerId"], player_id)
        self.assertEqual(member["fightValue"], int(big_power))
        self.assertEqual(member["exp"], 0)
        self.assertEqual(member["exploit"], 0)

    def test_group_push_received_before_login_response_is_not_lost(self) -> None:
        player_id = 123456
        group_id = 9876543210123
        ws = FakeWs([_group_frame(player_id, group_id), _login_frame(player_id)])

        async def fake_connect(*_args, **_kwargs):
            return ws

        login = guixu.LoginMaterial(player_id, "secret-token", "wss://private.example/ws")
        client = guixu.WarSeasonClient(login, throttle_seconds=0)
        with patch.object(guixu.base.websockets, "connect", fake_connect):
            result = asyncio.run(client.connect())
        self.assertEqual(result, guixu.GroupSnapshot(group_id=group_id, joined=True))
        self.assertEqual(len(ws.sent), 2)
        self.assertEqual(guixu.base.split_packets(ws.sent[0]).__iter__().__next__()[0], 20001)
        self.assertEqual(guixu.base.split_packets(ws.sent[1]).__iter__().__next__()[0], guixu.base.S_PLAYER_PING)
        self.assertNotIn("secret-token", repr(login))
        self.assertNotIn("private.example", repr(login))

    def test_group_discovery_is_unblocked_only_by_game_ping(self) -> None:
        player_id = 123457
        group_id = 9876543210124
        ws = PingGatedWs(player_id, group_id)

        async def fake_connect(*_args, **_kwargs):
            return ws

        client = guixu.WarSeasonClient(
            guixu.LoginMaterial(player_id, "secret", "wss://offline.invalid/ws"),
            throttle_seconds=0,
        )
        with patch.object(guixu.base.websockets, "connect", fake_connect):
            result = asyncio.run(client.connect())
        sent_ids = [packet[0] for packet in (list(guixu.base.split_packets(sent))[0] for sent in ws.sent)]
        self.assertEqual(sent_ids, [guixu.base.S_PLAYER_LOGIN, guixu.base.S_PLAYER_PING])
        self.assertEqual(result, guixu.GroupSnapshot(group_id=group_id, joined=True))

    def test_request_transport_recovery_uses_one_shared_three_attempt_budget(self) -> None:
        player_id = 333
        client = guixu.WarSeasonClient(
            guixu.LoginMaterial(player_id, "token", "wss://offline.invalid/ws"),
            max_transport_attempts=3,
            throttle_seconds=0,
        )
        client.ws = FakeWs([])
        client.group = guixu.GroupSnapshot(group_id=1234, joined=True)
        client.expected_group_id = 1234
        reconnect_calls = 0
        public_connect_calls = 0
        request_calls = 0

        async def failing_connect_once():
            nonlocal reconnect_calls
            reconnect_calls += 1
            raise guixu.TransportError("fixture reconnect has no progress")

        async def tracked_public_connect():
            nonlocal public_connect_calls
            public_connect_calls += 1
            return await guixu.WarSeasonClient.connect(client)

        async def failing_request_once(*_args):
            nonlocal request_calls
            request_calls += 1
            raise guixu.TransportError("fixture RPC transport loss")

        client._connect_once = failing_connect_once
        client.connect = tracked_public_connect
        client._request_once = failing_request_once

        with self.assertRaises(guixu.TransportError):
            asyncio.run(client.request(217501, 17501, b""))
        self.assertEqual(request_calls, 1)
        self.assertEqual(reconnect_calls, 2)
        self.assertEqual(public_connect_calls, 0)

    def test_nonparticipant_and_bad_group_header_are_rejected(self) -> None:
        player_id = 101
        login = guixu.LoginMaterial(player_id, "token", "wss://example.invalid")
        nonparticipant = FakeWs([_login_frame(player_id), _group_frame(player_id, 0, joined=0)])

        async def nonparticipant_connect(*_args, **_kwargs):
            return nonparticipant

        with patch.object(guixu.base.websockets, "connect", nonparticipant_connect):
            with self.assertRaises(guixu.NonParticipantError):
                asyncio.run(guixu.WarSeasonClient(login, throttle_seconds=0).connect())
        self.assertEqual(len(nonparticipant.sent), 2)

        wrong_header = FakeWs([_group_frame(player_id + 1, 99), _login_frame(player_id)])

        async def wrong_header_connect(*_args, **_kwargs):
            return wrong_header

        with patch.object(guixu.base.websockets, "connect", wrong_header_connect):
            with self.assertRaises(guixu.ProtocolError):
                asyncio.run(guixu.WarSeasonClient(login, throttle_seconds=0).connect())

    def test_discovery_uses_dynamic_ids_and_rejects_incomplete_or_cross_group_names(self) -> None:
        names = [f"盟{i}" for i in range(16)]
        ids = [8_400_000_000 + i for i in range(16)]
        alliances = [{"unionId": uid, "name": name} for uid, name in zip(ids, names)]
        self.assertEqual(guixu.validate_discovered_alliances(names, alliances), alliances)
        with self.assertRaises(guixu.PartialCollectionError):
            guixu.validate_discovered_alliances(names[:-1], alliances)
        wrong = list(alliances)
        wrong[0] = {"unionId": wrong[0]["unionId"], "name": "另一个分组"}
        with self.assertRaises(guixu.PartialCollectionError):
            guixu.validate_discovered_alliances(names, wrong)
        duplicate_id = list(alliances)
        duplicate_id[1] = {"unionId": duplicate_id[0]["unionId"], "name": names[1]}
        with self.assertRaises(guixu.PartialCollectionError):
            guixu.validate_discovered_alliances(names, duplicate_id)

    def test_live_group_is_used_in_17501_and_17503_request_bodies_and_ret_header_are_checked(self) -> None:
        player_id = 777
        group_id = 123456789012345
        names = [(f"联盟-{i}", 400000 + i) for i in range(16)]
        alliances = [(7_000_000_000 + i, name) for i, (name, _sid) in enumerate(names)]
        ws = FakeWs([
            _group_frame(player_id, group_id),
            _login_frame(player_id),
        ])

        async def fake_send(packet: bytes) -> None:
            ws.sent.append(packet)
            msg_id = next(iter(guixu.base.split_packets(packet)))[0]
            if msg_id == guixu.base.S_PLAYER_PING:
                ws.frames.append(guixu.base.build_packet(guixu.base.R_PLAYER_PING, player_id, b""))
            elif msg_id == 217501:
                ws.frames.append(_name_list_frame(player_id, names))
            elif msg_id == 217503:
                ws.frames.append(_map_list_frame(player_id, alliances))

        ws.send = fake_send

        async def fake_connect(*_args, **_kwargs):
            return ws

        client = guixu.WarSeasonClient(
            guixu.LoginMaterial(player_id, "secret", "wss://not-for-output"),
            throttle_seconds=0,
        )
        with patch.object(guixu.base.websockets, "connect", fake_connect):
            asyncio.run(client.connect())
            found = asyncio.run(client.discover())
        self.assertEqual([item["unionId"] for item in found], [uid for uid, _name in alliances])
        self.assertEqual(len(ws.sent), 4)
        for request_packet in ws.sent[2:]:
            msg_id, _pid, body, _full = next(iter(guixu.base.split_packets(request_packet)))
            self.assertIn(msg_id, (217501, 217503))
            self.assertEqual(guixu.decode_generic(body)["f1"], group_id)

        bad_ret = FakeWs([guixu.base.build_packet(17501, player_id, guixu.base.enc_int(1, 9))])
        client.ws = bad_ret
        with self.assertRaises(guixu.ResponseRejected):
            asyncio.run(client.request(217501, 17501, guixu.base.enc_int(1, group_id)))

        bad_header = FakeWs([guixu.base.build_packet(17501, player_id + 1, guixu.base.enc_int(1, 0))])
        client.ws = bad_header
        with self.assertRaises(guixu.ProtocolError):
            asyncio.run(client.request(217501, 17501, guixu.base.enc_int(1, group_id)))

    def test_optional_missing_fields_remain_none_and_explicit_zero_is_retained(self) -> None:
        missing = guixu.parse_simple_body({"f1": 0, "f2": {"f1": []}})
        self.assertIsNone(missing["reviveItemNum"])
        self.assertIsNone(missing["reviveCount"])
        self.assertEqual(missing["bodyFightValues"], [])
        zeros = guixu.parse_simple_body({"f1": 0, "f2": {"f2": 0, "f3": 0, "f4": 0, "f5": 0}})
        self.assertEqual(zeros["reviveItemNum"], 0)
        self.assertEqual(zeros["reviveCount"], 0)
        self.assertEqual(zeros["freeReviveCount"], 0)
        self.assertEqual(zeros["seasonExp"], 0)

        one_body_wire = (
            guixu.base.enc_int(1, 0)
            + guixu.base.enc_msg(
                2,
                guixu.base.enc_msg(1, guixu.base.enc_int(3, 12345678901234567890))
                + guixu.base.enc_int(2, 0)
                + guixu.base.enc_int(3, 0)
                + guixu.base.enc_int(4, 0)
                + guixu.base.enc_int(5, 0),
            )
        )
        decoded_single = guixu.decode_generic(one_body_wire)
        self.assertIsInstance(decoded_single["f2"]["f1"], dict)
        parsed_single = guixu.parse_simple_body(decoded_single)
        self.assertEqual(parsed_single["bodyFightValues"], ["12345678901234567890"])

    def test_login_source_branches_are_mocked_and_keep_secret_path_internal(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            runtime = pathlib.Path(tmp) / "runtime"
            output = pathlib.Path(tmp) / "outputs"
            with patch.dict(os.environ, {"XDDQ_RUNTIME_ROOT": str(runtime), "XDDQ_OUTPUTS_ROOT": str(output)}):
                pool_path = runtime / "secrets" / "login_materials" / "pool.secrets.json"
                pool_path.parent.mkdir(parents=True, exist_ok=True)
                pool_path.write_text("{}", encoding="utf-8")
                def fake_refresh(*args, **kwargs):
                    self.assertFalse(kwargs["probe_range"])
                    self.assertEqual(kwargs["max_probe"], 1)
                    self.assertEqual(kwargs["explicit_server_id"], 311005)
                    self.assertEqual(guixu.refresh_module.candidate_server_ids({}, {}), [311005])
                    return {"ok": True, "loginMaterialPath": str(pool_path)}

                with patch.object(guixu.refresh_module, "find_account", return_value=({"serverId": 311005}, [])):
                    with patch.object(
                        guixu.refresh_module,
                        "refresh_account_login_material",
                        side_effect=fake_refresh,
                    ) as refresh, patch.object(
                        guixu.base,
                        "load_login_material",
                        return_value={"playerId": 8, "token": "t0psecret", "wsAddress": "wss://private"},
                    ):
                        pool = guixu.resolve_login_material("pool", "known-account")
                self.assertEqual(pool.player_id, 8)
                refresh.assert_called_once()
                self.assertEqual(refresh.call_args.args[0], "known-account")
                self.assertFalse(refresh.call_args.kwargs["probe_range"])
                self.assertEqual(refresh.call_args.kwargs["max_probe"], 1)
                self.assertEqual(refresh.call_args.kwargs["explicit_server_id"], 311005)
                self.assertNotIn("t0psecret", repr(pool))
                self.assertNotIn("wss://private", repr(pool))

                mumu_path = runtime / "secrets" / "login_materials" / "mumu.secrets.json"
                mumu_path.parent.mkdir(parents=True, exist_ok=True)
                mumu_path.write_text("{}", encoding="utf-8")
                captured = SimpleNamespace(login_material_path=mumu_path)
                with patch.object(guixu.mumu_module, "capture", return_value=captured) as capture, patch.object(
                    guixu.base,
                    "load_login_material",
                    return_value={"playerId": 9, "token": "hidden", "wsAddress": "wss://hidden"},
                ):
                    mumu = guixu.resolve_login_material("mumu")
                capture.assert_called_once()
                self.assertEqual(guixu.mumu_module.SECRETS_DIR, runtime / "secrets" / "login_materials")
                self.assertEqual(guixu.mumu_module.OUTPUT_DIR, output / "login_captures")
                self.assertEqual(mumu.player_id, 9)


if __name__ == "__main__":
    unittest.main()
