#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""九幽争霸 第 2-4 周分组预测脚本。

分组假设（2026-12-16）：
1. 分组在下周开始前已锁定，用上一周采集快照 C(W) 作为输入：
   - 原神威：按快照 power（妖力）降序，循环分配到下周神威各组；
     每周神威组数 = 本周神威组数 + 1；第 4 周（目标周=4）整体后移一组
     （第 1 名去神威B，E组第一去神威A，依此类推）。
   - 精锐晋升 12 盟：按精锐周榜顺序（score 降序，同分 power 降序）取前 12，
     按周榜顺序循环分配，**独立从神威A起排**（第 1 → A，第 2 → B，第 3 → C …）。
   - 精锐未晋升者：按快照 overallRank 升序（同分 power 降序）循环分配到新精锐组；
     每周精锐组数 = 本周精锐组数 - 1。
2. 组内种子顺序按 power 降序。

兼容两种历史快照形态：
- A 形态（积分完整）：精锐周榜积分正常，前 12 名即晋升盟，可直接按周榜排序；
- B 形态（预占位）：12 个晋升盟在快照中 score==0 且 overallRank 出现重复占位，
  此时取这些 0 分精锐作为晋升盟，按 overallRank 升序（同分 power 降序）作近似排序
  （快照里丢了这 12 个盟的真实周榜积分，无法完全还原其周榜先后）。

用法：python predict_jiuyou_groups.py --data captures.json [--month 2026-12] [--backtest]
也支持只读的 jiuyou.sqlite3（jiuyou_captures.payload）。输出仅供参考。
"""

from __future__ import annotations

import argparse
import io
import json
import sqlite3
import sys
from collections import defaultdict
from contextlib import redirect_stdout
from pathlib import Path
from typing import Any

LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"


# ---------------------------------------------------------------------------
# 数据加载与规范化
# ---------------------------------------------------------------------------

def _to_int(value: Any, default: int | None = None) -> int | None:
    if value is None or value == "":
        return default
    try:
        return int(str(value))
    except (TypeError, ValueError):
        return default


def _to_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    return str(value).strip().lower() in ("true", "1", "yes")


def _normalize_capture(raw: dict[str, Any]) -> dict[str, Any] | None:
    c = dict(raw)
    c["eventMonth"] = str(c.get("eventMonth", "")).strip()
    c["weekIndex"] = _to_int(c.get("weekIndex"), 0) or 0
    c["resultWeekIndex"] = _to_int(c.get("resultWeekIndex"), 0) or 0
    c["zone"] = _to_int(c.get("zone"), 0) or 0
    c["half"] = str(c.get("half", "")).strip()
    c["status"] = str(c.get("status", "")).strip()
    c["hasSettledScores"] = _to_bool(c.get("hasSettledScores"))
    groups = c.get("groups")
    if not isinstance(groups, list):
        return None
    norm_groups = []
    for g in groups:
        if not isinstance(g, dict):
            continue
        alliances = []
        for a in g.get("alliances") or []:
            if not isinstance(a, dict):
                continue
            alliances.append({
                "unionId": str(a.get("unionId") or "").strip(),
                "name": str(a.get("name", "")),
                "leaderName": a.get("leaderName", ""),
                "power": _to_int(a.get("power"), 0) or 0,
                "score": _to_int(a.get("score")),
                "overallRank": _to_int(a.get("overallRank")),
                "seedRank": _to_int(a.get("seedRank")),
                "weeklyPoints": _to_int(a.get("weeklyPoints")),
                "finalRank": _to_int(a.get("finalRank")),
            })
        label = str(g.get("groupLabel", ""))
        tier = g.get("tier") or ("divine" if label.startswith("神威") else "elite")
        norm_groups.append({
            "gameType": _to_int(g.get("gameType"), 0),
            "groupId": _to_int(g.get("groupId"), 0),
            "groupLabel": label,
            "tier": "divine" if tier == "divine" else "elite",
            "alliances": alliances,
        })
    c["groups"] = norm_groups
    return c


def load_captures(data_path: str | Path) -> list[dict[str, Any]]:
    """支持导出的 JSON 列表，或包含 jiuyou_captures 表的 SQLite 数据库。"""
    path = Path(data_path)
    if not path.exists():
        raise FileNotFoundError(f"数据文件不存在: {path}")
    raw_captures: list[dict[str, Any]] = []
    if path.is_file() and path.suffix.lower() in (".db", ".sqlite", ".sqlite3"):
        con = sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True)
        try:
            rows = con.execute("select payload from jiuyou_captures").fetchall()
        finally:
            con.close()
        for (payload,) in rows:
            if isinstance(payload, (bytes, bytearray)):
                payload = payload.decode("utf-8")
            if not isinstance(payload, str):
                continue
            try:
                obj = json.loads(payload)
            except json.JSONDecodeError:
                continue
            if isinstance(obj, dict):
                raw_captures.append(obj)
    else:
        with path.open("r", encoding="utf-8-sig") as fh:
            data = json.load(fh)
        if isinstance(data, dict):
            data = data.get("captures") or data.get("rows") or data.get("data") or []
        raw_captures = [x for x in data if isinstance(x, dict)]

    captures = []
    for raw in raw_captures:
        c = _normalize_capture(raw)
        if c is None:
            continue
        if c["half"] not in ("upper", "lower") or not c["eventMonth"] or c["zone"] < 1:
            continue
        if c["status"] != "confirmed" or not c["hasSettledScores"]:
            continue
        if c["weekIndex"] < 1 or c["weekIndex"] > 4:
            continue
        captures.append(c)
    return captures


def index_snapshots(captures: list[dict[str, Any]]) -> dict[tuple[str, int, str, int], dict[str, Any]]:
    """(month, zone, half, weekIndex) -> 快照；同键若重复，优先取 resultWeekIndex 与 weekIndex 一致的。"""
    best: dict[tuple[str, int, str, int], tuple[tuple[int, int, str], dict[str, Any]]] = {}
    for c in captures:
        key = (c["eventMonth"], c["zone"], c["half"], c["weekIndex"])
        score_rank = (
            1 if c["resultWeekIndex"] == c["weekIndex"] else 0,
            len(c["groups"]),
            c.get("createdAt") or "",
        )
        prev = best.get(key)
        if prev is None or score_rank > prev[0]:
            best[key] = (score_rank, c)
    return {k: v[1] for k, v in best.items()}


# ---------------------------------------------------------------------------
# 快照工具
# ---------------------------------------------------------------------------

def _tier_groups(snapshot: dict[str, Any], tier: str) -> list[dict[str, Any]]:
    groups = [g for g in snapshot["groups"] if g["tier"] == tier]
    groups.sort(key=lambda g: g["groupLabel"])
    return groups


def _tier_teams(snapshot: dict[str, Any], tier: str) -> list[dict[str, Any]]:
    teams = []
    for g in _tier_groups(snapshot, tier):
        teams.extend(g["alliances"])
    return teams


def _label_prefix(snapshot: dict[str, Any], tier: str, fallback: str) -> str:
    for g in _tier_groups(snapshot, tier):
        label = g["groupLabel"]
        prefix = label.rstrip(LETTERS)
        if prefix and prefix != label:
            return prefix
    return fallback


def _power_key(a: dict[str, Any]) -> tuple[int, str]:
    # 同战力使用稳定的 ID 破平局，避免不同系统的语言排序造成差异。
    return -a["power"], a["unionId"]


def pick_promoted(snapshot: dict[str, Any]) -> tuple[list[dict[str, Any]], str]:
    """识别下周晋升神威的 12 个精锐，并返回其周榜顺序。

    返回 (promoted_list, mode)，mode 为 'board'（A 形态：积分完整）或
    'preslotted'（B 形态：快照中 12 个 0 分占位盟，排序为近似）。
    """
    elite = _tier_teams(snapshot, "elite")
    if len(elite) < 12 or any(a["score"] is None or a["score"] < 0 for a in elite):
        raise ValueError("精锐周榜积分不完整")
    zeros = [a for a in elite if a["score"] == 0]
    ranked = {a["overallRank"] for a in elite if a["score"] > 0}
    overlap = {a["overallRank"] for a in zeros if (a["overallRank"] or 0) > 0 and a["overallRank"] in ranked}
    if len(zeros) == len(overlap) == 12:
        return sorted(zeros, key=lambda a: a["overallRank"]), "preslotted"
    if overlap or len(elite) - len(zeros) < 12:
        raise ValueError("周榜占位数据不完整")
    return sorted(elite, key=lambda a: (-a["score"], _power_key(a)))[:12], "board"


def predict_next_grouping(
    snapshot: dict[str, Any],
    target_week: int | None = None,
) -> dict[str, Any]:
    """根据快照 C(W) 预测下一周（W+1）的分组。

    返回结构：
    {
      "meta": {...},
      "promoted": [{rank, unionId, name, power, score, overallRank, targetGroup}, ...],
      "groups": {"神威A": [{seed, unionId, name, power, source}, ...], "精锐A": [...], ...}
    }
    """
    week = snapshot["weekIndex"]
    target = target_week if target_week is not None else week + 1
    if snapshot["status"] != "confirmed" or not snapshot["hasSettledScores"] or snapshot["half"] not in ("upper", "lower"):
        raise ValueError("需要已确认且已结算的常规周快照")
    if week not in (1, 2, 3) or target != week + 1:
        raise ValueError("仅支持由常规周快照预测紧邻的下一周")

    month = snapshot["eventMonth"]
    zone = snapshot["zone"]
    half = snapshot["half"]
    divine = _tier_teams(snapshot, "divine")
    elite = _tier_teams(snapshot, "elite")
    if not divine or not elite:
        raise ValueError(f"快照缺少神威或精锐分组: {month} 区{zone} {half} 第{week}周")

    divine_groups_now = _tier_groups(snapshot, "divine")
    elite_groups_now = _tier_groups(snapshot, "elite")
    gd = len(divine_groups_now) + 1       # 下周神威组数
    ge = len(elite_groups_now) - 1        # 下周精锐组数
    teams = divine + elite
    if any(not a["unionId"] or a["power"] <= 0 for a in teams) or len({a["unionId"] for a in teams}) != len(teams):
        raise ValueError("快照存在重复妖盟或缺失战力")
    groups = snapshot["groups"]
    if any(not g["alliances"] or not g["groupLabel"] for g in groups) or len({g["groupLabel"] for g in groups}) != len(groups):
        raise ValueError("快照含空分组或重复分组")
    if gd != week + 2 or not 1 <= ge <= len(LETTERS):
        raise ValueError("组数异常")

    prefix_d = _label_prefix(snapshot, "divine", "神威")
    prefix_e = _label_prefix(snapshot, "elite", "精锐")
    if prefix_d == prefix_e:
        raise ValueError("神威与精锐组名前缀冲突")
    labels_d = [f"{prefix_d}{LETTERS[i]}" for i in range(gd)]
    labels_e = [f"{prefix_e}{LETTERS[i]}" for i in range(ge)]

    # 1) 精锐晋升 12 盟（周榜顺序）
    promoted, promo_mode = pick_promoted(snapshot)
    promoted_ids = {a["unionId"] for a in promoted}

    # 2) 分配容器
    assigned: dict[str, list[dict[str, Any]]] = {l: [] for l in labels_d + labels_e}

    # 2.1 原神威：战力降序循环；第 4 周整体后移一组
    offset_d = 1 if target == 4 else 0
    old_divine = sorted(divine, key=_power_key)
    for i, a in enumerate(old_divine):
        label = labels_d[(i + offset_d) % gd]
        assigned[label].append({
            "unionId": a["unionId"], "name": a["name"], "power": a["power"],
            "source": "原神威", "sourceRank": i + 1,
        })

    # 2.2 晋升 12 盟：周榜顺序循环，独立从神威A起排
    promoted_out = []
    for i, a in enumerate(promoted):
        label = labels_d[i % gd]
        assigned[label].append({
            "unionId": a["unionId"], "name": a["name"], "power": a["power"],
            "source": "精锐晋升", "sourceRank": i + 1,
        })
        promoted_out.append({
            "rank": i + 1,
            "unionId": a["unionId"],
            "name": a["name"],
            "power": a["power"],
            "score": a["score"],
            "overallRank": a["overallRank"],
            "targetGroup": label,
        })

    # 2.3 精锐未晋升者：overallRank 升序（同分战力降序）循环
    remaining_elite = [a for a in elite if a["unionId"] not in promoted_ids]
    if len(remaining_elite) < ge or any((a["overallRank"] or 0) < 1 for a in remaining_elite):
        raise ValueError("未晋升精锐人数不足或排名缺失")
    remaining_elite.sort(key=lambda a: (a["overallRank"], _power_key(a)))
    for i, a in enumerate(remaining_elite):
        label = labels_e[i % ge]
        assigned[label].append({
            "unionId": a["unionId"], "name": a["name"], "power": a["power"],
            "source": "原精锐", "sourceRank": i + 1,
        })

    # 3) 组内按战力降序给种子，输出紧凑结构
    groups_out = {}
    for label in labels_d + labels_e:
        members = sorted(assigned[label], key=_power_key)
        groups_out[label] = [
            {
                "seed": idx + 1,
                "unionId": m["unionId"],
                "name": m["name"],
                "power": m["power"],
                "source": m["source"],
                "sourceRank": m["sourceRank"],
            }
            for idx, m in enumerate(members)
        ]

    return {
        "meta": {
            "month": month,
            "zone": zone,
            "half": half,
            "fromWeek": week,
            "targetWeek": target,
            "divineGroups": gd,
            "eliteGroups": ge,
            "promotionMode": promo_mode,
            "divineOffset": offset_d,
        },
        "promoted": promoted_out,
        "groups": groups_out,
    }


# ---------------------------------------------------------------------------
# 回测
# ---------------------------------------------------------------------------

def backtest(
    snapshots: dict[tuple[str, int, str, int], dict[str, Any]],
) -> dict[str, Any]:
    """对历史所有可回测转移 W -> W+1 做验证，按组件统计命中率。"""
    rows = []
    skipped = []
    totals = defaultdict(lambda: [0, 0])  # name -> [hit, total]
    for (month, zone, half, wk), cW in sorted(snapshots.items()):
        if wk >= 4:
            continue
        cN = snapshots.get((month, zone, half, wk + 1))
        if cN is None:
            continue
        try:
            pred = predict_next_grouping(cW)
        except ValueError as exc:
            skipped.append({"month": month, "zone": zone, "half": half, "fromWeek": wk, "reason": str(exc)})
            continue
        # 实际目标分组
        actual: dict[str, str] = {}
        for g in cN["groups"]:
            for a in g["alliances"]:
                actual[a["unionId"]] = g["groupLabel"]
        pred_group: dict[str, str] = {}
        for label, members in pred["groups"].items():
            for m in members:
                pred_group[m["unionId"]] = label

        actual_divine_labels = {g["groupLabel"] for g in cN["groups"] if g["tier"] == "divine"}
        cur_div_ids = {a["unionId"] for a in _tier_teams(cW, "divine")}
        cur_elite_ids = {a["unionId"] for a in _tier_teams(cW, "elite")}

        # 组件 1：原神威（快照中神威且下周仍在神威）
        old_div = [u for u in cur_div_ids if actual.get(u) in actual_divine_labels]
        hit_old = sum(1 for u in old_div if pred_group.get(u) == actual.get(u))

        # 组件 2：晋升 12 盟（快照中精锐、下周实际进入神威的盟）
        promoted_actual = [u for u in cur_elite_ids if actual.get(u) in actual_divine_labels]
        hit_prom = sum(1 for u in promoted_actual if pred_group.get(u) == actual.get(u))

        # 组件 3：精锐未晋升者
        promoted_actual_set = set(promoted_actual)
        elite_actual = [u for u in cur_elite_ids if u not in promoted_actual_set]
        hit_elite = sum(1 for u in elite_actual if pred_group.get(u) == actual.get(u))

        row = {
            "month": month, "zone": zone, "half": half, "fromWeek": wk, "targetWeek": wk + 1,
            "promotionMode": pred["meta"]["promotionMode"],
            "divineGroups": pred["meta"]["divineGroups"],
            "oldDivine": [hit_old, len(old_div)],
            "promoted": [hit_prom, len(promoted_actual)],
            "elite": [hit_elite, len(elite_actual)],
            "overall": [hit_old + hit_prom + hit_elite, len(old_div) + len(promoted_actual) + len(elite_actual)],
        }
        rows.append(row)
        for name in ("oldDivine", "promoted", "elite", "overall"):
            totals[name][0] += row[name][0]
            totals[name][1] += row[name][1]
            # 按晋升形态分桶
            key = f"{name}:{row['promotionMode']}"
            totals[key][0] += row[name][0]
            totals[key][1] += row[name][1]

    return {"rows": rows, "skipped": skipped, "totals": {k: {"hit": v[0], "total": v[1]} for k, v in totals.items()}}


def _fmt_power(power: int) -> str:
    if power >= 10**12:
        return f"{power / 10**12:.2f}万亿"
    return f"{power / 10**8:.2f}亿" if power >= 10**8 else str(power)


def print_prediction(pred: dict[str, Any]) -> None:
    meta = pred["meta"]
    half_cn = {"upper": "上半区", "lower": "下半区"}.get(meta["half"], meta["half"])
    print(f"======== {meta['month']} 区{meta['zone']} {half_cn} 第{meta['targetWeek']}周分组预测 ========")
    print(f"输入快照: 第{meta['fromWeek']}周采集 | 晋升识别: {meta['promotionMode']} | "
          f"神威{meta['divineGroups']}组 / 精锐{meta['eliteGroups']}组"
          + (" | 第4周神威整体后移1组" if meta["divineOffset"] else ""))
    if meta["promotionMode"] == "preslotted":
        print("注: 快照中晋升盟积分为 0（周榜积分未落库），其周榜先后按 overallRank 占位名次近似，排序仅供参考")
    if meta["fromWeek"] == 1:
        print("注: 首周排名可能受上月结算影响。")
    print("-- 预计晋升顺序 --")
    for p in pred["promoted"]:
        print(f"  #{p['rank']:2d} {p['name']}  {p['score']}分  {_fmt_power(p['power'])}  -> {p['targetGroup']}")
    print("-- 预测分组（组内按战力排种子） --")
    for label, members in pred["groups"].items():
        print(f"  {label}（{len(members)}盟）")
        for m in members:
            print(f"    {m['seed']:2d}. {m['name']}  {_fmt_power(m['power'])}  [{m['source']}#{m['sourceRank']}]")


def print_backtest(result: dict[str, Any], detail: bool = False) -> None:
    rows = result["rows"]
    print(f"有效转移: {len(rows)}，跳过: {len(result['skipped'])}")
    if detail:
        for item in result["skipped"]:
            print(f"  跳过 {item['month']} 区{item['zone']} {item['half']} 第{item['fromWeek']}周: {item['reason']}")
    header = f"{'月份':7s} {'区服':4s} {'半区':5s} {'周次':7s} {'形态':10s} {'神威G':5s} {'原神威':9s} {'晋升12':8s} {'精锐':8s} {'合计':8s}"
    print(header)
    for r in rows:
        half_cn = {"upper": "上", "lower": "下"}.get(r["half"], r["half"])
        ok_all = r["overall"][0] == r["overall"][1]
        print(f"{r['month']:7s} {r['zone']:<4d} {half_cn:5s} {r['fromWeek']}->{r['targetWeek']:<5d} {r['promotionMode']:10s} "
              f"{r['divineGroups']:<5d} {r['oldDivine'][0]:>3d}/{r['oldDivine'][1]:<4d} {r['promoted'][0]:>3d}/{r['promoted'][1]:<3d} "
              f"{r['elite'][0]:>3d}/{r['elite'][1]:<4d} {r['overall'][0]:>3d}/{r['overall'][1]:<4d}"
              + ("" if ok_all else "  ≠"))
    print("\n== 汇总 ==")
    t = result["totals"]
    for name in ("oldDivine", "promoted", "elite", "overall"):
        if name not in t:
            continue
        total = t[name]["total"]
        pct = t[name]["hit"] / total * 100 if total else 0
        print(f"  {name:10s} {t[name]['hit']:5d}/{total:<5d} {pct:6.1f}%")
    for name in ("promoted", "overall"):
        for mode in ("board", "preslotted"):
            key = f"{name}:{mode}"
            if key in t and t[key]["total"]:
                total = t[key]["total"]
                print(f"  {key:20s} {t[key]['hit']:5d}/{total:<5d} {t[key]['hit'] / total * 100:6.1f}%")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="九幽争霸第2-4周分组预测与回测")
    parser.add_argument("--data", required=True, help="本地导出的 JSON 或只读 SQLite 文件")
    parser.add_argument("--month", help="月份，如 2026-12")
    parser.add_argument("--zone", type=int, help="战区编号")
    parser.add_argument("--half", choices=["upper", "lower"], help="半区")
    parser.add_argument("--from-week", type=int, choices=[1, 2, 3], help="指定历史来源周，缺省取最新已结算周")
    parser.add_argument("--all", action="store_true", help="预测全部所选半区（默认）")
    parser.add_argument("--backtest", action="store_true", help="回测相邻两周")
    parser.add_argument("--detail", action="store_true", help="回测时列出被跳过的快照及原因")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    parser.add_argument("--out", type=Path, help="另存为文本或 JSON")
    args = parser.parse_args(argv)
    if args.out and args.out.resolve() == Path(args.data).resolve():
        parser.error("输出文件不能覆盖输入快照")
    if args.backtest and args.from_week is not None:
        parser.error("回测比较所有相邻周，不接受 --from-week")
    captures = [
        c for c in load_captures(args.data)
        if (not args.month or c["eventMonth"] == args.month)
        and (args.zone is None or c["zone"] == args.zone)
        and (not args.half or c["half"] == args.half)
    ]
    snapshots = index_snapshots(captures)
    output = io.StringIO()
    failures = 0
    if args.backtest:
        payload = backtest(snapshots)
        with redirect_stdout(output):
            print_backtest(payload, detail=args.detail)
    else:
        latest = {}
        for key, capture in sorted(snapshots.items()):
            if args.from_week is None or key[3] == args.from_week:
                latest[key[:3]] = capture
        predictions = []
        for capture in latest.values():
            if capture["weekIndex"] == 4:
                continue  # 常规赛已结束，不能退回较早的一周给出过期预测
            try:
                predictions.append(predict_next_grouping(capture))
            except ValueError as exc:
                failures += 1
                print(f"跳过 {capture['eventMonth']} 区{capture['zone']} {capture['half']}: {exc}", file=sys.stderr)
        if not predictions:
            print("没有可预测的快照，请核对筛选、赛季是否结束和快照完整性", file=sys.stderr)
            return 2
        payload = predictions[0] if len(predictions) == 1 else predictions
        with redirect_stdout(output):
            for pred in predictions:
                print_prediction(pred)
    as_json = args.json or (args.out and args.out.suffix.lower() == ".json")
    text = json.dumps(payload, ensure_ascii=False, indent=2) + "\n" if as_json else output.getvalue()
    if args.out:
        args.out.write_text(text, encoding="utf-8")
    else:
        sys.stdout.write(text)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())
