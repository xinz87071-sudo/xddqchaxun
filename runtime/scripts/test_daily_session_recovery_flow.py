"""Offline input -> JSON refresh -> WSS proof -> next-stage recovery tests."""
from __future__ import annotations

import datetime as dt
import csv
import json
import pathlib
import tempfile
import unittest
from contextlib import ExitStack, contextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

import collect_full_member_pool as member
import collect_full_union_pool as pool
from session_recovery_budget import RecoveryBudget, RecoveryBudgetPersistenceError


class DailySessionRecoveryFlowTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="daily-session-flow-")
        self.addCleanup(self.tmp.cleanup)
        self.root = pathlib.Path(self.tmp.name)
        self.catalog = self.root / "accounts.json"
        self.budget_path = self.root / "locks" / "session-recovery.json"
        self.sockets = []
        self.refreshes = []
        self.accept_new_json = True
        self.forced_refresh_result = None

    def write_material(self, name, player_id, token):
        path = self.root / name
        path.write_text(json.dumps({
            "results": [{"parsed": {
                "ret": 0, "playerId": player_id, "token": token,
                "wsAddress": "wss://fixture.invalid/ws",
            }}],
        }), encoding="utf-8")
        return path

    def write_catalog(self, count=1):
        accounts = []
        for index in range(count):
            material = self.write_material(
                f"old-{index}.json", 1000 + index, f"old-fixture-{index}"
            )
            accounts.append({
                "id": f"fixture-{index}", "regionId": 401,
                "loginMaterialPath": str(material),
            })
        self.catalog.write_text(json.dumps(accounts), encoding="utf-8")

    def coordinator(self):
        budget = RecoveryBudget(
            self.budget_path,
            clock=lambda: dt.datetime(2026, 10, 19, 8, tzinfo=dt.timezone.utc),
        )
        return pool.RefreshCoordinator(True, timeout=1, recovery_budget=budget)

    def saved_credentials(self, count=1):
        path = self.root/'private.csv'
        with path.open('w', encoding='utf-8', newline='') as stream:
            writer=csv.DictWriter(stream,fieldnames=['account_id','account','password'])
            writer.writeheader()
            for index in range(count):
                writer.writerow({'account_id':f'fixture-{index}','account':'fixture','password':'fixture'})
        return path

    async def test_missing_json_bootstraps_once_without_attempting_an_empty_wss_session(self):
        self.write_catalog()
        (self.root/'old-0.json').unlink()
        candidates=pool.load_candidates(self.catalog,include_unready=True,private_csv=self.saved_credentials())
        self.assertEqual(len(candidates),1)
        self.assertEqual(candidates[0].material_state,'unavailable')
        with self.protocol_and_sdk_fixtures():
            sessions,failures=await pool.select_pool(candidates,1,1,1,self.coordinator())
        self.assertEqual(failures,[])
        self.assertEqual(self.refreshes,['fixture-0'])
        self.assertEqual([s.token for s in self.sockets],['fresh-fixture-0'])
        self.assertEqual(sessions[0].session_source,'refreshed')
        self.assertEqual(json.loads(self.budget_path.read_text())['fallback_attempts'],1)
        await pool.close_session(sessions[0])

    async def test_invalid_json_bootstraps_but_no_credentials_or_disabled_mode_stays_off(self):
        self.write_catalog()
        (self.root/'old-0.json').write_text('{}')
        self.assertEqual(pool.load_candidates(self.catalog),[])
        self.assertEqual(pool.load_candidates(self.catalog,include_unready=True,private_csv=self.root/'absent.csv'),[])
        candidates=pool.load_candidates(self.catalog,include_unready=True,private_csv=self.saved_credentials())
        coordinator=pool.RefreshCoordinator(False,1,recovery_budget=RecoveryBudget(self.budget_path))
        with self.protocol_and_sdk_fixtures():
            sessions,_=await pool.select_pool(candidates,1,1,1,coordinator)
        self.assertEqual(sessions,[])
        self.assertEqual(self.refreshes,[])
        self.assertFalse(self.budget_path.exists())

    async def test_bootstrap_keeps_existing_global_pause_and_reports_it_without_sdk(self):
        self.write_catalog();(self.root/'old-0.json').unlink()
        candidates=pool.load_candidates(self.catalog,include_unready=True,private_csv=self.saved_credentials())
        coordinator=self.coordinator()
        with coordinator.recovery_budget.attempt('other-account',fallback=False) as attempt:
            attempt.finish('blocked')
        before=self.budget_path.read_bytes()
        progress=[]
        with self.protocol_and_sdk_fixtures():
            sessions,_=await pool.select_pool(candidates,1,1,1,coordinator,progress.append)
        self.assertEqual(sessions,[]);self.assertEqual(self.refreshes,[]);self.assertEqual(self.sockets,[])
        self.assertEqual(self.budget_path.read_bytes(),before)
        self.assertEqual(progress[-1]['automaticRefreshPause'],'recovery_budget_blocked')
        self.assertIn('自动刷新已暂停',str(pool.NoUsableSessionError(progress[-1])))

    async def test_candidate_account_filter_never_falls_through_to_other_accounts(self):
        self.write_catalog(count=2)
        self.assertEqual([c.account_id for c in pool.load_candidates(self.catalog,account_id='fixture-1')],['fixture-1'])
        self.assertEqual(pool.load_candidates(self.catalog,account_id='not-present'),[])

    async def test_cross_region_alone_cannot_borrow_another_accounts_material(self):
        self.write_catalog()
        material_dir=self.root/'login_materials';material_dir.mkdir()
        path=self.write_material('login_materials/401-other.secrets.json',1008,'fixture-other')
        with patch.object(pool,'SECRETS_DIR',self.root):
            self.assertIsNone(pool.resolve_login_path({'regionId':401}))
            self.assertIsNone(pool.resolve_login_path({'regionId':401,'playerId':1007}))
            self.assertEqual(pool.resolve_login_path({'regionId':401,'playerId':1008}),path)

    def protocol_and_sdk_fixtures(self):
        stack = ExitStack()

        async def connect(_url, **_kwargs):
            socket = SimpleNamespace(token=None, close=AsyncMock())

            async def send(token):
                socket.token = token

            socket.send = AsyncMock(side_effect=send)
            self.sockets.append(socket)
            return socket

        async def recv(socket, _ids, _timeout, _frames):
            if self.accept_new_json and socket.token.startswith("fresh-fixture-"):
                return pool.base.R_PLAYER_LOGIN, {"ret": 0}, []
            return None, None, []

        def refresh(account_id, **kwargs):
            self.assertEqual(pathlib.Path(kwargs["accounts_file"]), self.catalog)
            self.refreshes.append(account_id)
            if self.forced_refresh_result is not None:
                return self.forced_refresh_result
            rows = json.loads(self.catalog.read_text(encoding="utf-8"))
            index = next(i for i, row in enumerate(rows) if row["id"] == account_id)
            material = self.write_material(
                f"fresh-{index}.json", 1000 + index, f"fresh-fixture-{index}"
            )
            rows[index]["loginMaterialPath"] = str(material)
            self.catalog.write_text(json.dumps(rows), encoding="utf-8")
            return {"ok": True, "regionId": 401, "loginMaterialPath": str(material)}

        stack.enter_context(patch.object(pool.base.websockets, "connect", AsyncMock(side_effect=connect)))
        stack.enter_context(patch.object(pool.base, "payload_login", lambda token, *_: token))
        stack.enter_context(patch.object(pool.base, "build_packet", lambda _id, _player, payload: payload))
        stack.enter_context(patch.object(pool.base, "recv_until", AsyncMock(side_effect=recv)))
        stack.enter_context(patch.object(pool.base, "decode_rsp_login", lambda payload: payload))
        stack.enter_context(patch.object(pool.refresh_login, "refresh_account_login_material", refresh))
        return stack

    async def test_old_json_retries_then_new_json_passes_wss_and_is_reused_by_member_stage(self):
        self.write_catalog()
        with self.protocol_and_sdk_fixtures():
            first, failures = await pool.select_pool(
                pool.load_candidates(self.catalog), 1, 1, 1, self.coordinator()
            )
            self.assertEqual(failures, [])
            self.assertEqual(len(first), 1)
            self.assertEqual(first[0].session_source, "refreshed")
            self.assertEqual(self.refreshes, ["fixture-0"])
            self.assertEqual([s.token for s in self.sockets], [
                "old-fixture-0", "old-fixture-0", "fresh-fixture-0",
            ])
            self.assertEqual(
                first[0].loginDiagnostics["stages"]["wss_login"]["code"], 0
            )
            await pool.close_session(first[0])

            # A distinct coordinator represents the next Python collector.
            second, failures = await member.pool.select_pool(
                member.pool.load_candidates(self.catalog), 1, 1, 1, self.coordinator()
            )
            self.assertEqual(failures, [])
            self.assertEqual(len(second), 1)
            self.assertEqual(second[0].session_source, "existing")
            self.assertEqual(self.refreshes, ["fixture-0"])
            await pool.close_session(second[0])

        saved = json.loads(self.catalog.read_text(encoding="utf-8"))[0]
        self.assertEqual(saved["loginDiagnostics"]["stages"]["wss_login"]["status"], "passed")
        for socket in self.sockets:
            socket.close.assert_awaited_once()

    async def test_fresh_json_still_unknown_stops_after_two_accounts_across_stage_boundaries(self):
        self.write_catalog(count=3)
        self.accept_new_json = False
        with self.protocol_and_sdk_fixtures():
            first, failures = await pool.select_pool(
                pool.load_candidates(self.catalog), 3, 1, 1, self.coordinator()
            )
            self.assertEqual(first, [])
            self.assertEqual(len(failures), 3)
            self.assertEqual(len(self.refreshes), 2)

            second, failures = await member.pool.select_pool(
                member.pool.load_candidates(self.catalog), 3, 1, 1, self.coordinator()
            )
            self.assertEqual(second, [])
            self.assertEqual(len(failures), 3)
            self.assertEqual(len(self.refreshes), 2)

        # Fresh HTTP JSON is not authentication proof, and stays unknown.
        rows = json.loads(self.catalog.read_text(encoding="utf-8"))
        self.assertTrue(all(
            row["loginDiagnostics"]["stages"]["wss_login"]["status"] == "no_response"
            for row in rows
        ))
        self.assertTrue(all(
            "code" not in row["loginDiagnostics"]["stages"]["wss_login"]
            for row in rows
        ))
        budget_text = self.budget_path.read_text(encoding="utf-8")
        for sensitive_fixture in ("fixture-0", "fresh-fixture", str(self.catalog)):
            self.assertNotIn(sensitive_fixture, budget_text)
        for socket in self.sockets:
            socket.close.assert_awaited_once()

    async def test_structured_captcha_stops_other_accounts_and_later_collector(self):
        self.write_catalog(count=2)
        self.forced_refresh_result = {
            "ok": False,
            "error": "fixed SDK failure description",
            "loginDiagnostics": {
                "version": 1,
                "stages": {
                    "captcha": {
                        "status": "captcha_required", "at": "2026-10-19T08:00:00Z",
                    },
                },
                "lastFailure": {
                    "phase": "captcha", "status": "captcha_required",
                    "at": "2026-10-19T08:00:00Z",
                },
            },
        }
        with self.protocol_and_sdk_fixtures():
            for _ in range(2):
                sessions, failures = await pool.select_pool(
                    pool.load_candidates(self.catalog), 2, 1, 1, self.coordinator()
                )
                self.assertEqual(sessions, [])
                self.assertEqual(len(failures), 2)
            self.assertEqual(len(self.refreshes), 1)
        state = json.loads(self.budget_path.read_text(encoding="utf-8"))
        self.assertEqual(state["stop"], "blocked")

    async def test_finish_storage_failure_closes_fresh_wss_instead_of_returning_success(self):
        self.write_catalog()

        class FailingFinishBudget:
            @contextmanager
            def attempt(self, _key, *, fallback):
                def fail_finish(_outcome):
                    raise RecoveryBudgetPersistenceError()

                yield SimpleNamespace(allowed=True, reason="", finish=fail_finish)

        coordinator = pool.RefreshCoordinator(
            True, timeout=1, recovery_budget=FailingFinishBudget()
        )
        with self.protocol_and_sdk_fixtures():
            sessions, failures = await pool.select_pool(
                pool.load_candidates(self.catalog), 1, 1, 1, coordinator
            )
        self.assertEqual(sessions, [])
        self.assertEqual(len(failures), 1)
        self.assertEqual(self.refreshes, ["fixture-0"])
        self.assertIn("could not be saved", failures[0]["error"])
        self.assertEqual([s.token for s in self.sockets], [
            "old-fixture-0", "old-fixture-0", "fresh-fixture-0",
        ])
        for socket in self.sockets:
            socket.close.assert_awaited_once()


if __name__ == "__main__":
    unittest.main()
