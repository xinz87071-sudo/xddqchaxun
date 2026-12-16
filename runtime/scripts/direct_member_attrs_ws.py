# -*- coding: utf-8 -*-
"""
直连 WSS 获取妖盟成员的 PlayerDetailDataMsg.playerAttributeDataList。

默认读取 outputs/shushan_union_members_direct_latest.json 里的成员列表，
对每个成员发送 S_GET_PLAYER_DETAIL_DATA=20109。

输出：
  outputs/direct_member_attrs_YYYYMMDD_HHMMSS.json
  outputs/direct_member_attrs_YYYYMMDD_HHMMSS.csv
"""
from __future__ import annotations
from account_task_lock import cli_account_lease

import argparse
import asyncio
import csv
import importlib.util
import json
import pathlib
import sys
import time
from functools import lru_cache
from typing import Any, Dict, Iterable, List, Optional, Tuple
from game_ws_session import open_authenticated_websocket, close_game_websocket, load_game_login_material
from login_diagnostics import record_runtime_stage, sanitize_diagnostics


ROOT = pathlib.Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "outputs"
BASE_SCRIPT = pathlib.Path(__file__).resolve().with_name("direct_union_detail_ws.py")

spec = importlib.util.spec_from_file_location("direct_union_detail_ws_base", BASE_SCRIPT)
base = importlib.util.module_from_spec(spec)
assert spec and spec.loader
sys.modules[spec.name] = base
spec.loader.exec_module(base)


S_GET_PLAYER_DETAIL_DATA = 20109
R_GET_PLAYER_DETAIL_DATA = 109

DEFAULT_SELECTED_TYPES: Dict[str, int] = {
    # 既有 10 项（核心增减 + 格挡/破甲）。
    "增伤": 21,  # 最终增伤百分比
    "减伤": 22,  # 最终减伤百分比
    "强疗": 25,  # 强化治疗百分比
    "弱疗": 26,  # 弱化治疗百分比
    "强灵": 27,  # 强化灵兽百分比
    "弱灵": 28,  # 弱化灵兽百分比
    "格挡": 35,
    "抗格挡": 36,
    "破甲": 37,
    "抗破甲": 38,
    # 核心增减扩展。
    "强化暴伤": 23,
    "弱化暴伤": 24,
    # 基础四维（大整数文本，原样保留）。
    "攻击": 1,
    "生命": 2,
    "防御": 3,
    "敏捷": 4,
    # 战斗属性（×10 百分比）。8/9 与 12/13 以在线探测同一角色面板核对：
    # 反击=8、闪避=9、抗连击=12、抗暴击=13。
    "击晕": 5,
    "暴击": 6,
    "连击": 7,
    "反击": 8,
    "闪避": 9,
    "吸血": 10,
    # 战斗抗性。
    "抗击晕": 11,
    "抗连击": 12,
    "抗暴击": 13,
    "抗闪避": 14,
    "抗反击": 15,
    "抗吸血": 16,
    # 无视。
    "无视战斗属性": 32,
    "无视战斗抗性": 33,
    # 道法。
    "强化道法伤害": 31,
    "弱化道法伤害": 34,
    "道法连击": 41,
    "抗道法连击": 42,
    # 护盾。
    "护盾": 39,
    "弱化护盾": 40,
    # 灵兽内丹（原始整数）。
    "灵兽压制": 43,
    "抗灵兽压制": 44,
    "灵兽鼓舞": 45,
    "抗灵兽鼓舞": 46,
    # 玩法专属：强化/弱化类 ×10 百分比，威压/抗性/灵压类原始整数。
    "强化玄诀": 48,
    "弱化玄诀": 49,
    "强化法相": 52,
    "弱化法相": 53,
    "强化本命物": 58,
    "弱化本命物": 59,
    "无双击破": 54,
    "无双守护": 55,
    "神躯威压": 56,
    "神躯抗性": 57,
    "至宝威压": 60,
    "至宝抗性": 61,
    "本源威压": 62,
    "本源抗性": 63,
    "丹道威压": 64,
    "丹道抗性": 65,
    "灵压": 50,
    "道力抗性": 51,
}

# 非百分比类型：全部原样保留字符串，不除以 10、不追加百分号。
# 1–4 基础四维是大整数文本；35–38、43–46、50/51、56/57、60–65 为原始整数。
RAW_VALUE_TYPES = frozenset({
    1, 2, 3, 4,
    35, 36, 37, 38,
    43, 44, 45, 46,
    50, 51,
    56, 57,
    60, 61, 62, 63, 64, 65,
})
CORE_REQUIRED_TYPES = frozenset({21, 22, 25, 26, 27, 28})

DIVINE_INSIGHT_TYPES_PATH = (
    pathlib.Path(__file__).resolve().parent
    / "data"
    / "divine_insight_build_types.v3.9.00.json"
)


@lru_cache(maxsize=1)
def load_divine_insight_build_types() -> tuple[Dict[int, int], int]:
    payload = json.loads(DIVINE_INSIGHT_TYPES_PATH.read_text(encoding="utf-8"))
    build_types = {
        int(build_id): int(build_type)
        for build_id, build_type in payload.get("buildTypes", {}).items()
    }
    return build_types, int(payload.get("spinalBuildingType", 2))


def payload_get_player_detail(player_id: int, server_id: int) -> bytes:
    return base.enc_int(1, int(player_id)) + base.enc_int(2, int(server_id))


def decode_attribute_data(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["type"] = int(f.value)
        elif f.no == 2 and f.wire == 2:
            out["value"] = base.as_utf8(f.value)
    return out


def decode_divine_build_data(buf: bytes) -> Dict[str, int]:
    out: Dict[str, int] = {}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["build_id"] = int(f.value)
        elif f.no == 2 and f.wire == 0:
            out["build_level"] = int(f.value)
    return out


def decode_player_detail_data(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {
        "playerBaseDataMsg": {},
        "playerAttributeDataList": [],
        "universe_level": None,
        "universe_puzzle_level": None,
        "divine_spinal_level": None,
        "levelDiagnostics": {
            "field20Present": False,
            "field24ListPresent": False,
            "spinalMappingHit": False,
        },
        "rawFieldLens": {},
    }
    try:
        divine_build_types, spinal_building_type = load_divine_insight_build_types()
    except (OSError, TypeError, ValueError, json.JSONDecodeError) as error:
        divine_build_types, spinal_building_type = {}, 2
        out["parseErrors"] = [f"divine insight mapping unavailable: {type(error).__name__}"]
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 2:
            player_base = base.decode_player_base(f.value)
            union_data_raw = player_base.pop("unionData_raw", None)
            if isinstance(union_data_raw, (bytes, bytearray)):
                player_base["unionData_raw_len"] = len(union_data_raw)
            out["playerBaseDataMsg"] = player_base
        elif f.no == 2 and f.wire == 2:
            attr = decode_attribute_data(f.value)
            if "type" in attr:
                out["playerAttributeDataList"].append(attr)
        elif f.no == 20 and f.wire == 0:
            out["universe_level"] = int(f.value)
            out["levelDiagnostics"]["field20Present"] = True
        elif f.no == 24 and f.wire == 2:
            out["levelDiagnostics"]["field24ListPresent"] = True
            build = decode_divine_build_data(f.value)
            build_id = build.get("build_id")
            if (
                build_id is not None
                and divine_build_types.get(build_id) == spinal_building_type
                and "build_level" in build
            ):
                out["divine_spinal_level"] = build["build_level"]
                out["levelDiagnostics"]["spinalMappingHit"] = True
        elif f.no == 29 and f.wire == 0:
            out["universe_puzzle_level"] = int(f.value)
        elif f.wire == 2:
            out["rawFieldLens"][str(f.no)] = out["rawFieldLens"].get(str(f.no), 0) + len(f.value)
        elif f.wire == 0:
            out["rawFieldLens"][str(f.no)] = f.value
    return out


def decode_get_player_detail_resp(buf: bytes) -> Dict[str, Any]:
    out: Dict[str, Any] = {"ret": None, "playerDetailDataMsg": {}}
    for f in base.read_fields(buf):
        if f.no == 1 and f.wire == 0:
            out["ret"] = int(f.value)
        elif f.no == 2 and f.wire == 2:
            out["playerDetailDataMsg"] = decode_player_detail_data(f.value)
    return out


def load_members(path: pathlib.Path) -> List[Dict[str, Any]]:
    data = json.loads(path.read_text(encoding="utf-8"))
    members = data.get("members", data if isinstance(data, list) else [])
    out = []
    for m in members:
        pid = m.get("playerId")
        sid = m.get("serverId")
        if pid and sid:
            out.append(m)
    return out


def parse_selected_types(s: str) -> Dict[str, int]:
    if not s:
        return dict(DEFAULT_SELECTED_TYPES)
    out: Dict[str, int] = {}
    for part in s.split(","):
        part = part.strip()
        if not part:
            continue
        if "=" not in part:
            raise ValueError("--selected-types 格式：增伤=203,减伤=204")
        name, val = part.split("=", 1)
        out[name.strip()] = int(val.strip(), 0)
    return out


def attr_map(attrs: List[Dict[str, Any]]) -> Dict[int, str]:
    mp: Dict[int, str] = {}
    for a in attrs:
        if "type" in a and a.get("value") is not None:
            mp[int(a["type"])] = str(a.get("value", ""))
    return mp


def fmt_percent_value(v: Any) -> str:
    if v is None or v == "":
        return ""
    try:
        n = int(str(v))
    except ValueError:
        return str(v)
    whole, fraction = divmod(abs(n), 10)
    return f"{'-' if n < 0 else ''}{whole}.{fraction}%"


def select_attribute_values(
    attrs: List[Dict[str, Any]],
    selected_types: Dict[str, int],
) -> Tuple[Dict[str, Optional[str]], Dict[str, Optional[str]]]:
    """返回显示值和原始值；原始整数类保留字符串，缺失为 None。"""
    amap = attr_map(attrs)
    selected_raw: Dict[str, Optional[str]] = {}
    selected: Dict[str, Optional[str]] = {}
    for label, attr_type in selected_types.items():
        if attr_type in RAW_VALUE_TYPES:
            value = amap.get(attr_type)
            if value == "":
                value = None
            selected_raw[label] = value
            selected[label] = value
        else:
            value = amap.get(attr_type, "")
            selected_raw[label] = value
            selected[label] = fmt_percent_value(value)
    return selected, selected_raw


async def ws_login(args: argparse.Namespace):
    login = load_game_login_material(base, args, pathlib.Path(args.login_json))
    player_id = int(args.login_player_id or login["playerId"])
    token = str(args.token or login["token"])
    ws_url = str(args.ws_url or login["wsAddress"])

    connect_kwargs: Dict[str, Any] = {
        "max_size": None,
        "ping_interval": None,
        "close_timeout": 2,
    }
    ws, login_rsp, raw_frames = await open_authenticated_websocket(
        base, args, ws_url=ws_url, player_id=player_id, token=token, language=args.language,
        login_timeout=args.login_timeout, ping=args.send_ping, ping_wait=args.ping_wait,
        connect_kwargs=connect_kwargs,
    )
    return ws, player_id, ws_url, login_rsp, raw_frames


async def request_detail(
    ws: Any,
    login_player_id: int,
    member: Dict[str, Any],
    timeout: float,
    raw_frames: List[Dict[str, Any]],
) -> Tuple[Optional[Dict[str, Any]], List[Tuple[int, int, int]]]:
    pid = int(member["playerId"])
    sid = int(member["serverId"])
    payload = payload_get_player_detail(pid, sid)
    await ws.send(base.build_packet(S_GET_PLAYER_DETAIL_DATA, login_player_id, payload))
    msg_id, rsp_payload, seen = await base.recv_until(ws, [R_GET_PLAYER_DETAIL_DATA], timeout, raw_frames)
    if msg_id != R_GET_PLAYER_DETAIL_DATA or rsp_payload is None:
        return None, seen
    return decode_get_player_detail_resp(rsp_payload), seen


async def run(args: argparse.Namespace) -> int:
    members_path = pathlib.Path(args.members_json)
    members = load_members(members_path)
    if args.limit:
        members = members[: args.limit]
    selected_types = parse_selected_types(args.selected_types)

    print(f"[1/4] 成员列表 OK：{len(members)} 人；selected={selected_types}")
    ws, login_player_id, ws_url, login_rsp, raw_frames = await ws_login(args)
    print(f"[2/4] 最近 WSS 认证通过：ret={login_rsp.get('ret')}（非持续在线状态）")

    results: List[Dict[str, Any]] = []
    try:
        for idx, m in enumerate(members, 1):
            name = str(m.get("name", ""))
            pid = str(m.get("playerId", ""))
            sid = str(m.get("serverId", ""))
            try:
                rsp, seen = await request_detail(ws, login_player_id, m, args.detail_timeout, raw_frames)
                if rsp is None:
                    selected, selected_raw = select_attribute_values([], selected_types)
                    row = {
                        "ok": False,
                        "error": f"timeout seen={seen[:10]}",
                        "member": m,
                        "selected": selected,
                        "selectedRaw": selected_raw,
                    }
                else:
                    detail = rsp.get("playerDetailDataMsg") or {}
                    attrs = detail.get("playerAttributeDataList") or []
                    selected, selected_raw = select_attribute_values(attrs, selected_types)
                    row = {
                        "ok": rsp.get("ret") == 0,
                        "ret": rsp.get("ret"),
                        "member": m,
                        "base": detail.get("playerBaseDataMsg") or {},
                        "attrs": attrs,
                        "selected": selected,
                        "selectedRaw": selected_raw,
                        "universe_level": detail.get("universe_level"),
                        "universe_puzzle_level": detail.get("universe_puzzle_level"),
                        "divine_spinal_level": detail.get("divine_spinal_level"),
                        "rawFieldLens": detail.get("rawFieldLens") or {},
                    }
                results.append(row)
                print(f"[3/4] {idx}/{len(members)} {name}({pid}/{sid}) ok={row.get('ok')}")
                if args.dump_all and idx == 1 and row.get("attrs"):
                    print("[DUMP first attrs]")
                    for a in row["attrs"]:
                        print(f"  type={a.get('type')} value={a.get('value')}")
            except Exception as e:
                selected, selected_raw = select_attribute_values([], selected_types)
                results.append({
                    "ok": False,
                    "error": f"{type(e).__name__}: {e}",
                    "member": m,
                    "selected": selected,
                    "selectedRaw": selected_raw,
                })
                print(f"[3/4] {idx}/{len(members)} {name} ERROR {type(e).__name__}: {e}")
            if args.sleep > 0:
                await asyncio.sleep(args.sleep)
    finally:
        record_runtime_stage(args, 'business', 'passed' if all(row.get('ok') for row in results) else 'failed')
        await close_game_websocket(ws, args)

    stamp = time.strftime("%Y%m%d_%H%M%S")
    out_json = OUT_DIR / f"direct_member_attrs_{stamp}.json"
    out_csv = OUT_DIR / f"direct_member_attrs_{stamp}.csv"
    stable_json = OUT_DIR / "shushan_member_attrs_selected_latest.json"
    stable_csv = OUT_DIR / "shushan_member_attrs_selected_latest.csv"
    OUT_DIR.mkdir(parents=True, exist_ok=True)

    artifact = {
        "createdAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "wsAddress": ws_url,
        "memberCount": len(results),
        "okCount": sum(1 for r in results if r.get("ok")),
        "loginDiagnostics": sanitize_diagnostics(getattr(args, '_login_diagnostics', None)),
        "selectedTypes": selected_types,
        "results": results,
    }
    text = json.dumps(artifact, ensure_ascii=False, indent=2)
    out_json.write_text(text, encoding="utf-8")
    stable_json.write_text(text, encoding="utf-8")

    fieldnames = [
        "rank_by_fight",
        "name",
        "server_text",
        "serverId",
        "fight_text",
        "fight_raw",
        "playerId",
        "ok",
        "ret",
    ] + list(selected_types.keys())
    with out_csv.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.DictWriter(f, fieldnames=fieldnames)
        w.writeheader()
        for r in results:
            m = r.get("member") or {}
            selected = r.get("selected") or {}
            row = {
                "rank_by_fight": m.get("rank_by_fight", ""),
                "name": m.get("name", ""),
                "server_text": m.get("server_text", ""),
                "serverId": m.get("serverId", ""),
                "fight_text": m.get("fight_text", ""),
                "fight_raw": m.get("fight_raw", ""),
                "playerId": m.get("playerId", ""),
                "ok": r.get("ok", False),
                "ret": r.get("ret", ""),
            }
            row.update({k: selected.get(k, "") for k in selected_types})
            w.writerow(row)
    stable_csv.write_bytes(out_csv.read_bytes())

    print(f"[4/4] 输出 JSON: {out_json}")
    print(f"[4/4] 输出 CSV : {out_csv}")
    print(f"[4/4] 稳定 CSV: {stable_csv}")
    print(f"[OK] okCount={artifact['okCount']} memberCount={artifact['memberCount']}")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--login-json", default=str(OUT_DIR / "player_login_variant_probe_20260720.secrets.json"))
    ap.add_argument("--members-json", default=str(OUT_DIR / "shushan_union_members_direct_latest.json"))
    ap.add_argument("--ws-url", default="")
    ap.add_argument('--login-diagnostics-file', default='')
    ap.add_argument("--login-player-id", type=int, default=0)
    ap.add_argument("--token", default="")
    ap.add_argument("--language", default="zh_cn")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--dump-all", action="store_true")
    ap.add_argument("--selected-types", default="")
    ap.add_argument("--login-timeout", type=float, default=10)
    ap.add_argument("--detail-timeout", type=float, default=10)
    ap.add_argument("--ping-wait", type=float, default=1)
    ap.add_argument("--send-ping", action="store_true", default=True)
    ap.add_argument("--no-send-ping", dest="send_ping", action="store_false")
    ap.add_argument("--sleep", type=float, default=0.08)
    args = ap.parse_args()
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
