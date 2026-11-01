"""Cross-process session recovery mutex; local daily risk limits are removed.

The historical class name and keyword arguments remain compatible with callers.
Legacy budget JSON is never read, rewritten or deleted. Only its sibling .lock
file is used, so old blocked/quota state cannot suppress a new account attempt.
"""
from __future__ import annotations

import errno
import hashlib
import os
import pathlib
from contextlib import contextmanager
from datetime import datetime, timezone
from typing import Callable, Iterator

_VALID_OUTCOMES = frozenset({"success", "failed", "blocked", "account_blocked"})
# Keep historical diagnostic names readable; only BUSY/STATE_UNAVAILABLE can be
# returned by this mutex implementation. No outcome creates a future denial.
REASON_BUSY = "recovery_budget_busy"
REASON_STATE_UNAVAILABLE = "recovery_budget_state_unavailable"
REASON_DAILY_LIMIT = "recovery_budget_daily_limit"
REASON_ACCOUNT_FALLBACK_USED = "recovery_budget_account_fallback_used"
REASON_FALLBACK_CIRCUIT_OPEN = "recovery_budget_fallback_circuit_open"
REASON_POOL_BLOCKED = "recovery_budget_blocked"
REASON_ACCOUNT_BLOCKED = "recovery_budget_account_blocked"


class RecoveryBudgetPersistenceError(RuntimeError):
    """Compatibility exception for caller-provided recovery implementations."""
    def __init__(self) -> None:
        super().__init__("recovery budget persistence failed")


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


class RecoveryAttempt:
    """Decision yielded by :meth:`RecoveryBudget.attempt`."""

    __slots__ = ("allowed", "reason", "_finish_callback", "_finished")

    def __init__(
        self,
        allowed: bool,
        reason: str,
        finish_callback: Callable[[str], None] | None = None,
    ) -> None:
        self.allowed = allowed
        self.reason = reason
        self._finish_callback = finish_callback
        self._finished = False

    def finish(self, outcome: str) -> None:
        """Finalize this lease only; outcomes never restrict later attempts."""
        if outcome not in _VALID_OUTCOMES:
            raise ValueError("unsupported recovery outcome")
        if not self.allowed or self._finished:
            return
        if self._finish_callback is None:
            raise RecoveryBudgetPersistenceError()
        # Mark first so context-manager unwinding does not silently retry a
        # failed callback with a different outcome.
        self._finished = True
        self._finish_callback(outcome)


class RecoveryBudget:
    """Serialize active recoveries without quotas, cooldowns or daily stops.

    clock/max_fallback_attempts/failure_limit are legacy compatibility arguments,
    not operational limits. Mutual exclusion lasts only while the lease is held.
    """
    def __init__(
        self,
        path: pathlib.Path,
        *,
        clock: Callable[[], datetime] = _utc_now,
        max_fallback_attempts: int = 24,
        failure_limit: int = 2,
    ) -> None:
        if not isinstance(max_fallback_attempts, int) or isinstance(max_fallback_attempts, bool) or max_fallback_attempts < 1:
            raise ValueError("max_fallback_attempts must be a positive integer")
        if not isinstance(failure_limit, int) or isinstance(failure_limit, bool) or failure_limit < 1:
            raise ValueError("failure_limit must be a positive integer")
        if not callable(clock):
            raise ValueError("clock must be callable")
        self.path = pathlib.Path(path)
        self.clock = clock
        self.max_fallback_attempts = max_fallback_attempts
        self.failure_limit = failure_limit


    def _try_lock(self, account_key="") -> tuple[object | None, str]:
        """Return (open lock file, reason); empty reason means the lock is held."""
        lock_path = self.path.with_name(self.path.name + "." + hashlib.sha256(account_key.encode()).hexdigest() + ".lock")
        try:
            self.path.parent.mkdir(parents=True, exist_ok=True)
            handle = lock_path.open("a+b", buffering=0)
        except Exception:
            return None, REASON_STATE_UNAVAILABLE

        try:
            if os.name == "nt":
                import msvcrt

                handle.seek(0, os.SEEK_END)
                if handle.tell() == 0:
                    handle.write(b"\0")
                    handle.flush()
                handle.seek(0)
                try:
                    msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
                except OSError as exc:
                    handle.close()
                    if exc.errno in {errno.EACCES, errno.EAGAIN, errno.EDEADLK}:
                        return None, REASON_BUSY
                    return None, REASON_STATE_UNAVAILABLE
            else:
                import fcntl

                try:
                    fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                except BlockingIOError:
                    handle.close()
                    return None, REASON_BUSY
                except OSError as exc:
                    handle.close()
                    if exc.errno in {errno.EACCES, errno.EAGAIN, errno.EWOULDBLOCK}:
                        return None, REASON_BUSY
                    return None, REASON_STATE_UNAVAILABLE
        except Exception:
            try:
                handle.close()
            except Exception:
                pass
            return None, REASON_STATE_UNAVAILABLE
        return handle, ""


    @staticmethod
    def _release_lock(handle: object) -> None:
        try:
            if os.name == "nt":
                import msvcrt

                handle.seek(0)  # type: ignore[attr-defined]
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)  # type: ignore[attr-defined]
            else:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)  # type: ignore[attr-defined]
        except Exception:
            pass
        finally:
            try:
                handle.close()  # type: ignore[attr-defined]
            except Exception:
                pass


    @contextmanager
    def attempt(self, account_key: str, *, fallback: bool) -> Iterator[RecoveryAttempt]:
        if not isinstance(account_key, str) or not account_key:
            raise ValueError("account_key must be a non-empty string")
        if not isinstance(fallback, bool):
            raise ValueError("fallback must be a boolean")
        lock, reason = self._try_lock(account_key)
        if reason:
            yield RecoveryAttempt(False, reason)
            return
        assert lock is not None
        decision = RecoveryAttempt(True, "", lambda _outcome: None)
        try:
            yield decision
        finally:
            try:
                if not decision._finished:
                    decision.finish("failed")
            finally:
                self._release_lock(lock)
