#!/usr/bin/env python3
"""Probe S_UNION_LIST filters, including confirmed field 1 unionId lookup."""

from __future__ import annotations

import argparse
import asyncio
import importlib.util
import pathlib
import sys
from typing import Any
from game_ws_session import open_authenticated_websocket, close_game_websocket, load_game_login_material
from login_diagnostics import record_runtime_stage, failure_details


SCRIPT_DIR = pathlib.Path(__file__).resolve().parent


def load_module(name: str, path: pathlib.Path) -> Any:
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"cannot load module: {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


base = load_module("union_detail_probe_base", SCRIPT_DIR / "direct_union_detail_ws.py")
cross = load_module("union_list_probe_cross", SCRIPT_DIR / "direct_cross_top_unions_ws.py")


async def request_union_list(
    ws: Any,
    player_id: int,
    payload: bytes,
    timeout: float,
    raw_frames: list[dict[str, Any]],
) -> dict[str, Any]:
    await ws.send(base.build_packet(cross.S_UNION_LIST, player_id, payload))
    msg_id, response, seen = await base.recv_until(
        ws, [cross.R_UNION_LIST], timeout, raw_frames
    )
    if msg_id != cross.R_UNION_LIST or response is None:
        raise RuntimeError(f"union list response missing; seen={seen}")
    return cross.decode_rsp_union_list(response)


async def run(args: argparse.Namespace) -> int:
    material = load_game_login_material(base, args, pathlib.Path(args.login_json))
    ws_url = str(material.get("wsAddress") or material.get("ws_address") or "")
    player_id = int(material.get("playerId") or material.get("player_id") or 0)
    token = str(material.get("token") or "")
    if not ws_url or not player_id or not token:
        raise RuntimeError("login material is incomplete")

    raw_frames: list[dict[str, Any]] = []
    ws, _login, raw_frames = await open_authenticated_websocket(
        base, args, ws_url=ws_url, player_id=player_id, token=token, login_timeout=args.timeout,
        raw_frames=raw_frames,
    )
    try:
        if args.batch_field1:
            probes = [
                (
                    "batch-field1=" + ",".join(str(value) for value in args.batch_field1),
                    b"".join(base.enc_int(1, value) for value in args.batch_field1),
                )
            ]
        elif args.field1_value:
            probes = [
                (f"field1={value}", base.enc_int(1, value))
                for value in args.field1_value
            ]
        else:
            probes = [
                ("empty", b""),
                ("field1", base.enc_int(1, args.target_server_id)),
                ("field2", base.enc_int(2, args.target_server_id)),
            ]
        for name, payload in probes:
            result = await request_union_list(ws, player_id, payload, args.timeout, raw_frames)
            ret = result.get('ret')
            record_runtime_stage(args, 'business', 'passed' if type(ret) is int and ret == 0 else 'rejected', code=ret)
            unions = result.get("unionList") or []
            servers = sorted(
                {
                    int((item.get("baseData") or {}).get("serverId"))
                    for item in unions
                    if (item.get("baseData") or {}).get("serverId") is not None
                }
            )
            first_ids = [
                int((item.get("baseData") or {}).get("unionId"))
                for item in unions[:3]
                if (item.get("baseData") or {}).get("unionId") is not None
            ]
            first = cross.normalize_union_rank(unions[0], 1, {}) if unions else {}
            print(
                f"{name}: ret={result.get('ret')} count={len(unions)} "
                f"servers={servers} firstUnionIds={first_ids} "
                f"name={first.get('union_name', '')!r} "
                f"fight={first.get('union_fight_raw', '')!r}"
            )
    except Exception as exc:
        detail = failure_details(exc, 'business')
        record_runtime_stage(args, detail['phase'], detail['status'], code=detail['code'])
        raise
    finally:
        await close_game_websocket(ws, args)
    return 0


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--login-json", required=True)
    parser.add_argument('--login-diagnostics-file', default='')
    parser.add_argument("--target-server-id", type=int, default=0)
    parser.add_argument("--field1-value", type=int, action="append", default=[])
    parser.add_argument("--batch-field1", type=int, action="append", default=[])
    parser.add_argument("--timeout", type=float, default=12)
    args = parser.parse_args()
    if not args.target_server_id and not args.field1_value and not args.batch_field1:
        parser.error("provide --target-server-id, --field1-value, or --batch-field1")
    return asyncio.run(run(args))


if __name__ == "__main__":
    raise SystemExit(main())
