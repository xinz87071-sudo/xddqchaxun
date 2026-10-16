# -*- coding: utf-8 -*-
"""按九幽分组中的 unionId 批量拉取 209503 并汇总妖盟妖力。

登录入口优先使用 ``--account-id``（私密账号池 -> 渠道 SDK -> 登录材料），
也支持用 ``--login-json`` 复现已有登录材料。脚本只把汇总结果写到
``runtime/outputs``，不会把 token、openId 或 app_pst 写入输出。
"""
from __future__ import annotations

import argparse
import asyncio
import importlib.util
import json
import pathlib
import sys
import time
from typing import Any, Dict, List, Tuple
from login_diagnostics import record_runtime_stage, sanitize_diagnostics


try:
    sys.stdout.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
    sys.stderr.reconfigure(encoding="utf-8")  # type: ignore[attr-defined]
except Exception:
    pass


# This file lives in runtime/scripts, so all paths remain valid after copying the
# runtime directory to another installation. Do not depend on the source tree's
# outputs/jiuyou_template_build directory.
ROOT = pathlib.Path(__file__).resolve().parents[1]
SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
HOLY_SCRIPT = SCRIPT_DIR / "direct_holyland_union_list_ws.py"
OUT_DIR = ROOT / "outputs"


def _load_module(name: str, path: pathlib.Path):
    if not path.is_file():
        raise RuntimeError(f"九幽主脚本不存在：{path}")
    spec = importlib.util.spec_from_file_location(name, path)
    if spec is None or spec.loader is None:
        raise RuntimeError(f"无法加载九幽主脚本：{path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


holy = _load_module("direct_holyland_union_list_ws_for_power", HOLY_SCRIPT)


def _intval(value: Any, default: int = 0) -> int:
    try:
        return int(value)
    except Exception:
        return default


def load_union_targets(paths: List[Tuple[str, pathlib.Path]]) -> List[Dict[str, Any]]:
    """Load, de-duplicate, and deterministically order union targets.

    A union can occur in both upper/lower inputs or in more than one group. The
    first descriptive row is retained while all observed halves/groups are
    merged. Sorting follows half, game type, group, and rank.
    """
    by_id: Dict[int, Dict[str, Any]] = {}
    for half, path in paths:
        data = json.loads(path.read_text(encoding="utf-8"))
        rows = data.get("groupUnionRows") or []
        for row in rows:
            union_id = _intval(row.get("unionId"), 0)
            if not union_id:
                continue
            if union_id not in by_id:
                by_id[union_id] = {
                    "unionId": union_id,
                    "union_name": row.get("union_name") or row.get("unionName") or "",
                    "serverId": _intval(row.get("serverId"), 0) or "",
                    "halves": [],
                    "groups": [],
                    "_sort": [],
                }
            target = by_id[union_id]
            if half not in target["halves"]:
                target["halves"].append(half)
            group_key = f"{_intval(row.get('gameType'))}/{_intval(row.get('groupId'))}"
            if group_key not in target["groups"]:
                target["groups"].append(group_key)
            half_order = 0 if half == "上半区" else 1
            target["_sort"].append(
                (
                    half_order,
                    _intval(row.get("gameType")),
                    _intval(row.get("groupId")),
                    _intval(row.get("group_rank"), 999),
                )
            )

    targets = list(by_id.values())
    targets.sort(key=lambda target: min(target["_sort"]) if target["_sort"] else (9, 9, 999999, 999))
    for target in targets:
        target.pop("_sort", None)
    return targets


async def connect(args: argparse.Namespace):
    raw_frames: List[Dict[str, Any]] = []
    ws, player_id, _ws_url, _login_rsp, raw_frames = await holy.ws_connect_and_login(args)
    return ws, player_id, raw_frames


async def collect(args: argparse.Namespace) -> Dict[str, Any]:
    args.record_account_diagnostics = bool(getattr(args, 'account_id', ''))
    targets = load_union_targets(
        [
            ("上半区", pathlib.Path(args.upper_json)),
            ("下半区", pathlib.Path(args.lower_json)),
        ]
    )
    print(f"[1/3] 待汇总妖盟：{len(targets)}")

    ws, player_id, raw_frames = await connect(args)
    print("[2/3] WSS 已登录，开始请求 209503")

    out: List[Dict[str, Any]] = []
    ok_count = 0
    try:
        for index, target in enumerate(targets, 1):
            last_error = ""
            response: Dict[str, Any] = {"ret": None, "joinMemberList": []}
            total_attempts = max(1, int(args.ret_retries) + 1)
            for attempt in range(1, total_attempts + 1):
                try:
                    response = await holy.request_member_list(
                        ws,
                        player_id,
                        int(target["unionId"]),
                        args.timeout,
                        raw_frames,
                    )
                    if response.get("ret") == 0:
                        last_error = ""
                        break
                    last_error = f"ret={response.get('ret')}"
                except Exception as exc:  # reconnect once, then record the failure
                    last_error = f"{type(exc).__name__}: {exc}"
                    response = {"ret": None, "joinMemberList": []}

                if attempt < total_attempts:
                    # ret=30 在高频批量请求时偶发。主脚本的进程内登录材料缓存
                    # 使这里的重连只重建 WSS，不会再次触发渠道 SDK 登录。
                    try:
                        await ws.close()
                    except Exception:
                        pass
                    record_runtime_stage(args, 'connection', 'closed')
                    holy.persist_login_evidence(args)
                    await asyncio.sleep(args.retry_sleep)
                    ws, player_id, raw_frames = await connect(args)

            power = 0
            member_count = 0
            if response.get("ret") == 0:
                members = response.get("joinMemberList") or []
                member_count = len(members)
                for member in members:
                    value = holy.base.fight_to_int(member.get("fightValue"))
                    if value is not None:
                        power += value
                ok_count += 1

            out.append(
                {
                    "unionId": target["unionId"],
                    "union_name": target["union_name"],
                    "serverId": target["serverId"],
                    "halves": target["halves"],
                    "groups": target["groups"],
                    "ret": response.get("ret"),
                    "memberCount": member_count,
                    "power": power if response.get("ret") == 0 else None,
                    "power_text": holy.base.fmt_fight(power) if response.get("ret") == 0 else "",
                    "error": last_error,
                }
            )
            if index == 1 or index == len(targets) or index % args.progress_every == 0:
                print(
                    f"      {index}/{len(targets)} ok={ok_count} "
                    f"{target['union_name']} power={out[-1]['power_text'] or '-'}"
                )
            if args.sleep > 0:
                await asyncio.sleep(args.sleep)
    finally:
        try:
            await ws.close()
        except Exception:
            pass
        record_runtime_stage(args, 'business', 'passed' if ok_count == len(targets) else 'failed')
        record_runtime_stage(args, 'connection', 'closed')
        holy.persist_login_evidence(args)

    return {
        "createdAt": time.strftime("%Y-%m-%d %H:%M:%S"),
        "source": "S_HOLY_LAND_UNION_GET_MEMBER_LIST sum(fightValue)",
        "playerId": player_id,
        "unionCount": len(out),
        "okCount": ok_count,
        "loginDiagnostics": sanitize_diagnostics(getattr(args, '_login_diagnostics', None)),
        "inputs": {
            "upper": str(pathlib.Path(args.upper_json)),
            "lower": str(pathlib.Path(args.lower_json)),
        },
        "unions": out,
    }


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="九幽妖盟妖力汇总")
    # The shared helper provides the required --account-id/--login-json source
    # group, SDK refresh overrides, and the explicit server probe options.
    holy.add_login_source_arguments(parser)
    parser.add_argument("--upper-json", required=True)
    parser.add_argument("--lower-json", required=True)
    parser.add_argument("--out-json", default="")
    parser.add_argument("--language", default="zh_cn")
    parser.add_argument("--login-timeout", type=float, default=10)
    parser.add_argument("--timeout", type=float, default=15)
    parser.add_argument("--ping-wait", type=float, default=1)
    parser.add_argument("--send-ping", action="store_true", default=True)
    parser.add_argument("--no-send-ping", dest="send_ping", action="store_false")
    parser.add_argument("--sleep", type=float, default=0.03)
    parser.add_argument("--reconnect-sleep", type=float, default=0.5)
    parser.add_argument("--retry-sleep", type=float, default=0.8)
    parser.add_argument("--ret-retries", type=int, default=2)
    parser.add_argument("--progress-every", type=int, default=10)
    # Compatibility with direct_holyland_union_list_ws.ws_connect_and_login.
    parser.add_argument("--ws-url", default="")
    parser.add_argument("--login-player-id", type=int, default=0)
    return parser


def main() -> int:
    args = build_arg_parser().parse_args()
    if not args.out_json:
        args.out_json = str(OUT_DIR / f"jiuyou_union_power_sum_{time.strftime('%Y%m%d_%H%M%S')}.json")
    output_path = pathlib.Path(args.out_json)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    try:
        artifact = asyncio.run(collect(args))
    except KeyboardInterrupt:
        return 130
    output_path.write_text(json.dumps(artifact, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[3/3] 输出 OK：{output_path} unionCount={artifact['unionCount']} okCount={artifact['okCount']}")
    return 0 if artifact["okCount"] == artifact["unionCount"] else 2


if __name__ == "__main__":
    raise SystemExit(main())
