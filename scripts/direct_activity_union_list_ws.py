# -*- coding: utf-8 -*-
"""
直连 WSS 获取“活动妖盟列表 / 妖盟活动排名列表”。

已确认协议：
  S_UNION_FIGHT_GET_UNION_RANK_LIST = 206717
  R_UNION_FIGHT_GET_UNION_RANK_LIST = 6717
  请求体：UnionFightGetUnionRankListReq { required int64 unionId = 1 }
  当前服务端返回按 RspUnionList 解码：ret / unionList / unionIdList / myRank

默认读取：
  outputs/player_login_variant_probe_20260720.secrets.json

默认输出：
  outputs/activity_union_list_YYYYMMDD_HHMMSS.json/csv
  outputs/activity_union_list_latest.json/csv

注意：不在 stdout 或输出摘要里打印 token。
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import importlib.util
import json
import pathlib
import sys
import time
from typing import Any, Dict, List, Tuple

ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "outputs"
BASE_SCRIPT = pathlib.Path(__file__).resolve().with_name("direct_union_detail_ws.py")
CROSS_SCRIPT = pathlib.Path(__file__).resolve().with_name("direct_cross_top_unions_ws.py")


def _load_module(name: str, path: pathlib.Path):
    spec = importlib.util.spec_from_file_location(name, path)
    mod = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    sys.modules[name] = mod
    spec.loader.exec_module(mod)
    return mod


base = _load_module("direct_union_detail_ws_base_for_activity", BASE_SCRIPT)
cross = _load_module("direct_cross_top_unions_ws_for_activity", CROSS_SCRIPT)

S_UNION_FIGHT_GET_UNION_RANK_LIST = 206717
R_UNION_FIGHT_GET_UNION_RANK_LIST = 6717
DEFAULT_UNION_ID = 3111694962


def normalize_activity_union(item: Dict[str, Any], rank: int, server_map: Dict[int, str]) -> Dict[str, Any]:
    row = cross.normalize_union_rank(item, rank, server_map)
    row["activity_rank"] = row.pop("union_rank", rank)
    return row


def flatten_rows(unions: List[Dict[str, Any]], ret: Any, my_rank: Any) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for u in unions:
        rows.append(
            {
                "activity_rank": u.get("activity_rank", ""),
                "union_name": u.get("union_name", ""),
                "unionId": u.get("unionId", ""),
                "serverId": u.get("serverId", ""),
                "server_text": u.get("server_text", ""),
                "union_fight_text": u.get("union_fight_text", ""),
                "union_fight_raw": u.get("union_fight_raw", ""),
                "union_fight_value": u.get("union_fight_value", ""),
                "amount": u.get("amount", ""),
                "leaderName": u.get("leaderName", ""),
                "cross": u.get("cross", ""),
                "ret": ret,
                "myRank": my_rank,
            }
        )
    return rows


async def ws_connect_and_login(args: argparse.Namespace) -> Tuple[Any, int, str, Dict[str, Any], List[Dict[str, Any]]]:
    login = base.load_login_material(pathlib.Path(args.login_json))
    player_id = int(args.login_player_id or login["playerId"])
    token = str(args.token or login["token"])
    ws_url = str(args.ws_url or login["wsAddress"])
    raw_frames: List[Dict[str, Any]] = []
    print(f"[1/4] 登录材料 OK：playerId={player_id}, ws={ws_url}, token=<redacted len={len(token)}>")
    ws = await base.websockets.connect(ws_url, max_size=None, ping_interval=None, close_timeout=2)
    await ws.send(base.build_packet(base.S_PLAYER_LOGIN, player_id, base.payload_login(token, args.language, 0)))
    msg_id, payload, seen = await base.recv_until(ws, [base.R_PLAYER_LOGIN], args.login_timeout, raw_frames)
    if msg_id != base.R_PLAYER_LOGIN or payload is None:
        await ws.close()
        raise RuntimeError(f"WS 登录未收到响应；seen={seen[-20:]}")
    login_rsp = base.decode_rsp_login(payload)
    if login_rsp.get("ret") != 0:
        await ws.close()
        raise RuntimeError(f"WS 登录 ret={login_rsp.get('ret')}")
    print(f"[2/4] WSS 登录 OK：ret={login_rsp.get('ret')}")
    if args.send_ping:
        await ws.send(base.build_packet(base.S_PLAYER_PING, player_id, b""))
        await base.recv_until(ws, [base.R_PLAYER_PING], args.ping_wait, raw_frames)
    return ws, player_id, ws_url, login_rsp, raw_frames


async def request_activity_union_list(
    ws: Any,
    player_id: int,
    union_id: int,
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Tuple[Dict[str, Any], List[Tuple[int, int, int]]]:
    payload = base.enc_int(1, int(union_id))
    await ws.send(base.build_packet(S_UNION_FIGHT_GET_UNION_RANK_LIST, player_id, payload))
    msg_id, rsp_payload, seen = await base.recv_until(ws, [R_UNION_FIGHT_GET_UNION_RANK_LIST], timeout, raw_frames)
    if msg_id != R_UNION_FIGHT_GET_UNION_RANK_LIST or rsp_payload is None:
        raise RuntimeError(f"活动妖盟列表超时；seen={seen[-30:]}")
    return cross.decode_rsp_union_list(rsp_payload), seen


async def run(args: argparse.Namespace) -> int:
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    server_map = base.load_server_name_map()
    ws, player_id, ws_url, login_rsp, raw_frames = await ws_connect_and_login(args)
    try:
        print(f"[3/4] 请求活动妖盟列表：S={S_UNION_FIGHT_GET_UNION_RANK_LIST}, R={R_UNION_FIGHT_GET_UNION_RANK_LIST}, unionId={args.union_id}")
        rsp, seen = await request_activity_union_list(ws, player_id, int(args.union_id), args.timeout, raw_frames)
    finally:
        await ws.close()

    raw_unions = rsp.get("unionList") or []
    unions = [normalize_activity_union(x, i + 1, server_map) for i, x in enumerate(raw_unions)]
    rows = flatten_rows(unions, rsp.get("ret"), rsp.get("myRank"))

    ts = time.strftime("%Y%m%d_%H%M%S")
    artifact = {
        "time": time.strftime("%Y-%m-%d %H:%M:%S"),
        "protocol": {
            "request": "S_UNION_FIGHT_GET_UNION_RANK_LIST",
            "requestMsgId": S_UNION_FIGHT_GET_UNION_RANK_LIST,
            "responseMsgId": R_UNION_FIGHT_GET_UNION_RANK_LIST,
            "requestPayload": "UnionFightGetUnionRankListReq { unionId: <union_id> }",
            "responseDecode": "RspUnionList",
        },
        "wsAddress": ws_url,
        "playerId": player_id,
        "unionId": int(args.union_id),
        "loginResponse": login_rsp,
        "ret": rsp.get("ret"),
        "myRank": rsp.get("myRank"),
        "unionCount": len(unions),
        "unions": unions,
        "seenTail": seen[-30:],
        "rawFrames": raw_frames,
    }

    out_json = OUT_DIR / f"activity_union_list_{ts}.json"
    out_csv = OUT_DIR / f"activity_union_list_{ts}.csv"
    latest_json = OUT_DIR / "activity_union_list_latest.json"
    latest_csv = OUT_DIR / "activity_union_list_latest.csv"

    text = json.dumps(artifact, ensure_ascii=False, indent=2)
    out_json.write_text(text, encoding="utf-8")
    latest_json.write_text(text, encoding="utf-8")

    fieldnames = [
        "activity_rank",
        "union_name",
        "unionId",
        "serverId",
        "server_text",
        "union_fight_text",
        "union_fight_raw",
        "union_fight_value",
        "amount",
        "leaderName",
        "cross",
        "ret",
        "myRank",
    ]
    with out_csv.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        for row in rows:
            w.writerow({k: row.get(k, "") for k in fieldnames})
    latest_csv.write_bytes(out_csv.read_bytes())

    print(f"[4/4] 活动妖盟列表 OK：ret={rsp.get('ret')} unionCount={len(unions)} myRank={rsp.get('myRank')}")
    for u in unions[: min(args.print_top, len(unions))]:
        print(
            f"      #{u.get('activity_rank')} {u.get('union_name')} "
            f"{u.get('server_text') or u.get('serverId')} {u.get('union_fight_text')} "
            f"members={u.get('amount')} unionId={u.get('unionId')}"
        )
    print(f"[OK] JSON: {out_json}")
    print(f"[OK] CSV : {out_csv}")
    print(f"[OK] Latest JSON: {latest_json}")
    print(f"[OK] Latest CSV : {latest_csv}")
    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="直连 WSS 获取活动妖盟列表")
    p.add_argument("--login-json", default=str(OUT_DIR / "player_login_variant_probe_20260720.secrets.json"))
    p.add_argument("--ws-url", default="")
    p.add_argument("--login-player-id", type=int, default=0)
    p.add_argument("--token", default="", help="可选；默认从 login-json 读取，不建议在命令行明文传")
    p.add_argument("--union-id", type=int, default=DEFAULT_UNION_ID, help="当前/本盟 unionId，默认蜀山")
    p.add_argument("--language", default="zh_cn")
    p.add_argument("--login-timeout", type=float, default=10)
    p.add_argument("--timeout", type=float, default=15)
    p.add_argument("--ping-wait", type=float, default=1.5)
    p.add_argument("--send-ping", action="store_true", default=True)
    p.add_argument("--no-send-ping", dest="send_ping", action="store_false")
    p.add_argument("--print-top", type=int, default=10)
    return p


def main() -> int:
    args = build_arg_parser().parse_args()
    try:
        return asyncio.run(run(args))
    except KeyboardInterrupt:
        return 130
    except Exception as e:
        print(f"[EXCEPTION] {type(e).__name__}: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
