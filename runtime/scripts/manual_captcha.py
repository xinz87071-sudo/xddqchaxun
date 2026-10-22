"""In-memory bridge to a local browser-driven CAPTCHA broker.

This module never contacts a remote CAPTCHA service and never persists proofs.
The broker URL is restricted to the loopback root; all requests are direct,
redirects are disabled, and the bearer token is only sent in an HTTP header.
"""
from __future__ import annotations

import datetime as _datetime
import json
import math
import os
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable, Mapping
from typing import Any


BROKER_URL_ENV = "XDDQ_MANUAL_CAPTCHA_URL"
BROKER_TOKEN_ENV = "XDDQ_MANUAL_CAPTCHA_TOKEN"
DEFAULT_APP_ID = "190330050"
MAX_TIMEOUT_SECONDS = 180.0
MAX_HTTP_TIMEOUT_SECONDS = 3.0
POLL_INTERVAL_SECONDS = 0.5
MAX_TOKEN_LENGTH = 4096
MAX_RESPONSE_BYTES = 65536


class ManualCaptchaError(RuntimeError):
    """Sanitized fixed-reason error; never includes broker or proof data."""

    def __init__(self, substage: str) -> None:
        self.substage = substage if substage in {
            "manual_timeout", "manual_bridge", "cancelled"
        } else "manual_bridge"
        super().__init__(self.substage)


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: ANN001
        return None


def mask_account(account: Any) -> str:
    """Return a short, non-reversible display label rather than the account."""
    value = account.strip() if isinstance(account, str) else ""
    if not value:
        return "未知账号"
    if len(value) <= 3:
        return "***"
    return f"{value[0]}***{value[-1]}"


def _valid_header_token(value: Any) -> bool:
    return (
        isinstance(value, str)
        and 0 < len(value) <= MAX_TOKEN_LENGTH
        and all(0x21 <= ord(char) <= 0x7E for char in value)
    )


def _normalize_broker_url(value: Any) -> str:
    if (
        not isinstance(value, str)
        or not value
        or len(value) > 256
        or value != value.strip()
        or any(ord(char) <= 0x20 or ord(char) >= 0x7F for char in value)
    ):
        raise ManualCaptchaError("manual_bridge")
    try:
        parsed = urllib.parse.urlsplit(value)
        port = parsed.port
    except ValueError:
        raise ManualCaptchaError("manual_bridge") from None
    if (
        parsed.scheme.lower() != "http"
        or parsed.hostname != "127.0.0.1"
        or port is None
        or not (1 <= port <= 65535)
        or parsed.username is not None
        or parsed.password is not None
        or parsed.path not in ("", "/")
        or parsed.query
        or parsed.fragment
        or "?" in value
        or "#" in value
    ):
        raise ManualCaptchaError("manual_bridge")
    return f"http://127.0.0.1:{port}"


def validate_proof(proof: Any, *, attempt_id: str, appid: str) -> dict[str, Any]:
    """Validate and copy one broker proof bound to this exact login attempt."""
    if not isinstance(proof, Mapping):
        raise ManualCaptchaError("manual_bridge")
    if proof.get("attemptId") != attempt_id or proof.get("appid") != appid:
        raise ManualCaptchaError("manual_bridge")
    if type(proof.get("ret")) is not int or proof.get("ret") != 0:
        raise ManualCaptchaError("manual_bridge")
    if "errorCode" in proof and (type(proof["errorCode"]) is not int or proof["errorCode"] != 0):
        raise ManualCaptchaError("manual_bridge")
    ticket = proof.get("ticket")
    randstr = proof.get("randstr")
    if not _valid_proof_text(ticket, 4096) or not _valid_proof_text(randstr, 512):
        raise ManualCaptchaError("manual_bridge")
    if "trerror_" in ticket.lower() or "trerror_" in randstr.lower():
        raise ManualCaptchaError("manual_bridge")
    result: dict[str, Any] = {
        "attemptId": attempt_id,
        "appid": appid,
        "ret": 0,
        "ticket": ticket,
        "randstr": randstr,
    }
    if "errorCode" in proof:
        result["errorCode"] = 0
    return result


def _valid_proof_text(value: Any, maximum: int) -> bool:
    return (
        isinstance(value, str)
        and 0 < len(value) <= maximum
        and all(0x21 <= ord(char) <= 0x7E for char in value)
    )


def _remaining_expiry_seconds(value: Any) -> float:
    """Interpret the broker expiry as Unix seconds (or an ISO timestamp)."""
    if isinstance(value, bool):
        raise ManualCaptchaError("manual_bridge")
    if isinstance(value, (int, float)):
        expiry = float(value)
        if not math.isfinite(expiry):
            raise ManualCaptchaError("manual_bridge")
        if expiry > 100_000_000_000:  # tolerate Unix milliseconds from a broker
            expiry /= 1000.0
        return expiry - time.time()
    if isinstance(value, str) and value and len(value) <= 64:
        try:
            expiry_dt = _datetime.datetime.fromisoformat(value.replace("Z", "+00:00"))
            if expiry_dt.tzinfo is None:
                raise ValueError
            return expiry_dt.timestamp() - time.time()
        except (ValueError, OverflowError):
            pass
    raise ManualCaptchaError("manual_bridge")


def _build_opener() -> urllib.request.OpenerDirector:
    # An explicit empty ProxyHandler prevents environment/system proxy use.
    return urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())


def _request_json(
    opener: urllib.request.OpenerDirector,
    method: str,
    url: str,
    token: str,
    payload: Mapping[str, Any] | None,
    timeout: float,
) -> dict[str, Any]:
    body = json.dumps(dict(payload), separators=(",", ":")).encode("utf-8") if payload is not None else None
    request = urllib.request.Request(url, data=body, method=method)
    request.add_header("Accept", "application/json")
    request.add_header("Authorization", f"Bearer {token}")
    if body is not None:
        request.add_header("Content-Type", "application/json")
    try:
        with opener.open(request, timeout=min(MAX_HTTP_TIMEOUT_SECONDS, max(0.1, timeout))) as response:
            status = getattr(response, "status", 200)
            if type(status) is not int or not (200 <= status < 300):
                raise ManualCaptchaError("manual_bridge")
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except ManualCaptchaError:
        raise
    except Exception:
        # Do not include an exception string: urllib errors can contain auth data.
        raise ManualCaptchaError("manual_bridge") from None
    if len(raw) > MAX_RESPONSE_BYTES:
        raise ManualCaptchaError("manual_bridge")
    if method == "DELETE" and not raw:
        return {}
    try:
        parsed = json.loads(raw.decode("utf-8")) if raw else {}
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ManualCaptchaError("manual_bridge") from None
    if not isinstance(parsed, dict):
        raise ManualCaptchaError("manual_bridge")
    return parsed


def _deadline_timeout(deadline: float) -> float:
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        raise ManualCaptchaError("manual_timeout")
    return min(MAX_HTTP_TIMEOUT_SECONDS, remaining)


def _check_cancelled(cancelled: Callable[[], bool] | None) -> None:
    if cancelled is not None:
        try:
            is_cancelled = bool(cancelled())
        except Exception:
            raise ManualCaptchaError("manual_bridge") from None
        if is_cancelled:
            raise ManualCaptchaError("cancelled")


def _new_broker_handler(
    *,
    base_url: str,
    token: str,
    account_label: str,
    cancelled: Callable[[], bool] | None,
) -> Callable[[Mapping[str, Any]], dict[str, Any]]:
    opener = _build_opener()
    consumed = False
    consumption_lock = threading.Lock()

    def handler(challenge: Mapping[str, Any]) -> dict[str, Any]:
        nonlocal consumed
        with consumption_lock:
            if consumed:
                raise ManualCaptchaError("manual_bridge")
            consumed = True
        if not isinstance(challenge, Mapping):
            raise ManualCaptchaError("manual_bridge")
        attempt_id = challenge.get("attemptId")
        appid = challenge.get("appid")
        requested_timeout = challenge.get("timeoutSeconds")
        if (
            not isinstance(attempt_id, str) or not attempt_id or len(attempt_id) > 160
            or not isinstance(appid, str) or appid != DEFAULT_APP_ID
            or isinstance(requested_timeout, bool)
            or not isinstance(requested_timeout, (int, float))
            or not math.isfinite(float(requested_timeout))
            or not (0 < float(requested_timeout) <= MAX_TIMEOUT_SECONDS)
        ):
            raise ManualCaptchaError("manual_bridge")
        deadline = time.monotonic() + float(requested_timeout)
        _check_cancelled(cancelled)

        challenge_id: str | None = None
        try:
            created = _request_json(
                opener,
                "POST",
                f"{base_url}/challenge",
                token,
                {
                    "attemptId": attempt_id,
                    "appid": appid,
                    "accountLabel": account_label,
                    "timeoutSeconds": int(math.ceil(float(requested_timeout))),
                },
                _deadline_timeout(deadline),
            )
            raw_id = created.get("id")
            if not isinstance(raw_id, str) or not raw_id or len(raw_id) > 256:
                raise ManualCaptchaError("manual_bridge")
            if any(ord(char) < 0x21 or ord(char) > 0x7E for char in raw_id):
                raise ManualCaptchaError("manual_bridge")
            challenge_id = raw_id
            if created.get("attemptId") != attempt_id or created.get("appid") != appid:
                raise ManualCaptchaError("manual_bridge")
            broker_remaining = _remaining_expiry_seconds(created.get("expiresAt"))
            if broker_remaining <= 0:
                raise ManualCaptchaError("manual_timeout")
            deadline = min(deadline, time.monotonic() + broker_remaining)
            quoted_id = urllib.parse.quote(challenge_id, safe="")
            status_url = f"{base_url}/challenge/{quoted_id}"

            while True:
                _check_cancelled(cancelled)
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ManualCaptchaError("manual_timeout")
                state_response = _request_json(
                    opener, "GET", status_url, token, None, min(MAX_HTTP_TIMEOUT_SECONDS, remaining)
                )
                state = state_response.get("state")
                if state_response.get("attemptId", attempt_id) != attempt_id:
                    raise ManualCaptchaError("manual_bridge")
                if state_response.get("appid", appid) != appid:
                    raise ManualCaptchaError("manual_bridge")
                if state == "submitted":
                    proof = validate_proof(state_response.get("proof"), attempt_id=attempt_id, appid=appid)
                    _check_cancelled(cancelled)
                    if time.monotonic() >= deadline:
                        raise ManualCaptchaError("manual_timeout")
                    return proof
                if state == "cancelled":
                    raise ManualCaptchaError("cancelled")
                if state == "expired":
                    raise ManualCaptchaError("manual_timeout")
                if state != "waiting":
                    raise ManualCaptchaError("manual_bridge")
                _check_cancelled(cancelled)
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise ManualCaptchaError("manual_timeout")
                time.sleep(min(POLL_INTERVAL_SECONDS, remaining))
        finally:
            if challenge_id is not None:
                try:
                    _request_json(
                        opener,
                        "DELETE",
                        f"{base_url}/challenge/{urllib.parse.quote(challenge_id, safe='')}",
                        token,
                        None,
                        MAX_HTTP_TIMEOUT_SECONDS,
                    )
                except Exception:
                    # Cleanup must never replace the original failure or proof.
                    pass

    return handler


def handler_from_env(
    *,
    account: Any,
    cancelled: Callable[[], bool] | None = None,
) -> Callable[[Mapping[str, Any]], dict[str, Any]] | None:
    """Return the local broker handler, None when unconfigured, fail closed if partial."""
    raw_url = os.environ.get(BROKER_URL_ENV)
    raw_token = os.environ.get(BROKER_TOKEN_ENV)
    if raw_url is None and raw_token is None:
        return None
    if raw_url is None or raw_token is None:
        raise ManualCaptchaError("manual_bridge")
    if not _valid_header_token(raw_token):
        raise ManualCaptchaError("manual_bridge")
    base_url = _normalize_broker_url(raw_url)
    return _new_broker_handler(
        base_url=base_url,
        token=raw_token,
        account_label=mask_account(account),
        cancelled=cancelled,
    )
