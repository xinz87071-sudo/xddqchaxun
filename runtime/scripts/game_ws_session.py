"""Shared ordinary game handshake; no credentials lookup or automatic refresh."""
from __future__ import annotations

import asyncio
from typing import Any

from login_diagnostics import (
    LoginStageError, failure_details, record_runtime_stage, validate_wss_login_response,
)


def load_game_login_material(protocol: Any, owner: Any, path: Any) -> dict[str, Any]:
    try:
        return protocol.load_login_material(path)
    except Exception as exc:
        details = failure_details(exc, 'material')
        record_runtime_stage(owner, details['phase'], details['status'], code=details['code'])
        if isinstance(exc, LoginStageError):
            raise
        raise LoginStageError('material', 'invalid_response', message='登录材料不可用') from None


async def close_game_websocket(ws: Any, owner: Any) -> None:
    try:
        await ws.close()
    except Exception:
        pass
    finally:
        record_runtime_stage(owner, 'connection', 'closed')


async def open_authenticated_websocket(
    protocol: Any, owner: Any, *, ws_url: str, player_id: int, token: str,
    language: str = 'zh_cn', login_timeout: float = 12, ping: bool = False,
    ping_wait: float = 1, live_show_type: int = 0,
    connect_kwargs: dict[str, Any] | None = None,
    raw_frames: list[dict[str, Any]] | None = None,
) -> tuple[Any, dict[str, Any], list[dict[str, Any]]]:
    """Return the actual authenticated socket. A failure always closes it.

    Each connection needs its own owner when accounts run concurrently. The
    caller owns business results, catalog persistence and normal socket close.
    """
    frames = raw_frames if raw_frames is not None else []
    kwargs = dict(max_size=None, ping_interval=None, close_timeout=2)
    kwargs.update(connect_kwargs or {})
    record_runtime_stage(owner, 'wss_connect', 'checking')
    try:
        ws = await protocol.websockets.connect(ws_url, **kwargs)
    except Exception as exc:
        http_status = getattr(getattr(exc, 'response', None), 'status_code', getattr(exc, 'status_code', None))
        status = 'rejected' if type(http_status) is int and 400 <= http_status < 500 else 'network_error'
        record_runtime_stage(owner, 'wss_connect', status, http_status=http_status)
        raise LoginStageError('wss_connect', status, message='WSS 连接失败', http_status=http_status) from None
    phase = 'wss_login'
    try:
        record_runtime_stage(owner, 'wss_connect', 'passed')
        await ws.send(protocol.build_packet(protocol.S_PLAYER_LOGIN, player_id,
                                            protocol.payload_login(token, language, live_show_type)))
        try:
            msg_id, payload, _seen = await protocol.recv_until(ws, [protocol.R_PLAYER_LOGIN], login_timeout, frames)
        except (TimeoutError, asyncio.TimeoutError):
            raise LoginStageError('wss_login', 'no_response') from None
        if msg_id != protocol.R_PLAYER_LOGIN or payload is None:
            status = 'invalid_response' if any(frame.get('parseError') for frame in frames) else 'no_response'
            raise LoginStageError('wss_login', status)
        try:
            response = protocol.decode_rsp_login(payload)
        except Exception:
            raise LoginStageError('wss_login', 'invalid_response') from None
        validate_wss_login_response(response)
        record_runtime_stage(owner, 'wss_login', 'passed', code=0)
        # Heartbeat errors occur after authentication, so they must not rewrite
        # the completed authentication stage as a failed login.
        phase = 'business'
        if ping:
            await ws.send(protocol.build_packet(protocol.S_PLAYER_PING, player_id, b''))
            await protocol.recv_until(ws, [protocol.R_PLAYER_PING], ping_wait, frames)
    except BaseException as exc:
        if isinstance(exc, Exception):
            details = failure_details(exc, phase)
            record_runtime_stage(owner, details['phase'], details['status'], code=details['code'],
                                 http_status=details.get('httpStatus'))
        await close_game_websocket(ws, owner)
        if isinstance(exc, Exception) and not isinstance(exc, LoginStageError):
            raise LoginStageError(details['phase'], details['status'], details['code'],
                                  http_status=details.get('httpStatus')) from None
        raise
    return ws, response, frames
