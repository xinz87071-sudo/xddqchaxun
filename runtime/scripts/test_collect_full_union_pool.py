import asyncio
import json
import pathlib
import sqlite3
import tempfile
import unittest
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import collect_full_union_pool as collector
import game_ws_session
import login_diagnostics


class SessionRatingTopologyTests(unittest.IsolatedAsyncioTestCase):
    def session(
        self, *, account_id: str = "fixture", region_id: int = 401
    ) -> collector.Session:
        candidate = collector.Candidate(
            account_id=account_id,
            region_id=region_id,
            login_path=pathlib.Path("fixture-login.json"),
            player_id=123456789,
            ws_url="wss://fixture.invalid",
            token="fixture-token",
            modified_at=0,
        )
        return collector.Session(candidate=candidate, websocket=object())

    async def test_direct_16_to_32_server_upgrade_records_exact_seven_digit_ids_and_cutoffs(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / "history.sqlite3"
            first = self.session(region_id=401)
            second = self.session(account_id="same-config-different-session", region_id=402)
            old_scope = list(range(3120001, 3120017))
            new_scope = list(range(3120001, 3120033))
            request = AsyncMock(side_effect=[
                {"ret": 0, "serverList": old_scope},
                {"ret": 0, "serverList": new_scope},
            ])
            with (
                patch.object(collector.cross, "request_cross_servers", new=request),
                patch.object(
                    collector.cross,
                    "beijing_timestamp",
                    side_effect=["2026-10-07 08:00:00", "2026-10-08 08:00:00"],
                ),
            ):
                baseline = await collector.record_session_rating_topology(
                    first, db_path=db_path, timeout=5,
                )
                upgraded = await collector.record_session_rating_topology(
                    second,
                    db_path=db_path,
                    timeout=5,
                    source_path="manual-rating-backfill#201651",
                )

                # A later member-stage failure must not roll back either direct
                # observation; the helper has committed before returning.
                with self.assertRaisesRegex(RuntimeError, "member-stage failure"):
                    raise RuntimeError("simulated member-stage failure")

            self.assertEqual(baseline["status"], "baseline")
            self.assertTrue(baseline["confirmed"])
            self.assertEqual(upgraded["status"], "upgrade")
            self.assertTrue(upgraded["recorded"])
            self.assertEqual(upgraded["regionId"], 402)
            self.assertEqual(upgraded["serverCount"], 32)
            self.assertEqual(upgraded["serverIds"], new_scope)
            self.assertEqual(request.await_count, 2)
            self.assertTrue(all(call.args[1] == 123456789 for call in request.await_args_list))

            with closing(sqlite3.connect(db_path)) as conn:
                event = conn.execute(
                    """
                    select region_id, old_server_ids_json, new_server_ids_json, merge_size
                    from rating_merge_events
                    """
                ).fetchone()
                cutoff = conn.execute(
                    "select invalidated_at from rating_merge_invalidations where region_id=401"
                ).fetchone()
                queried_cutoff = collector.history_db.get_rating_cutoff(
                    conn, 401, "2026-10", server_id=3120001,
                )
                baseline_sources = conn.execute(
                    "select region_id, source_path from rating_merge_region_baselines order by region_id"
                ).fetchall()
            self.assertEqual(baseline_sources, [
                (401, "manual-rating-backfill#201651#included-by-event"),
                (402, "manual-rating-backfill#201651"),
            ])
            self.assertEqual(event, (402, json.dumps(old_scope, separators=(",", ":")),
                                     json.dumps(new_scope, separators=(",", ":")), 32))
            self.assertEqual(cutoff, ("2026-10-08 08:00:00",))
            self.assertEqual(queried_cutoff, "2026-10-08 08:00:00")

    async def test_nonzero_and_empty_responses_are_not_recorded_or_raised(self):
        invalid_responses = (
            {"ret": 1, "serverList": [3120001]},
            {"ret": 0, "serverList": []},
        )
        for index, response in enumerate(invalid_responses):
            with self.subTest(response=response), tempfile.TemporaryDirectory() as tmp:
                db_path = pathlib.Path(tmp) / "history.sqlite3"
                session = self.session(region_id=410 + index)
                with patch.object(
                    collector.cross,
                    "request_cross_servers",
                    new=AsyncMock(return_value=response),
                ):
                    result = await collector.record_session_rating_topology(
                        session, db_path=db_path, timeout=5,
                    )

                self.assertFalse(result["confirmed"])
                self.assertEqual(result["status"], "request_failed")
                with closing(sqlite3.connect(db_path)) as conn:
                    table = conn.execute(
                        "select 1 from sqlite_master where type='table' "
                        "and name='rating_merge_region_baselines'"
                    ).fetchone()
                self.assertIsNone(table)

    async def test_session_object_is_the_once_only_cache_key_and_reconnect_can_reobserve(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / "history.sqlite3"
            first = self.session(account_id="shared-account", region_id=420)
            reconnected = self.session(account_id="shared-account", region_id=420)
            request = AsyncMock(return_value={"ret": 0, "serverList": [3120001, 3120002]})
            with (
                patch.object(collector.cross, "request_cross_servers", new=request),
                patch.object(
                    collector.cross,
                    "beijing_timestamp",
                    side_effect=["2026-10-08 10:00:00", "2026-10-08 10:01:00"],
                ),
            ):
                first_result, concurrent_duplicate_result = await asyncio.gather(
                    collector.record_session_rating_topology(
                        first, db_path=db_path, timeout=5,
                    ),
                    collector.record_session_rating_topology(
                        first, db_path=db_path, timeout=5,
                    ),
                )
                duplicate_result = await collector.record_session_rating_topology(
                    first, db_path=db_path, timeout=5,
                )
                reconnect_result = await collector.record_session_rating_topology(
                    reconnected, db_path=db_path, timeout=5,
                )

            self.assertTrue(first_result["confirmed"])
            self.assertTrue(concurrent_duplicate_result["alreadyAttempted"])
            self.assertTrue(duplicate_result["alreadyAttempted"])
            self.assertTrue(reconnect_result["confirmed"])
            self.assertEqual(request.await_count, 2)
            self.assertEqual(reconnect_result["status"], "same_topology")

    async def test_home_region_is_used_not_an_attached_target_region_alias(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / "history.sqlite3"
            session = self.session(region_id=430)
            session.target_region_id = 999
            with (
                patch.object(
                    collector.cross,
                    "request_cross_servers",
                    new=AsyncMock(return_value={"ret": 0, "serverList": [3120001]}),
                ),
                patch.object(
                    collector.cross,
                    "beijing_timestamp",
                    return_value="2026-10-08 11:00:00",
                ),
            ):
                result = await collector.record_session_rating_topology(
                    session, db_path=db_path, timeout=5,
                )

            self.assertEqual(result["regionId"], 430)
            with closing(sqlite3.connect(db_path)) as conn:
                regions = conn.execute(
                    "select region_id from rating_merge_region_baselines order by region_id"
                ).fetchall()
            self.assertEqual(regions, [(430,)])


class FullPoolLoginRefreshTests(unittest.IsolatedAsyncioTestCase):
    def candidate(self, account_id: str = "fixture") -> collector.Candidate:
        return collector.Candidate(
            account_id=account_id,
            region_id=401,
            login_path=pathlib.Path("fixture-login.json"),
            player_id=123456789,
            ws_url="wss://fixture.invalid",
            token="fixture-token",
            modified_at=0,
        )

    async def test_shared_handshake_accepts_only_integer_ret_zero_and_closes_every_rejection(self):
        cases = [
            ({"ret": 0}, None, False),
            ({"ret": 30}, "expired", True),
            ({"ret": 401}, "rejected", False),
            ({}, "invalid_response", False),
            ({"ret": False}, "invalid_response", False),
            (None, "no_response", False),
        ]
        for payload, expected_status, is_expiry in cases:
            with self.subTest(payload=payload):
                socket = SimpleNamespace(send=AsyncMock(), close=AsyncMock())
                protocol = SimpleNamespace(
                    websockets=SimpleNamespace(connect=AsyncMock(return_value=socket)),
                    S_PLAYER_LOGIN=1,
                    R_PLAYER_LOGIN=2,
                    S_PLAYER_PING=3,
                    R_PLAYER_PING=4,
                    build_packet=lambda *_args: b"fixture-packet",
                    payload_login=lambda *_args: b"fixture-login",
                    recv_until=AsyncMock(
                        return_value=(2, payload, []) if payload is not None else (None, None, [])
                    ),
                    decode_rsp_login=lambda value: value,
                )
                owner = SimpleNamespace(_login_diagnostics=None)
                if expected_status is None:
                    ws, response, _frames = await game_ws_session.open_authenticated_websocket(
                        protocol,
                        owner,
                        ws_url="wss://fixture.invalid",
                        player_id=1,
                        token="fixture-token",
                    )
                    self.assertIs(ws, socket)
                    self.assertEqual(response, {"ret": 0})
                    self.assertEqual(owner._login_diagnostics["stages"]["wss_login"]["code"], 0)
                    self.assertFalse(socket.close.await_count)
                    continue

                with self.assertRaises(login_diagnostics.LoginStageError) as raised:
                    await game_ws_session.open_authenticated_websocket(
                        protocol,
                        owner,
                        ws_url="wss://fixture.invalid",
                        player_id=1,
                        token="fixture-token",
                    )
                self.assertEqual(raised.exception.status, expected_status)
                self.assertEqual(login_diagnostics.is_explicit_session_expiry(raised.exception), is_expiry)
                socket.close.assert_awaited_once()
                self.assertEqual(owner._login_diagnostics["lastFailure"]["status"], expected_status)

    async def test_pool_refresh_occurs_once_only_for_explicit_expiry(self):
        class RefreshStub:
            def __init__(self):
                self.calls = []

            async def refresh(self, candidate, *, cause=None):
                self.calls.append((candidate, cause))
                return collector.Session(candidate, object(), session_source="refreshed"), ""

        rejected = [
            login_diagnostics.LoginStageError("wss_login", "rejected", 401),
            login_diagnostics.LoginStageError("wss_login", "invalid_response"),
            login_diagnostics.LoginStageError("wss_login", "invalid_response"),
            login_diagnostics.LoginStageError("wss_login", "no_response"),
            login_diagnostics.LoginStageError("wss_connect", "network_error"),
            RuntimeError("WS 登录 ret=30"),
        ]
        for error in rejected:
            with self.subTest(error=str(error)):
                coordinator = RefreshStub()

                async def fail_open(_candidate, _timeout, error=error):
                    raise error

                with patch.object(collector, "open_session", new=fail_open):
                    sessions, failures = await collector.select_pool(
                        [self.candidate()], 1, 1, 1, coordinator
                    )
                self.assertEqual(sessions, [])
                self.assertEqual(len(failures), 1)
                self.assertEqual(coordinator.calls, [])

        expiry = login_diagnostics.LoginStageError("wss_login", "expired", 30)
        coordinator = RefreshStub()

        async def expired_open(_candidate, _timeout):
            raise expiry

        with patch.object(collector, "open_session", new=expired_open):
            sessions, failures = await collector.select_pool(
                [self.candidate()], 1, 1, 1, coordinator
            )
        self.assertEqual(failures, [])
        self.assertEqual(len(sessions), 1)
        self.assertEqual(sessions[0].session_source, "refreshed")
        self.assertEqual(len(coordinator.calls), 1)
        self.assertIs(coordinator.calls[0][1], expiry)

    async def test_refresh_coordinator_rejects_non_expiry_even_if_called_directly(self):
        candidate = self.candidate()
        coordinator = collector.RefreshCoordinator(True, timeout=1)
        with patch.object(collector.refresh_login, "refresh_account_login_material", new=AsyncMock()) as refresh:
            session, reason = await coordinator.refresh(
                candidate,
                cause=login_diagnostics.LoginStageError("wss_connect", "network_error"),
            )
            text_session, text_reason = await coordinator.refresh(
                candidate, cause=RuntimeError("WS 登录 ret=30")
            )
        self.assertIsNone(session)
        self.assertIn("explicit WSS ret=30", reason)
        self.assertIsNone(text_session)
        self.assertIn("explicit WSS ret=30", text_reason)
        refresh.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
