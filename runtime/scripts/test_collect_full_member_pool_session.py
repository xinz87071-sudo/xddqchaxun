import unittest
from pathlib import Path
import tempfile
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import collect_full_member_pool as member_pool
import collect_full_union_pool as pool
from session_recovery_budget import RecoveryBudget


class FullMemberPoolSessionTests(unittest.IsolatedAsyncioTestCase):
    @staticmethod
    def candidate(account_id="acct-1"):
        return pool.Candidate(
            account_id=account_id,
            region_id=408,
            login_path=Path("fixture-login.json"),
            player_id=1001,
            ws_url="wss://fixture.invalid/ws",
            token="fixture-token",
            modified_at=0,
        )

    @classmethod
    def session(cls, account_id="acct-1", *, owner=None):
        return pool.Session(
            candidate=cls.candidate(account_id),
            websocket=SimpleNamespace(close=AsyncMock()),
            diagnostic_owner=owner,
        )

    async def test_reconnect_only_refreshes_for_typed_expiry_or_repeated_no_response(self):
        reconnect_failures = (
            pool.login_diagnostics.LoginStageError("wss_connect", "network_error"),
            pool.login_diagnostics.LoginStageError("wss_login", "rejected", 47),
            pool.login_diagnostics.LoginStageError("wss_login", "invalid_response"),
        )
        for failure in reconnect_failures:
            with self.subTest(failure=str(failure)):
                current = self.session()
                coordinator = SimpleNamespace(refresh=AsyncMock())
                with patch.object(pool, "open_session", AsyncMock(side_effect=failure)):
                    replacement = await member_pool.reconnect_session(current, 1, coordinator)

                self.assertIsNone(replacement)
                current.websocket.close.assert_awaited_once()
                coordinator.refresh.assert_not_awaited()

        current = self.session()
        no_response = pool.login_diagnostics.LoginStageError("wss_login", "no_response")
        network_error = pool.login_diagnostics.LoginStageError("wss_connect", "network_error")
        coordinator = SimpleNamespace(refresh=AsyncMock())
        with patch.object(
            pool, "open_session", AsyncMock(side_effect=[no_response, network_error])
        ) as open_session:
            replacement = await member_pool.reconnect_session(current, 1, coordinator)
        self.assertIsNone(replacement)
        self.assertEqual(open_session.await_count, 2)
        coordinator.refresh.assert_not_awaited()

        current = self.session()
        replacement = self.session()
        coordinator = SimpleNamespace(refresh=AsyncMock(return_value=(replacement, "")))
        with patch.object(
            pool, "open_session", AsyncMock(side_effect=[no_response, no_response])
        ) as open_session:
            actual = await member_pool.reconnect_session(current, 1, coordinator)
        self.assertIs(actual, replacement)
        self.assertEqual(open_session.await_count, 2)
        self.assertIsInstance(coordinator.refresh.await_args.kwargs["cause"], pool.RepeatedWssNoResponse)

        current = self.session()
        replacement = self.session()
        expiry = pool.login_diagnostics.LoginStageError("wss_login", "expired", 30)
        coordinator = SimpleNamespace(refresh=AsyncMock(return_value=(replacement, "")))
        with patch.object(pool, "open_session", AsyncMock(side_effect=expiry)) as open_session:
            actual = await member_pool.reconnect_session(current, 1, coordinator)

        self.assertIs(actual, replacement)
        open_session.assert_awaited_once_with(current.candidate, 1)
        coordinator.refresh.assert_awaited_once_with(current.candidate, cause=expiry)

    async def test_member_diagnostics_do_not_rewrite_catalog_for_every_response(self):
        owner = SimpleNamespace(_login_diagnostics=None, record_account_diagnostics=False)
        current = self.session(owner=owner)
        with patch.object(pool.login_diagnostics, 'persist_account_evidence') as persist:
            for _ in range(100):
                member_pool.record_business_response(current, {'ret': 0})
            persist.assert_not_called()
            await pool.close_session(current)
            persist.assert_called_once_with(owner)

    async def test_business_ret30_is_not_a_login_expiry_or_refresh_trigger(self):
        owner = SimpleNamespace(
            _login_diagnostics={
                "version": 1,
                "stages": {
                    "wss_login": {
                        "status": "passed",
                        "code": 0,
                        "at": "2026-10-15T00:00:00Z",
                    }
                },
            },
            record_account_diagnostics=False,
        )
        current = self.session(owner=owner)
        member = {"player_id": "2001", "server_id": 311190}
        coordinator = SimpleNamespace(refresh=AsyncMock())
        response = {"ret": 30}
        with patch.object(member_pool.attrs, "request_detail", AsyncMock(return_value=(response, []))), \
             patch.object(pool, "open_session", AsyncMock()) as open_session:
            success, actual = await member_pool.retry_attribute_member(
                current, member, 1, coordinator
            )

        self.assertFalse(success)
        self.assertIs(actual, current)
        open_session.assert_not_awaited()
        coordinator.refresh.assert_not_awaited()
        diagnostics = pool.login_diagnostics.sanitize_diagnostics(owner._login_diagnostics)
        self.assertEqual(diagnostics["stages"]["business"]["status"], "failed")
        self.assertEqual(diagnostics["stages"]["business"]["code"], 30)
        self.assertEqual(diagnostics["stages"]["wss_login"]["status"], "passed")

    async def test_business_timeout_reconnects_with_same_material_without_sdk_refresh(self):
        current = self.session()
        replacement = self.session()
        member = {"player_id": "2001", "server_id": 311190}
        coordinator = SimpleNamespace(refresh=AsyncMock())
        with patch.object(
            member_pool.attrs,
            "request_detail",
            AsyncMock(side_effect=[(None, []), (None, [])]),
        ), patch.object(
            pool, "open_session", AsyncMock(return_value=replacement)
        ) as open_session:
            success, actual = await member_pool.retry_attribute_member(
                current, member, 1, coordinator
            )

        self.assertFalse(success)
        self.assertIs(actual, replacement)
        open_session.assert_awaited_once_with(current.candidate, 1)
        coordinator.refresh.assert_not_awaited()

    async def test_expiry_refresh_uses_the_candidates_bound_account_catalog(self):
        with tempfile.TemporaryDirectory() as tmp:
            candidate = self.candidate()
            candidate.accounts_file = Path("fixture-custom-accounts.json")
            coordinator = pool.RefreshCoordinator(
                True,
                timeout=1,
                max_attempts=1,
                recovery_budget=RecoveryBudget(Path(tmp) / "session-recovery.json"),
            )
            refresh_result = {"ok": False, "error": "fixture refresh failure"}
            with patch(
                "asyncio.to_thread", AsyncMock(return_value=refresh_result)
            ) as to_thread:
                session, reason = await coordinator.refresh(
                    candidate,
                    cause=pool.login_diagnostics.LoginStageError("wss_login", "expired", 30),
                )

            self.assertIsNone(session)
            self.assertEqual(reason, "fixture refresh failure")
            to_thread.assert_awaited_once()
            self.assertEqual(to_thread.await_args.kwargs["accounts_file"], candidate.accounts_file)

    async def test_close_records_connection_evidence_and_account_snapshots_do_not_mix(self):
        owner_a = SimpleNamespace(_login_diagnostics=None, record_account_diagnostics=False)
        owner_b = SimpleNamespace(_login_diagnostics=None, record_account_diagnostics=False)
        first = self.session("acct-a", owner=owner_a)
        second = self.session("acct-b", owner=owner_b)
        progress = member_pool.CollectionProgress(
            "job-fixture", "2026-10-15T00:00:00+08:00", 0, 1, 1
        )
        progress.configure_accounts([first, second], [[], []])

        member_pool.record_session_diagnostics(first, "business", "passed", code=0)
        await pool.close_session(first)
        await pool.close_session(second)
        progress.capture_session_diagnostics([first, second])

        by_account = {item["accountId"]: item for item in progress.accounts}
        self.assertEqual(by_account["acct-a"]["loginDiagnostics"]["stages"]["business"]["status"], "passed")
        self.assertEqual(by_account["acct-a"]["loginDiagnostics"]["stages"]["connection"]["status"], "closed")
        self.assertNotIn("business", by_account["acct-b"]["loginDiagnostics"]["stages"])
        self.assertEqual(by_account["acct-b"]["loginDiagnostics"]["stages"]["connection"]["status"], "closed")
        first.websocket.close.assert_awaited_once()
        second.websocket.close.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
