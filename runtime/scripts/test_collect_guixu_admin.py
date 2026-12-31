from __future__ import annotations

import asyncio
import json
import os
import pathlib
import tempfile
import unittest
from unittest.mock import patch

from openpyxl import load_workbook

import collect_guixu_admin as collector
import direct_guixu_ws as guixu


JOB_ID = "51a7fbb2-46f6-49f0-bf9b-7b718c112b83"
GROUP_ID = 9_001_234_567_890


def _fixture_discovery() -> list[dict]:
    return [{"unionId": 5_500_000_000 + i, "name": f"测试盟{i:02d}"} for i in range(16)]


class FakeClient:
    def __init__(
        self,
        login,
        *,
        reject_first_optional: bool = False,
        malformed_first_optional: bool = False,
        nonparticipant: bool = False,
    ) -> None:
        self.login = login
        self.group = guixu.GroupSnapshot(GROUP_ID, not nonparticipant)
        self.level_model = 1
        self.enter_names = [f"测试盟{i:02d}" for i in range(16)]
        self.discovered_alliances: list[dict] = []
        self.reject_first_optional = reject_first_optional
        self.malformed_first_optional = malformed_first_optional
        self.nonparticipant = nonparticipant
        self.discover_calls = 0
        self.member_calls: list[int] = []
        self.optional_calls: list[int] = []
        self.closed = False

    async def connect(self):
        if self.nonparticipant:
            raise guixu.NonParticipantError("not joined")
        return self.group

    async def discover(self):
        self.discover_calls += 1
        self.discovered_alliances = _fixture_discovery()
        return self.discovered_alliances

    async def fetch_members(self, union_id: int):
        self.member_calls.append(union_id)
        index = union_id - 5_500_000_000
        return [{
            "playerId": 8_100_000_000 + index,
            "nickName": f"成员{index:02d}",
            "fightValue": 0 if index == 1 else 100_000_000_000 + index,
            "exp": {0: 718_843, 1: 889_629_522, 2: None}.get(index, 0),
            "exploit": 0,
            "position": 0,
            "isCommander": 0,
            "serverId": 311000 + index,
            "region": "测试区",
        }]

    async def fetch_simple_body(self, player_id: int):
        self.optional_calls.append(player_id)
        if self.reject_first_optional:
            raise guixu.ResponseRejected("ret != 0")
        if self.malformed_first_optional:
            raise guixu.ProtocolError("response header playerId mismatch")
        return {
            "reviveItemNum": 0,
            "reviveCount": 0,
            "freeReviveCount": 0,
            "seasonExp": 0,
            "bodyFightValues": ["0"],
        }

    async def close(self):
        self.closed = True


class CollectGuixuAdminTests(unittest.TestCase):
    def test_atomic_json_retries_permission_error_without_truncating_old_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "job.json"
            path.write_text('{"state":"old"}', encoding="utf-8")
            real_replace = os.replace
            attempts = 0

            def fail_twice_then_replace(source, destination):
                nonlocal attempts
                attempts += 1
                self.assertEqual(path.read_text(encoding="utf-8"), '{"state":"old"}')
                if attempts < 3:
                    raise PermissionError("fixture reader holds destination briefly")
                return real_replace(source, destination)

            with patch.object(collector.os, "replace", side_effect=fail_twice_then_replace), patch.object(
                collector.time, "sleep"
            ) as sleep:
                collector._atomic_json(path, {"state": "new"})

            self.assertEqual(attempts, 3)
            self.assertEqual([call.args[0] for call in sleep.call_args_list], [0.02, 0.05])
            self.assertEqual(json.loads(path.read_text(encoding="utf-8")), {"state": "new"})

    def test_atomic_json_stops_after_three_permission_errors_and_preserves_old_file(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "job.json"
            path.write_text('{"state":"old"}', encoding="utf-8")
            attempts = 0

            def always_denied(_source, _destination):
                nonlocal attempts
                attempts += 1
                raise PermissionError("fixture reader keeps destination locked")

            with patch.object(collector.os, "replace", side_effect=always_denied), patch.object(
                collector.time, "sleep"
            ) as sleep:
                with self.assertRaises(PermissionError):
                    collector._atomic_json(path, {"state": "new"})

            self.assertEqual(attempts, 3)
            self.assertEqual([call.args[0] for call in sleep.call_args_list], [0.02, 0.05])
            self.assertEqual(path.read_text(encoding="utf-8"), '{"state":"old"}')

    def test_atomic_json_does_not_retry_other_os_errors(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = pathlib.Path(tmp) / "job.json"
            path.write_text('{"state":"old"}', encoding="utf-8")
            attempts = 0

            def fail_non_permission(_source, _destination):
                nonlocal attempts
                attempts += 1
                raise OSError("fixture non-permission failure")

            with patch.object(collector.os, "replace", side_effect=fail_non_permission), patch.object(
                collector.time, "sleep"
            ) as sleep:
                with self.assertRaises(OSError):
                    collector._atomic_json(path, {"state": "new"})

            self.assertEqual(attempts, 1)
            sleep.assert_not_called()
            self.assertEqual(path.read_text(encoding="utf-8"), '{"state":"old"}')

    def run_job(self, client: FakeClient, outputs: pathlib.Path, login_resolver=None, client_factory=None) -> dict:
        runtime = outputs.parent / "runtime"

        def default_resolver(source: str, account_id: str):
            self.assertEqual(source, "pool")
            self.assertEqual(account_id, "known-account")
            return guixu.LoginMaterial(77, "never-write-this-token", "wss://never-write-this-host")

        with patch.dict(os.environ, {
            "XDDQ_RUNTIME_ROOT": str(runtime),
            "XDDQ_OUTPUTS_ROOT": str(outputs),
        }):
            return asyncio.run(collector.collect_job(
                job_id=JOB_ID,
                source="pool",
                account_id="known-account",
                login_resolver=login_resolver or default_resolver,
                client_factory=client_factory or (lambda _login: client),
            ))

    def test_complete_collection_writes_only_whitelisted_job_and_sanitized_capture(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outputs = pathlib.Path(tmp) / "outputs"
            client = FakeClient(object())
            job = self.run_job(client, outputs)
            job_dir = outputs / "guixu_jobs" / JOB_ID
            job_data = json.loads((job_dir / "job.json").read_text(encoding="utf-8"))
            capture_data = json.loads((job_dir / "capture.json").read_text(encoding="utf-8"))
            self.assertEqual(set(job_data), set(collector.JOB_FIELDS))
            self.assertEqual(job_data["type"], "guixu-collection")
            self.assertEqual(job_data["status"], "success")
            self.assertEqual(job_data["groupId"], str(GROUP_ID))
            self.assertEqual(job_data["allianceCount"], 16)
            self.assertEqual(job_data["collectedAllianceCount"], 16)
            self.assertEqual(job_data["memberCount"], 16)
            self.assertEqual(job_data["optionalFailedCount"], 0)
            self.assertEqual(job_data["loginDiagnostics"]["stages"]["material"]["status"], "ready")
            self.assertEqual(job_data["loginDiagnostics"]["stages"]["connection"]["status"], "closed")
            self.assertTrue(job_data["workbookReady"])
            self.assertEqual(job["status"], "success")
            self.assertEqual(capture_data["schemaVersion"], 1)
            self.assertEqual(capture_data["groupId"], str(GROUP_ID))
            self.assertEqual(len(capture_data["alliances"]), 16)
            self.assertEqual(capture_data["levelModel"], 1)
            self.assertEqual(
                [team["members"][0]["guixuLevel"] for team in capture_data["alliances"][:4]],
                [85, 1201, None, 1],
            )
            # The optional seasonExp (zero in this fixture) is not used to infer level.
            workbook = load_workbook(job_dir / "result.xlsx", read_only=True)
            try:
                self.assertEqual(workbook.sheetnames[:2], ["汇总", "等级表"])
                sheets = {sheet["B3"].value: sheet for sheet in workbook.worksheets[2:]}
                self.assertEqual(sheets["成员01"]["P3"].value, 1201)
                self.assertIsNone(sheets["成员02"]["P3"].value)
                levels = {row[col]: row[col+1] for row in workbook["等级表"].values
                          for col in range(0,16,2) if row[col] in sheets}
                self.assertEqual(levels, {name: sheet["P3"].value for name, sheet in sheets.items()})
            finally:
                workbook.close()
            serialized = json.dumps({"job": job_data, "capture": capture_data}, ensure_ascii=False).lower()
            for secret_text in ("never-write-this-token", "wss://", "secrets", "loginmaterialpath", "rawpayload", "frames"):
                self.assertNotIn(secret_text, serialized)
            self.assertTrue((job_dir / "result.xlsx").is_file())
            self.assertEqual(len(client.member_calls), 16)
            self.assertEqual(len(client.optional_calls), 16)
            self.assertTrue(client.closed)

    def test_optional_missing_still_success_and_workbook_ready(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outputs = pathlib.Path(tmp) / "outputs"
            client = FakeClient(object())
            job = self.run_job(client, outputs)
            self.assertEqual(job["status"], "success")
            self.assertTrue(job["workbookReady"])
            self.assertEqual(job["optionalFailedCount"], 0)

        # A supported, explicit zero response is distinct from a missing result.
        with tempfile.TemporaryDirectory() as tmp:
            outputs = pathlib.Path(tmp) / "outputs"
            client = FakeClient(object())
            client.fetch_simple_body = lambda _pid: _async_result({
                "reviveItemNum": None,
                "reviveCount": None,
                "freeReviveCount": None,
                "seasonExp": None,
                "bodyFightValues": [],
            })
            job = self.run_job(client, outputs)
            self.assertEqual(job["status"], "success")
            self.assertTrue(job["workbookReady"])
            self.assertEqual(job["optionalFailedCount"], 16)
            self.assertIn("字段缺失", job["message"])

    def test_first_optional_ret_rejection_stops_more_optional_requests_and_keeps_missing_count(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outputs = pathlib.Path(tmp) / "outputs"
            client = FakeClient(object(), reject_first_optional=True)
            job = self.run_job(client, outputs)
            self.assertEqual(job["status"], "success")
            self.assertTrue(job["workbookReady"])
            self.assertEqual(job["optionalFailedCount"], 16)
            self.assertEqual(len(client.optional_calls), 1)
            self.assertEqual(job["collectedAllianceCount"], 16)

    def test_optional_protocol_error_rejects_workbook_and_stops_immediately(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outputs = pathlib.Path(tmp) / "outputs"
            client = FakeClient(object(), malformed_first_optional=True)
            job = self.run_job(client, outputs)
            job_dir = outputs / "guixu_jobs" / JOB_ID
            self.assertEqual(job["status"], "error")
            self.assertEqual(job["stage"], "error")
            self.assertFalse(job["workbookReady"])
            self.assertFalse((job_dir / "result.xlsx").exists())
            self.assertEqual(len(client.optional_calls), 1)
            self.assertTrue(client.closed)

    def test_nonparticipant_is_error_not_optional_partial(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outputs = pathlib.Path(tmp) / "outputs"
            client = FakeClient(object(), nonparticipant=True)
            job = self.run_job(client, outputs)
            self.assertEqual(job["status"], "error")
            self.assertEqual(job["stage"], "error")
            self.assertEqual(job["groupId"], str(GROUP_ID))
            self.assertFalse(job["workbookReady"])
            self.assertEqual(client.discover_calls, 0)

    def test_incomplete_16_alliance_discovery_is_partial_without_workbook(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outputs = pathlib.Path(tmp) / "outputs"
            client = FakeClient(object())

            async def incomplete_discover():
                client.discover_calls += 1
                return _fixture_discovery()[:15]

            client.discover = incomplete_discover
            job = self.run_job(client, outputs)
            job_dir = outputs / "guixu_jobs" / JOB_ID
            self.assertEqual(job["status"], "partial")
            self.assertFalse(job["workbookReady"])
            self.assertEqual(job["allianceCount"], 15)
            self.assertFalse((job_dir / "result.xlsx").exists())

    def test_typed_material_refresh_failure_preserves_phase_and_code_without_message_text(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outputs = pathlib.Path(tmp) / "outputs"

            def fail_refresh(_source: str, _account_id: str):
                raise guixu.diagnostics.LoginStageError(
                    "channel", "risk_control", 429, "private token=do-not-persist wss://private.invalid"
                )

            job = self.run_job(FakeClient(object()), outputs, login_resolver=fail_refresh)
            job_path = outputs / "guixu_jobs" / JOB_ID / "job.json"
            job_data = json.loads(job_path.read_text(encoding="utf-8"))
            self.assertEqual(job["status"], "error")
            failure = job_data["loginDiagnostics"]["lastFailure"]
            self.assertEqual((failure["phase"], failure["status"], failure["code"]), ("channel", "risk_control", 429))
            serialized = json.dumps(job_data, ensure_ascii=False).lower()
            for secret_text in ("do-not-persist", "wss://", "private.invalid", "loginmaterialpath", "token="):
                self.assertNotIn(secret_text, serialized)
            self.assertNotIn("connection", job_data["loginDiagnostics"]["stages"])

    def test_diagnostics_writeback_is_bound_to_the_exact_material_path(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            outputs = pathlib.Path(tmp) / "outputs"
            runtime = outputs.parent / "runtime"
            secrets = runtime / "secrets"
            material_path = secrets / "login_materials" / "active.secrets.json"
            material_path.parent.mkdir(parents=True, exist_ok=True)
            material_path.write_text("{}", encoding="utf-8")
            other_material = secrets / "login_materials" / "other.secrets.json"
            other_material.write_text("{}", encoding="utf-8")
            accounts_path = secrets / "cross_accounts.local.json"
            accounts_path.write_text(json.dumps([
                {"id": "known-account", "loginMaterialPath": str(material_path), "tokenStatus": "unknown"},
                {"id": "other-account", "loginMaterialPath": str(other_material), "tokenStatus": "unknown"},
            ]), encoding="utf-8")

            class DiagnosticsFakeClient(FakeClient):
                def __init__(self, login, *, diagnostics_owner):
                    super().__init__(login)
                    self.diagnostics_owner = diagnostics_owner

                def record(self, phase, status, **kwargs):
                    guixu.diagnostics.record_runtime_stage(
                        self.diagnostics_owner, phase, status, **kwargs
                    )

                async def connect(self):
                    self.record("wss_connect", "passed")
                    self.record("wss_login", "passed", code=0)
                    return await super().connect()

                async def close(self):
                    await super().close()
                    self.record("connection", "closed")

            def resolver(_source, _account_id):
                return guixu.LoginMaterial(
                    77,
                    "never-write-this-token",
                    "wss://never-write-this-host",
                    _material_path=material_path,
                    _diagnostics=guixu.diagnostics.mark_stage(None, "material", "ready"),
                )

            def factory(login, *, diagnostics_owner):
                return DiagnosticsFakeClient(login, diagnostics_owner=diagnostics_owner)

            job = self.run_job(FakeClient(object()), outputs, login_resolver=resolver, client_factory=factory)
            accounts = json.loads(accounts_path.read_text(encoding="utf-8"))
            known = next(account for account in accounts if account["id"] == "known-account")
            other = next(account for account in accounts if account["id"] == "other-account")
            self.assertEqual(known["loginDiagnostics"]["stages"]["wss_login"]["status"], "passed")
            self.assertEqual(known["loginDiagnostics"]["stages"]["wss_login"]["code"], 0)
            self.assertNotIn("loginDiagnostics", other)
            serialized = json.dumps({"job": job, "accounts": accounts}, ensure_ascii=False).lower()
            for secret_text in ("never-write-this-token", "wss://", "secrets\\login_materials", "rawpayload"):
                self.assertNotIn(secret_text, serialized)

    def test_cli_summary_prints_only_safe_diagnostic_phase_and_code(self) -> None:
        job = {
            "status": "error",
            "allianceCount": 0,
            "collectedAllianceCount": 0,
            "memberCount": 0,
            "optionalFailedCount": 0,
            "workbookReady": False,
            "loginDiagnostics": guixu.diagnostics.mark_stage(None, "wss_login", "expired", code=30),
        }
        def fake_run(coroutine):
            coroutine.close()
            return job

        with patch.object(collector.asyncio, "run", side_effect=fake_run), patch("builtins.print") as output:
            result = collector.main([
                "--job-id", JOB_ID, "--source", "pool", "--account-id", "known-account"
            ])
        self.assertEqual(result, 1)
        rendered = output.call_args.args[0]
        self.assertIn("stage=wss_login:expired ret=30", rendered)
        self.assertNotIn("token", rendered.lower())
        self.assertNotIn("wss://", rendered.lower())


async def _async_result(value):
    return value


if __name__ == "__main__":
    unittest.main()
