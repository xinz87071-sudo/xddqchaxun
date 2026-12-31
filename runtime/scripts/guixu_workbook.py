# -*- coding: utf-8 -*-
"""Build the Guixu summary, level comparison and 16 detail sheets for one job."""
from __future__ import annotations

import re
from pathlib import Path
from typing import Any

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter

from guixu_levels import GUIXU_REALMS, guixu_realm_type, infer_guixu_level


EXPECTED_ALLIANCE_COUNT = 16
ALLIANCES_PER_BLOCK = 8
# Soft tints follow the battlefield realm, not rank, fight power or member count.
REALM_COLORS = {
    "炼气": "F4F5F5", "筑基": "E9E5DE", "金丹": "F1EDDF", "元婴": "E5E8EE",
    "化神": "E0EAE7", "炼虚": "EEEAF0", "合体": "F2E7DB", "大乘": "DFEAF1",
    "真仙": "E1EBDD", "天仙": "E9E3ED", "玄仙": "DCE9E9", "金仙": "F0EAD7",
    "仙君": "EDE1E1", "仙王": "DFE4EF", "仙帝": "E9E5DA", "仙尊": "E4DFE8",
}
SUMMARY_HEADERS = ["排名", "妖盟名", "unionId", "成员数", "总战力(Σ成员战力)", "平均战力"]
# Keep every established member column in the same position; new optional
# fields are appended so existing Excel workflows remain compatible.
MEMBER_HEADERS = [
    "playerId", "昵称", "战力", "经验", "复活丹数量", "复活次数", "免费复活", "圣兽等级",
    "功勋", "职位", "指挥官", "区服", "地区", "季经验", "分身战力", "归墟等级",
]


class WorkbookDataError(ValueError):
    pass


def _exact_nonnegative_int(value: Any, *, field: str) -> int:
    if isinstance(value, bool):
        raise WorkbookDataError(f"{field} must be an integer")
    if isinstance(value, int):
        parsed = value
    else:
        text = str(value or "").strip()
        if not re.fullmatch(r"[0-9]+", text):
            raise WorkbookDataError(f"{field} must be an integer")
        parsed = int(text)
    if parsed < 0:
        raise WorkbookDataError(f"{field} must be nonnegative")
    return parsed


def _exact_positive_int(value: Any, *, field: str) -> int:
    parsed = _exact_nonnegative_int(value, field=field)
    if parsed == 0:
        raise WorkbookDataError(f"{field} must be positive")
    return parsed


def _optional_int(value: Any, *, field: str) -> int | None:
    if value is None or value == "":
        return None
    return _exact_nonnegative_int(value, field=field)


def _excel_exact_integer(value: int) -> int | str:
    """Avoid Excel's 15-digit numeric precision limit without float conversion."""
    return value if len(str(abs(value))) <= 15 else str(value)


def _sheet_name(
    rank: int,
    name: str,
    union_id: int,
    used: set[str],
    duplicate_names: set[str],
) -> str:
    clean = re.sub(r"[:\\/?*\[\]]", "_", str(name).strip()) or "妖盟"
    uid_suffix = f"-{union_id}" if name in duplicate_names else ""
    full = f"{rank:02d}-{clean}{uid_suffix}"
    if len(full) > 31:
        full = f"{rank:02d}-{clean[:max(1, 31 - len(uid_suffix) - 3)]}{uid_suffix}"
    base = full
    candidate = base
    suffix = 1
    while candidate in used:
        tail = f"-{union_id}-{suffix}"
        candidate = f"{base[:31-len(tail)]}{tail}"
        suffix += 1
    used.add(candidate)
    return candidate


def normalize_alliances(alliances: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not isinstance(alliances, list) or len(alliances) != EXPECTED_ALLIANCE_COUNT:
        raise WorkbookDataError("工作簿需要完整 16 个妖盟")

    normalized: list[dict[str, Any]] = []
    union_ids: set[int] = set()
    player_ids: set[int] = set()
    for raw in alliances:
        if not isinstance(raw, dict):
            raise WorkbookDataError("妖盟数据格式无效")
        union_id = _exact_positive_int(raw.get("unionId"), field="unionId")
        name = str(raw.get("name") or "").strip()
        if not name:
            raise WorkbookDataError("妖盟名称为空")
        if union_id in union_ids:
            raise WorkbookDataError("妖盟 unionId 重复")
        union_ids.add(union_id)
        members = raw.get("members")
        if not isinstance(members, list) or not members:
            raise WorkbookDataError("妖盟成员列表为空")

        normalized_members: list[dict[str, Any]] = []
        for member in members:
            if not isinstance(member, dict):
                raise WorkbookDataError("成员数据格式无效")
            player_id = _exact_positive_int(member.get("playerId"), field="playerId")
            if player_id in player_ids:
                raise WorkbookDataError("成员 playerId 跨妖盟重复")
            player_ids.add(player_id)
            nick_name = str(member.get("nickName") or "").strip()
            if not nick_name:
                raise WorkbookDataError("成员昵称为空")
            fight_value = _exact_nonnegative_int(member.get("fightValue"), field="fightValue")
            normalized_member = dict(member)
            normalized_member.update({
                "playerId": player_id,
                "nickName": nick_name,
                "fightValue": fight_value,
            })
            for field in (
                "exp", "reviveItemNum", "reviveCount", "freeReviveCount", "petLv", "exploit",
                "position", "isCommander", "serverId", "seasonExp",
            ):
                normalized_member[field] = _optional_int(member.get(field), field=field)
            powers = member.get("bodyFightValues")
            if powers is None:
                normalized_member["bodyFightValues"] = []
            elif isinstance(powers, list):
                exact_powers: list[str] = []
                for power in powers:
                    exact_powers.append(str(_exact_nonnegative_int(power, field="bodyFightValue")))
                normalized_member["bodyFightValues"] = exact_powers
            else:
                raise WorkbookDataError("分身战力列表格式无效")
            normalized_members.append(normalized_member)

        normalized.append({
            "unionId": union_id,
            "name": name,
            "members": normalized_members,
        })
    return normalized


def summarize_alliances(alliances: list[dict[str, Any]]) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for alliance in normalize_alliances(alliances):
        members = alliance["members"]
        total_power = sum(member["fightValue"] for member in members)
        rows.append({
            "unionId": alliance["unionId"],
            "name": alliance["name"],
            "memberCount": len(members),
            "totalPower": total_power,
            "members": members,
        })
    rows.sort(key=lambda row: (-row["totalPower"], row["unionId"]))
    for rank, row in enumerate(rows, 1):
        row["rank"] = rank
    return rows


def _member_sheet_row(member: dict[str, Any], level_model: int | None) -> list[Any]:
    powers = member.get("bodyFightValues") or []
    return [
        str(member["playerId"]),
        member["nickName"],
        _excel_exact_integer(member["fightValue"]),
        _excel_exact_integer(member["exp"]) if member.get("exp") is not None else None,
        _excel_exact_integer(member["reviveItemNum"]) if member.get("reviveItemNum") is not None else None,
        _excel_exact_integer(member["reviveCount"]) if member.get("reviveCount") is not None else None,
        _excel_exact_integer(member["freeReviveCount"]) if member.get("freeReviveCount") is not None else None,
        _excel_exact_integer(member["petLv"]) if member.get("petLv") is not None else None,
        _excel_exact_integer(member["exploit"]) if member.get("exploit") is not None else None,
        _excel_exact_integer(member["position"]) if member.get("position") is not None else None,
        _excel_exact_integer(member["isCommander"]) if member.get("isCommander") is not None else None,
        str(member["serverId"]) if member.get("serverId") is not None else None,
        member.get("region"),
        _excel_exact_integer(member["seasonExp"]) if member.get("seasonExp") is not None else None,
        ", ".join(powers) if powers else None,
        infer_guixu_level(member["exp"], model=level_model),
    ]


def _add_level_sheet(workbook: Workbook, groups: list[tuple[str, list[tuple[str, int | None]]]]) -> None:
    """Show eight side-by-side rosters per block, using the exact levels from the detail sheets."""
    sheet = workbook.create_sheet("等级表", index=1)
    sheet.sheet_properties.tabColor = "859993"
    sheet.sheet_view.showGridLines = False
    sheet.sheet_view.zoomScale = 85
    sheet.sheet_format.defaultRowHeight = 19
    centered = Alignment(horizontal="center", vertical="center", shrink_to_fit=True)
    divider = Border(right=Side(style="thin", color="98A3A6"))
    heading_font = Font(name="微软雅黑", size=11, bold=True, color="FFFFFF")
    member_font = Font(name="微软雅黑", size=10, color="252D30")
    number_font = Font(name="Calibri", size=11, color="252D30")
    fills = {i: PatternFill("solid", fgColor=REALM_COLORS[name])
             for i, (_, name) in enumerate(GUIXU_REALMS, 1)}
    header = PatternFill("solid", fgColor="485355")
    neutral = PatternFill("solid", fgColor="F2F4F4")

    def banner(row, col, width, text, fill, font):
        sheet.merge_cells(start_row=row, start_column=col, end_row=row, end_column=col+width-1)
        cell = sheet.cell(row, col, text)
        cell.data_type = "s"
        cell.fill, cell.font, cell.alignment = fill, font, centered

    # A compact key for the realms actually present. Never pin the first
    # eight alliance names above the second block.
    present = {guixu_realm_type(level) for _, members in groups for _, level in members}
    legend = []
    for realm in sorted(present - {None}, reverse=True):
        minimum, name = GUIXU_REALMS[realm-1]
        maximum = GUIXU_REALMS[realm][0]-1 if realm < len(GUIXU_REALMS) else 2000
        legend.append((f"{name}   {minimum}–{maximum} 级", fills[realm]))
    if None in present:
        legend.append(("等级未知留空", neutral))
    # Balance lines (e.g. 5 + 4 rather than 8 + 1 with one oversized label).
    lines = (len(legend) + ALLIANCES_PER_BLOCK - 1) // ALLIANCES_PER_BLOCK
    top = 1
    for line_number in range(lines):
        line = legend[line_number * len(legend) // lines:(line_number + 1) * len(legend) // lines]
        sheet.row_dimensions[top].height = 23
        for i, (label, fill) in enumerate(line):
            first = round(i * ALLIANCES_PER_BLOCK / len(line))
            stop = round((i + 1) * ALLIANCES_PER_BLOCK / len(line))
            banner(top, 1 + 2 * first, 2 * (stop - first), label, fill, member_font)
        top += 1
    sheet.freeze_panes = f"A{top}"

    for i in range(ALLIANCES_PER_BLOCK):
        sheet.column_dimensions[get_column_letter(2*i+1)].width = 18
        sheet.column_dimensions[get_column_letter(2*i+2)].width = 7

    for offset in range(0, len(groups), ALLIANCES_PER_BLOCK):
        block = groups[offset:offset+ALLIANCES_PER_BLOCK]
        height = max(len(members) for _, members in block)
        sheet.row_dimensions[top].height = 25
        for i, (name, members) in enumerate(block):
            col = 2*i+1
            banner(top, col, 2, f"{offset+i+1:02d}  ·  {name}", header, heading_font)
            # Stable sort preserves the detail sheet's exact power / ID order on ties.
            ordered = sorted(members, key=lambda entry: entry[1] or 0, reverse=True)
            for row, (nickname, level) in enumerate(ordered, top+1):
                nick = sheet.cell(row, col, nickname)
                nick.data_type = "s"  # Preserve numeric-looking and formula-like names as literal text.
                nick.font, nick.alignment = member_font, centered
                number = sheet.cell(row, col+1, level)
                number.font, number.alignment = number_font, centered
                realm = guixu_realm_type(level)
                if realm is not None:
                    nick.fill = number.fill = fills[realm]
            if i < len(block)-1:
                for row in range(top+1, top+height+1):
                    sheet.cell(row, col+1).border = divider
        top += height+2
        if offset+len(block) < len(groups):
            sheet.row_dimensions[top-1].height = 10


def build_workbook(
    path: str | Path, alliances: list[dict[str, Any]], *, level_model: int | None = None
) -> list[dict[str, Any]]:
    """Create a summary, level comparison and detail sheets; return exact summaries."""
    normalized = normalize_alliances(alliances)
    summaries = summarize_alliances(normalized)
    by_union = {alliance["unionId"]: alliance for alliance in normalized}

    workbook = Workbook()
    workbook.properties.title = "归墟战场 16 妖盟成员明细"
    workbook.properties.subject = "单次登录、单一实时 groupId 的 WarSeason 采集结果"
    header_font = Font(bold=True)
    header_fill = PatternFill("solid", fgColor="D9E1F2")

    summary = workbook.active
    summary.title = "汇总"
    summary.append(SUMMARY_HEADERS)
    for summary_row in summaries:
        count = summary_row["memberCount"]
        summary.append([
            summary_row["rank"],
            summary_row["name"],
            str(summary_row["unionId"]),
            count,
            _excel_exact_integer(summary_row["totalPower"]),
            _excel_exact_integer(summary_row["totalPower"] // count),
        ])
    for cell in summary[1]:
        cell.font = header_font
        cell.fill = header_fill
    summary.freeze_panes = "A2"
    for column, width in {"A": 9, "B": 24, "C": 16, "D": 12, "E": 22, "F": 16}.items():
        summary.column_dimensions[column].width = width
    for row in summary.iter_rows():
        for cell in row:
            if isinstance(cell.value, str):
                cell.data_type = "s"

    used_sheet_names = {summary.title}
    alliance_name_counts: dict[str, int] = {}
    for alliance in normalized:
        alliance_name_counts[alliance["name"]] = alliance_name_counts.get(alliance["name"], 0) + 1
    duplicate_names = {name for name, count in alliance_name_counts.items() if count > 1}
    level_groups: list[tuple[str, list[tuple[str, int | None]]]] = []
    for summary_row in summaries:
        alliance = by_union[summary_row["unionId"]]
        title = _sheet_name(
            summary_row["rank"], alliance["name"], alliance["unionId"], used_sheet_names, duplicate_names
        )
        sheet = workbook.create_sheet(title=title)
        sheet.append([
            f"妖盟：{alliance['name']}　unionId={alliance['unionId']}　成员 {summary_row['memberCount']} 人　"
            f"总战力 {summary_row['totalPower']}（按总战力排名第 {summary_row['rank']}）"
        ])
        sheet["A1"].font = header_font
        sheet["A1"].alignment = Alignment(wrap_text=True)
        sheet.append(MEMBER_HEADERS)
        for cell in sheet[2]:
            cell.font = header_font
            cell.fill = header_fill
        ordered_members = sorted(
            alliance["members"],
            key=lambda member: (-member["fightValue"], member["playerId"]),
        )
        levels = []
        for member in ordered_members:
            values = _member_sheet_row(member, level_model)
            sheet.append(values)
            levels.append((member["nickName"], values[-1]))
        level_groups.append((alliance["name"], levels))
        # openpyxl promotes strings beginning with '=' to formula cells by
        # default. Mark all game/user-controlled text cells as explicit text.
        for row in sheet.iter_rows():
            for cell in row:
                if isinstance(cell.value, str):
                    cell.data_type = "s"
        sheet.freeze_panes = "A3"
        for idx, width in enumerate([16, 20, 16, 16, 14, 12, 12, 12, 14, 10, 10, 12, 16, 16, 42, 12], 1):
            sheet.column_dimensions[get_column_letter(idx)].width = width

    _add_level_sheet(workbook, level_groups)
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temp = destination.with_suffix(destination.suffix + ".tmp")
    workbook.save(temp)
    temp.replace(destination)
    return [
        {
            "rank": row["rank"],
            "unionId": str(row["unionId"]),
            "name": row["name"],
            "memberCount": row["memberCount"],
            "totalPower": str(row["totalPower"]),
        }
        for row in summaries
    ]


def inspect_workbook(path: str | Path) -> dict[str, Any]:
    """Small read-only helper used by tests and local delivery verification."""
    workbook = load_workbook(path, read_only=True, data_only=True)
    try:
        first_detail = next(ws for ws in workbook if ws.title not in {"汇总", "等级表"})
        return {
            "sheetNames": list(workbook.sheetnames),
            "sheetCount": len(workbook.sheetnames),
            "summaryRows": [list(row) for row in workbook["汇总"].iter_rows(values_only=True)],
            "memberHeaders": list(next(first_detail.iter_rows(min_row=2, max_row=2, values_only=True))),
        }
    finally:
        workbook.close()
