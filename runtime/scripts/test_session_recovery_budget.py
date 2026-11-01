"""Offline contract for the recovery mutex after local risk limits removal."""
from __future__ import annotations

import pathlib
import tempfile
import threading
import unittest
from unittest.mock import Mock, patch

from session_recovery_budget import (
    REASON_BUSY, REASON_STATE_UNAVAILABLE, RecoveryAttempt,
    RecoveryBudget, RecoveryBudgetPersistenceError,
)


class RecoveryBudgetTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="session-recovery-budget-")
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        self.state_path = self.root / "budget.json"

    def make_budget(self, **kwargs):
        return RecoveryBudget(self.state_path, **kwargs)

    def finish(self, budget, account, outcome, *, fallback=True):
        with budget.attempt(account, fallback=fallback) as attempt:
            self.assertTrue(attempt.allowed, attempt.reason)
            attempt.finish(outcome)

    def test_cross_instance_same_account_is_not_deduplicated_by_day(self):
        self.finish(self.make_budget(), "account-A", "success")
        self.finish(self.make_budget(), "account-A", "failed")
        self.finish(self.make_budget(), "account-A", "success")
        self.assertFalse(self.state_path.exists())

    def test_legacy_cap_and_failure_parameters_do_not_limit_attempts(self):
        budget = self.make_budget(max_fallback_attempts=1, failure_limit=1)
        for index in range(30):
            self.finish(budget, f"account-{index}", "failed")
        self.assertFalse(self.state_path.exists())

    def test_explicit_and_fallback_attempts_do_not_initialize_budget_state(self):
        for fallback in (False, True):
            self.finish(self.make_budget(), "fixture", "failed", fallback=fallback)
        self.assertFalse(self.state_path.exists())
        self.assertEqual(len(list(self.root.glob("budget.json.*.lock"))), 1)

    def test_nested_missing_directory_is_created_for_lock_only(self):
        path = self.root / "missing" / "locks" / "session-recovery.json"
        self.finish(RecoveryBudget(path), "account", "success")
        self.assertFalse(path.exists())
        self.assertEqual(len(list(path.parent.glob(path.name + ".*.lock"))), 1)

    def test_legacy_and_corrupt_state_are_not_read_or_rewritten(self):
        for original in (b'{"day":"2099-01-01","stop":"blocked"}', b'broken'):
            self.state_path.write_bytes(original)
            with patch.object(pathlib.Path, "read_bytes", side_effect=AssertionError("state read")):
                self.finish(self.make_budget(), "account", "blocked")
            self.assertEqual(self.state_path.read_bytes(), original)

    def test_all_outcomes_leave_same_and_other_accounts_available(self):
        budget = self.make_budget()
        for outcome in ("blocked", "account_blocked", "failed", "success"):
            self.finish(budget, "same", outcome)
            for account in ("same", "other"):
                for fallback in (False, True):
                    self.finish(budget, account, "success", fallback=fallback)
        self.assertFalse(self.state_path.exists())

    def test_invalid_lock_parent_returns_fixed_safe_reason(self):
        parent = self.root / "not-directory"
        parent.write_text("fixture")
        with RecoveryBudget(parent / "state.json").attempt("fixture", fallback=True) as attempt:
            self.assertFalse(attempt.allowed)
            self.assertEqual(attempt.reason, REASON_STATE_UNAVAILABLE)

    def test_lock_open_error_is_denied_without_exposing_details(self):
        with patch.object(pathlib.Path, "open", side_effect=OSError("private error")):
            with self.make_budget().attempt("fixture", fallback=True) as attempt:
                self.assertFalse(attempt.allowed)
                self.assertEqual(attempt.reason, REASON_STATE_UNAVAILABLE)
                self.assertNotIn("private error", attempt.reason)

    def test_lock_contention_returns_busy_only_while_first_lease_is_held(self):
        entered, release = threading.Event(), threading.Event()
        errors = []
        def hold_lease():
            try:
                with self.make_budget().attempt("first", fallback=True) as attempt:
                    self.assertTrue(attempt.allowed, attempt.reason)
                    entered.set()
                    if not release.wait(timeout=5):
                        raise AssertionError("test lease release timed out")
                    attempt.finish("blocked")
            except BaseException as exc:
                errors.append(exc)
        worker = threading.Thread(target=hold_lease, daemon=True)
        worker.start()
        try:
            self.assertTrue(entered.wait(timeout=5))
            with self.make_budget().attempt("second", fallback=True) as other:
                self.assertTrue(other.allowed)
            with self.make_budget().attempt("first", fallback=True) as attempt:
                self.assertFalse(attempt.allowed)
                self.assertEqual(attempt.reason, REASON_BUSY)
        finally:
            release.set()
            worker.join(timeout=5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(errors, [])
        self.finish(self.make_budget(), "second", "success")

    def test_exception_and_omitted_finish_release_lock_without_future_stop(self):
        with self.assertRaisesRegex(RuntimeError, "fixture"):
            with self.make_budget().attempt("account", fallback=True) as attempt:
                self.assertTrue(attempt.allowed)
                raise RuntimeError("fixture")
        with self.make_budget().attempt("account", fallback=True) as attempt:
            self.assertTrue(attempt.allowed)
        self.finish(self.make_budget(), "account", "success")
        self.assertFalse(self.state_path.exists())

    def test_finish_is_idempotent_and_validates_outcome(self):
        callback = Mock()
        attempt = RecoveryAttempt(True, "", callback)
        with self.assertRaises(ValueError):
            attempt.finish("unknown")
        attempt.finish("failed")
        attempt.finish("success")
        callback.assert_called_once_with("failed")
        with self.assertRaises(RecoveryBudgetPersistenceError) as caught:
            RecoveryAttempt(True, "").finish("failed")
        self.assertEqual(str(caught.exception), "recovery budget persistence failed")

    def test_new_state_never_persists_private_account_material(self):
        self.finish(self.make_budget(), "private-name-password-token", "account_blocked")
        self.assertFalse(self.state_path.exists())
        files = list(self.root.iterdir())
        self.assertEqual(len(files), 1)
        self.assertRegex(files[0].name, r"^budget\.json\.[a-f0-9]{64}\.lock$")
        self.assertNotIn(b"private", files[0].read_bytes())

    def test_legacy_wall_clock_is_not_consulted(self):
        clock = Mock(side_effect=AssertionError("wall clock read"))
        self.finish(self.make_budget(clock=clock), "account", "success")
        clock.assert_not_called()

    def test_input_validation_precedes_lock_acquisition(self):
        budget = self.make_budget()
        for account, fallback in (("", True), (None, True), ("account", 1)):
            with self.subTest(account=account, fallback=fallback), self.assertRaises(ValueError):
                with budget.attempt(account, fallback=fallback):
                    self.fail("invalid input allowed")
        self.assertEqual(list(self.root.iterdir()), [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
