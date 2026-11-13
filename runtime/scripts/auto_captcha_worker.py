"""One-shot, bounded stdin/stdout entry point for isolated CAPTCHA solving."""
from __future__ import annotations

import contextlib
import json
import math
import os
import sys
from numbers import Real
from urllib.parse import urlsplit
from typing import Any, Callable

from auto_captcha.common import REASONS, SIGNAL_SOURCES

APPID = "190330050"
MAX_INPUT_BYTES = 16 * 1024
MAX_OUTPUT_BYTES = 8 * 1024
MAX_ATTEMPT_ID = 128
MAX_PROXY_FIELD = 2048
MAX_TIMEOUT_SECONDS = 180.0
_TOP_KEYS = {"version", "challenge", "proxy", "headless"}
_CHALLENGE_KEYS = {"attemptId", "appid", "timeoutSeconds"}
_PROXY_KEYS = {"server", "username", "password", "bypass"}
_PROOF_KEYS = {"attemptId", "appid", "ret", "ticket", "randstr"}


class _ParentLiveness:
    """Detect loss of the calling process so a worker can close Chromium cooperatively."""

    def __init__(self):
        raw_parent_pid = os.environ.get("XDDQ_AUTO_CAPTCHA_PARENT_PID", "")
        if raw_parent_pid.isascii() and raw_parent_pid.isdecimal() and len(raw_parent_pid) <= 10:
            self._parent_pid = int(raw_parent_pid)
        else:
            self._parent_pid = os.getppid()
        self._handle = None
        self._kernel32 = None
        self._unmonitorable = self._parent_pid <= 0
        if os.name == "nt" and not self._unmonitorable:
            try:
                import ctypes
                from ctypes import wintypes
                kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
                kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
                kernel32.OpenProcess.restype = wintypes.HANDLE
                kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
                kernel32.WaitForSingleObject.restype = wintypes.DWORD
                kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
                kernel32.CloseHandle.restype = wintypes.BOOL
                handle = kernel32.OpenProcess(0x00100000, False, self._parent_pid)  # SYNCHRONIZE
                if not handle:
                    self._unmonitorable = True
                else:
                    self._kernel32 = kernel32
                    self._handle = handle
            except BaseException:
                self._unmonitorable = True

    def cancelled(self) -> bool:
        if self._unmonitorable:
            return True
        if os.name == "nt":
            try:
                return self._kernel32.WaitForSingleObject(self._handle, 0) != 0x00000102
            except BaseException:
                return True
        try:
            return os.getppid() != self._parent_pid
        except BaseException:
            return True

    def close(self) -> None:
        if self._handle is not None and self._kernel32 is not None:
            try:
                self._kernel32.CloseHandle(self._handle)
            except BaseException:
                pass
            self._handle = None


def _no_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def _reject_constant(_value: str) -> None:
    raise ValueError("non-finite JSON number")


def _bounded_text(value: Any, maximum: int, *, visible: bool = False) -> bool:
    if type(value) is not str or not value or len(value) > maximum:
        return False
    if any(ord(char) < 0x20 or ord(char) == 0x7f for char in value):
        return False
    if visible and any(not 0x21 <= ord(char) <= 0x7e for char in value):
        return False
    return True


def _valid_timeout(value: Any) -> bool:
    if not isinstance(value, Real) or isinstance(value, bool):
        return False
    try:
        number = float(value)
    except (ValueError, OverflowError):
        return False
    return math.isfinite(number) and 0 < number <= MAX_TIMEOUT_SECONDS


def _validate_proxy(proxy: Any) -> dict[str, str] | None | bool:
    if proxy is None:
        return None
    if type(proxy) is not dict or set(proxy) - _PROXY_KEYS or "server" not in proxy:
        return False
    server = proxy.get("server")
    if not _bounded_text(server, MAX_PROXY_FIELD):
        return False
    try:
        parsed = urlsplit(server)
        # The source adapter only converts explicit HTTP(S) routes to Playwright.
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.path not in {"", "/"} or parsed.query or parsed.fragment):
            return False
        if parsed.port is not None and not 1 <= parsed.port <= 65535:
            return False
    except (TypeError, ValueError):
        return False
    normalized = {"server": server}
    username = proxy.get("username")
    password = proxy.get("password")
    if (username is None) != (password is None):
        return False
    if username is not None:
        if (not _bounded_text(username, 512) or not _bounded_text(password, 512)):
            return False
        normalized["username"] = username
        normalized["password"] = password
    bypass = proxy.get("bypass")
    if bypass is not None:
        if not _bounded_text(bypass, MAX_PROXY_FIELD):
            return False
        normalized["bypass"] = bypass
    return normalized


def validate_request(value: Any) -> dict[str, Any] | None:
    """Return a normalized allowlisted request, or None for any contract error."""
    if type(value) is not dict or set(value) != _TOP_KEYS:
        return None
    if type(value.get("version")) is not int or value["version"] != 1:
        return None
    challenge = value.get("challenge")
    if type(challenge) is not dict or set(challenge) != _CHALLENGE_KEYS:
        return None
    attempt_id = challenge.get("attemptId")
    if not _bounded_text(attempt_id, MAX_ATTEMPT_ID, visible=True):
        return None
    if challenge.get("appid") != APPID or type(challenge.get("appid")) is not str:
        return None
    if not _valid_timeout(challenge.get("timeoutSeconds")):
        return None
    if type(value.get("headless")) is not bool:
        return None
    proxy = _validate_proxy(value.get("proxy"))
    if proxy is False:
        return None
    clean_challenge = {
        "attemptId": attempt_id,
        "appid": APPID,
        "timeoutSeconds": challenge["timeoutSeconds"],
    }
    return {"version": 1, "challenge": clean_challenge,
            "proxy": proxy, "headless": value["headless"]}


def _decode_payload(payload: bytes) -> dict[str, Any] | None:
    if type(payload) is not bytes or not payload or len(payload) > MAX_INPUT_BYTES:
        return None
    try:
        decoded = json.loads(payload.decode("utf-8"), object_pairs_hook=_no_duplicate_keys,
                              parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError, TypeError, RecursionError):
        return None
    return validate_request(decoded)


def _load_solver() -> Callable[..., Any]:
    # Playwright/model imports happen only after a valid request reaches solve_payload.
    from auto_captcha.browser import StandaloneBrowserSolver
    return StandaloneBrowserSolver


@contextlib.contextmanager
def _suppress_solver_output():
    """Drop Python and inherited fd output so SDK/browser details never hit stdout/stderr."""
    saved_fds: list[tuple[int, int]] = []
    null_fd: int | None = None
    try:
        try:
            null_fd = os.open(os.devnull, os.O_WRONLY)
            for fd in (1, 2):
                saved_fds.append((fd, os.dup(fd)))
                os.dup2(null_fd, fd)
        except OSError:
            # Python stream redirection below still covers fake/embedded workers.
            for target, saved in reversed(saved_fds):
                try:
                    os.dup2(saved, target)
                except OSError:
                    pass
            saved_fds.clear()
        with open(os.devnull, "w", encoding="utf-8") as sink:
            with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                yield
    finally:
        for target, saved in reversed(saved_fds):
            try:
                os.dup2(saved, target)
            except OSError:
                pass
            try:
                os.close(saved)
            except OSError:
                pass
        if null_fd is not None:
            try:
                os.close(null_fd)
            except OSError:
                pass


def _visible_proof_text(value: Any, maximum: int) -> bool:
    return (_bounded_text(value, maximum, visible=True)
            and "trerror_" not in value.lower())


def _validated_proof(value: Any, challenge: dict[str, Any]) -> dict[str, Any] | None:
    if type(value) is not dict or any(type(key) is not str for key in value):
        return None
    if any(key.casefold() == "trerror" or key.casefold().startswith("trerror_")
           for key in value):
        return None
    if "errorCode" in value:
        error_code = value["errorCode"]
        if type(error_code) is not int or error_code != 0:
            return None
    if (value.get("attemptId") != challenge["attemptId"]
            or value.get("appid") != APPID
            or type(value.get("ret")) is not int or value.get("ret") != 0
            or not _visible_proof_text(value.get("ticket"), 4096)
            or not _visible_proof_text(value.get("randstr"), 512)):
        return None
    # Re-emit only the fixed proof contract, even if a solver returned more fields.
    return {"attemptId": challenge["attemptId"], "appid": APPID, "ret": 0,
            "ticket": value["ticket"], "randstr": value["randstr"]}


def solve_payload(payload: bytes, *, solver_factory: Callable[..., Any] | None = None) -> dict[str, Any]:
    """Solve one bounded request and return a fixed, secret-safe response object."""
    request = _decode_payload(payload)
    if request is None:
        return {"version": 1, "ok": False, "reason": "invalid_configuration"}
    try:
        factory = _load_solver() if solver_factory is None else solver_factory
        if not callable(factory):
            return {"version": 1, "ok": False, "reason": "invalid_configuration"}
        parent_liveness = _ParentLiveness()
        try:
            with _suppress_solver_output():
                solver = factory(headless=request["headless"], proxy=request["proxy"],
                                 cancelled=parent_liveness.cancelled,
                                 timeout_seconds=request["challenge"]["timeoutSeconds"])
                result = solver(request["challenge"])
        finally:
            parent_liveness.close()
        proof = _validated_proof(result, request["challenge"])
        if proof is None:
            return {"version": 1, "ok": False, "reason": "invalid_proof"}
        return {"version": 1, "ok": True, "proof": proof}
    except BaseException as exc:
        try:
            reason = getattr(exc, "reason", None)
        except BaseException:
            reason = None
        if type(reason) is not str or reason not in REASONS:
            reason = "browser_error"
        response = {"version": 1, "ok": False, "reason": reason}
        try:
            signal_source = getattr(exc, "signal_source", None)
        except BaseException:
            signal_source = None
        if (reason == "sdk_frequency" and type(signal_source) is str
                and signal_source in SIGNAL_SOURCES):
            response["signalSource"] = signal_source
        try:
            verify_code = getattr(exc, "verify_code", None)
        except BaseException:
            verify_code = None
        if (reason == "sdk_rejected" and type(verify_code) is int
                and 1 <= verify_code <= 999999):
            response["verifyCode"] = verify_code
        return response


def write_envelope(stream: Any, envelope: dict[str, Any]) -> None:
    """Write exactly one bounded JSON line; invalid/oversized values become fixed failure."""
    try:
        if type(envelope) is not dict:
            raise ValueError("invalid envelope")
        if (type(envelope.get("version")) is not int or envelope.get("version") != 1):
            raise ValueError("invalid envelope version")
        if set(envelope) in ({"version", "ok", "reason"},
                             {"version", "ok", "reason", "signalSource"},
                             {"version", "ok", "reason", "verifyCode"}):
            if (envelope.get("ok") is not False or type(envelope.get("reason")) is not str
                    or envelope.get("reason") not in REASONS):
                raise ValueError("invalid failure envelope")
            if "signalSource" in envelope:
                source = envelope["signalSource"]
                if (envelope["reason"] != "sdk_frequency" or type(source) is not str
                        or source not in SIGNAL_SOURCES):
                    raise ValueError("invalid failure signal source")
            if "verifyCode" in envelope:
                code = envelope["verifyCode"]
                if (envelope["reason"] != "sdk_rejected" or type(code) is not int
                        or not 1 <= code <= 999999):
                    raise ValueError("invalid failure verify code")
        elif set(envelope) == {"version", "ok", "proof"}:
            proof = envelope.get("proof")
            if (envelope.get("ok") is not True or type(proof) is not dict
                    or set(proof) != _PROOF_KEYS or type(proof.get("ret")) is not int
                    or proof.get("ret") != 0
                    or not _visible_proof_text(proof.get("attemptId"), MAX_ATTEMPT_ID)
                    or proof.get("appid") != APPID
                    or not _visible_proof_text(proof.get("ticket"), 4096)
                    or not _visible_proof_text(proof.get("randstr"), 512)):
                raise ValueError("invalid success envelope")
        else:
            raise ValueError("invalid envelope")
        encoded = json.dumps(envelope, ensure_ascii=True, separators=(",", ":"),
                             allow_nan=False).encode("ascii")
        if len(encoded) + 1 > MAX_OUTPUT_BYTES:
            raise ValueError("oversized envelope")
    except (TypeError, ValueError, UnicodeError, AttributeError):
        encoded = b'{"version":1,"ok":false,"reason":"browser_error"}'
    stream.write(encoded + b"\n")
    stream.flush()


def main() -> int:
    try:
        # One bounded read only. A trailing byte beyond the cap is rejected by solve_payload.
        payload = sys.stdin.buffer.read(MAX_INPUT_BYTES + 1)
    except BaseException:
        payload = b""
    try:
        response = solve_payload(payload)
    except BaseException:
        response = {"version": 1, "ok": False, "reason": "browser_error"}
    try:
        write_envelope(sys.stdout.buffer, response)
        return 0
    except BaseException:
        # Never print an exception, ticket, SDK payload, image, or traceback.
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
