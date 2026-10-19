from __future__ import annotations

import hashlib
import json
import os
import pathlib
import re
import tempfile
import threading
import unittest
from datetime import datetime, timedelta, timezone
from unittest.mock import patch

from session_recovery_budget import (
    REASON_ACCOUNT_BLOCKED,
    REASON_ACCOUNT_FALLBACK_USED,
    REASON_BUSY,
    REASON_DAILY_LIMIT,
    REASON_FALLBACK_CIRCUIT_OPEN,
    REASON_POOL_BLOCKED,
    REASON_STATE_UNAVAILABLE,
    RecoveryBudget,
    RecoveryBudgetPersistenceError,
)


class MutableClock:
    def __init__(self, value: datetime) -> None:
        self.value = value

    def __call__(self) -> datetime:
        return self.value


class RecoveryBudgetTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp = tempfile.TemporaryDirectory(prefix="session-recovery-budget-")
        self.addCleanup(self.temp.cleanup)
        self.root = pathlib.Path(self.temp.name)
        self.state_path = self.root / "budget.json"
        self.clock = MutableClock(datetime(2026, 10, 18, 16, 30, tzinfo=timezone.utc))

    def make_budget(self, **kwargs: object) -> RecoveryBudget:
        return RecoveryBudget(self.state_path, clock=self.clock, **kwargs)

    def finish(self, budget: RecoveryBudget, account: str, outcome: str, *, fallback: bool = True) -> None:
        with budget.attempt(account, fallback=fallback) as attempt:
            self.assertTrue(attempt.allowed, attempt.reason)
            attempt.finish(outcome)

    def test_cross_instance_daily_dedup_and_next_day_reset(self) -> None:
        first = self.make_budget()
        second = self.make_budget()
        self.finish(first, "account-A", "success")

        with second.attempt("account-A", fallback=True) as attempt:
            self.assertFalse(attempt.allowed)
            self.assertEqual(attempt.reason, REASON_ACCOUNT_FALLBACK_USED)

        self.clock.value += timedelta(days=1)  # next Shanghai calendar day
        with second.attempt("account-A", fallback=True) as attempt:
            self.assertTrue(attempt.allowed, attempt.reason)
            attempt.finish("success")

        state = json.loads(self.state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["day"], "2026-10-20")
        self.assertEqual(state["fallback_attempts"], 1)

    def test_global_daily_cap(self) -> None:
        budget = self.make_budget(max_fallback_attempts=2)
        self.finish(budget, "one", "success")
        self.finish(budget, "two", "success")
        with budget.attempt("three", fallback=True) as attempt:
            self.assertFalse(attempt.allowed)
            self.assertEqual(attempt.reason, REASON_DAILY_LIMIT)

    def test_missing_state_is_initialized_for_explicit_attempt(self) -> None:
        budget = self.make_budget()
        with budget.attempt("ret30-account", fallback=False) as attempt:
            self.assertTrue(attempt.allowed, attempt.reason)
            attempt.finish("failed")
        state = json.loads(self.state_path.read_text(encoding="utf-8"))
        self.assertEqual(state["fallback_attempts"], 0)
        self.assertEqual(state["fallback_failures"], 0)

    def test_nested_missing_state_directory_is_created(self) -> None:
        nested_path = self.root / "missing" / "locks" / "session-recovery.json"
        budget = RecoveryBudget(nested_path, clock=self.clock)
        with budget.attempt("account", fallback=True) as attempt:
            self.assertTrue(attempt.allowed, attempt.reason)
            attempt.finish("success")
        self.assertTrue(nested_path.is_file())

    def test_future_day_state_fails_closed_without_overwrite(self) -> None:
        future_state = {
            "schema": 1,
            "day": "2026-10-20",
            "fallback_attempts": 0,
            "fallback_failures": 0,
            "stop": None,
            "accounts": {},
        }
        original = json.dumps(future_state, separators=(",", ":")).encode("utf-8")
        self.state_path.write_bytes(original)
        with self.make_budget().attempt("account", fallback=True) as attempt:
            self.assertFalse(attempt.allowed)
            self.assertEqual(attempt.reason, REASON_STATE_UNAVAILABLE)
        self.assertEqual(self.state_path.read_bytes(), original)

    def test_two_consecutive_fallback_failures_open_daily_circuit(self) -> None:
        budget = self.make_budget()
        self.finish(budget, "one", "failed")
        self.finish(budget, "two", "failed")
        with budget.attempt("three", fallback=True) as attempt:
            self.assertFalse(attempt.allowed)
            self.assertEqual(attempt.reason, REASON_FALLBACK_CIRCUIT_OPEN)
        # Explicit ret30 attempts do not consume the fallback budget or circuit.
        with budget.attempt("three", fallback=False) as attempt:
            self.assertTrue(attempt.allowed, attempt.reason)
            attempt.finish("failed")

    def test_success_resets_failure_streak_before_circuit_opens(self) -> None:
        budget = self.make_budget()
        self.finish(budget, "one", "failed")
        self.finish(budget, "two", "success")
        self.finish(budget, "three", "failed")
        with budget.attempt("four", fallback=True) as attempt:
            self.assertTrue(attempt.allowed, attempt.reason)
            attempt.finish("failed")
        with budget.attempt("five", fallback=True) as attempt:
            self.assertFalse(attempt.allowed)
            self.assertEqual(attempt.reason, REASON_FALLBACK_CIRCUIT_OPEN)

    def test_captcha_or_risk_block_stops_pool_and_account_block_is_scoped(self) -> None:
        budget = self.make_budget()
        self.finish(budget, "captcha-account", "blocked")
        for fallback in (True, False):
            with budget.attempt("other-account", fallback=fallback) as attempt:
                self.assertFalse(attempt.allowed)
                self.assertEqual(attempt.reason, REASON_POOL_BLOCKED)

        # A separate day exercises account-only terminal blocking.
        self.clock.value += timedelta(days=1)
        account_budget = self.make_budget()
        self.finish(account_budget, "blocked-account", "account_blocked", fallback=False)
        with account_budget.attempt("blocked-account", fallback=False) as attempt:
            self.assertFalse(attempt.allowed)
            self.assertEqual(attempt.reason, REASON_ACCOUNT_BLOCKED)
        with account_budget.attempt("other-account", fallback=True) as attempt:
            self.assertTrue(attempt.allowed, attempt.reason)
            attempt.finish("success")

    def test_corrupt_state_and_state_io_error_fail_closed_without_overwrite(self) -> None:
        corrupt = b'{"schema":1,"day":"broken"}'
        self.state_path.write_bytes(corrupt)
        with self.make_budget().attempt("account", fallback=True) as attempt:
            self.assertFalse(attempt.allowed)
            self.assertEqual(attempt.reason, REASON_STATE_UNAVAILABLE)
        self.assertEqual(self.state_path.read_bytes(), corrupt)

        self.state_path.unlink()
        budget = self.make_budget()
        with patch.object(pathlib.Path, "read_bytes", side_effect=OSError("private injected detail")):
            with budget.attempt("account", fallback=True) as attempt:
                self.assertFalse(attempt.allowed)
                self.assertEqual(attempt.reason, REASON_STATE_UNAVAILABLE)
        self.assertFalse(self.state_path.exists())

    def test_reservation_write_error_is_denied_before_yield(self) -> None:
        budget = self.make_budget()
        with patch("session_recovery_budget.os.fsync", side_effect=OSError("injected write failure")):
            with budget.attempt("account", fallback=True) as attempt:
                self.assertFalse(attempt.allowed)
                self.assertEqual(attempt.reason, REASON_STATE_UNAVAILABLE)
        self.assertFalse(self.state_path.exists())

    def test_lock_contention_returns_busy_while_first_lease_is_held(self) -> None:
        budget = self.make_budget()
        entered = threading.Event()
        release = threading.Event()
        thread_errors: list[BaseException] = []

        def hold_lease() -> None:
            try:
                with budget.attempt("first", fallback=True) as attempt:
                    if not attempt.allowed:
                        raise AssertionError(attempt.reason)
                    entered.set()
                    if not release.wait(timeout=5):
                        raise AssertionError("test lease release timed out")
                    attempt.finish("success")
            except BaseException as exc:  # reported on the test thread
                thread_errors.append(exc)

        worker = threading.Thread(target=hold_lease, daemon=True)
        worker.start()
        self.assertTrue(entered.wait(timeout=5))
        try:
            with self.make_budget().attempt("second", fallback=True) as attempt:
                self.assertFalse(attempt.allowed)
                self.assertEqual(attempt.reason, REASON_BUSY)
        finally:
            release.set()
            worker.join(timeout=5)
        self.assertFalse(worker.is_alive())
        self.assertEqual(thread_errors, [])

    def test_finish_write_failure_raises_fixed_safe_error(self) -> None:
        budget = self.make_budget()
        original_fsync = os.fsync
        calls = 0

        def fail_finish_fsync(fd: int) -> None:
            nonlocal calls
            calls += 1
            if calls == 2:
                raise OSError("secret error detail")
            original_fsync(fd)

        with patch("session_recovery_budget.os.fsync", side_effect=fail_finish_fsync):
            with self.assertRaises(RecoveryBudgetPersistenceError) as raised:
                with budget.attempt("private-account-key", fallback=True) as attempt:
                    self.assertTrue(attempt.allowed)
                    attempt.finish("failed")
        self.assertEqual(str(raised.exception), "recovery budget persistence failed")
        self.assertNotIn("secret error detail", str(raised.exception))

    def test_state_contains_only_hashes_and_aggregate_fields(self) -> None:
        private_key = "account-name-password-token"
        budget = self.make_budget()
        self.finish(budget, private_key, "account_blocked", fallback=False)
        self.finish(budget, "another-account", "success", fallback=True)

        raw = self.state_path.read_text(encoding="utf-8")
        state = json.loads(raw)
        self.assertNotIn(private_key, raw)
        self.assertNotIn(str(self.state_path), raw)
        self.assertEqual(set(state), {
            "schema", "day", "fallback_attempts", "fallback_failures", "stop", "accounts"
        })
        self.assertEqual(set(state["accounts"]), {
            hashlib.sha256(private_key.encode()).hexdigest(),
            hashlib.sha256(b"another-account").hexdigest(),
        })
        self.assertTrue(all(re.fullmatch(r"[0-9a-f]{64}", key) for key in state["accounts"]))
        self.assertEqual(set(state["accounts"][hashlib.sha256(private_key.encode()).hexdigest()]), {
            "fallback_attempts", "stop"
        })

    def test_naive_clock_is_rejected_as_unavailable(self) -> None:
        budget = RecoveryBudget(self.state_path, clock=lambda: datetime(2026, 10, 19))
        with budget.attempt("account", fallback=True) as attempt:
            self.assertFalse(attempt.allowed)
            self.assertEqual(attempt.reason, REASON_STATE_UNAVAILABLE)
        self.assertFalse(self.state_path.exists())


if __name__ == "__main__":
    unittest.main(verbosity=2)
