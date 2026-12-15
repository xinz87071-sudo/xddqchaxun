import asyncio
import json
import pathlib
import sqlite3
import tempfile
import threading
import unittest
from contextlib import closing
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock, patch

import collect_full_union_pool as collector
import game_ws_session
import login_diagnostics
from session_recovery_budget import RecoveryBudget


class ProgressWriteTests(unittest.TestCase):
    def test_bursts_keep_first_periodic_and_terminal_updates(self):
        publish = collector.validation_progress_publisher()
        with patch.object(collector.time, 'monotonic', side_effect=[0, 0.01, 0.02, 0.26, 0.27, 0.28]):
            snapshots = [{'selectionState': 'selecting', 'checked': i} for i in range(4)]
            snapshots.extend([{'selectionState': 'ready'}, {'selectionState': 'exhausted'}])
            self.assertEqual([publish(s) for s in snapshots], [True, False, False, True, True, True])


class RegionPreparationTests(unittest.IsolatedAsyncioTestCase):
    async def test_limits_parallel_work_and_keeps_same_region_in_order(self):
        active, seen, progress = set(), [], []
        peak = 0
        async def fake(item, **kwargs):
            nonlocal peak
            region = item.candidate.region_id
            self.assertNotIn(region, active)
            active.add(region)
            seen.append(item.index)
            peak = max(peak, len(active))
            await asyncio.sleep(0)
            active.remove(region)
            return {'status': 'unconfirmed' if item.index == 1 else 'ok', 'index': item.index}
        rows = [SimpleNamespace(index=i, candidate=SimpleNamespace(region_id=k))
                for i, k in enumerate([1, 1, 2, 3, 4, 5, 6, 7])]
        with patch.object(collector, 'record_session_rating_topology', side_effect=fake):
            results = await collector.prepare_union_regions(rows, db_path='unused', timeout=1,
                on_progress=lambda done, total: progress.append((done, total)))
        self.assertEqual(peak, 4)
        self.assertLess(seen.index(0), seen.index(1))
        self.assertEqual([x['index'] for x in results], list(range(8)))
        self.assertEqual(progress, [(n, 8) for n in range(9)])
        self.assertEqual(await collector.prepare_union_regions([], db_path='unused', timeout=1), [])


    async def test_cancel_drains_preparation_before_returning(self):
        entered, exited = asyncio.Event(), asyncio.Event()

        async def wait_for_cancel(*args, **kwargs):
            entered.set()
            try:
                await asyncio.Event().wait()
            finally:
                exited.set()

        with patch.object(collector, 'record_session_rating_topology', side_effect=wait_for_cancel):
            task = asyncio.create_task(collector.prepare_union_regions(
                [SimpleNamespace(candidate=SimpleNamespace(region_id=4))], db_path='unused', timeout=1,
            ))
            await asyncio.wait_for(entered.wait(), 1)
            task.cancel()
            with self.assertRaises(asyncio.CancelledError):
                await task
            self.assertTrue(exited.is_set())

    async def test_small_batch_reports_immediately_without_writing_a_checkpoint_per_item(self):
        progress = collector.Progress(5, 200, pathlib.Path('unused'), 'start', 'fixture', pool_size=3)
        with patch.object(collector, 'write_job') as job, patch.object(collector, 'write_json') as checkpoint:
            await progress.add({'status': 'success'})
            self.assertEqual(job.call_args.args[1]['completed'], 1)
            self.assertEqual(job.call_args.args[1]['poolSize'], 3)
            checkpoint.assert_not_called()
            await progress.add({'status': 'success'})
            self.assertEqual(job.call_count, 1)
            progress.last_job_report -= 3
            await progress.add({'status': 'success'})
            self.assertEqual(job.call_args.args[1]['completed'], 3)
            await progress.add({'status': 'success'})
            await progress.add({'status': 'success'})
            self.assertEqual(job.call_args.args[1]['completed'], 5)
            checkpoint.assert_called_once()


class SessionRatingTopologyTests(unittest.IsolatedAsyncioTestCase):
    async def test_wire_default_ret_topology_update_cannot_invalidate_without_member_evidence(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = pathlib.Path(tmp) / 'history.sqlite3'
            members = [
                {'region_id': 401, 'union_id': 'guild-a', 'player_id': 'p1', 'server_id': 3120001, 'rate': 4},
                {'region_id': 401, 'union_id': 'guild-a', 'player_id': 'p2', 'server_id': 3120016, 'rate': 0},
                {'region_id': 401, 'union_id': 'guild-b', 'player_id': 'p3', 'server_id': 3120002, 'rate': 2},
                {'region_id': 402, 'union_id': 'guild-c', 'player_id': 'p4', 'server_id': 3120017, 'rate': 3},
                # The routing alias must also retain its member rating.
                {'region_id': 499, 'union_id': 'guild-d', 'player_id': 'p5', 'server_id': 3120032, 'rate': 1},
                {'region_id': 404, 'union_id': 'other', 'player_id': 'p6', 'server_id': 3120101, 'rate': 2},
            ]
            for month in ('2026-09', '2026-10'):
                collector.history_db.import_full_member_rows(
                    members, recorded_at=f'{month}-01 08:00:00', db_path=db_path,
                    successful_unions=[{'region_id': m['region_id'], 'union_id': m['union_id']} for m in members],
                )
            sessions = [self.session(region_id=rid) for rid in (401, 402, 403)]
            for session in sessions:
                session.websocket = SimpleNamespace(send=AsyncMock())
            # Only the transport is replaced: actual wire decoding, validation,
            # session recording, transactions, epoch logic and read APIs execute.
            replies = [
                (1651, b''.join(collector.cross.base.enc_int(2, sid) for sid in scope), [])
                for scope in (range(3120001, 3120017), range(3120017, 3120033), range(3120001, 3120033))
            ]
            with (
                patch.object(collector.cross.base, 'recv_until', new=AsyncMock(side_effect=replies)),
                patch.object(collector.cross, 'beijing_timestamp', side_effect=[
                    '2026-10-01 09:00:00', '2026-10-01 09:01:00', '2026-10-08 09:00:00',
                ]),
            ):
                results = [await collector.record_session_rating_topology(
                    session, db_path=db_path, timeout=5,
                ) for session in sessions]
            self.assertEqual([r['status'] for r in results], ['baseline', 'baseline', 'reference_updated'])
            for region, union, expected in ((401, 'guild-a', 2), (401, 'guild-b', 1), (402, 'guild-c', 1), (499, 'guild-d', 1)):
                rows = collector.history_db.query_current_union_members(
                    region, union, db_path=db_path, rating_month='2026-10',
                )
                self.assertEqual(len(rows), expected)
                expected_rates = {m['player_id']: str(m['rate']) for m in members
                                  if m['region_id'] == region and m['union_id'] == union}
                self.assertEqual({row['player_id']: row['rate'] for row in rows}, expected_rates)
            historical = collector.history_db.query_current_union_members(
                401, 'guild-a', db_path=db_path, rating_month='2026-09',
            )
            self.assertEqual({r['player_id']: r['rate'] for r in historical}, {'p1': '4', 'p2': '0'})
            unaffected = collector.history_db.query_current_union_members(
                404, 'other', db_path=db_path, rating_month='2026-10',
            )
            self.assertEqual(unaffected[0]['rate'], '2')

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

    async def test_direct_16_to_32_records_exact_seven_digit_reference_without_rating_cutoffs(self):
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
            self.assertEqual(upgraded["status"], "reference_updated")
            self.assertFalse(upgraded['ledger']['ratingsInvalidated'])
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
                (401, "full-union-pool#201651"),
                (402, "manual-rating-backfill#201651"),
            ])
            self.assertIsNone(event)
            self.assertIsNone(cutoff)
            self.assertIsNone(queried_cutoff)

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

    @staticmethod
    def budget(path: str | pathlib.Path) -> RecoveryBudget:
        return RecoveryBudget(pathlib.Path(path) / "session-recovery.json")

    async def test_pool_refresh_occurs_only_after_typed_expiry_or_two_no_responses(self):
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
            login_diagnostics.LoginStageError("wss_connect", "network_error"),
            RuntimeError("WS 登录 ret=30"),
            RuntimeError("no response"),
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

        repeated = login_diagnostics.LoginStageError("wss_login", "no_response")
        coordinator = RefreshStub()
        with patch.object(collector, "open_session", AsyncMock(side_effect=repeated)) as raw_open:
            sessions, failures = await collector.select_pool(
                [self.candidate()], 1, 1, 1, coordinator
            )
        self.assertEqual(len(raw_open.await_args_list), 2)
        self.assertEqual(failures, [])
        self.assertEqual(len(sessions), 1)
        self.assertIsInstance(coordinator.calls[0][1], collector.RepeatedWssNoResponse)

    async def test_single_no_response_retries_same_material_and_accepts_without_refresh(self):
        candidate = self.candidate()
        accepted = collector.Session(candidate, object())
        coordinator = type("RefreshStub", (), {"refresh": AsyncMock()})()
        no_response = login_diagnostics.LoginStageError("wss_login", "no_response")
        with patch.object(
            collector, "open_session", AsyncMock(side_effect=[no_response, accepted])
        ) as raw_open:
            sessions, failures = await collector.select_pool(
                [candidate], 1, 1, 1, coordinator
            )
        self.assertEqual(raw_open.await_count, 2)
        self.assertEqual(sessions, [accepted])
        self.assertEqual(failures, [])
        coordinator.refresh.assert_not_awaited()

    async def test_retry_no_response_followed_by_network_error_does_not_refresh(self):
        candidate = self.candidate()
        coordinator = type("RefreshStub", (), {"refresh": AsyncMock()})()
        no_response = login_diagnostics.LoginStageError("wss_login", "no_response")
        network_error = login_diagnostics.LoginStageError("wss_connect", "network_error")
        with patch.object(
            collector, "open_session", AsyncMock(side_effect=[no_response, network_error])
        ):
            sessions, failures = await collector.select_pool(
                [candidate], 1, 1, 1, coordinator
            )
        self.assertEqual(sessions, [])
        self.assertEqual(len(failures), 1)
        self.assertIn("network_error", failures[0]["error"])
        coordinator.refresh.assert_not_awaited()

    async def test_disabled_refresh_does_not_call_sdk_or_touch_budget(self):
        with tempfile.TemporaryDirectory() as tmp:
            budget = self.budget(tmp)
            coordinator = collector.RefreshCoordinator(
                False, timeout=1, recovery_budget=budget
            )
            with patch.object(
                collector.refresh_login,
                "refresh_account_login_material",
                new=lambda *_args, **_kwargs: self.fail("SDK refresh must not run"),
            ):
                session, reason = await coordinator.refresh(
                    self.candidate(),
                    cause=collector.RepeatedWssNoResponse(),
                )
            self.assertIsNone(session)
            self.assertIn("disabled", reason)
            self.assertFalse(budget.path.exists())

    async def test_fresh_json_wss_no_response_fails_once_and_does_not_recurse(self):
        with tempfile.TemporaryDirectory() as tmp:
            candidate = self.candidate()
            budget = self.budget(tmp)
            coordinator = collector.RefreshCoordinator(
                True, timeout=1, max_attempts=3, recovery_budget=budget
            )
            refresh = Mock(return_value={
                "ok": True,
                "loginMaterialPath": str(pathlib.Path(tmp) / "fresh.json"),
                "regionId": candidate.region_id,
            })
            no_response = login_diagnostics.LoginStageError("wss_login", "no_response")
            with patch.object(collector.refresh_login, "refresh_account_login_material", new=refresh) as sdk, \
                 patch.object(collector, "candidate_from_login_path", return_value=candidate), \
                 patch.object(collector, "open_session", AsyncMock(side_effect=no_response)) as raw_open:
                session, reason = await coordinator.refresh(
                    candidate, cause=collector.RepeatedWssNoResponse()
                )
                again, again_reason = await coordinator.refresh(
                    candidate, cause=collector.RepeatedWssNoResponse()
                )
            self.assertIsNone(session)
            self.assertIn("no_response", reason)
            self.assertEqual(raw_open.await_count, 2)
            self.assertEqual(sdk.call_count, 2)
            self.assertIsNone(again)
            self.assertIn("no_response", again_reason)
            self.assertFalse(budget.path.exists())

    async def test_account_binding_is_stable_without_a_daily_fallback_denylist(self):
        with tempfile.TemporaryDirectory() as tmp:
            candidate = self.candidate()
            changed = self.candidate()
            changed.player_id += 1
            budget = self.budget(tmp)
            first = collector.RefreshCoordinator(
                True, timeout=1, recovery_budget=budget
            )
            second = collector.RefreshCoordinator(
                True, timeout=1, recovery_budget=budget
            )
            self.assertEqual(collector.recovery_account_key(candidate),
                             collector.recovery_account_key(changed))
            with patch.object(
                collector.refresh_login,
                "refresh_account_login_material",
                new=Mock(return_value={"ok": False, "error": "fixture failure"}),
            ) as sdk:
                _, first_reason = await first.refresh(
                    candidate, cause=collector.RepeatedWssNoResponse()
                )
                _, second_reason = await second.refresh(
                    changed, cause=collector.RepeatedWssNoResponse()
                )
            self.assertIn("fixture failure", first_reason)
            self.assertIn("fixture failure", second_reason)
            self.assertEqual(sdk.call_count, 2)

    async def test_sdk_thread_lease_is_held_until_cancelled_worker_drains(self):
        with tempfile.TemporaryDirectory() as tmp:
            budget = self.budget(tmp)
            first = collector.RefreshCoordinator(
                True, timeout=1, max_attempts=3, recovery_budget=budget
            )
            second = collector.RefreshCoordinator(
                True, timeout=1, max_attempts=3, recovery_budget=budget
            )
            started = threading.Event()
            release = threading.Event()
            calls = []

            def slow_sdk(*_args, **_kwargs):
                calls.append("started")
                started.set()
                release.wait(5)
                return {
                    "ok": False,
                    "error": "opaque provider response",
                    "loginDiagnostics": {
                        "lastFailure": {
                            "phase": "channel",
                            "status": "risk_control",
                        }
                    },
                }

            with patch.object(
                collector.refresh_login,
                "refresh_account_login_material",
                new=slow_sdk,
            ):
                task = asyncio.create_task(
                    first.refresh(
                        self.candidate(), cause=collector.RepeatedWssNoResponse()
                    )
                )
                try:
                    self.assertTrue(await asyncio.to_thread(started.wait, 2))
                    task.cancel()
                    await asyncio.sleep(0.02)
                    self.assertFalse(task.done())
                    denied, reason = await second.refresh(
                        self.candidate("other-coordinator"),
                        cause=collector.RepeatedWssNoResponse(),
                    )
                    self.assertIsNone(denied)
                    self.assertIn("该游戏账号正在执行其他任务", reason)
                    self.assertEqual(calls, ["started"])
                finally:
                    release.set()
                    try:
                        await task
                    except asyncio.CancelledError:
                        pass
            self.assertFalse(budget.path.exists())
            # The cancelled owner has drained and released its lease. Its
            # actual SDK rejection must not become a persistent pool stop.
            with patch.object(collector.refresh_login,
                              "refresh_account_login_material", new=slow_sdk):
                failed, reason = await second.refresh(
                    self.candidate(), cause=collector.RepeatedWssNoResponse())
            self.assertIsNone(failed)
            self.assertIn("opaque provider response", reason)
            self.assertEqual(calls, ["started", "started"])

    async def test_refresh_coordinator_rejects_non_expiry_even_if_called_directly(self):
        with tempfile.TemporaryDirectory() as tmp:
            candidate = self.candidate()
            coordinator = collector.RefreshCoordinator(
                True, timeout=1, recovery_budget=self.budget(tmp)
            )
            with patch.object(collector.refresh_login, "refresh_account_login_material", new=AsyncMock()) as refresh:
                for cause in (
                    login_diagnostics.LoginStageError("wss_connect", "network_error"),
                    login_diagnostics.LoginStageError("wss_login", "no_response"),
                    RuntimeError("WS 登录 ret=30"),
                    RuntimeError("network timeout"),
                ):
                    session, reason = await coordinator.refresh(candidate, cause=cause)
                    self.assertIsNone(session)
                    self.assertIn("typed WSS", reason)
            refresh.assert_not_awaited()


if __name__ == "__main__":
    unittest.main()
