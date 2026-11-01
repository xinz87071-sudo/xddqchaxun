# -*- coding: utf-8 -*-
"""
直连寻道大千 WebSocket，复用 /player/login 返回的 token，请求妖盟详情。

默认读取：
  outputs/player_login_variant_probe_20260720.secrets.json

输出：
  outputs/direct_union_detail_YYYYMMDD_HHMMSS.json
  outputs/direct_union_detail_YYYYMMDD_HHMMSS.csv

注意：
  - 不在 stdout 打印 token。
  - 只实现本目标所需的 protobuf wire 编解码，不依赖 protoc。
"""
from __future__ import annotations
from account_task_lock import cli_account_lease

import argparse
import asyncio
import csv
import json
import pathlib
import ssl
import struct
import sys
import time
from dataclasses import dataclass
from typing import Any, Dict, Iterable, List, Optional, Tuple
from urllib.parse import urlparse

import websockets
from game_ws_session import open_authenticated_websocket, close_game_websocket, load_game_login_material
from login_diagnostics import record_runtime_stage, sanitize_diagnostics, failure_details


ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "outputs"
DEFAULT_LOGIN_JSON = OUT_DIR / "player_login_variant_probe_20260720.secrets.json"
DEFAULT_SERVER_LIST_JSON = OUT_DIR / "server_list_ch31_20260720.secrets.json"
DEFAULT_OLD_CSV = OUT_DIR / "shushan_union_members_59_20260720.csv"

HEADER = 0x71AB
HEADER_LEN = 18

S_PLAYER_LOGIN = 20001
S_PLAYER_PING = 20003
S_UNION_DETAIL = 22106

R_PLAYER_LOGIN = 1
R_PLAYER_PING = 3
R_UNION_DETAIL = 2106

DEFAULT_SERVER_ID = 311169
DEFAULT_UNION_ID = 3111694962


class ProtoError(Exception):
    pass


def varint(n: int) -> bytes:
    n = int(n)
    if n < 0:
        # 这里目前只编码非负 int64/int32。
        n &= (1 << 64) - 1
    out = bytearray()
    while True:
        b = n & 0x7F
        n >>= 7
        if n:
            out.append(b | 0x80)
        else:
            out.append(b)
            return bytes(out)


def read_varint(buf: bytes, pos: int = 0) -> Tuple[int, int]:
    shift = 0
    value = 0
    start = pos
    while pos < len(buf):
        b = buf[pos]
        pos += 1
        value |= (b & 0x7F) << shift
        if not (b & 0x80):
            return value, pos
        shift += 7
        if shift > 70:
            raise ProtoError(f"varint too long at {start}")
    raise ProtoError(f"truncated varint at {start}")


def key(field_no: int, wire_type: int) -> bytes:
    return varint((field_no << 3) | wire_type)


def enc_int(field_no: int, value: int) -> bytes:
    return key(field_no, 0) + varint(value)


def enc_str(field_no: int, value: str) -> bytes:
    b = value.encode("utf-8")
    return key(field_no, 2) + varint(len(b)) + b


def enc_msg(field_no: int, payload: bytes) -> bytes:
    return key(field_no, 2) + varint(len(payload)) + payload


@dataclass
class Field:
    no: int
    wire: int
    value: Any
    raw: bytes


def read_fields(buf: bytes) -> List[Field]:
    fields: List[Field] = []
    pos = 0
    while pos < len(buf):
        start = pos
        k, pos = read_varint(buf, pos)
        no, wire = k >> 3, k & 7
        if wire == 0:
            value, pos = read_varint(buf, pos)
        elif wire == 1:
            if pos + 8 > len(buf):
                raise ProtoError("truncated fixed64")
            value = struct.unpack("<Q", buf[pos : pos + 8])[0]
            pos += 8
        elif wire == 2:
            ln, pos = read_varint(buf, pos)
            if pos + ln > len(buf):
                raise ProtoError("truncated len-delimited")
            value = buf[pos : pos + ln]
            pos += ln
        elif wire == 5:
            if pos + 4 > len(buf):
                raise ProtoError("truncated fixed32")
            value = struct.unpack("<I", buf[pos : pos + 4])[0]
            pos += 4
        else:
            raise ProtoError(f"unsupported wire type {wire} for field {no}")
        fields.append(Field(no, wire, value, buf[start:pos]))
    return fields


def as_utf8(value: bytes) -> str:
    return value.decode("utf-8", errors="replace")


def build_packet(msg_id: int, player_id: int, payload: bytes = b"") -> bytes:
    total_len = HEADER_LEN + len(payload)
    return struct.pack(">HIIQ", HEADER, total_len, int(msg_id), int(player_id)) + payload


def payload_login(token: str, language: str = "zh_cn", live_show_type: int = 0) -> bytes:
    out = bytearray()
    out += enc_str(1, token)
    if language:
        out += enc_str(2, language)
    if live_show_type is not None:
        out += enc_int(3, int(live_show_type))
    return bytes(out)


def payload_union_detail(union_id: int, server_id: int) -> bytes:
    return enc_int(1, int(union_id)) + enc_int(2, int(server_id))


def split_packets(frame: bytes) -> Iterable[Tuple[int, int, bytes, bytes]]:
    """yield (msg_id, player_id, payload, full_packet)."""
    pos = 0
    while pos < len(frame):
        if len(frame) - pos < HEADER_LEN:
            raise ProtoError(f"frame tail shorter than header: {len(frame)-pos}")
        header, total_len, msg_id, player_id = struct.unpack(">HIIQ", frame[pos : pos + HEADER_LEN])
        if header != HEADER:
            raise ProtoError(f"bad header at {pos}: 0x{header:04x}")
        if total_len < HEADER_LEN or pos + total_len > len(frame):
            raise ProtoError(f"bad packet length at {pos}: {total_len}, frame={len(frame)}")
        full = frame[pos : pos + total_len]
        yield msg_id, player_id, frame[pos + HEADER_LEN : pos + total_len], full
        pos += total_len


def decode_time_data(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["timestamp"] = f.value
        elif f.no == 2 and f.wire == 0:
            out["timeZone"] = f.value
    return out


def decode_rsp_login(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ret": None}
    for f in read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["ret"] = f.value
        elif f.no == 2 and f.wire == 2:
            out["timeData"] = decode_time_data(f.value)
    return out


def decode_player_base(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    int_fields = {
        1: "playerId",
        2: "headIcon",
        4: "realmsId",
        7: "appearanceId",
        8: "serverId",
        10: "titleId",
        12: "equipHeadIconFrame",
        13: "equipChatBubble",
        14: "medalId",
        15: "cloudId",
        16: "careerType",
        17: "realTitle",
        19: "isShowCode",
        20: "cardSkinId",
    }
    str_fields = {
        3: "nickName",
        5: "fightValue",
        9: "wxHeadUrl",
        11: "playerBelong",
    }
    for f in read_fields(buf):
        if f.no in int_fields and f.wire == 0:
            out[int_fields[f.no]] = bool(f.value) if f.no == 19 else f.value
        elif f.no in str_fields and f.wire == 2:
            out[str_fields[f.no]] = as_utf8(f.value)
        elif f.no == 6 and f.wire == 2:
            out["unionData_raw"] = f.value
        elif f.no == 18 and f.wire == 2:
            out["artifactData_raw_len"] = len(f.value)
    return out


def decode_union_member(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    int_fields = {
        2: "lastEnterTime",
        3: "allContribute",
        4: "contribute",
        5: "position",
        6: "lastQuitTime",
        7: "joinTime",
        8: "rate",
        9: "kickProtectEndTime",
    }
    for f in read_fields(buf):
        if f.no == 1 and f.wire == 2:
            out["playerData"] = decode_player_base(f.value)
        elif f.no in int_fields and f.wire == 0:
            out[int_fields[f.no]] = f.value
    return out


def decode_union_base(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["unionId"] = int(f.value)
        elif f.no == 2 and f.wire == 0:
            out["exp"] = int(f.value)
        elif f.no == 3 and f.wire == 0:
            out["flag"] = int(f.value)
        elif f.no == 4 and f.wire == 2:
            out["name"] = as_utf8(f.value)
        elif f.no == 5 and f.wire == 0:
            out["isFreedom"] = bool(f.value)
        elif f.no == 6 and f.wire == 0:
            out["limitRealmsId"] = int(f.value)
        elif f.no == 7 and f.wire == 0:
            out["serverId"] = int(f.value)
        elif f.no == 8 and f.wire == 0:
            out["memberNum"] = int(f.value)
        elif f.no == 9 and f.wire == 0:
            out["dan"] = int(f.value)
        elif f.no == 10 and f.wire == 0:
            out["danStar"] = int(f.value)
        elif f.no == 11 and f.wire == 0:
            out["cross"] = bool(f.value)
        elif f.no == 12 and f.wire == 0:
            out["unionNameTitleId"] = int(f.value)
        elif f.no == 13 and f.wire == 0:
            out["elixirStarLv"] = int(f.value)
        elif f.no == 14 and f.wire == 0:
            out["elixirBattleLv"] = int(f.value)
        elif f.no == 15 and f.wire == 2:
            out["peakTitleData_raw_len"] = len(f.value)
    return out


def decode_union_grade(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in read_fields(buf):
        if f.wire != 0:
            continue
        if f.no == 1:
            out["rate"] = int(f.value)
        elif f.no == 2:
            out["current"] = int(f.value)
        elif f.no == 3:
            out["limit"] = int(f.value)
    return out


def decode_other_union(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"gradeList": []}
    for f in read_fields(buf):
        if f.no == 1 and f.wire == 2:
            out["baseData"] = decode_union_base(f.value)
        elif f.no == 2 and f.wire == 2:
            out["leaderName"] = as_utf8(f.value)
        elif f.no == 3 and f.wire == 0:
            out["amount"] = int(f.value)
        elif f.no == 4 and f.wire == 2:
            out["fightValue"] = as_utf8(f.value)
        elif f.no == 5 and f.wire == 2:
            out["gradeList"].append(decode_union_grade(f.value))
        elif f.no == 6 and f.wire == 2:
            out["unionBuildDatas_raw_len"] = len(f.value)
        elif f.no == 7 and f.wire == 2:
            out["unionHallData_raw_len"] = len(f.value)
        elif f.no == 8 and f.wire == 0:
            out["flyTime"] = int(f.value)
        elif f.no == 9 and f.wire == 0:
            out["useUnionHonorHallTrophyId"] = int(f.value)
    return out


def decode_rsp_union_detail(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ret": None, "memberList": []}
    for f in read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["ret"] = f.value
        elif f.no == 2 and f.wire == 2:
            other_union_data = decode_other_union(f.value)
            out["otherUnionData"] = other_union_data
            out["allianceName"] = str(
                (other_union_data.get("baseData") or {}).get("name") or ""
            ).strip()
        elif f.no == 3 and f.wire == 2:
            out["memberList"].append(decode_union_member(f.value))
        elif f.no == 4 and f.wire == 2:
            out["slogan"] = as_utf8(f.value)
    return out


def union_name_from_members(members: list[Dict[str, Any]]) -> str:
    """Recover an alliance name from nested player union data as fallback."""
    for member in members:
        player_data = member.get("playerData") or {}
        raw = player_data.get("unionData_raw")
        if isinstance(raw, (bytes, bytearray)):
            # The playerData unionData message uses the same base layout as
            # union-list responses (field 4 is the display name). Keep a
            # small recursive fallback for protocol variants that wrap it.
            pending = [bytes(raw)]
            while pending:
                for field in read_fields(pending.pop()):
                    if field.wire != 2:
                        continue
                    value = as_utf8(field.value).strip()
                    if field.no == 4 and value:
                        return value
                    pending.append(field.value)
    return ""


def load_login_material(path: pathlib.Path) -> Dict[str, Any]:
    from login_diagnostics import LoginStageError
    try:
        data = json.loads(path.read_text(encoding="utf-8-sig"))
    except OSError:
        raise LoginStageError('material', 'storage_error', message='本地登录材料文件不可访问') from None
    except ValueError:
        raise LoginStageError('material', 'invalid_response', message='本地登录材料 JSON 格式无效') from None
    if not isinstance(data, dict):
        raise LoginStageError('material', 'invalid_response', message='本地登录材料结构无效')
    results = data.get("results") or []
    if not isinstance(results, list):
        results = []
    for r in results:
        if not isinstance(r, dict):
            continue
        p = r.get("parsed") or {}
        if not isinstance(p, dict):
            continue
        player = p.get('playerId')
        valid_player = (type(player) is int and player > 0) or (isinstance(player, str) and player.isascii() and player.isdecimal() and int(player) > 0)
        if (type(p.get('ret')) is int and p['ret'] == 0 and valid_player
                and isinstance(p.get('token'), str) and p['token'].strip()
                and isinstance(p.get('wsAddress'), str) and urlparse(p['wsAddress']).scheme in {'ws', 'wss'}):
            return {
                "playerId": int(p["playerId"]),
                "token": str(p["token"]),
                "wsAddress": str(p["wsAddress"]),
                "openId": str(p.get("openId", "")),
                "nickName": str(p.get("nickName", "")),
                "roleId": p.get("roleId"),
                "realmsId": p.get("realmsId"),
            }
    raise LoginStageError('material', 'invalid_response', message='登录材料未包含有效的游戏会话字段')


def load_server_name_map() -> Dict[int, str]:
    mp: Dict[int, str] = {}
    if DEFAULT_SERVER_LIST_JSON.exists():
        try:
            data = json.loads(DEFAULT_SERVER_LIST_JSON.read_text(encoding="utf-8"))
            text = data.get("text") or ""
            obj = json.loads(text)
            for item in obj.get("serverList", []):
                if "serverId" in item and "serverName" in item:
                    mp[int(item["serverId"])] = str(item["serverName"])
        except Exception:
            pass
    if DEFAULT_OLD_CSV.exists():
        try:
            with DEFAULT_OLD_CSV.open("r", encoding="utf-8-sig", newline="") as f:
                for row in csv.DictReader(f):
                    sid = row.get("serverId")
                    name = row.get("server_text")
                    if sid and name:
                        mp.setdefault(int(sid), str(name))
        except Exception:
            pass
    return mp


def fight_to_int(v: Any) -> Optional[int]:
    if v is None:
        return None
    s = str(v).strip()
    if not s:
        return None
    try:
        return int(float(s))
    except ValueError:
        return None


def fmt_fight(n: Optional[int]) -> str:
    if n is None:
        return ""
    if n >= 10**12:
        val, unit = n / 10**12, "万亿"
    elif n >= 10**8:
        val, unit = n / 10**8, "亿"
    elif n >= 10**4:
        val, unit = n / 10**4, "万"
    else:
        return str(n)
    s = f"{val:.2f}".rstrip("0").rstrip(".")
    return s + unit


def normalize_rows(member_list: List[Dict[str, Any]], server_map: Dict[int, str]) -> List[Dict[str, Any]]:
    rows: List[Dict[str, Any]] = []
    for idx, m in enumerate(member_list, 1):
        p = m.get("playerData") or {}
        fight_raw = p.get("fightValue")
        fight_value = fight_to_int(fight_raw)
        sid = p.get("serverId")
        row = {
            "idx_in_response": idx,
            "name": p.get("nickName", ""),
            "playerId": p.get("playerId", ""),
            "serverId": sid if sid is not None else "",
            "server_text": server_map.get(int(sid), "") if sid is not None else "",
            "fight_raw": fight_raw if fight_raw is not None else "",
            "fight_value": fight_value if fight_value is not None else "",
            "fight_text": fmt_fight(fight_value),
            "realmsId": p.get("realmsId", ""),
            "headIcon": p.get("headIcon", ""),
            "position": m.get("position", ""),
            "rate": m.get("rate", ""),
            "contribute": m.get("contribute", ""),
            "allContribute": m.get("allContribute", ""),
            "lastEnterTime": m.get("lastEnterTime", ""),
            "joinTime": m.get("joinTime", ""),
        }
        rows.append(row)
    rows.sort(key=lambda r: int(r["fight_value"]) if str(r["fight_value"]).isdigit() else -1, reverse=True)
    for i, r in enumerate(rows, 1):
        r["rank_by_fight"] = i
    return rows


async def recv_until(
    ws: Any,
    wanted_msg_ids: Iterable[int],
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Tuple[Optional[int], Optional[bytes], List[Tuple[int, int, int]]]:
    wanted = set(wanted_msg_ids)
    seen: List[Tuple[int, int, int]] = []
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            frame = await asyncio.wait_for(ws.recv(), timeout=max(0.1, deadline - time.time()))
        except asyncio.TimeoutError:
            break
        if isinstance(frame, str):
            frame_b = frame.encode("utf-8")
            kind = "text"
        else:
            frame_b = bytes(frame)
            kind = "binary"
        frame_info = {
            "kind": kind,
            "len": len(frame_b),
            "packets": [],
        }
        try:
            for msg_id, player_id, payload, full in split_packets(frame_b):
                seen.append((msg_id, player_id, len(payload)))
                frame_info["packets"].append(
                    {
                        "msgId": msg_id,
                        "playerId": player_id,
                        "payloadLen": len(payload),
                        "packetLen": len(full),
                    }
                )
                if msg_id in wanted:
                    raw_frames.append(frame_info)
                    return msg_id, payload, seen
        except Exception as e:
            frame_info["parseError"] = str(e)
        raw_frames.append(frame_info)
    return None, None, seen


async def run(args: argparse.Namespace) -> int:
    login = load_game_login_material(sys.modules[__name__], args, pathlib.Path(args.login_json))
    player_id = int(args.player_id or login["playerId"])
    token = str(args.token or login["token"])
    ws_url = str(args.ws_url or login["wsAddress"])
    server_id = int(args.server_id)
    union_id = int(args.union_id)
    language = str(args.language)

    if args.insecure:
        ssl_context = ssl._create_unverified_context()
    else:
        ssl_context = None

    raw_frames: List[Dict[str, Any]] = []
    print('[1/5] 登录材料已读取，等待游戏 WSS 认证')
    print(f"[2/5] 准备连接 WSS：serverId={server_id}, unionId={union_id}, language={language}")

    connect_kwargs: Dict[str, Any] = {
        "max_size": None,
        "ping_interval": None,
        "close_timeout": 2,
    }
    if ssl_context is not None and urlparse(ws_url).scheme == "wss":
        connect_kwargs["ssl"] = ssl_context

    ws, login_rsp, raw_frames = await open_authenticated_websocket(
        sys.modules[__name__], args, ws_url=ws_url, player_id=player_id, token=token, language=language,
        login_timeout=args.login_timeout, live_show_type=args.live_show_type,
        ping=args.send_ping, ping_wait=args.ping_wait, connect_kwargs=connect_kwargs,
    )
    try:
        print(f"[4/5] 收到登录响应 R_PLAYER_LOGIN=1：ret={login_rsp.get('ret')}, timeData={login_rsp.get('timeData')}")
        print("[5/5] 发送 S_UNION_DETAIL=22106，等待 R_UNION_DETAIL=2106")
        await ws.send(build_packet(S_UNION_DETAIL, player_id, payload_union_detail(union_id, server_id)))
        msg_id, payload, seen = await recv_until(ws, [R_UNION_DETAIL], args.union_timeout, raw_frames)
        if msg_id != R_UNION_DETAIL or payload is None:
            record_runtime_stage(args, 'business', 'no_response')
            print(f"[ERR] 妖盟详情响应超时/未命中；已看到包：{seen[:50]}")
            return 4
        union_rsp = decode_rsp_union_detail(payload)
        ret = union_rsp.get('ret')
        record_runtime_stage(args, 'business', 'passed' if type(ret) is int and ret == 0 else 'rejected', code=ret)
    except Exception as exc:
        detail = failure_details(exc, 'business')
        record_runtime_stage(args, detail['phase'], detail['status'], code=detail['code'])
        raise
    finally:
        await close_game_websocket(ws, args)

    server_map = load_server_name_map()
    rows = normalize_rows(union_rsp.get("memberList") or [], server_map)
    stamp = time.strftime("%Y%m%d_%H%M%S")
    out_json = OUT_DIR / f"direct_union_detail_{stamp}.json"
    out_csv = OUT_DIR / f"direct_union_detail_{stamp}.csv"
    out_raw = OUT_DIR / f"direct_union_detail_{stamp}.frames.json"

    artifact = {
        "createdAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "wsAddress": ws_url,
        "playerId": player_id,
        "serverId": server_id,
        "unionId": union_id,
        "loginResponse": login_rsp,
        "loginDiagnostics": sanitize_diagnostics(getattr(args, '_login_diagnostics', None)),
        "unionRet": union_rsp.get("ret"),
        "slogan": union_rsp.get("slogan", ""),
        "memberCount": len(rows),
        "members": rows,
    }
    out_json.write_text(json.dumps(artifact, ensure_ascii=False, indent=2), encoding="utf-8")
    with out_csv.open("w", encoding="utf-8-sig", newline="") as f:
        fieldnames = [
            "rank_by_fight",
            "idx_in_response",
            "name",
            "server_text",
            "serverId",
            "fight_text",
            "fight_raw",
            "fight_value",
            "playerId",
            "realmsId",
            "position",
            "rate",
            "contribute",
            "allContribute",
            "lastEnterTime",
            "joinTime",
            "headIcon",
        ]
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        w.writerows(rows)
    out_raw.write_text(json.dumps(raw_frames, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"[OK] unionRet={union_rsp.get('ret')} memberCount={len(rows)}")
    print(f"[OK] JSON: {out_json}")
    print(f"[OK] CSV : {out_csv}")
    print(f"[OK] Frames: {out_raw}")
    if rows:
        print("[TOP5]")
        for r in rows[:5]:
            print(f"  #{r['rank_by_fight']} {r['name']} {r['server_text']} {r['fight_text']} raw={r['fight_raw']}")
    return 0


def build_arg_parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(description="Direct WSS request for XDDQ union detail")
    p.add_argument("--login-json", default=str(DEFAULT_LOGIN_JSON))
    p.add_argument("--ws-url", default="")
    p.add_argument('--login-diagnostics-file', default='')
    p.add_argument("--player-id", type=int, default=0)
    p.add_argument("--token", default="", help="可选；默认从 login-json 读取，不建议在命令行明文传")
    p.add_argument("--server-id", type=int, default=DEFAULT_SERVER_ID)
    p.add_argument("--union-id", type=int, default=DEFAULT_UNION_ID)
    p.add_argument("--language", default="zh_cn")
    p.add_argument("--live-show-type", type=int, default=0)
    p.add_argument("--login-timeout", type=float, default=10)
    p.add_argument("--union-timeout", type=float, default=15)
    p.add_argument("--ping-wait", type=float, default=2)
    p.add_argument("--send-ping", action="store_true", default=True)
    p.add_argument("--no-send-ping", dest="send_ping", action="store_false")
    p.add_argument("--insecure", action="store_true", help="TLS 校验失败时再使用")
    return p


def main() -> int:
    args = build_arg_parser().parse_args()
    try:
        with cli_account_lease(args):
            return asyncio.run(run(args))
    except KeyboardInterrupt:
        return 130
    except Exception as e:
        print(f"[EXCEPTION] {type(e).__name__}: {e}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
