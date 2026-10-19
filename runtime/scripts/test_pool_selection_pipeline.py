import asyncio
import pathlib
import tempfile
import unittest
from unittest.mock import AsyncMock, Mock, patch

import collect_full_union_pool as collector
import login_diagnostics
from session_recovery_budget import RecoveryBudget


class PoolSelectionPipelineTests(unittest.IsolatedAsyncioTestCase):
    def candidate(self, name: str) -> collector.Candidate:
        return collector.Candidate(
            account_id=name,
            region_id=401,
            login_path=pathlib.Path(f"{name}.json"),
            player_id=123456789,
            ws_url="wss://fixture.invalid",
            token=f"token-{name}",
            modified_at=0,
        )

    def session(self, candidate: collector.Candidate) -> collector.Session:
        socket = type("Socket", (), {})()
        socket.close = AsyncMock()
        return collector.Session(candidate=candidate, websocket=socket)

    async def test_close_cleanup_is_short_without_reducing_authentication_deadline(self):
        candidate = self.candidate("bounded-close")
        socket = object()
        handshake = AsyncMock(return_value=(socket, {"ret": 0}, []))
        with patch.object(collector.game_ws_session, "open_authenticated_websocket", new=handshake), \
             patch.object(collector.login_diagnostics, "persist_account_evidence"):
            session = await collector.open_session(candidate, timeout=12)
        self.assertIs(session.websocket, socket)
        self.assertEqual(handshake.call_args.kwargs["login_timeout"], 12)
        self.assertEqual(handshake.call_args.kwargs["connect_kwargs"]["open_timeout"], 12)
        self.assertEqual(handshake.call_args.kwargs["connect_kwargs"]["close_timeout"], 0.5)

    async def test_done_results_are_processed_before_reporting_candidate_exhaustion(self):
        candidates = [self.candidate("first-done"), self.candidate("second-done")]
        snapshots = []
        coordinator = type("Coordinator", (), {"refresh": AsyncMock()})()
        async def accept(candidate, _timeout):
            return self.session(candidate)
        with patch.object(collector, "open_session_with_login_retry", new=accept):
            selected, _ = await collector.select_pool(candidates, 3, 2, 1, coordinator, snapshots.append)
        self.assertEqual(len(selected), 2)
        self.assertTrue(any(item["checked"] == 1 for item in snapshots))
        self.assertTrue(all(item["selectionState"] != "exhausted" for item in snapshots if item["checked"] < 2))
        self.assertEqual(snapshots[-1]["selectionState"], "exhausted")

    async def test_bounded_pipeline_refills_and_validates_during_single_refresh(self):
        candidates = [self.candidate(f"c{index}") for index in range(4)]
        slow_started = asyncio.Event()
        slow_cancelled = asyncio.Event()
        refresh_started = asyncio.Event()
        refresh_release = asyncio.Event()
        later_returned = asyncio.Event()
        started: list[str] = []
        snapshots: list[dict] = []
        active = 0
        max_active = 0

        class Coordinator:
            active = 0
            max_active = 0

            async def refresh(self, candidate, *, cause=None):
                self.active += 1
                self.max_active = max(self.max_active, self.active)
                refresh_started.set()
                try:
                    await refresh_release.wait()
                    return refreshed, ""
                finally:
                    self.active -= 1

        coordinator = Coordinator()
        refreshed = self.session(candidates[1])

        async def fake_open(candidate, _timeout):
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            started.append(candidate.account_id)
            try:
                if candidate.account_id == "c0":
                    slow_started.set()
                    try:
                        await asyncio.Event().wait()
                    except asyncio.CancelledError:
                        slow_cancelled.set()
                        raise
                if candidate.account_id == "c1":
                    await slow_started.wait()
                    raise login_diagnostics.LoginStageError("wss_login", "expired", 30)
                if candidate.account_id == "c2":
                    await refresh_started.wait()
                    later_returned.set()
                    return self.session(candidate)
                return self.session(candidate)
            finally:
                active -= 1

        with patch.object(collector, "open_session_with_login_retry", new=fake_open):
            task = asyncio.create_task(
                collector.select_pool(
                    candidates,
                    1,
                    2,
                    1,
                    coordinator,
                    on_progress=snapshots.append,
                )
            )
            await asyncio.wait_for(later_returned.wait(), timeout=2)
            # c2 was submitted into the freed slot and made progress even though
            # c0 was still stalled and the serial SDK-refresh consumer was busy.
            self.assertIn("c2", started)
            self.assertTrue(refresh_started.is_set())
            self.assertEqual(coordinator.active, 1)
            self.assertLessEqual(max_active, 2)
            await asyncio.sleep(0)
            self.assertFalse(task.done(), "selection must drain the in-flight refresh")
            refresh_release.set()
            selected, rejected = await asyncio.wait_for(task, timeout=2)

        self.assertEqual([session.candidate.account_id for session in selected], ["c2"])
        self.assertEqual(rejected, [])
        self.assertTrue(slow_cancelled.is_set())
        self.assertNotIn("c3", started, "target success must stop new candidate dispatch")
        self.assertEqual(coordinator.max_active, 1)
        self.assertEqual(refreshed.websocket.close.await_count, 1)
        self.assertEqual(selected[0].websocket.close.await_count, 0)
        self.assertEqual(snapshots[-1]["refreshAttempted"], 1)
        self.assertEqual(snapshots[-1]["refreshCompleted"], 1)
        self.assertEqual(snapshots[-1]["selectionState"], "ready")

    async def test_same_tick_results_are_stable_and_target_prevents_refresh(self):
        candidates = [self.candidate("first"), self.candidate("second"), self.candidate("third")]
        coordinator = type("Coordinator", (), {"refresh": AsyncMock()})()
        sessions = {candidate.account_id: self.session(candidate) for candidate in candidates}
        started: list[str] = []
        active = 0
        max_active = 0

        async def fake_open(candidate, _timeout):
            nonlocal active, max_active
            active += 1
            max_active = max(max_active, active)
            started.append(candidate.account_id)
            try:
                if candidate.account_id == "second":
                    raise login_diagnostics.LoginStageError("wss_login", "expired", 30)
                await asyncio.sleep(0)
                return sessions[candidate.account_id]
            finally:
                active -= 1

        with patch.object(collector, "open_session_with_login_retry", new=fake_open):
            selected, rejected = await collector.select_pool(
                candidates, 1, 2, 1, coordinator
            )

        self.assertEqual([session.candidate.account_id for session in selected], ["first"])
        self.assertEqual([item["account_id"] for item in rejected], ["second"])
        self.assertLessEqual(max_active, 2)
        self.assertNotIn("third", started)
        coordinator.refresh.assert_not_awaited()
        self.assertEqual(sessions["first"].websocket.close.await_count, 0)
        self.assertEqual(sessions["second"].websocket.close.await_count, 0)

    async def test_successful_refresh_session_is_returned_without_reopening(self):
        candidate = self.candidate("refresh-me")
        refreshed = self.session(candidate)
        error = login_diagnostics.LoginStageError("wss_login", "expired", 30)
        coordinator = type(
            "Coordinator",
            (),
            {"refresh": AsyncMock(return_value=(refreshed, ""))},
        )()

        async def fail_open(_candidate, _timeout):
            raise error

        with patch.object(collector, "open_session_with_login_retry", new=fail_open):
            selected, rejected = await collector.select_pool(
                [candidate], 1, 1, 1, coordinator
            )

        self.assertEqual(selected, [refreshed])
        self.assertEqual(rejected, [])
        self.assertEqual(coordinator.refresh.await_count, 1)
        self.assertIs(coordinator.refresh.await_args.kwargs["cause"], error)
        self.assertEqual(refreshed.websocket.close.await_count, 0)

    async def test_refresh_sdk_call_receives_the_shared_catalog_metadata_lock(self):
        with tempfile.TemporaryDirectory() as tmp:
            candidate = self.candidate("lock-check")
            candidate.accounts_file = pathlib.Path(tmp) / "accounts.json"
            coordinator = collector.RefreshCoordinator(
                True,
                timeout=1,
                recovery_budget=RecoveryBudget(pathlib.Path(tmp) / "budget.json"),
            )
            sdk = Mock(return_value={"ok": False, "error": "fixture failure"})
            with patch.object(
                collector.refresh_login,
                "refresh_account_login_material",
                new=sdk,
            ):
                session, reason = await coordinator.refresh(
                    candidate,
                    cause=collector.RepeatedWssNoResponse(),
                )

        self.assertIsNone(session)
        self.assertIn("fixture failure", reason)
        self.assertIs(
            sdk.call_args.kwargs["account_library_lock"],
            login_diagnostics._metadata_lock,
        )

    async def test_refresh_consumer_is_serial_and_candidate_exhaustion_returns_partial_pool(self):
        candidates = [self.candidate(f"failed-{index}") for index in range(3)]

        class Coordinator:
            def __init__(self):
                self.active = 0
                self.max_active = 0
                self.calls = 0

            async def refresh(self, _candidate, *, cause=None):
                self.active += 1
                self.calls += 1
                self.max_active = max(self.max_active, self.active)
                try:
                    await asyncio.sleep(0)
                    return None, "refresh_failed"
                finally:
                    self.active -= 1

        coordinator = Coordinator()

        async def fail_open(_candidate, _timeout):
            raise login_diagnostics.LoginStageError("wss_login", "expired", 30)

        with patch.object(collector, "open_session_with_login_retry", new=fail_open):
            selected, rejected = await collector.select_pool(
                candidates, 2, 2, 1, coordinator
            )

        self.assertEqual(selected, [])
        self.assertEqual(len(rejected), 3)
        self.assertEqual(coordinator.calls, 3)
        self.assertEqual(coordinator.max_active, 1)

        partial_candidate = self.candidate("partial")
        partial_session = self.session(partial_candidate)
        no_refresh = type("Coordinator", (), {"refresh": AsyncMock()})()

        async def accept_partial(_candidate, _timeout):
            return partial_session

        with patch.object(collector, "open_session_with_login_retry", new=accept_partial):
            partial, partial_rejected = await collector.select_pool(
                [partial_candidate], 2, 2, 1, no_refresh
            )
        self.assertEqual(partial, [partial_session])
        self.assertEqual(partial_rejected, [])
        no_refresh.refresh.assert_not_awaited()

    async def test_progress_eta_starts_unknown_and_heartbeats_while_wss_waits(self):
        candidate = self.candidate("slow-success")
        session = self.session(candidate)
        snapshots: list[dict] = []
        started = asyncio.Event()
        release = asyncio.Event()
        coordinator = type("Coordinator", (), {"refresh": AsyncMock()})()

        async def fake_open(_candidate, _timeout):
            started.set()
            await release.wait()
            return session

        with patch.object(collector, "open_session_with_login_retry", new=fake_open):
            task = asyncio.create_task(
                collector.select_pool(
                    [candidate], 1, 1, 1, coordinator, on_progress=snapshots.append
                )
            )
            await asyncio.wait_for(started.wait(), timeout=1)
            await asyncio.sleep(1.1)
            release.set()
            selected, rejected = await asyncio.wait_for(task, timeout=2)

        self.assertEqual(selected, [session])
        self.assertEqual(rejected, [])
        self.assertGreaterEqual(len(snapshots), 3)
        self.assertIsNone(snapshots[0]["estimatedRemainingSeconds"])
        self.assertEqual(snapshots[0]["estimateBasis"], "warming_up")
        self.assertTrue(any(snapshot["elapsedSeconds"] >= 1.0 for snapshot in snapshots))
        required = {
            "candidateTotal",
            "validationActive",
            "validationPending",
            "refreshQueued",
            "refreshInFlight",
            "refreshCompleted",
            "elapsedSeconds",
            "estimatedRemainingSeconds",
            "estimateBasis",
            "selectionState",
        }
        self.assertTrue(required.issubset(snapshots[-1]))
        self.assertEqual(snapshots[-1]["selectionState"], "ready")
        self.assertEqual(snapshots[-1]["estimateBasis"], "finished")

    async def test_cancel_closes_selected_and_drains_validation_and_refresh_before_return(self):
        selected_candidate = self.candidate("already-ready")
        failed_candidate = self.candidate("needs-refresh")
        waiting_candidate = self.candidate("waiting-wss")
        accepted = self.session(selected_candidate)
        refresh_started = asyncio.Event()
        refresh_release = asyncio.Event()
        refresh_draining = asyncio.Event()
        waiting_started = asyncio.Event()
        waiting_cancelled = asyncio.Event()

        class Coordinator:
            cancelled = False

            async def refresh(self, _candidate, *, cause=None):
                refresh_started.set()
                try:
                    await refresh_release.wait()
                    return refreshed, ""
                except asyncio.CancelledError:
                    self.cancelled = True
                    refresh_draining.set()
                    await refresh_release.wait()
                    raise

        coordinator = Coordinator()

        async def fake_open(candidate, _timeout):
            if candidate.account_id == "already-ready":
                return accepted
            if candidate.account_id == "needs-refresh":
                raise login_diagnostics.LoginStageError("wss_login", "expired", 30)
            waiting_started.set()
            try:
                await asyncio.Event().wait()
            except asyncio.CancelledError:
                waiting_cancelled.set()
                raise

        with patch.object(collector, "open_session_with_login_retry", new=fake_open):
            task = asyncio.create_task(
                collector.select_pool(
                    [selected_candidate, failed_candidate, waiting_candidate],
                    2,
                    2,
                    1,
                    coordinator,
                )
            )
            await asyncio.wait_for(refresh_started.wait(), timeout=2)
            await asyncio.wait_for(waiting_started.wait(), timeout=2)
            task.cancel()
            await asyncio.wait_for(refresh_draining.wait(), timeout=2)
            self.assertFalse(task.done(), "must wait for the active SDK refresh lease")
            refresh_release.set()
            with self.assertRaises(asyncio.CancelledError):
                await asyncio.wait_for(task, timeout=2)

        self.assertTrue(coordinator.cancelled, "coordinator cancellation must drain before release")
        self.assertTrue(waiting_cancelled.is_set())
        self.assertEqual(accepted.websocket.close.await_count, 1)


if __name__ == "__main__":
    unittest.main()
