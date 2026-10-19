"""Cross-process daily budget and lease for automatic session recovery.

The state file contains only aggregate counters, stop enums, and SHA-256
account keys. A sibling lock file serializes reserve/finish operations and is
held for the full lifetime of an allowed attempt.
"""
from __future__ import annotations

import errno
import hashlib
import json
import os
import pathlib
import re
import tempfile
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from typing import Callable, Iterator


_SHANGHAI = timezone(timedelta(hours=8))
_SCHEMA = 1
_VALID_OUTCOMES = frozenset({"success", "failed", "blocked", "account_blocked"})
_VALID_ROOT_STOPS = frozenset({None, "blocked", "fallback_failure_limit"})
_VALID_ACCOUNT_STOPS = frozenset({None, "account_blocked"})
_ACCOUNT_DIGEST = re.compile(r"^[0-9a-f]{64}$")

REASON_BUSY = "recovery_budget_busy"
REASON_STATE_UNAVAILABLE = "recovery_budget_state_unavailable"
REASON_DAILY_LIMIT = "recovery_budget_daily_limit"
REASON_ACCOUNT_FALLBACK_USED = "recovery_budget_account_fallback_used"
REASON_FALLBACK_CIRCUIT_OPEN = "recovery_budget_fallback_circuit_open"
REASON_POOL_BLOCKED = "recovery_budget_blocked"
REASON_ACCOUNT_BLOCKED = "recovery_budget_account_blocked"


class RecoveryBudgetPersistenceError(RuntimeError):
    """Safe, fixed-message error raised when an allowed attempt cannot finish."""

    def __init__(self) -> None:
        super().__init__("recovery budget persistence failed")


class _StateFailure(Exception):
    pass


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _reject_duplicate_keys(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result: dict[str, object] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate state field")
        result[key] = value
    return result


def _empty_state(day: str) -> dict[str, object]:
    return {
        "schema": _SCHEMA,
        "day": day,
        "fallback_attempts": 0,
        "fallback_failures": 0,
        "stop": None,
        "accounts": {},
    }


def _is_count(value: object) -> bool:
    return isinstance(value, int) and not isinstance(value, bool) and value >= 0


def _validate_state(value: object) -> dict[str, object]:
    if not isinstance(value, dict) or set(value) != {
        "schema", "day", "fallback_attempts", "fallback_failures", "stop", "accounts"
    }:
        raise ValueError("invalid state shape")
    if not isinstance(value["schema"], int) or isinstance(value["schema"], bool) or value["schema"] != _SCHEMA:
        raise ValueError("unsupported state schema")
    day = value["day"]
    if not isinstance(day, str):
        raise ValueError("invalid state day")
    try:
        if datetime.strptime(day, "%Y-%m-%d").date().isoformat() != day:
            raise ValueError("invalid state day")
    except ValueError:
        raise ValueError("invalid state day") from None

    fallback_attempts = value["fallback_attempts"]
    fallback_failures = value["fallback_failures"]
    if not _is_count(fallback_attempts) or not _is_count(fallback_failures):
        raise ValueError("invalid state counter")
    if fallback_failures > fallback_attempts:
        raise ValueError("invalid state counter relation")
    if value["stop"] not in _VALID_ROOT_STOPS:
        raise ValueError("invalid state stop")
    if value["stop"] == "fallback_failure_limit" and fallback_failures == 0:
        raise ValueError("invalid state stop relation")

    accounts = value["accounts"]
    if not isinstance(accounts, dict):
        raise ValueError("invalid account map")
    account_attempts = 0
    normalized_accounts: dict[str, dict[str, object]] = {}
    for digest, entry in accounts.items():
        if not isinstance(digest, str) or not _ACCOUNT_DIGEST.fullmatch(digest):
            raise ValueError("invalid account key")
        if not isinstance(entry, dict) or set(entry) != {"fallback_attempts", "stop"}:
            raise ValueError("invalid account state")
        used = entry["fallback_attempts"]
        if not _is_count(used) or used not in (0, 1):
            raise ValueError("invalid account counter")
        stop = entry["stop"]
        if stop not in _VALID_ACCOUNT_STOPS:
            raise ValueError("invalid account stop")
        if used == 0 and stop is None:
            raise ValueError("empty account state")
        account_attempts += used
        normalized_accounts[digest] = {"fallback_attempts": used, "stop": stop}
    if account_attempts != fallback_attempts:
        raise ValueError("invalid aggregate counter")

    return {
        "schema": _SCHEMA,
        "day": day,
        "fallback_attempts": fallback_attempts,
        "fallback_failures": fallback_failures,
        "stop": value["stop"],
        "accounts": normalized_accounts,
    }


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
        """Persist the terminal outcome; omitted finish defaults to ``failed``."""
        if outcome not in _VALID_OUTCOMES:
            raise ValueError("unsupported recovery outcome")
        if not self.allowed or self._finished:
            return
        if self._finish_callback is None:
            raise RecoveryBudgetPersistenceError()
        # Mark first so context-manager unwinding does not silently retry a
        # failed write with a different outcome.
        self._finished = True
        self._finish_callback(outcome)


class RecoveryBudget:
    """Persist and serialize automatic session recovery attempts by local day."""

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

    def _today(self) -> str:
        current = self.clock()
        if not isinstance(current, datetime) or current.tzinfo is None or current.utcoffset() is None:
            raise ValueError("clock must return an aware datetime")
        return current.astimezone(_SHANGHAI).date().isoformat()

    @staticmethod
    def _digest(account_key: str) -> str:
        return hashlib.sha256(account_key.encode("utf-8")).hexdigest()

    def _try_lock(self) -> tuple[object | None, str]:
        """Return (open lock file, reason); empty reason means the lock is held."""
        lock_path = self.path.with_name(self.path.name + ".lock")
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

    def _read_state(self, today: str) -> tuple[dict[str, object], bool]:
        try:
            raw = self.path.read_bytes()
        except FileNotFoundError:
            return _empty_state(today), True
        except Exception:
            raise _StateFailure() from None
        try:
            decoded = json.loads(raw.decode("utf-8"), object_pairs_hook=_reject_duplicate_keys)
            state = _validate_state(decoded)
        except Exception:
            # A malformed existing state is never replaced with a fresh file.
            raise _StateFailure() from None
        state_day = date.fromisoformat(str(state["day"]))
        today_date = date.fromisoformat(today)
        if state_day > today_date:
            # A future timestamp may reflect clock rollback or tampering; do
            # not clear a potentially consumed budget in that case.
            raise _StateFailure()
        if state_day < today_date:
            return _empty_state(today), True
        return state, False

    def _persist_state(self, state: dict[str, object]) -> None:
        temporary: str | None = None
        try:
            payload = json.dumps(state, ensure_ascii=True, sort_keys=True, separators=(",", ":")).encode("ascii")
            fd, temporary = tempfile.mkstemp(
                prefix=f".{self.path.name}.", suffix=".tmp", dir=str(self.path.parent)
            )
            with os.fdopen(fd, "wb") as stream:
                stream.write(payload)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, self.path)
            temporary = None
        except Exception:
            raise _StateFailure() from None
        finally:
            if temporary is not None:
                try:
                    os.unlink(temporary)
                except Exception:
                    pass

    @staticmethod
    def _copy_state(state: dict[str, object]) -> dict[str, object]:
        accounts = state["accounts"]
        assert isinstance(accounts, dict)
        return {
            "schema": state["schema"],
            "day": state["day"],
            "fallback_attempts": state["fallback_attempts"],
            "fallback_failures": state["fallback_failures"],
            "stop": state["stop"],
            "accounts": {key: dict(value) for key, value in accounts.items()},
        }

    def _denial_reason(self, state: dict[str, object], digest: str, fallback: bool) -> str:
        if state["stop"] == "blocked":
            return REASON_POOL_BLOCKED
        accounts = state["accounts"]
        assert isinstance(accounts, dict)
        account = accounts.get(digest)
        if account is not None and account["stop"] == "account_blocked":
            return REASON_ACCOUNT_BLOCKED
        if not fallback:
            return ""
        if state["stop"] == "fallback_failure_limit" or state["fallback_failures"] >= self.failure_limit:
            return REASON_FALLBACK_CIRCUIT_OPEN
        if account is not None and account["fallback_attempts"] >= 1:
            return REASON_ACCOUNT_FALLBACK_USED
        if state["fallback_attempts"] >= self.max_fallback_attempts:
            return REASON_DAILY_LIMIT
        return ""

    def _finish_attempt(
        self,
        state: dict[str, object],
        digest: str,
        fallback: bool,
        outcome: str,
    ) -> None:
        updated = self._copy_state(state)
        changed = False
        if outcome == "success":
            # A daily circuit stays open once its limit was reached. Otherwise
            # any successful refresh clears the consecutive-failure streak.
            if updated["fallback_failures"] and updated["stop"] != "fallback_failure_limit":
                updated["fallback_failures"] = 0
                changed = True
        elif outcome == "failed" and fallback:
            updated["fallback_failures"] = int(updated["fallback_failures"]) + 1
            changed = True
            if updated["fallback_failures"] >= self.failure_limit:
                updated["stop"] = "fallback_failure_limit"
        elif outcome == "blocked":
            updated["stop"] = "blocked"
            changed = True
        elif outcome == "account_blocked":
            accounts = updated["accounts"]
            assert isinstance(accounts, dict)
            account = accounts.get(digest, {"fallback_attempts": 0, "stop": None})
            account["stop"] = "account_blocked"
            accounts[digest] = account
            changed = True

        if changed:
            try:
                self._persist_state(updated)
            except _StateFailure:
                raise RecoveryBudgetPersistenceError() from None
            state.clear()
            state.update(updated)

    @contextmanager
    def attempt(self, account_key: str, *, fallback: bool) -> Iterator[RecoveryAttempt]:
        """Reserve and hold a recovery lease until refresh and validation finish.

        For ``fallback=True``, the per-account and daily counters are atomically
        reserved before yielding. A body that exits without calling ``finish``
        (including cancellation or an exception) is finalized as ``failed``.
        """
        if not isinstance(account_key, str) or not account_key:
            raise ValueError("account_key must be a non-empty string")
        if not isinstance(fallback, bool):
            raise ValueError("fallback must be a boolean")

        try:
            today = self._today()
            digest = self._digest(account_key)
        except Exception:
            yield RecoveryAttempt(False, REASON_STATE_UNAVAILABLE)
            return

        lock, lock_reason = self._try_lock()
        if lock_reason:
            yield RecoveryAttempt(False, lock_reason)
            return
        assert lock is not None
        try:
            try:
                state, needs_initial_write = self._read_state(today)
                denial = self._denial_reason(state, digest, fallback)
                if not denial and fallback:
                    reserved = self._copy_state(state)
                    accounts = reserved["accounts"]
                    assert isinstance(accounts, dict)
                    account = accounts.get(digest, {"fallback_attempts": 0, "stop": None})
                    account["fallback_attempts"] = 1
                    accounts[digest] = account
                    reserved["fallback_attempts"] = int(reserved["fallback_attempts"]) + 1
                    self._persist_state(reserved)
                    state = reserved
                elif not denial and needs_initial_write:
                    self._persist_state(state)
            except _StateFailure:
                self._release_lock(lock)
                lock = None
                yield RecoveryAttempt(False, REASON_STATE_UNAVAILABLE)
                return

            if denial:
                self._release_lock(lock)
                lock = None
                yield RecoveryAttempt(False, denial)
                return

            decision = RecoveryAttempt(
                True,
                "",
                lambda outcome: self._finish_attempt(state, digest, fallback, outcome),
            )
            try:
                yield decision
            except BaseException:
                if not decision._finished:
                    decision.finish("failed")
                raise
            else:
                if not decision._finished:
                    decision.finish("failed")
        finally:
            if lock is not None:
                self._release_lock(lock)
