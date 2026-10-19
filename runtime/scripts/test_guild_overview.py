from __future__ import annotations

import asyncio
from contextlib import nullcontext
import os
import pathlib
import sys
import tempfile
import unittest
from collections import deque
from typing import Any
from unittest.mock import patch


SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import collect_guild_overview as collector  # noqa: E402
import direct_union_detail_ws as wire  # noqa: E402
import guild_overview_protocol as protocol  # noqa: E402


PLAYER_ID = 31_117_600_000_000_001  # Valid server prefix, still beyond JS safe integer.
SERVER_ID = 311_176
UNION_HOME_SERVER_ID = 311_154
UNION_ID = 3_111_694_962
OPPONENT_UNION_ID = 3_111_694_963
NOW_MS = 1_800_000_000_000


def e_int(field_no: int, value: int) -> bytes:
    return wire.enc_int(field_no, value)


def e_str(field_no: int, value: str) -> bytes:
    return wire.enc_str(field_no, value)


def e_msg(field_no: int, value: bytes) -> bytes:
    return wire.enc_msg(field_no, value)


def activity_config(
    activity_id: int, *, activity_type: int = protocol.WEIYANG_ACTIVITY_TYPE,
    begin_ms: int | None = NOW_MS - 10_000,
    end_ms: int | None = NOW_MS + 10_000,
    server_ids: tuple[int, ...] = (SERVER_ID,),
) -> bytes:
    buf = e_int(1, activity_id) + e_int(2, activity_type)
    if begin_ms is not None:
        buf += e_int(6, begin_ms)
    if end_ms is not None:
        buf += e_int(7, end_ms)
    if server_ids:
        # Proto3 repeated int64 fields are ordinarily packed wire-type 2.
        buf += e_msg(8, b"".join(wire.varint(server_id) for server_id in server_ids))
    return buf


def activity_push(msg_id: int, *configs: bytes, header_player_id: int = PLAYER_ID) -> bytes:
    payload = b"".join(e_msg(1, config) for config in configs)
    return wire.build_packet(msg_id, header_player_id, payload)


def login_response_frame(
    *, include_push: bool = True, activity_id: int = 88_123,
    header_player_id: int = PLAYER_ID,
) -> bytes:
    time_data = e_int(1, NOW_MS)
    login_payload = e_int(1, 0) + e_msg(2, time_data)
    frame = wire.build_packet(wire.R_PLAYER_LOGIN, header_player_id, login_payload)
    if include_push:
        frame += activity_push(
            protocol.ACTIVITY_LIST_PUSH,
            activity_config(activity_id),
            activity_config(99_001, activity_type=17),
        )
    return frame


def identity_payload(
    *, union_id: int = UNION_ID, server_id: int = UNION_HOME_SERVER_ID,
    player_id: int = PLAYER_ID, ret: int = 0,
) -> bytes:
    union_base = e_int(1, union_id) + e_int(7, server_id) + e_str(4, "本盟")
    other_union = e_msg(1, union_base)
    member_player = e_int(1, player_id)
    member = e_msg(1, member_player)
    return e_int(1, ret) + e_msg(2, other_union) + e_msg(3, member)


def member_row(
    *, player_id: int, name: str, union_id: int, union_name: str, score: int,
    server_id: int = SERVER_ID,
) -> bytes:
    base = e_int(1, player_id) + e_int(2, server_id) + e_int(3, 1_234_567)
    card = e_msg(1, base) + e_str(2, name)
    return e_msg(1, card) + e_int(2, union_id) + e_str(3, union_name) + e_int(4, score)


def task_row(task_id: int, progress: int, threshold: int | None) -> bytes:
    row = e_int(1, task_id) + e_int(2, progress)
    if threshold is not None:
        row += e_int(3, threshold)
    return row


def record_row(name: str, encoded: str) -> bytes:
    return e_str(1, name) + e_str(2, encoded)


def score_row(player_id: int, name: str, score: int) -> bytes:
    return e_int(1, player_id) + e_str(2, name) + e_int(3, score)


class FakeWebSocket:
    """In-memory WSS endpoint; it accepts only the request packets from tests."""

    def __init__(self, *, activity_push_enabled: bool = True, mismatch_identity: bool = False,
                 zero_weiyang_pages: bool = False, push_after_identity: bool = False,
                 login_header_player_id: int = PLAYER_ID) -> None:
        self.inbound: deque[bytes] = deque([login_response_frame(
            include_push=activity_push_enabled, header_player_id=login_header_player_id,
        )])
        self.requests: list[int] = []
        self.closed = False
        self.mismatch_identity = mismatch_identity
        self.zero_weiyang_pages = zero_weiyang_pages
        self.push_after_identity = push_after_identity

    async def send(self, raw: bytes) -> None:
        packets = list(wire.split_packets(bytes(raw)))
        if len(packets) != 1:
            raise AssertionError("expected one outbound packet")
        msg_id, header_player_id, payload, _full = packets[0]
        self.requests.append(int(msg_id))
        if msg_id == wire.S_PLAYER_LOGIN:
            return
        if header_player_id != PLAYER_ID:
            raise AssertionError("unexpected player identity")
        if msg_id == protocol.UNION_DETAIL_REQ:
            body = identity_payload(
                union_id=OPPONENT_UNION_ID if self.mismatch_identity else UNION_ID,
            )
            self.inbound.append(wire.build_packet(protocol.UNION_DETAIL_RESP, PLAYER_ID, body))
            if self.push_after_identity:
                self.inbound.append(activity_push(
                    protocol.ACTIVITY_LIST_PUSH,
                    activity_config(88_123),
                ))
        elif msg_id == protocol.WANMENG_MEMBERS_REQ:
            body = e_int(1, 0)
            body += e_msg(2, member_row(
                player_id=PLAYER_ID, name="本盟甲", union_id=UNION_ID, union_name="本盟", score=999,
            ))
            body += e_msg(2, member_row(
                player_id=70, name="对手甲", union_id=OPPONENT_UNION_ID, union_name="对手", score=888,
            ))
            self.inbound.append(wire.build_packet(protocol.WANMENG_MEMBERS_RESP, PLAYER_ID, body))
        elif msg_id == protocol.WANMENG_TASKS_REQ:
            body = e_int(1, 0) + e_msg(2, task_row(1, 12_345_678_901_234_567, 10_000))
            self.inbound.append(wire.build_packet(protocol.WANMENG_TASKS_RESP, PLAYER_ID, body))
        elif msg_id == protocol.WEIYANG_RECORD_REQ:
            request_fields = wire.read_fields(payload)
            activity_id = next(int(field.value) for field in request_fields if field.no == 1)
            tab = next(int(field.value) for field in request_fields if field.no == 2)
            if activity_id != 88_123:
                raise AssertionError("collector did not use the live pushed activity ID")
            if self.zero_weiyang_pages:
                body = e_int(1, 0)
            elif tab == 1:
                body = e_int(1, 0) + e_msg(2, record_row("甲", "105192=2"))
            else:
                body = e_int(1, 0) + e_msg(2, record_row("甲", "105192=1"))
            self.inbound.append(wire.build_packet(protocol.WEIYANG_RECORD_RESP, PLAYER_ID, body))
        elif msg_id == protocol.WEIYANG_UNION_SCORE_REQ:
            body = e_int(1, 0) + e_msg(2, score_row(PLAYER_ID, "甲", 5_000))
            self.inbound.append(wire.build_packet(protocol.WEIYANG_UNION_SCORE_RESP, PLAYER_ID, body))
        else:
            raise AssertionError(f"unexpected request ID {msg_id}")

    async def recv(self) -> bytes:
        if self.inbound:
            return self.inbound.popleft()
        raise asyncio.TimeoutError()

    async def close(self) -> None:
        self.closed = True


class ProtocolParsingTests(unittest.TestCase):
    def test_resolver_consumes_raw_login_plus_push_frame_and_delta(self) -> None:
        # The login response and 1001 push are separate binary packets in one frame.
        raw_login_frame = login_response_frame(activity_id=88_123)
        self.assertEqual(len(list(wire.split_packets(raw_login_frame))), 2)
        login_response = wire.decode_rsp_login(list(wire.split_packets(raw_login_frame))[0][2])
        self.assertEqual(
            protocol.discover_weiyang_activity_id(
                login_response, [raw_login_frame], union_id=UNION_ID,
                server_id=SERVER_ID, expected_player_id=PLAYER_ID,
            ),
            88_123,
        )
        # Accept the unpacked proto representation too.
        unpacked_config = e_int(1, 88_124) + e_int(2, protocol.WEIYANG_ACTIVITY_TYPE)
        unpacked_config += e_int(6, NOW_MS - 1_000) + e_int(7, NOW_MS + 1_000) + e_int(8, SERVER_ID)
        unpacked_frame = activity_push(protocol.ACTIVITY_LIST_PUSH, unpacked_config)
        self.assertEqual(
            protocol.discover_weiyang_activity_id(
                login_response, [unpacked_frame], union_id=UNION_ID,
                server_id=SERVER_ID, expected_player_id=PLAYER_ID,
            ),
            88_124,
        )

        delta = activity_push(
            protocol.ACTIVITY_LIST_DELTA_PUSH,
            activity_config(88_123, begin_ms=NOW_MS - 1, end_ms=NOW_MS + 1),
        )
        self.assertEqual(
            protocol.discover_weiyang_activity_id(
                login_response, [raw_login_frame, delta], union_id=UNION_ID,
                server_id=SERVER_ID, expected_player_id=PLAYER_ID,
            ),
            88_123,
        )

    def test_resolver_fails_closed_without_complete_fresh_exact_server_proof(self) -> None:
        login_response = {"timeData": {"timestamp": NOW_MS}}
        wrong_server = activity_push(
            protocol.ACTIVITY_LIST_PUSH,
            activity_config(1, server_ids=(SERVER_ID + 1,)),
        )
        no_server = activity_push(protocol.ACTIVITY_LIST_PUSH, activity_config(2, server_ids=()))
        expired = activity_push(
            protocol.ACTIVITY_LIST_PUSH,
            activity_config(3, begin_ms=NOW_MS - 30_000, end_ms=NOW_MS - 1),
        )
        wrong_header = activity_push(protocol.ACTIVITY_LIST_PUSH, activity_config(4), header_player_id=0)
        delta_only = activity_push(protocol.ACTIVITY_LIST_DELTA_PUSH, activity_config(5))
        for frames in ([wrong_server], [expired], [wrong_header], [delta_only]):
            with self.subTest(frames=frames):
                self.assertIsNone(protocol.discover_weiyang_activity_id(
                    login_response, list(frames), union_id=UNION_ID,
                    server_id=SERVER_ID, expected_player_id=PLAYER_ID,
                ))
        # The live activity list uses an empty server scope for the global
        # WeYound activity; it is still a valid unique active candidate.
        self.assertEqual(
            protocol.discover_weiyang_activity_id(
                login_response, [no_server], union_id=UNION_ID,
                server_id=SERVER_ID, expected_player_id=PLAYER_ID,
            ),
            2,
        )
        self.assertIsNone(protocol.discover_weiyang_activity_id(
            {}, [login_response_frame()], union_id=UNION_ID,
            server_id=SERVER_ID, expected_player_id=PLAYER_ID,
        ))
        multiple = activity_push(
            protocol.ACTIVITY_LIST_PUSH, activity_config(10), activity_config(11),
        )
        self.assertIsNone(protocol.discover_weiyang_activity_id(
            login_response, [multiple], union_id=UNION_ID,
            server_id=SERVER_ID, expected_player_id=PLAYER_ID,
        ))
        missing_window = activity_push(
            protocol.ACTIVITY_LIST_PUSH,
            activity_config(12, begin_ms=None, end_ms=None),
        )
        self.assertIsNone(protocol.discover_weiyang_activity_id(
            login_response, [missing_window], union_id=UNION_ID,
            server_id=SERVER_ID, expected_player_id=PLAYER_ID,
        ))

    def test_wanmeng_real_wire_bytes_and_large_ids(self) -> None:
        payload = e_int(1, 0)
        payload += e_msg(2, member_row(
            player_id=PLAYER_ID, name="本盟甲", union_id=UNION_ID,
            union_name="本盟", score=12_345_678_901_234_567,
        ))
        payload += e_msg(2, member_row(
            player_id=71, name="对手甲", union_id=OPPONENT_UNION_ID,
            union_name="对手", score=800,
        ))
        ret, members = protocol.parse_wanmeng_members(payload)
        self.assertEqual(ret, 0)
        task_payload = e_int(1, 0) + e_msg(2, task_row(9_999_999_999, 12_345_678_901_234_567, 99))
        _, tasks = protocol.parse_wanmeng_tasks(task_payload)
        tables = protocol.build_wanmeng_tables(members, tasks, union_id=UNION_ID)
        self.assertEqual(len(tables), 4)
        self.assertEqual(tables[0]["columns"], ["排名", "成员", "积分", "玩家ID"])
        self.assertEqual(tables[0]["rows"][0][2], "12345678901234567")
        self.assertEqual(tables[0]["rows"][0][3], str(PLAYER_ID))
        self.assertEqual(tables[3]["rows"][0][0], "9999999999")
        with self.assertRaises(protocol.ProtocolDataError):
            protocol.parse_wanmeng_members(e_int(1, 7))

    def test_weiyang_wire_pages_duplicate_names_and_shared_pool_reconciliation(self) -> None:
        send_payload = e_int(1, 0)
        send_payload += e_msg(2, record_row("甲", "105192=2"))
        send_payload += e_msg(2, record_row("乙", "105193=1"))
        send_payload += e_msg(2, record_row("重名", "105194=1"))
        send_payload += e_msg(2, record_row("重名", "105192=1"))
        _, send, unknown = protocol.parse_weiyang_bonus_records(send_payload)
        self.assertEqual(unknown, set())

        receive_payload = e_int(1, 0)
        receive_payload += e_msg(2, record_row("甲", "105192=1"))
        receive_payload += e_msg(2, record_row("乙", "105193=1"))
        receive_payload += e_msg(2, record_row("重名", "105194=1"))
        receive_payload += e_msg(2, record_row("重名", "105192=1"))
        _, receive, _ = protocol.parse_weiyang_bonus_records(receive_payload)
        score_payload = e_int(1, 0)
        score_payload += e_msg(2, score_row(PLAYER_ID, "甲", 5_000))
        score_payload += e_msg(2, score_row(8_888, "乙", 4_000))
        score_payload += e_msg(2, score_row(9_001, "重名", 3_000))
        score_payload += e_msg(2, score_row(9_002, "重名", 2_000))
        _, scores = protocol.parse_weiyang_union_scores(score_payload)
        tables, warnings = protocol.build_weiyang_tables(send, receive, scores)
        self.assertEqual(len(tables), 3)
        item_columns = ["仙阶灵羽石", "玄阶灵羽石", "尘阶灵羽石"]
        self.assertEqual(tables[0]["columns"][3:6], item_columns)
        self.assertEqual(tables[1]["columns"][3:6], item_columns)
        self.assertEqual(tables[1]["columns"][-2:], ["领取率", "缺口（共享池基准）"])
        comparison = {row[0]: row for row in tables[2]["rows"]}
        self.assertEqual(comparison["甲"][1], str(PLAYER_ID))
        # Shared issue pool is 45 growth: (2*5)+(1*10)+(1*20)+(1*5).
        self.assertEqual(comparison["甲"][7], 40)
        self.assertEqual(comparison["重名"][1], None)
        self.assertTrue(any("昵称重复" in warning for warning in warnings))
        self.assertTrue(any("共享池" in warning for warning in warnings))

        # Captured protocol uses a text-encoded score field; zero is real data.
        raw_text_score = e_int(1, 0) + e_msg(2, e_int(1, PLAYER_ID) + e_str(2, "甲") + e_str(3, "0"))
        _, text_scores = protocol.parse_weiyang_union_scores(raw_text_score)
        self.assertEqual(text_scores[0]["score"], 0)

        empty_payload = e_int(1, 0)
        _, empty_records, _ = protocol.parse_weiyang_bonus_records(empty_payload)
        self.assertEqual(empty_records, [])
        empty_tables, _ = protocol.build_weiyang_tables([], [], [])
        self.assertEqual([len(table["rows"]) for table in empty_tables], [0, 0, 0])
        with self.assertRaises(protocol.ProtocolDataError):
            protocol.parse_weiyang_bonus_records(e_int(1, 8))

    def test_weiyang_item_column_order_preserves_values_and_calculations(self) -> None:
        send_rows = [{"name": "样本", "counts": {"105192": 2, "105193": 3, "105194": 4}}]
        receive_rows = [{"name": "样本", "counts": {"105192": 1, "105193": 2, "105194": 3}}]
        score_rows = [{"playerId": 123, "name": "样本", "score": 5_000}]

        tables, _ = protocol.build_weiyang_tables(send_rows, receive_rows, score_rows)

        self.assertEqual(tables[0]["columns"][3:6], ["仙阶灵羽石", "玄阶灵羽石", "尘阶灵羽石"])
        self.assertEqual(tables[1]["columns"][3:6], ["仙阶灵羽石", "玄阶灵羽石", "尘阶灵羽石"])
        # Values follow their named columns: item IDs 105194/105193/105192.
        self.assertEqual(tables[0]["rows"][0][3:6], [4, 3, 2])
        self.assertEqual(tables[1]["rows"][0][3:6], [3, 2, 1])
        # Existing weights (仙 20, 玄 10, 尘 5), quantities, ratios and gap stay unchanged.
        self.assertEqual(tables[0]["rows"][0][6:9], [9, 120, "100.0%"])
        self.assertEqual(tables[1]["rows"][0][6:10], [6, 85, "70.8%", 35])
        self.assertEqual(tables[2]["columns"], [
            "成员", "玩家ID", "发放件数", "发放成长值", "领取件数", "领取成长值", "领取率", "缺口成长值", "状态",
        ])

    def test_identity_and_allowlist(self) -> None:
        decoded = wire.decode_rsp_union_detail(identity_payload())
        self.assertEqual(protocol.validate_union_identity(
            decoded, expected_union_id=UNION_ID, expected_server_id=UNION_HOME_SERVER_ID,
            session_player_id=PLAYER_ID,
        ), (True, "ok"))
        self.assertEqual(protocol.validate_union_identity(
            decoded, expected_union_id=OPPONENT_UNION_ID, expected_server_id=UNION_HOME_SERVER_ID,
            session_player_id=PLAYER_ID,
        )[0], False)
        self.assertEqual(set(protocol.READ_ONLY_REQUESTS), {22106, 238107, 238122, 218624, 218613})

        class NoSend:
            async def send(self, _raw: bytes) -> None:
                raise AssertionError("allowlist rejection must occur before send")

        client = collector.ReadOnlyProtocolClient(NoSend(), PLAYER_ID)
        with self.assertRaises(protocol.ReadOnlyViolation):
            asyncio.run(client.request(238111, 38111, b""))

    def test_query_locks_fail_fast_on_daily_collection_lock(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir, patch.dict(os.environ, {}, clear=False):
            os.environ.pop("XDDQ_COLLECTION_LOCK_FILE", None)
            root = pathlib.Path(temp_dir)
            daily = collector._AdvisoryFileLock(root / "locks" / "daily-collection.lock")
            daily.acquire()
            try:
                with self.assertRaises(collector.LockBusy):
                    with collector.query_locks(root):
                        self.fail("lock conflict must prevent the query")
            finally:
                daily.release()


class CollectorFlowTests(unittest.IsolatedAsyncioTestCase):
    async def _collect(self, activity: str, fake_ws: FakeWebSocket, *, passive_wait: float = 0) -> dict[str, Any]:
        async def connector(_url: str, **_kwargs: Any) -> FakeWebSocket:
            return fake_ws

        async def no_sleep(_seconds: float) -> None:
            return None

        deps = {
            "sdk_context_loader": lambda _path, allow_mumu=False: {
                "ue_androidid": "offline-test", "phone_model": "offline-test",
                "package_id": "35003001", "client_id": "offline-test-client",
            },
            "channel_login": lambda **_kwargs: {
                "ok": True, "app_pst": "in-memory-only", "uid": "fixture",
                "uname": "fixture", "client_id": "fixture",
            },
            "player_login": lambda _server_id, _payload, timeout=15.0: {
                "ret": 0, "playerId": PLAYER_ID, "token": "fake-session-token",
                "wsAddress": "wss://offline.invalid/session",
            },
            "websocket_connector": connector,
            "owner_factory": lambda: type("MemoryOwner", (), {})(),
            "lock_factory": nullcontext,
            "sleep": no_sleep,
            "passive_activity_wait_seconds": passive_wait,
        }
        return await collector.collect_guild_overview({
            "activity": activity,
            "regionId": 311,
            "unionId": UNION_ID,
            "unionServerId": UNION_HOME_SERVER_ID,
            "account": {"username": "fixture", "password": "fixture", "serverId": SERVER_ID},
        }, dependencies=deps)

    async def test_weiyang_live_discovery_read_only_order_and_three_tables(self) -> None:
        ws = FakeWebSocket()
        response = await self._collect("weiyang", ws)
        self.assertEqual(response["status"], "success")
        self.assertEqual([table["id"] for table in response["snapshot"]["tables"]], [
            "weiyang_send_records", "weiyang_receive_records", "weiyang_send_receive_comparison",
        ])
        self.assertEqual(ws.requests, [20001, 22106, 218624, 218624, 218613])
        self.assertTrue(ws.closed)
        serialized = str(response)
        self.assertNotIn("fake-session-token", serialized)
        self.assertNotIn("fixture", str(response["snapshot"]))

    async def test_missing_push_is_unavailable_and_never_uses_historical_id(self) -> None:
        ws = FakeWebSocket(activity_push_enabled=False)
        response = await self._collect("weiyang", ws)
        self.assertEqual(response["status"], "unavailable")
        self.assertEqual(response["code"], "activity_id_unavailable")
        self.assertEqual(ws.requests, [20001, 22106])
        self.assertEqual(response["loginDiagnostics"]["stages"]["wss_login"]["status"], "passed")
        self.assertEqual(response["loginDiagnostics"]["stages"]["connection"]["status"], "closed")

    async def test_passive_wait_captures_push_after_identity_without_requesting_discovery(self) -> None:
        ws = FakeWebSocket(activity_push_enabled=False, push_after_identity=True)
        response = await self._collect("weiyang", ws, passive_wait=0.1)
        self.assertEqual(response["status"], "success")
        self.assertEqual(ws.requests, [20001, 22106, 218624, 218624, 218613])

    async def test_identity_mismatch_stops_before_activity_queries(self) -> None:
        ws = FakeWebSocket(mismatch_identity=True)
        response = await self._collect("weiyang", ws)
        self.assertEqual(response["status"], "error")
        self.assertEqual(response["code"], "identity_mismatch")
        self.assertEqual(ws.requests, [20001, 22106])

    async def test_wss_login_header_must_match_live_player_id(self) -> None:
        ws = FakeWebSocket(login_header_player_id=PLAYER_ID + 1)
        response = await self._collect("wanmeng", ws)
        self.assertEqual(response["status"], "error")
        self.assertEqual(response["code"], "wss_identity_mismatch")
        self.assertEqual(ws.requests, [20001])
        self.assertTrue(ws.closed)
        self.assertNotIn('fake-session-token', str(response["loginDiagnostics"]))

    async def test_context_loader_prefers_injected_secrets_root_without_reading_it(self) -> None:
        request = collector._validated_request({
            "activity": "wanmeng", "regionId": 311, "unionId": UNION_ID,
            "unionServerId": UNION_HOME_SERVER_ID,
            "account": {"username": "fixture", "password": "fixture", "serverId": SERVER_ID},
        })
        context = {"ue_androidid": "offline", "phone_model": "offline", "package_id": "35003001"}
        observed: list[pathlib.Path] = []
        deps = {
            "sdk_context_loader": lambda path, allow_mumu=False: (observed.append(pathlib.Path(path)) or context),
            "channel_login": lambda **_kwargs: {
                "ok": True, "app_pst": "offline", "uid": "offline", "uname": "offline", "client_id": "offline",
            },
            "player_login": lambda _server_id, _payload, timeout=15.0: {
                "ret": 0, "playerId": PLAYER_ID, "token": "fake-session-token",
                "wsAddress": "wss://offline.invalid/session",
            },
        }
        with tempfile.TemporaryDirectory() as temp_dir, patch.dict(os.environ, {"XDDQ_SECRETS_ROOT": temp_dir}):
            await asyncio.to_thread(collector._build_session_material, request, dependencies=deps)
            self.assertEqual(observed[-1], pathlib.Path(temp_dir) / "channel_sdk_context.local.json")
            # An explicit injected path remains higher priority than the environment root.
            explicit = pathlib.Path(temp_dir) / "explicit-context.json"
            deps["sdk_context_path"] = explicit
            await asyncio.to_thread(collector._build_session_material, request, dependencies=deps)
            self.assertEqual(observed[-1], explicit)
        self.assertFalse(observed[0].exists())

    async def test_successful_empty_pages_are_known_zero_not_closed_activity(self) -> None:
        ws = FakeWebSocket(zero_weiyang_pages=True)
        response = await self._collect("weiyang", ws)
        self.assertEqual(response["status"], "success")
        self.assertEqual([len(table["rows"]) for table in response["snapshot"]["tables"]], [0, 0, 1])
        self.assertTrue(any("成功空页" in warning for warning in response["warnings"]))
        self.assertEqual(ws.requests, [20001, 22106, 218624, 218624, 218613])

    async def test_wanmeng_full_read_only_flow_has_four_tables_and_large_ids_as_text(self) -> None:
        ws = FakeWebSocket()
        response = await self._collect("wanmeng", ws)
        self.assertEqual(response["status"], "success")
        self.assertEqual(len(response["snapshot"]["tables"]), 4)
        self.assertEqual(ws.requests, [20001, 22106, 238107, 238122])
        task_row_out = response["snapshot"]["tables"][3]["rows"][0]
        self.assertEqual(task_row_out[1], "12345678901234567")
        self.assertFalse(any("f6" in warning or "未构造该数据" in warning for warning in response["warnings"]))
        self.assertFalse(any("f6" in warning or "未构造该数据" in warning for warning in response["snapshot"]["warnings"]))


if __name__ == "__main__":
    unittest.main()
