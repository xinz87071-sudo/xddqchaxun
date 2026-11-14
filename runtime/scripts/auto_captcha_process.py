"""Parent-side API for one isolated automatic-CAPTCHA worker process."""
from __future__ import annotations

import json
import math
import os
import signal
import subprocess
import sys
import time
from numbers import Real
from pathlib import Path
from typing import Any, Callable
from urllib.parse import urlsplit

from auto_captcha.common import CaptchaFailure, REASONS, SIGNAL_SOURCES

APPID = "190330050"
MAX_INPUT_BYTES = 16 * 1024
MAX_STDOUT_BYTES = 8 * 1024
MAX_PROXY_FIELD = 2048
MAX_TIMEOUT_SECONDS = 180.0
_POLL_INTERVAL_SECONDS = 0.1
_TOP_KEYS = {"attemptId", "appid", "timeoutSeconds"}
_PROXY_KEYS = {"server", "username", "password", "bypass"}
_PROOF_KEYS = {"attemptId", "appid", "ret", "ticket", "randstr"}
_WORKER_ENV_ALLOWLIST = {
    # Windows process, profile, temporary-directory and program-location essentials.
    "SYSTEMROOT", "WINDIR", "COMSPEC", "PATH", "PATHEXT", "SYSTEMDRIVE", "OS",
    "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH",
    "LOCALAPPDATA", "APPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)",
    "PROGRAMW6432", "COMMONPROGRAMFILES", "COMMONPROGRAMFILES(X86)", "COMMONPROGRAMW6432",
    # Locale and timezone.
    "LANG", "LANGUAGE", "TZ",
    # Headed X11/Wayland display and desktop profile paths.
    "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "XDG_CACHE_HOME",
    "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP",
    "XDG_SESSION_DESKTOP", "DESKTOP_SESSION",
    # Browser install path.
    "PLAYWRIGHT_BROWSERS_PATH",
}


def _no_duplicate_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate JSON key")
        result[key] = value
    return result


def _reject_constant(_value: str) -> None:
    raise ValueError("non-finite JSON number")


def _safe_text(value: Any, maximum: int, *, visible: bool = False) -> bool:
    if type(value) is not str or not value or len(value) > maximum:
        return False
    for char in value:
        code = ord(char)
        if code < 0x20 or code == 0x7f or (visible and not 0x21 <= code <= 0x7e):
            return False
    return True


def _valid_timeout(value: Any, *, maximum: float = MAX_TIMEOUT_SECONDS) -> bool:
    if not isinstance(value, Real) or isinstance(value, bool):
        return False
    try:
        number = float(value)
    except (ValueError, OverflowError):
        return False
    return math.isfinite(number) and 0 < number <= maximum


def _validate_challenge(challenge: Any) -> dict[str, Any]:
    if type(challenge) is not dict or set(challenge) != _TOP_KEYS:
        raise CaptchaFailure("invalid_configuration")
    attempt_id = challenge.get("attemptId")
    if (not _safe_text(attempt_id, 128, visible=True)
            or type(challenge.get("appid")) is not str or challenge.get("appid") != APPID
            or not _valid_timeout(challenge.get("timeoutSeconds"))):
        raise CaptchaFailure("invalid_configuration")
    return {"attemptId": attempt_id, "appid": APPID,
            "timeoutSeconds": challenge["timeoutSeconds"]}


def _validate_proxy(proxy: Any) -> dict[str, str] | None:
    if proxy is None:
        return None
    if type(proxy) is not dict or set(proxy) - _PROXY_KEYS or "server" not in proxy:
        raise CaptchaFailure("invalid_configuration")
    server = proxy.get("server")
    if not _safe_text(server, MAX_PROXY_FIELD):
        raise CaptchaFailure("invalid_configuration")
    try:
        parsed = urlsplit(server)
        if (parsed.scheme not in {"http", "https"} or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.path not in {"", "/"} or parsed.query or parsed.fragment):
            raise CaptchaFailure("invalid_configuration")
        if parsed.port is not None and not 1 <= parsed.port <= 65535:
            raise CaptchaFailure("invalid_configuration")
    except ValueError:
        raise CaptchaFailure("invalid_configuration") from None
    normalized = {"server": server}
    username = proxy.get("username")
    password = proxy.get("password")
    if (username is None) != (password is None):
        raise CaptchaFailure("invalid_configuration")
    if username is not None:
        if not _safe_text(username, 512) or not _safe_text(password, 512):
            raise CaptchaFailure("invalid_configuration")
        normalized.update(username=username, password=password)
    bypass = proxy.get("bypass")
    if bypass is not None:
        if not _safe_text(bypass, MAX_PROXY_FIELD):
            raise CaptchaFailure("invalid_configuration")
        normalized["bypass"] = bypass
    return normalized


def _worker_environment() -> dict[str, str]:
    """Pass only OS, locale, display, browser, and CA/font runtime essentials."""
    clean: dict[str, str] = {}
    for key, value in os.environ.items():
        upper = key.upper()
        if upper in _WORKER_ENV_ALLOWLIST or upper.startswith("LC_"):
            clean[key] = value
    if os.environ.get("XDDQ_AUTO_CAPTCHA_OBSERVE_ALLOWED") == "1":
        clean["XDDQ_AUTO_CAPTCHA_OBSERVE_ALLOWED"] = "1"
    clean["PYTHONDONTWRITEBYTECODE"] = "1"
    clean["PYTHONNOUSERSITE"] = "1"
    return clean


def _emit(on_stage: Callable[[str], Any] | None, stage: str) -> None:
    if on_stage is None:
        return
    try:
        on_stage(stage)
    except Exception:
        # Informational progress is never allowed to surface callback details or
        # change the one-shot CAPTCHA transaction result.
        pass


def _is_cancelled(cancelled: Callable[[], bool] | None) -> bool:
    if cancelled is None:
        return False
    try:
        return bool(cancelled())
    except Exception:
        raise CaptchaFailure("browser_error") from None


def _creation_options() -> dict[str, Any]:
    if os.name == "nt":
        flags = getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
        flags |= getattr(subprocess, "CREATE_NO_WINDOW", 0)
        options: dict[str, Any] = {"creationflags": flags}
        try:
            startupinfo = subprocess.STARTUPINFO()
            startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW
            startupinfo.wShowWindow = getattr(subprocess, "SW_HIDE", 0)
            options["startupinfo"] = startupinfo
        except (AttributeError, OSError):
            pass
        return options
    return {"start_new_session": True}


def _terminate_process_tree(process: Any) -> None:
    """Terminate only this worker's process group/tree; best-effort and idempotent."""
    pid = getattr(process, "pid", None)
    if type(pid) is not int or pid <= 0:
        return
    try:
        if process.poll() is not None:
            return
    except Exception:
        return
    if os.name == "nt":
        # taskkill /T is scoped to the exact worker PID and does not use a shell.
        try:
            kwargs: dict[str, Any] = {
                "stdin": subprocess.DEVNULL,
                "stdout": subprocess.DEVNULL,
                "stderr": subprocess.DEVNULL,
                "check": False,
                "timeout": 5,
            }
            creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
            if creationflags:
                kwargs["creationflags"] = creationflags
            subprocess.run(["taskkill", "/PID", str(pid), "/T", "/F"], **kwargs)
        except Exception:
            pass
        try:
            process.wait(timeout=1)
        except Exception:
            try:
                process.kill()
            except Exception:
                pass
            try:
                process.wait(timeout=1)
            except Exception:
                pass
        return

    try:
        os.killpg(pid, signal.SIGTERM)
    except (ProcessLookupError, PermissionError, OSError):
        pass
    try:
        process.wait(timeout=0.5)
        return
    except subprocess.TimeoutExpired:
        # Escalate only while Popen confirms the worker has not exited. Once it
        # has exited, its PID/PGID must not be reused as a kill target.
        try:
            if process.poll() is not None:
                return
        except Exception:
            return
        try:
            os.killpg(pid, signal.SIGKILL)
        except (ProcessLookupError, PermissionError, OSError):
            pass
        try:
            process.wait(timeout=0.5)
        except Exception:
            try:
                process.kill()
            except Exception:
                pass
            try:
                process.wait(timeout=0.5)
            except Exception:
                pass
    except Exception:
        pass


def _parse_output(raw: Any, challenge: dict[str, Any]) -> dict[str, Any]:
    if type(raw) is not bytes or len(raw) > MAX_STDOUT_BYTES or not raw:
        raise CaptchaFailure("browser_error")
    try:
        decoded = json.loads(raw.decode("utf-8"), object_pairs_hook=_no_duplicate_keys,
                             parse_constant=_reject_constant)
    except (UnicodeDecodeError, ValueError, TypeError, RecursionError):
        raise CaptchaFailure("browser_error") from None
    if type(decoded) is not dict:
        raise CaptchaFailure("browser_error")
    if (type(decoded.get("version")) is not int or decoded.get("version") != 1):
        raise CaptchaFailure("browser_error")
    if (set(decoded) in ({"version", "ok", "reason"},
                        {"version", "ok", "reason", "signalSource"},
                        {"version", "ok", "reason", "verifyCode"})
            and decoded.get("ok") is False):
        reason = decoded.get("reason")
        if type(reason) is str and reason in REASONS:
            source = decoded.get("signalSource")
            if "signalSource" in decoded and (
                    reason != "sdk_frequency" or type(source) is not str
                    or source not in SIGNAL_SOURCES):
                raise CaptchaFailure("browser_error")
            code = decoded.get("verifyCode")
            if "verifyCode" in decoded and (
                    reason != "sdk_rejected" or type(code) is not int
                    or not 1 <= code <= 999999):
                raise CaptchaFailure("browser_error")
            raise CaptchaFailure(reason, signal_source=source, verify_code=code)
        raise CaptchaFailure("browser_error")
    if set(decoded) != {"version", "ok", "proof"} or decoded.get("ok") is not True:
        raise CaptchaFailure("browser_error")
    proof = decoded.get("proof")
    if type(proof) is not dict or set(proof) != _PROOF_KEYS:
        raise CaptchaFailure("invalid_proof")
    if (proof.get("attemptId") != challenge["attemptId"]
            or type(proof.get("appid")) is not str or proof.get("appid") != APPID
            or type(proof.get("ret")) is not int or proof.get("ret") != 0
            or not _safe_text(proof.get("ticket"), 4096, visible=True)
            or "trerror_" in proof.get("ticket", "").lower()
            or not _safe_text(proof.get("randstr"), 512, visible=True)
            or "trerror_" in proof.get("randstr", "").lower()):
        raise CaptchaFailure("invalid_proof")
    return {"attemptId": proof["attemptId"], "appid": APPID, "ret": 0,
            "ticket": proof["ticket"], "randstr": proof["randstr"]}


def solve_challenge_in_worker(challenge: dict, *, proxy: dict | None = None,
                              cancelled: Callable[[], bool] | None = None,
                              on_stage: Callable[[str], Any] | None = None,
                              timeout_seconds: float = 180,
                              worker_python: str | os.PathLike[str] | None = None,
                              headless: bool = True) -> dict[str, Any]:
    """Run one bounded challenge in a fresh interpreter and return an in-memory proof.

    No proxy credential, proof, callback object, or manual broker capability is
    placed in argv. The only child input is a fixed allowlisted JSON request on
    stdin; stdout is one fixed-size JSON envelope.
    """
    clean_challenge = _validate_challenge(challenge)
    clean_proxy = _validate_proxy(proxy)
    if type(headless) is not bool or (cancelled is not None and not callable(cancelled)):
        raise CaptchaFailure("invalid_configuration")
    if on_stage is not None and not callable(on_stage):
        raise CaptchaFailure("invalid_configuration")
    if not _valid_timeout(timeout_seconds):
        raise CaptchaFailure("invalid_configuration")
    try:
        timeout = float(timeout_seconds)
    except (TypeError, ValueError, OverflowError):
        raise CaptchaFailure("invalid_configuration") from None

    if worker_python is None:
        interpreter = os.environ.get("XDDQ_AUTO_CAPTCHA_PYTHON") or sys.executable
    else:
        try:
            interpreter = os.fspath(worker_python)
        except TypeError:
            raise CaptchaFailure("invalid_configuration") from None
    if (type(interpreter) is not str or not interpreter or len(interpreter) > 4096
            or "\x00" in interpreter):
        raise CaptchaFailure("invalid_configuration")

    request = {"version": 1, "challenge": clean_challenge,
               "proxy": clean_proxy, "headless": headless}
    try:
        input_bytes = json.dumps(request, ensure_ascii=True, separators=(",", ":"),
                                 allow_nan=False).encode("ascii")
    except (TypeError, ValueError, UnicodeError):
        raise CaptchaFailure("invalid_configuration") from None
    if len(input_bytes) > MAX_INPUT_BYTES:
        raise CaptchaFailure("invalid_configuration")

    worker_path = Path(__file__).resolve().with_name("auto_captcha_worker.py")
    if not worker_path.is_absolute():
        raise CaptchaFailure("invalid_configuration")
    command = [interpreter, str(worker_path)]
    if _is_cancelled(cancelled):
        raise CaptchaFailure("cancelled")

    _emit(on_stage, "starting")
    deadline = time.monotonic() + timeout
    child_env = _worker_environment()
    child_env["XDDQ_AUTO_CAPTCHA_PARENT_PID"] = str(os.getpid())
    try:
        process = subprocess.Popen(
            command,
            cwd=str(Path(__file__).resolve().parent),
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            shell=False,
            close_fds=True,
            env=child_env,
            **_creation_options(),
        )
    except Exception:
        raise CaptchaFailure("browser_error") from None

    cleanup_done = False

    def cleanup() -> None:
        nonlocal cleanup_done
        if cleanup_done:
            return
        cleanup_done = True
        try:
            _terminate_process_tree(process)
        except Exception:
            pass

    try:
        sent_input = False
        while True:
            if _is_cancelled(cancelled):
                raise CaptchaFailure("cancelled")
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise CaptchaFailure("timeout")
            poll_timeout = min(remaining, _POLL_INTERVAL_SECONDS)
            try:
                stdout, _stderr = process.communicate(
                    input=input_bytes if not sent_input else None,
                    timeout=poll_timeout,
                )
                sent_input = True
                break
            except subprocess.TimeoutExpired:
                # communicate() retains buffered input after TimeoutExpired; pass
                # input only on its first invocation.
                sent_input = True
                continue
            except Exception:
                raise CaptchaFailure("browser_error") from None
        return_code = getattr(process, "returncode", None)
        if type(return_code) is not int or return_code != 0:
            raise CaptchaFailure("browser_error")
        result = _parse_output(stdout, clean_challenge)
        _emit(on_stage, "complete")
        return result
    finally:
        cleanup()
