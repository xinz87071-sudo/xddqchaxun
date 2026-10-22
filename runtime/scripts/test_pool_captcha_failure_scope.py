"""Offline regression tests for local captcha errors during pool recovery."""
import hashlib
import json
import pathlib
import tempfile
import unittest
from unittest.mock import AsyncMock, patch

import collect_full_union_pool as collector
import login_diagnostics
from session_recovery_budget import RecoveryBudget


class PoolCaptchaFailureScopeTests(unittest.TestCase):
    IMAGE_REASONS = (
        ("image_locate_bad_input", "failed"),
        ("image_locate_bad_input", "invalid_response"),
        ("image_locate_low_score", "failed"),
        ("image_locate_ambiguous", "failed"),
        ("image_locate_dual_mismatch", "failed"),
        ("image_locate_dependency", "failed"),
    )
    # Captured shape: the older channel challenge is retained in stages while
    # lastFailure records the later local captcha failure.
    IMAGE_LOCATE_FAILURE = {
        "version": 1,
        "stages": {
            "channel": {"status": "captcha_required", "code": 110403},
            "captcha": {"status": "failed", "substage": "image_locate"},
        },
        "lastFailure": {
            "phase": "captcha", "status": "failed", "substage": "image_locate",
        },
    }
    GATE_FAILURE = {
        "version": 1,
        "stages": {
            "channel": {"status": "captcha_required", "code": 110403},
            "captcha": {"status": "captcha_required", "substage": "gate"},
        },
        "lastFailure": {
            "phase": "captcha", "status": "captcha_required", "substage": "gate",
        },
    }

    def test_captured_local_captcha_failures_are_account_scoped(self):
        fixtures = (
            ("验证码本地定位失败 image_locate", self.IMAGE_LOCATE_FAILURE),
            ("验证码 gate 本地冷却", self.GATE_FAILURE),
        )
        for error, diagnostics in fixtures:
            with self.subTest(error=error):
                self.assertEqual(
                    collector.RefreshCoordinator._recovery_outcome(error, diagnostics),
                    "account_blocked",
                )

    def test_detailed_image_reasons_preserve_account_failure_scope(self):
        for substage, status in self.IMAGE_REASONS:
            diagnostic = {"lastFailure": {
                "phase": "captcha", "status": status, "substage": substage,
            }}
            with self.subTest(substage=substage, status=status):
                self.assertEqual(
                    collector.RefreshCoordinator._recovery_outcome(
                        "验证码本地处理失败", diagnostic
                    ), "account_blocked",
                )
                self.assertEqual(
                    collector.RefreshCoordinator._recovery_outcome(
                        login_diagnostics.LoginStageError("captcha", status, substage=substage)
                    ), "account_blocked",
                )

    def test_detailed_image_reasons_never_override_server_limits(self):
        limits = (
            login_diagnostics.LoginStageError("captcha", "risk_control", 12),
            login_diagnostics.LoginStageError("channel", "network_error", http_status=429),
        )
        for substage, status in self.IMAGE_REASONS:
            local = {"lastFailure": {
                "phase": "captcha", "status": status, "substage": substage,
            }}
            for error in limits:
                with self.subTest(substage=substage, error=str(error)):
                    self.assertEqual(
                        collector.RefreshCoordinator._recovery_outcome(error, local),
                        "blocked",
                    )
            server_code = {"lastFailure": {**local["lastFailure"], "code": 403}}
            with self.subTest(substage=substage, code=403):
                self.assertEqual(
                    collector.RefreshCoordinator._recovery_outcome("验证码响应未知", server_code),
                    "blocked",
                )

    def test_all_confirmed_gate_failure_statuses_are_account_scoped(self):
        for status in ("captcha_required", "storage_error", "failed"):
            diagnostics = {
                "lastFailure": {
                    "phase": "captcha", "status": status, "substage": "gate",
                }
            }
            with self.subTest(status=status):
                self.assertEqual(
                    collector.RefreshCoordinator._recovery_outcome(
                        "验证码 gate 本地处理失败", diagnostics
                    ),
                    "account_blocked",
                )

    def test_unknown_captcha_diagnostics_keep_existing_blocked_behavior(self):
        self.assertEqual(
            collector.RefreshCoordinator._recovery_outcome("captcha challenge"),
            "blocked",
        )
        self.assertEqual(
            collector.RefreshCoordinator._recovery_outcome(
                "captcha failed", {
                    "lastFailure": {
                        "phase": "captcha", "status": "failed",
                        "substage": "verify_response",
                    }
                }
            ),
            "blocked",
        )

    def test_wrong_password_remains_account_scoped(self):
        self.assertEqual(
            collector.RefreshCoordinator._recovery_outcome("账号或密码错误"),
            "account_blocked",
        )

    def test_typed_local_errors_are_isolated_but_unknown_response_codes_are_not(self):
        for substage, status in (("image_locate", "failed"), ("gate", "captcha_required")):
            with self.subTest(substage=substage):
                self.assertEqual(
                    collector.RefreshCoordinator._recovery_outcome(
                        login_diagnostics.LoginStageError("captcha", status, substage=substage)
                    ), "account_blocked",
                )
        for field in ("code", "httpStatus"):
            with self.subTest(field=field):
                diagnostic = {"lastFailure": {
                    "phase": "captcha", "status": "failed", "substage": "image_locate", field: 403,
                }}
                self.assertEqual(
                    collector.RefreshCoordinator._recovery_outcome("验证码响应未知", diagnostic),
                    "blocked",
                )

    def test_server_limits_win_over_local_captcha_diagnostics(self):
        local = self.IMAGE_LOCATE_FAILURE
        server_errors = (
            login_diagnostics.LoginStageError("captcha", "risk_control"),
            login_diagnostics.LoginStageError(
                "channel", "network_error", http_status=429
            ),
            login_diagnostics.LoginStageError(
                "captcha", "captcha_required", 12
            ),
        )
        for error in server_errors:
            with self.subTest(error=str(error)):
                self.assertEqual(
                    collector.RefreshCoordinator._recovery_outcome(error, local),
                    "blocked",
                )

        self.assertEqual(
            collector.RefreshCoordinator._recovery_outcome(
                "HTTP 429 response", local
            ),
            "blocked",
        )
        self.assertEqual(
            collector.RefreshCoordinator._recovery_outcome(
                "验证码 required", {
                    "lastFailure": {
                        "phase": "channel", "status": "risk_control",
                    }
                }
            ),
            "blocked",
        )


class PoolCaptchaBudgetIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def test_account_blocked_finish_preserves_pool_stop_and_failure_count(self):
        with tempfile.TemporaryDirectory() as tmp:
            budget = RecoveryBudget(pathlib.Path(tmp) / "session-recovery.json")
            # Establish an existing fallback failure so the assertion proves
            # account_blocked neither increments nor clears the pool counter.
            with budget.attempt("prior-fallback-account", fallback=True) as lease:
                self.assertTrue(lease.allowed)
                lease.finish("failed")

            candidate = collector.Candidate(
                account_id="captcha-account",
                region_id=401,
                login_path=pathlib.Path(tmp) / "login.json",
                player_id=123456789,
                ws_url="wss://fixture.invalid",
                token="fixture-token",
                modified_at=0,
                accounts_file=pathlib.Path(tmp) / "accounts.json",
            )
            coordinator = collector.RefreshCoordinator(
                True, timeout=1, recovery_budget=budget
            )
            sdk_result = {
                "ok": False,
                # This text alone is inferred as channel/captcha_required;
                # the structured latest local failure must take precedence.
                "error": "验证码本地定位失败，未提交 verify",
                "loginDiagnostics": PoolCaptchaFailureScopeTests.IMAGE_LOCATE_FAILURE,
            }
            with patch.object(
                collector.RefreshCoordinator,
                "_await_sdk_to_finish",
                new=AsyncMock(return_value=sdk_result),
            ):
                session, reason = await coordinator.refresh(
                    candidate, cause=collector.RepeatedWssNoResponse()
                )

            self.assertIsNone(session)
            self.assertIn("验证码本地定位失败", reason)
            self.assertIn(candidate.account_id, coordinator.terminal)

            state = json.loads(budget.path.read_text(encoding="utf-8"))
            account_digest = hashlib.sha256(
                collector.recovery_account_key(candidate).encode("utf-8")
            ).hexdigest()
            self.assertIsNone(state["stop"])
            self.assertEqual(state["fallback_failures"], 1)
            self.assertEqual(state["accounts"][account_digest]["stop"], "account_blocked")


if __name__ == "__main__":
    unittest.main()
