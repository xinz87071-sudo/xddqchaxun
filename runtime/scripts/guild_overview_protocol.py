"""Read-only protocol parsing and table shaping for the guild overview UI.

The current WeYound activity instance is resolved only from live WSS activity
pushes for the authenticated session. Historical IDs are never a fallback.
The resolver has offline raw-byte coverage; current production push capture has
not yet been validated and absence/ambiguity intentionally fails closed.
"""
from __future__ import annotations

import pathlib
import sys
from collections import Counter, defaultdict
from typing import Any, Iterable, Mapping


SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

import direct_union_detail_ws as wire  # noqa: E402


# Fixed request allowlist.  No caller-supplied msgId is accepted by the runner.
READ_ONLY_REQUESTS: dict[int, int] = {
    22106: 2106,   # read-only union detail / membership identity preflight
    238107: 38107,  # WanMeng: current battle participants and scores
    238122: 38122,  # WanMeng: guild cumulative tasks
    218624: 18624,  # WeYound: bonus send/receive pages
    218613: 18613,  # WeYound: member ID mapping
}

WANMENG_MEMBERS_REQ = 238107
WANMENG_MEMBERS_RESP = 38107
WANMENG_TASKS_REQ = 238122
WANMENG_TASKS_RESP = 38122
WEIYANG_RECORD_REQ = 218624
WEIYANG_RECORD_RESP = 18624
WEIYANG_UNION_SCORE_REQ = 218613
WEIYANG_UNION_SCORE_RESP = 18613
UNION_DETAIL_REQ = 22106
UNION_DETAIL_RESP = 2106
ACTIVITY_LIST_PUSH = 1001
ACTIVITY_LIST_DELTA_PUSH = 1036
WEIYANG_ACTIVITY_TYPE = 186

WEIYANG_ITEM_VALUES = {
    "105192": ("尘阶灵羽石", 5),
    "105193": ("玄阶灵羽石", 10),
    "105194": ("仙阶灵羽石", 20),
}

MAX_SAFE_JSON_INTEGER = 9_007_199_254_740_991


class ProtocolDataError(ValueError):
    """A response is structurally incomplete or internally inconsistent."""


class ResponseRetError(ProtocolDataError):
    """A response ret is absent or nonzero and has no confirmed semantics."""

    def __init__(self, ret: int | None) -> None:
        super().__init__("response ret is not success")
        self.ret = ret


class EmptyResultError(ProtocolDataError):
    """A successful read-only response contained no usable rows."""


class ReadOnlyViolation(RuntimeError):
    """A request outside the fixed read-only allowlist was attempted."""


def protobuf_int(field_no: int, value: int) -> bytes:
    return wire.enc_int(int(field_no), int(value))


def _fields(buf: bytes) -> list[Any]:
    try:
        return wire.read_fields(bytes(buf))
    except Exception:
        raise ProtocolDataError("invalid protobuf payload") from None


def _field_values(buf: bytes, field_no: int, wire_type: int | None = None) -> list[Any]:
    return [
        item.value
        for item in _fields(buf)
        if item.no == field_no and (wire_type is None or item.wire == wire_type)
    ]


def _first_value(buf: bytes, field_no: int, wire_type: int) -> Any | None:
    values = _field_values(buf, field_no, wire_type)
    return values[0] if values else None


def _read_int(buf: bytes, field_no: int, *, required: bool = False) -> int | None:
    value = _first_value(buf, field_no, 0)
    if value is None:
        if required:
            raise ProtocolDataError("missing integer field")
        return None
    try:
        return int(value)
    except (TypeError, ValueError):
        raise ProtocolDataError("invalid integer field") from None


def _read_text(buf: bytes, field_no: int, *, required: bool = False) -> str | None:
    value = _first_value(buf, field_no, 2)
    if value is None:
        if required:
            raise ProtocolDataError("missing text field")
        return None
    if not isinstance(value, (bytes, bytearray)):
        raise ProtocolDataError("invalid text field")
    return bytes(value).decode("utf-8", errors="replace")


def response_ret(payload: bytes) -> int | None:
    return _read_int(payload, 1)


def validate_success_ret(payload: bytes) -> int:
    ret = response_ret(payload)
    if ret != 0:
        raise ResponseRetError(ret)
    return ret


def _json_int(value: int | None) -> int | str | None:
    if value is None:
        return None
    if abs(int(value)) > MAX_SAFE_JSON_INTEGER:
        return str(int(value))
    return int(value)


def build_wanmeng_members_body() -> bytes:
    """The confirmed all-members request has an empty body."""
    return b""


def build_wanmeng_tasks_body(union_id: int) -> bytes:
    """38122 requires f1=unionId and f2=1 (documented successful body)."""
    if int(union_id) <= 0:
        raise ValueError("unionId must be positive")
    return protobuf_int(1, int(union_id)) + protobuf_int(2, 1)


def build_weiyang_record_body(activity_id: int, tab: int) -> bytes:
    if int(activity_id) <= 0 or int(tab) not in (1, 2):
        raise ValueError("invalid WeYound page identity")
    return protobuf_int(1, int(activity_id)) + protobuf_int(2, int(tab))


def build_weiyang_union_score_body(activity_id: int, union_id: int) -> bytes:
    if int(activity_id) <= 0 or int(union_id) <= 0:
        raise ValueError("invalid WeYound union score identity")
    return protobuf_int(1, int(activity_id)) + protobuf_int(2, int(union_id))


def _parse_wanmeng_player_card(card: bytes) -> tuple[str, int, int | None, int | None]:
    base_data = _first_value(card, 1, 2)
    if not isinstance(base_data, (bytes, bytearray)):
        raise ProtocolDataError("missing player card base")
    player_id = _read_int(bytes(base_data), 1, required=True)
    server_id = _read_int(bytes(base_data), 2)
    power = _read_int(bytes(base_data), 3)
    nickname = _read_text(card, 2, required=True) or ""
    if player_id is None or player_id <= 0 or not nickname:
        raise ProtocolDataError("invalid player card identity")
    return nickname, player_id, server_id, power


def parse_wanmeng_members(payload: bytes) -> tuple[int, list[dict[str, Any]]]:
    """Parse the observed 38107 response without interpreting field 6."""
    ret = validate_success_ret(payload)
    rows: list[dict[str, Any]] = []
    for row_buf in _field_values(payload, 2, 2):
        if not isinstance(row_buf, (bytes, bytearray)):
            raise ProtocolDataError("invalid 38107 member row")
        row_buf = bytes(row_buf)
        card = _first_value(row_buf, 1, 2)
        if not isinstance(card, (bytes, bytearray)):
            raise ProtocolDataError("38107 row lacks player card")
        name, player_id, server_id, power = _parse_wanmeng_player_card(bytes(card))
        union_id = _read_int(row_buf, 2, required=True)
        union_name = _read_text(row_buf, 3, required=True)
        score = _read_int(row_buf, 4, required=True)
        if union_id is None or union_id <= 0 or not union_name or score is None or score < 0:
            raise ProtocolDataError("invalid 38107 union or score")
        rows.append({
            "name": name,
            "playerId": player_id,
            "serverId": server_id,
            "power": power,
            "unionId": union_id,
            "unionName": union_name,
            "score": score,
        })
    return ret, rows


def parse_wanmeng_tasks(payload: bytes) -> tuple[int, list[dict[str, Any]]]:
    ret = validate_success_ret(payload)
    tasks: list[dict[str, Any]] = []
    seen_ids: set[int] = set()
    for task_buf in _field_values(payload, 2, 2):
        if not isinstance(task_buf, (bytes, bytearray)):
            raise ProtocolDataError("invalid 38122 task row")
        task_buf = bytes(task_buf)
        task_id = _read_int(task_buf, 1, required=True)
        progress = _read_int(task_buf, 2, required=True)
        threshold = _read_int(task_buf, 3)
        if task_id is None or task_id <= 0 or progress is None or progress < 0:
            raise ProtocolDataError("invalid 38122 task values")
        if task_id in seen_ids:
            raise ProtocolDataError("duplicate 38122 task id")
        if threshold is not None and threshold < 0:
            raise ProtocolDataError("invalid 38122 threshold")
        seen_ids.add(task_id)
        tasks.append({"taskId": task_id, "progress": progress, "threshold": threshold})
    return ret, tasks


def validate_union_identity(
    response: Mapping[str, Any], *, expected_union_id: int, expected_server_id: int,
    session_player_id: int,
) -> tuple[bool, str]:
    """Require successful detail response, exact base ID and current player membership."""
    if type(response.get("ret")) is not int or response.get("ret") != 0:
        return False, "identity_response_not_success"
    other = response.get("otherUnionData")
    base_data = other.get("baseData") if isinstance(other, Mapping) else None
    if not isinstance(base_data, Mapping):
        return False, "identity_base_missing"
    try:
        actual_union_id = int(base_data.get("unionId"))
    except (TypeError, ValueError):
        return False, "identity_base_missing"
    if actual_union_id != int(expected_union_id):
        return False, "identity_mismatch"
    try:
        actual_server_id = int(base_data.get("serverId"))
    except (TypeError, ValueError):
        return False, "identity_base_missing"
    if actual_server_id != int(expected_server_id):
        return False, "identity_mismatch"
    members = response.get("memberList")
    if not isinstance(members, list):
        return False, "identity_members_missing"
    found = False
    for member in members:
        if not isinstance(member, Mapping):
            continue
        player = member.get("playerData")
        if not isinstance(player, Mapping):
            continue
        try:
            if int(player.get("playerId")) == int(session_player_id):
                found = True
                break
        except (TypeError, ValueError):
            continue
    if not found:
        return False, "identity_mismatch"
    return True, "ok"


def _ranked_members(rows: Iterable[Mapping[str, Any]]) -> list[dict[str, Any]]:
    material = [dict(row) for row in rows]
    material.sort(key=lambda row: (-int(row["score"]), str(row["name"])))
    return material


def _aggregate_scores(rows: list[Mapping[str, Any]]) -> dict[str, int]:
    scores = [int(row["score"]) for row in rows]
    return {
        "参战人数": len(scores),
        "总积分": sum(scores),
        "平均积分": round(sum(scores) / len(scores)) if scores else 0,
        "最高积分": max(scores, default=0),
        "≥700分人数": sum(score >= 700 for score in scores),
        "500–<700分人数": sum(500 <= score < 700 for score in scores),
        "≤350分人数": sum(score <= 350 for score in scores),
    }


def build_wanmeng_tables(
    members: list[Mapping[str, Any]], tasks: list[Mapping[str, Any]], *, union_id: int,
) -> list[dict[str, Any]]:
    groups: dict[int, list[dict[str, Any]]] = defaultdict(list)
    names: dict[int, str] = {}
    for raw in members:
        row = dict(raw)
        group_id = int(row["unionId"])
        groups[group_id].append(row)
        union_name = str(row["unionName"])
        previous_name = names.setdefault(group_id, union_name)
        if previous_name != union_name:
            raise ProtocolDataError("one numeric union ID has conflicting names")
    target_id = int(union_id)
    if target_id not in groups:
        raise ProtocolDataError("target union absent from 38107")
    other_ids = [group_id for group_id in groups if group_id != target_id]
    if len(other_ids) != 1:
        raise ProtocolDataError("38107 does not contain exactly one opponent union")
    opponent_id = other_ids[0]
    target_rows = _ranked_members(groups[target_id])
    opponent_rows = _ranked_members(groups[opponent_id])

    def member_table(table_id: str, title: str, source: list[dict[str, Any]]) -> dict[str, Any]:
        ordered = sorted(source, key=lambda row: (-int(row["score"]), str(row["name"])))
        table_rows = [
            [index, str(row["name"]), _json_int(int(row["score"])), str(int(row["playerId"]))]
            for index, row in enumerate(ordered, 1)
        ]
        return {
            "id": table_id,
            "title": title,
            "columns": ["排名", "成员", "积分", "玩家ID"],
            "rows": table_rows,
        }

    left, right = _aggregate_scores(target_rows), _aggregate_scores(opponent_rows)
    summary_rows: list[list[Any]] = []
    for label in left:
        a, b = left[label], right[label]
        summary_rows.append([label, _json_int(a), _json_int(b), _json_int(a - b)])

    task_table_rows: list[list[Any]] = []
    for task in sorted(tasks, key=lambda row: int(row["taskId"])):
        task_id = int(task["taskId"])
        progress = int(task["progress"])
        threshold_raw = task.get("threshold")
        threshold = int(threshold_raw) if threshold_raw is not None else None
        if threshold is None:
            ratio: str | None = None
            status = "目标未提供"
        else:
            ratio = f"{progress / threshold:.1f}x" if threshold > 0 else None
            status = "已完成" if progress >= threshold else "进行中"
        task_table_rows.append([
            str(task_id), _json_int(progress), _json_int(threshold), ratio, status,
        ])

    return [
        member_table("wanmeng_self", names[target_id], target_rows),
        member_table("wanmeng_opponent", names[opponent_id], opponent_rows),
        {
            "id": "wanmeng_battle_summary",
            "title": "战况汇总",
            "columns": ["指标", names[target_id], names[opponent_id], "差值"],
            "rows": summary_rows,
        },
        {
            "id": "wanmeng_union_tasks",
            "title": "盟级累计任务",
            "columns": ["任务ID", "累计进度", "目标/阈值", "完成倍率", "状态"],
            "rows": task_table_rows,
        },
    ]


def parse_weiyang_bonus_records(payload: bytes) -> tuple[int, list[dict[str, Any]], set[str]]:
    ret = validate_success_ret(payload)
    records: list[dict[str, Any]] = []
    unknown_items: set[str] = set()
    for record_buf in _field_values(payload, 2, 2):
        if not isinstance(record_buf, (bytes, bytearray)):
            raise ProtocolDataError("invalid 18624 record")
        record_buf = bytes(record_buf)
        name = _read_text(record_buf, 1, required=True)
        encoded = _read_text(record_buf, 2, required=True)
        if not name:
            raise ProtocolDataError("empty 18624 member name")
        counts: dict[str, int] = {}
        for part in (encoded or "").split("|"):
            if not part.strip():
                continue
            if "=" not in part:
                raise ProtocolDataError("invalid 18624 item list")
            item_id, raw_count = part.split("=", 1)
            item_id, raw_count = item_id.strip(), raw_count.strip()
            if not item_id or not raw_count or not raw_count.isascii() or not raw_count.isdecimal():
                raise ProtocolDataError("invalid 18624 item count")
            if item_id not in WEIYANG_ITEM_VALUES:
                unknown_items.add(item_id)
                continue
            counts[item_id] = counts.get(item_id, 0) + int(raw_count)
        records.append({"name": name, "counts": counts})
    return ret, records, unknown_items


def parse_weiyang_union_scores(payload: bytes) -> tuple[int, list[dict[str, Any]]]:
    ret = validate_success_ret(payload)
    rows: list[dict[str, Any]] = []
    for row_buf in _field_values(payload, 2, 2):
        if not isinstance(row_buf, (bytes, bytearray)):
            raise ProtocolDataError("invalid 18613 union score row")
        row_buf = bytes(row_buf)
        player_id = _read_int(row_buf, 1, required=True)
        name = _read_text(row_buf, 2, required=True)
        score = _read_int(row_buf, 3)
        if score is None:
            raw_score = _first_value(row_buf, 3, 2)
            if raw_score is not None:
                if not isinstance(raw_score, (bytes, bytearray)):
                    raise ProtocolDataError("invalid WeYound member score")
                try:
                    score_text = bytes(raw_score).decode("ascii", errors="strict")
                except UnicodeDecodeError:
                    raise ProtocolDataError("invalid WeYound member score") from None
                if not score_text.isdecimal():
                    raise ProtocolDataError("invalid WeYound member score")
                score = int(score_text)
        if player_id is None or player_id <= 0 or not name:
            raise ProtocolDataError("invalid 18613 member identity")
        rows.append({"playerId": player_id, "name": name, "score": score})
    return ret, rows


def _growth(counts: Mapping[str, int]) -> int:
    return sum(int(counts.get(item_id, 0)) * value for item_id, (_title, value) in WEIYANG_ITEM_VALUES.items())


def _quantity(counts: Mapping[str, int]) -> int:
    return sum(int(counts.get(item_id, 0)) for item_id in WEIYANG_ITEM_VALUES)


def _unique_name_counts(rows: Iterable[Mapping[str, Any]]) -> Counter[str]:
    return Counter(str(row["name"]) for row in rows)


def _unique_id_by_name(score_rows: list[Mapping[str, Any]]) -> dict[str, int]:
    grouped: dict[str, list[int]] = defaultdict(list)
    for row in score_rows:
        grouped[str(row["name"])].append(int(row["playerId"]))
    return {name: ids[0] for name, ids in grouped.items() if len(ids) == 1}


def build_weiyang_tables(
    send_rows: list[Mapping[str, Any]], receive_rows: list[Mapping[str, Any]],
    score_rows: list[Mapping[str, Any]],
) -> tuple[list[dict[str, Any]], list[str]]:
    """Build three workbook-shaped tables without merging ambiguous nicknames."""
    warnings: list[str] = []
    score_counts = _unique_name_counts(score_rows)
    send_counts = _unique_name_counts(send_rows)
    receive_counts = _unique_name_counts(receive_rows)
    ambiguous_names = {
        name
        for name in set(score_counts) | set(send_counts) | set(receive_counts)
        if score_counts[name] > 1 or send_counts[name] > 1 or receive_counts[name] > 1
    }
    if ambiguous_names:
        warnings.append("存在昵称重复；相关玩家ID及跨表对照已留空，未按昵称强行合并。")
    player_id_by_name = _unique_id_by_name(score_rows)

    pool_counts: Counter[str] = Counter()
    for row in send_rows:
        pool_counts.update(row["counts"])
    pool_growth = _growth(pool_counts)
    pool_quantity = _quantity(pool_counts)

    def record_player_id(name: str, page_counts: Counter[str]) -> str | None:
        if name in ambiguous_names or page_counts[name] != 1 or score_counts[name] != 1:
            return None
        player_id = player_id_by_name.get(name)
        return str(player_id) if player_id is not None else None

    def ranked_table_rows(records: list[Mapping[str, Any]], mode: str) -> list[list[Any]]:
        ranked = sorted(
            enumerate(records),
            key=lambda pair: (-_growth(pair[1]["counts"]), str(pair[1]["name"]), pair[0]),
        )
        page_counts = send_counts if mode == "send" else receive_counts
        table_rows: list[list[Any]] = []
        for rank, (_original_idx, record) in enumerate(ranked, 1):
            name = str(record["name"])
            counts = record["counts"]
            growth = _growth(counts)
            quantity = _quantity(counts)
            row: list[Any] = [
                rank,
                name,
                record_player_id(name, page_counts),
                _json_int(int(counts.get("105194", 0))),
                _json_int(int(counts.get("105193", 0))),
                _json_int(int(counts.get("105192", 0))),
                _json_int(quantity),
                _json_int(growth),
            ]
            if mode == "send":
                row.append(f"{growth / pool_growth * 100:.1f}%" if pool_growth else "—")
            else:
                rate = f"{growth / pool_growth * 100:.1f}%" if pool_growth else "—"
                gap = pool_growth - growth
                row.extend([rate, _json_int(gap)])
            table_rows.append(row)
        return table_rows

    send_table = {
        "id": "weiyang_send_records",
        "title": "发放记录",
        "columns": ["排名", "成员", "玩家ID", "仙阶灵羽石", "玄阶灵羽石", "尘阶灵羽石", "合计件数", "折算成长值", "占比"],
        "rows": ranked_table_rows(send_rows, "send"),
    }
    receive_table = {
        "id": "weiyang_receive_records",
        "title": "领取记录",
        "columns": ["排名", "成员", "玩家ID", "仙阶灵羽石", "玄阶灵羽石", "尘阶灵羽石", "合计件数", "折算成长值", "领取率", "缺口（共享池基准）"],
        "rows": ranked_table_rows(receive_rows, "receive"),
    }

    send_by_name: dict[str, Mapping[str, Any]] = {
        str(row["name"]): row for row in send_rows if send_counts[str(row["name"])] == 1
    }
    receive_by_name: dict[str, Mapping[str, Any]] = {
        str(row["name"]): row for row in receive_rows if receive_counts[str(row["name"])] == 1
    }
    all_names = sorted(set(send_counts) | set(receive_counts) | set(score_counts))
    comparison_rows: list[list[Any]] = []
    for name in all_names:
        if name in ambiguous_names:
            comparison_rows.append([name, None, None, None, None, None, None, None, "昵称重复，无法可靠关联"])
            continue
        sent = send_by_name.get(name)
        received = receive_by_name.get(name)
        player_id = record_player_id(name, Counter({name: 1}))
        if sent is None or received is None:
            comparison_rows.append([
                name, player_id,
                _json_int(_quantity(sent["counts"])) if sent is not None else None,
                _json_int(_growth(sent["counts"])) if sent is not None else None,
                _json_int(_quantity(received["counts"])) if received is not None else None,
                _json_int(_growth(received["counts"])) if received is not None else None,
                None, None, "发放或领取页无对应记录，未推断为0",
            ])
            continue
        sent_growth = _growth(sent["counts"])
        receive_growth = _growth(received["counts"])
        receive_rate = f"{receive_growth / pool_growth * 100:.1f}%" if pool_growth else "—"
        gap = pool_growth - receive_growth
        if gap < 0:
            state = "超出共享池基准，请核对"
        elif gap == 0:
            state = "达到共享池基准"
        else:
            state = f"低于共享池基准{gap}成长值"
        comparison_rows.append([
            name, player_id,
            _json_int(_quantity(sent["counts"])), _json_int(sent_growth),
            _json_int(_quantity(received["counts"])), _json_int(receive_growth),
            receive_rate, _json_int(gap), state,
        ])

    comparison_rows.sort(
        key=lambda row: (
            0 if isinstance(row[3], (int, str)) and row[3] is not None else 1,
            -(int(row[3]) if row[3] is not None else 0),
            str(row[0]),
        )
    )
    comparison_table = {
        "id": "weiyang_send_receive_comparison",
        "title": "发放领取对照",
        "columns": ["成员", "玩家ID", "发放件数", "发放成长值", "领取件数", "领取成长值", "领取率", "缺口成长值", "状态"],
        "rows": comparison_rows,
    }
    warnings.append("领取率与缺口只按本盟共享池总发放成长值作基准；未验证个人额度或实际可领上限。")
    return [send_table, receive_table, comparison_table], warnings


def discover_weiyang_activity_id(
    login_response: Mapping[str, Any], live_login_frames: list[bytes], *,
    union_id: int, server_id: int, expected_player_id: int,
    now_ms: int | None = None,
) -> int | None:
    """Resolve the single active WeYound ID from full/delta server pushes.

    ``PushActivityList`` (1001) is a complete list and ``1036`` updates entries
    by activity ID. The activity schema is: activityId/type at fields 1/2,
    beginTime/endTime at fields 6/7, and repeated server IDs at field 8.
    A type-186 entry with no server IDs is a valid global activity entry;
    entries with a non-empty list remain scoped to the authenticated account's
    exact login server.
    A full 1001 list is required to establish uniqueness; a delta alone cannot
    prove there is not another matching live instance. Push packets with any
    header identity other than this authenticated player are ignored.
    """
    del union_id  # Guild membership was preflighted separately.
    try:
        player_id = int(expected_player_id)
        target_server = int(server_id)
        timestamp = login_response.get("timeData", {}).get("timestamp")
        timestamp = int(timestamp)
    except (AttributeError, TypeError, ValueError, OverflowError):
        return None
    if player_id <= 0 or target_server <= 0 or timestamp <= 0:
        return None

    # The WSS login response timeData and ActivityMainConfig f6/f7 are epoch ms.
    current_ms = int(now_ms) if now_ms is not None else timestamp
    if current_ms <= 0:
        return None

    def parse_config(buf: bytes) -> dict[str, Any] | None:
        try:
            fields = _fields(buf)
        except ProtocolDataError:
            return None
        values: dict[int, list[Any]] = defaultdict(list)
        server_ids: list[int] = []
        for field in fields:
            if field.no in (1, 2, 6, 7):
                if field.wire != 0:
                    return None
                values[field.no].append(field.value)
            elif field.no == 8:
                if field.wire == 0:
                    server_ids.append(int(field.value))
                elif field.wire == 2:
                    try:
                        packed = bytes(field.value)
                        offset = 0
                        while offset < len(packed):
                            value, offset = wire.read_varint(packed, offset)
                            server_ids.append(int(value))
                    except Exception:
                        return None
                else:
                    return None
        if len(values[1]) != 1 or len(values[2]) != 1:
            return None
        if len(values[6]) > 1 or len(values[7]) > 1:
            return None
        activity_id = int(values[1][0])
        activity_type = int(values[2][0])
        begin_ms = int(values[6][0]) if values[6] else None
        end_ms = int(values[7][0]) if values[7] else None
        if activity_id <= 0:
            return None
        normalized_server_ids = set(server_ids)
        return {
            "activityId": int(activity_id),
            "type": int(activity_type),
            "beginTime": int(begin_ms) if begin_ms is not None else None,
            "endTime": int(end_ms) if end_ms is not None else None,
            "serverIds": normalized_server_ids,
        }

    activity_by_id: dict[int, dict[str, Any]] = {}
    has_full_list = False
    for frame in live_login_frames:
        try:
            packets = list(wire.split_packets(bytes(frame)))
        except Exception:
            continue
        for msg_id, header_player_id, payload, _full in packets:
            if int(msg_id) not in (ACTIVITY_LIST_PUSH, ACTIVITY_LIST_DELTA_PUSH):
                continue
            if int(header_player_id) != player_id:
                continue
            if int(msg_id) == ACTIVITY_LIST_PUSH:
                configs: dict[int, dict[str, Any]] = {}
                valid_full = True
                for config_buf in _field_values(payload, 1, 2):
                    if not isinstance(config_buf, (bytes, bytearray)):
                        valid_full = False
                        break
                    config = parse_config(bytes(config_buf))
                    if config is None:
                        valid_full = False
                        break
                    configs[int(config["activityId"])] = config
                if not valid_full:
                    continue
                activity_by_id = configs
                has_full_list = True
            elif has_full_list:
                for config_buf in _field_values(payload, 1, 2):
                    if not isinstance(config_buf, (bytes, bytearray)):
                        continue
                    config = parse_config(bytes(config_buf))
                    if config is not None:
                        activity_by_id[int(config["activityId"])] = config

    if not has_full_list:
        return None
    candidates: list[dict[str, Any]] = []
    for config in activity_by_id.values():
        if config["type"] != WEIYANG_ACTIVITY_TYPE:
            continue
        # The live activity list uses an empty server scope for the current
        # global WeYound activity. A populated list is still an exact
        # login-server scope and must match the account's actual server.
        if config["serverIds"] and target_server not in config["serverIds"]:
            continue
        begin_ms, end_ms = config["beginTime"], config["endTime"]
        if begin_ms is None or end_ms is None or begin_ms <= 0 or end_ms <= begin_ms:
            # An exact-server WeYound entry with an unprovable window makes the
            # active-instance uniqueness check incomplete.
            return None
        if begin_ms <= current_ms < end_ms:
            candidates.append(config)
    if len(candidates) != 1:
        return None
    return int(candidates[0]["activityId"])
