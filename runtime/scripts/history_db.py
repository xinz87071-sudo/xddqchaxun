#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""本地跨服历史 SQLite 存储与查询。

用途：
  1) 每次成功采集后，把正式 JSON 快照导入 SQLite。
  2) 启动网页时，可回填 outputs/cross_regions 下的历史快照。
  3) Vite 本地接口通过 CLI 查询指定妖盟的战力历史曲线。

不存账号密码/token；只存采集结果中的妖盟、成员战力与属性。
"""

from __future__ import annotations

import argparse
from contextlib import closing
from decimal import Decimal, localcontext
import datetime as dt
import hashlib
import gzip
import json
import pathlib
import re
import sqlite3
import sys
import time
from typing import Any, Iterable

from rating_merge_epochs import (
    get_rating_cutoff,
    init_rating_merge_schema,
    rating_validity_sql,
    record_cross_region_observation,
    store_monthly_rating,
)


ROOT = pathlib.Path(__file__).resolve().parents[1]
DEFAULT_DB_PATH = ROOT / 'data' / 'xddq_history.sqlite3'
DEFAULT_CROSS_ROOT = ROOT / 'outputs' / 'cross_regions'
EXACT_UNION_SOURCE_MARKER = '#exact-union='
MEMBER_DAILY_ATTR_COLUMNS = (
    'damage_buff',
    'damage_reduction',
    'strong_heal',
    'weak_heal',
    'strong_spirit',
    'weak_spirit',
)
MEMBER_COMBAT_ATTR_COLUMNS = (
    'parry',
    'reduce_parry',
    'breaking_armor',
    'reduce_breaking_armor',
)
MEMBER_COMBAT_ATTR_LABELS = {
    'parry': '格挡',
    'reduce_parry': '抗格挡',
    'breaking_armor': '破甲',
    'reduce_breaking_armor': '抗破甲',
}
MEMBER_LEVEL_COLUMNS = (
    'universe_level',
    'universe_puzzle_level',
    'divine_spinal_level',
)


class PartialMemberAttrsError(ValueError):
    """快照成员属性不完整，不能入历史库。"""


def to_text(value: Any, default: str = '') -> str:
    if value is None:
        return default
    return str(value)


def nullable_raw_text(value: Any) -> str | None:
    """Keep raw numeric attributes as text, preserving zero and precision."""
    return None if value in (None, '') else to_text(value)


def member_combat_attribute_values(
    result: dict[str, Any],
    member: dict[str, Any],
) -> tuple[str | None, ...]:
    """Read combat attributes from selectedRaw labels or full-pool snake_case fields."""
    selected_raw = result.get('selectedRaw')
    if not isinstance(selected_raw, dict):
        selected_raw = {}
    return tuple(
        nullable_raw_text(
            selected_raw.get(MEMBER_COMBAT_ATTR_LABELS[column])
            if selected_raw.get(MEMBER_COMBAT_ATTR_LABELS[column]) not in (None, '')
            else member.get(column)
        )
        for column in MEMBER_COMBAT_ATTR_COLUMNS
    )


EXTRA_ATTRIBUTE_KEY_BY_LABEL = {
    '强化暴伤': 'crit_damage_buff',
    '弱化暴伤': 'crit_damage_debuff',
    '攻击': 'attack',
    '生命': 'hp',
    '防御': 'defense',
    '敏捷': 'speed',
    '击晕': 'stun',
    '暴击': 'crit',
    '连击': 'combo',
    '反击': 'counter',
    '闪避': 'dodge',
    '吸血': 'lifesteal',
    '抗击晕': 'resist_stun',
    '抗连击': 'resist_combo',
    '抗暴击': 'resist_crit',
    '抗闪避': 'resist_dodge',
    '抗反击': 'resist_counter',
    '抗吸血': 'resist_lifesteal',
    '无视战斗属性': 'ignore_battle',
    '无视战斗抗性': 'ignore_resist',
    '强化道法伤害': 'dao_damage_buff',
    '弱化道法伤害': 'dao_damage_debuff',
    '道法连击': 'dao_combo',
    '抗道法连击': 'resist_dao_combo',
    '护盾': 'shield',
    '弱化护盾': 'weaken_shield',
    '灵兽压制': 'beast_suppress',
    '抗灵兽压制': 'resist_beast_suppress',
    '灵兽鼓舞': 'beast_inspire',
    '抗灵兽鼓舞': 'resist_beast_inspire',
    '强化玄诀': 'xuanjue_buff',
    '弱化玄诀': 'xuanjue_debuff',
    '强化法相': 'faxiang_buff',
    '弱化法相': 'faxiang_debuff',
    '强化本命物': 'benming_buff',
    '弱化本命物': 'benming_debuff',
    '无双击破': 'wushuang_break',
    '无双守护': 'wushuang_guard',
    '神躯威压': 'shenqu_pressure',
    '神躯抗性': 'shenqu_resist',
    '至宝威压': 'zhibao_pressure',
    '至宝抗性': 'zhibao_resist',
    '本源威压': 'benyuan_pressure',
    '本源抗性': 'benyuan_resist',
    '丹道威压': 'dandao_pressure',
    '丹道抗性': 'dandao_resist',
    '灵压': 'spirit_pressure',
    '道力抗性': 'daoli_resist',
}
EXTRA_ATTRIBUTE_KEYS = frozenset(EXTRA_ATTRIBUTE_KEY_BY_LABEL.values())
EXTRA_ATTRIBUTE_LABELS = frozenset(EXTRA_ATTRIBUTE_KEY_BY_LABEL)


def member_extra_attributes_json(result: dict[str, Any]) -> str | None:
    """Serialize non-legacy selectedRaw labels (or prebuilt member field) as JSON text."""
    raw = result.get('extra_attributes') or result.get('selectedRaw')
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except ValueError:
            return None
    if not isinstance(raw, dict):
        return None
    extra = {
        label: str(value).strip()
        for label, value in raw.items()
        if label in EXTRA_ATTRIBUTE_LABELS and re.fullmatch(r'[+-]?[0-9]{1,128}', str(value).strip())
    }
    if not extra:
        return None
    return json.dumps(extra, ensure_ascii=False, separators=(',', ':'))


def row_column_value(row: Any, column: str) -> Any:
    """Read an optional column from sqlite3.Row/dict fixtures without assuming migrations."""
    try:
        keys = row.keys()
    except AttributeError:
        return row.get(column) if isinstance(row, dict) else None
    return row[column] if column in keys else None


def parse_extra_attribute_values(raw: Any) -> dict[str, Decimal]:
    """Read stored extra_attributes JSON maps (Chinese labels or canonical keys)."""
    if raw in (None, ''):
        return {}
    payload = raw
    if isinstance(raw, str):
        try:
            payload = json.loads(raw, parse_float=Decimal)
        except (TypeError, ValueError):
            return {}
    if not isinstance(payload, dict):
        return {}
    values: dict[str, Decimal] = {}
    for label, value in payload.items():
        key = EXTRA_ATTRIBUTE_KEY_BY_LABEL.get(label)
        if key is None and label in EXTRA_ATTRIBUTE_KEYS:
            key = label
        elif key is not None and payload.get(key) is not None:
            # Match extraAttributeMap and rankings even when labels appear last.
            continue
        if key is None or value is None or isinstance(value, bool):
            continue
        text = str(value).strip().replace(',', '')
        if not re.fullmatch(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)', text):
            continue
        values[key] = Decimal(text)
    return values


def merge_extra_sql(table: str) -> str:
    """Merge only observed values into the same daily row or latest snapshot."""
    return f"""case
        when excluded.extra_attributes is null then {table}.extra_attributes
        when json_valid({table}.extra_attributes) then json_patch({table}.extra_attributes, excluded.extra_attributes)
        else excluded.extra_attributes end"""


def to_int(value: Any, default: int | None = None) -> int | None:
    try:
        if value is None or value == '':
            return default
        return int(value)
    except (TypeError, ValueError):
        return default


def normalize_recorded_at(value: Any) -> str:
    text = to_text(value).strip()
    if not text:
        return dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime('%Y-%m-%d %H:%M:%S')
    if re.fullmatch(r'\d{8}_\d{6}', text):
        return f'{text[0:4]}-{text[4:6]}-{text[6:8]} {text[9:11]}:{text[11:13]}:{text[13:15]}'
    if re.match(r'^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}', text):
        try:
            parsed = dt.datetime.fromisoformat(text.replace('Z', '+00:00'))
            if parsed.tzinfo is not None:
                parsed = parsed.astimezone(dt.timezone(dt.timedelta(hours=8)))
            return parsed.strftime('%Y-%m-%d %H:%M:%S')
        except ValueError:
            return text.replace('T', ' ').replace('Z', '')[:19]
    return text


def timestamp_from_snapshot_name(path: pathlib.Path) -> str:
    match = re.search(r'cross_top3_union_member_attrs_(\d{8}_\d{6})\.json$', path.name)
    return normalize_recorded_at(match.group(1)) if match else ''


def source_path_text(path: pathlib.Path) -> str:
    try:
        return str(path.resolve())
    except OSError:
        return str(path)


def ensure_member_daily_columns(conn: sqlite3.Connection) -> None:
    """Add nullable daily attribute columns while tolerating a confirmed race."""
    columns = {
        row[1]
        for row in conn.execute('pragma table_info(member_daily_history)').fetchall()
    }
    for column in MEMBER_DAILY_ATTR_COLUMNS:
        if column in columns:
            continue
        try:
            conn.execute(f'alter table member_daily_history add column {column} text')
        except sqlite3.OperationalError as error:
            if 'duplicate column name' not in str(error).lower():
                raise
            columns = {
                row[1]
                for row in conn.execute('pragma table_info(member_daily_history)').fetchall()
            }
            if column not in columns:
                raise
        columns.add(column)


def ensure_member_level_columns(conn: sqlite3.Connection) -> None:
    """Add nullable integer levels to every member data table idempotently."""
    for table in (
        'member_attr_history',
        'member_daily_history',
        'member_latest_attributes',
    ):
        columns = {
            row[1]
            for row in conn.execute(f'pragma table_info({table})').fetchall()
        }
        for column in MEMBER_LEVEL_COLUMNS:
            if column in columns:
                continue
            try:
                conn.execute(f'alter table {table} add column {column} integer')
            except sqlite3.OperationalError as error:
                if 'duplicate column name' not in str(error).lower():
                    raise
                columns = {
                    row[1]
                    for row in conn.execute(f'pragma table_info({table})').fetchall()
                }
                if column not in columns:
                    raise
            columns.add(column)


def ensure_member_attribute_columns(conn: sqlite3.Connection) -> None:
    """Migrate old databases with nullable raw combat values and extended JSON."""
    for table in (
        'member_attr_history',
        'member_daily_history',
        'member_latest_attributes',
    ):
        columns = {
            row[1]
            for row in conn.execute(f'pragma table_info({table})').fetchall()
        }
        for column in (*MEMBER_COMBAT_ATTR_COLUMNS, 'extra_attributes'):
            if column in columns:
                continue
            try:
                conn.execute(f'alter table {table} add column {column} text')
            except sqlite3.OperationalError as error:
                if 'duplicate column name' not in str(error).lower():
                    raise
                columns = {
                    row[1]
                    for row in conn.execute(f'pragma table_info({table})').fetchall()
                }
                if column not in columns:
                    raise
            columns.add(column)


def init_db(conn: sqlite3.Connection) -> None:
    conn.execute('pragma journal_mode=WAL')
    conn.execute('pragma foreign_keys=ON')
    conn.execute(
        '''
        create table if not exists collection_runs (
          id integer primary key autoincrement,
          region_id integer not null,
          recorded_at text not null,
          source_path text not null unique,
          top_n integer,
          cross_server_count integer,
          union_count integer,
          member_count integer,
          ok_count integer,
          imported_at text not null default (datetime('now')),
          snapshot_json text
        )
        '''
    )
    conn.execute(
        '''
        create table if not exists union_power_history (
          region_id integer not null,
          union_id text not null,
          server_id integer,
          union_name text,
          union_rank integer,
          total_power text not null,
          member_count integer,
          ok_count integer,
          leader_name text,
          recorded_at text not null,
          source_path text not null,
          primary key (region_id, union_id, recorded_at)
        )
        '''
    )
    conn.execute(
        '''
        create table if not exists member_attr_history (
          region_id integer not null,
          union_id text not null,
          player_id text not null,
          server_id integer,
          player_name text,
          union_name text,
          fight_power text,
          position text,
          rate text,
          realm_id text,
          damage_buff text,
          damage_reduction text,
          strong_heal text,
          weak_heal text,
          strong_spirit text,
          weak_spirit text,
          parry text,
          reduce_parry text,
          breaking_armor text,
          reduce_breaking_armor text,
          universe_level integer,
          universe_puzzle_level integer,
          divine_spinal_level integer,
          ok integer,
          error text,
          recorded_at text not null,
          source_path text not null,
          primary key (region_id, union_id, player_id, recorded_at)
        )
        '''
    )
    conn.execute(
        'create index if not exists idx_union_power_lookup on union_power_history(region_id, union_id, recorded_at)'
    )
    conn.execute(
        'create index if not exists idx_member_attr_lookup on member_attr_history(region_id, union_id, player_id, recorded_at)'
    )
    conn.execute(
        'create index if not exists idx_member_attr_player_time on member_attr_history(player_id, recorded_at)'
    )
    conn.execute(
        '''
        create table if not exists member_daily_history (
          player_id text not null,
          recorded_day text not null,
          recorded_at text not null,
          region_id integer not null,
          union_id text not null,
          server_id integer,
          player_name text,
          union_name text,
          fight_power text not null,
          realm_id integer,
          position text,
          rate text,
          damage_buff text,
          damage_reduction text,
          strong_heal text,
          weak_heal text,
          strong_spirit text,
          weak_spirit text,
          parry text,
          reduce_parry text,
          breaking_armor text,
          reduce_breaking_armor text,
          universe_level integer,
          universe_puzzle_level integer,
          divine_spinal_level integer,
          primary key (player_id, recorded_day)
        )
        '''
    )
    ensure_member_daily_columns(conn)
    conn.execute(
        '''
        create table if not exists member_latest_attributes (
          player_id text primary key,
          server_id integer,
          region_id integer not null,
          union_id text not null,
          player_name text,
          union_name text,
          damage_buff text,
          damage_reduction text,
          strong_heal text,
          weak_heal text,
          strong_spirit text,
          weak_spirit text,
          parry text,
          reduce_parry text,
          breaking_armor text,
          reduce_breaking_armor text,
          universe_level integer,
          universe_puzzle_level integer,
          divine_spinal_level integer,
          updated_at text not null,
          last_error text
        )
        '''
    )
    ensure_member_level_columns(conn)
    ensure_member_attribute_columns(conn)
    conn.execute(
        '''
        create table if not exists member_union_status (
          region_id integer not null,
          union_id text not null,
          player_id text not null,
          server_id integer,
          player_name text,
          union_name text,
          last_power text not null,
          realm_id integer,
          position text,
          rate text,
          first_seen_at text not null,
          last_seen_at text not null,
          departed_at text,
          primary key (region_id, union_id, player_id)
        )
        '''
    )
    conn.execute(
        '''
        create table if not exists member_rating_observations (
          job_id text not null,
          attempt_sequence integer not null,
          region_id integer not null,
          union_id text not null,
          player_id text not null,
          rate integer not null check(rate between 0 and 4),
          recorded_at text not null,
          primary key (job_id, attempt_sequence, player_id)
        )
        '''
    )
    conn.execute(
        '''
        create table if not exists member_monthly_ratings (
          rating_month text not null,
          region_id integer not null,
          union_id text not null,
          player_id text not null,
          rate integer not null check(rate between 0 and 4),
          first_success_at text not null,
          source text,
          primary key (rating_month, region_id, union_id, player_id)
        )
        '''
    )
    init_rating_merge_schema(conn)
    conn.execute(
        '''
        create table if not exists member_union_events (
          region_id integer not null,
          union_id text not null,
          player_id text not null,
          event_type text not null check(event_type in ('joined', 'departed')),
          event_at text not null,
          player_name text,
          last_power text,
          realm_id integer,
          primary key (region_id, union_id, player_id, event_type, event_at)
        )
        '''
    )
    conn.execute(
        '''
        create table if not exists member_union_collection_runs (
          region_id integer not null,
          union_id text not null,
          recorded_at text not null,
          member_count integer not null,
          primary key (region_id, union_id, recorded_at)
        )
        '''
    )
    conn.execute(
        'create index if not exists idx_collection_run_region_recorded '
        'on collection_runs(region_id, recorded_at desc, source_path desc)'
    )
    conn.execute(
        'create index if not exists idx_member_daily_union on member_daily_history(region_id, union_id, recorded_day, recorded_at)'
    )
    conn.execute(
        'create index if not exists idx_member_daily_player on member_daily_history(player_id, recorded_day)'
    )
    conn.execute(
        'create index if not exists idx_member_rating_union_recorded on member_rating_observations(region_id, union_id, recorded_at, player_id)'
    )
    conn.execute(
        'create index if not exists idx_member_monthly_ratings_union on member_monthly_ratings(rating_month, region_id, union_id, player_id)'
    )
    conn.execute(
        'create index if not exists idx_member_monthly_ratings_member on member_monthly_ratings(region_id, union_id, player_id, rating_month)'
    )
    conn.execute(
        'create index if not exists idx_member_monthly_ratings_guild_month '
        'on member_monthly_ratings(union_id, rating_month, first_success_at, player_id)'
    )
    conn.execute(
        'create index if not exists idx_member_rating_guild_recorded '
        'on member_rating_observations(union_id, recorded_at, player_id)'
    )
    conn.execute(
        'create index if not exists idx_member_union_departed on member_union_status(region_id, union_id, departed_at)'
    )
    conn.execute(
        'create index if not exists idx_member_union_player on member_union_status(player_id)'
    )
    conn.execute(
        'create index if not exists idx_member_union_events on member_union_events(region_id, union_id, event_at, event_type)'
    )
    conn.execute(
        'create index if not exists idx_member_collection_recorded_at on member_union_collection_runs(recorded_at, region_id, union_id)'
    )
    conn.execute(
        'create index if not exists idx_member_latest_updated_at on member_latest_attributes(updated_at, player_id)'
    )
    conn.commit()


LATEST_ATTR_COLUMNS = (
    'damage_buff',
    'damage_reduction',
    'strong_heal',
    'weak_heal',
    'strong_spirit',
    'weak_spirit',
)


def update_union_membership_status(
    conn: sqlite3.Connection,
    members: Iterable[dict[str, Any]],
    successful_unions: Iterable[dict[str, Any]],
    recorded_at: str,
) -> dict[str, int]:
    grouped: dict[tuple[int, str], dict[str, dict[str, Any]]] = {}
    for member in members:
        region_id = to_int(member.get('region_id'), 0) or 0
        union_id = to_text(member.get('union_id')).strip()
        player_id = to_text(member.get('player_id')).strip()
        if region_id <= 0 or not union_id or not player_id:
            continue
        grouped.setdefault((region_id, union_id), {})[player_id] = member

    union_keys: list[tuple[int, str]] = []
    seen_keys: set[tuple[int, str]] = set()
    for union in successful_unions:
        region_id = to_int(union.get('region_id') or union.get('regionId'), 0) or 0
        union_id = to_text(union.get('union_id') or union.get('unionId')).strip()
        key = (region_id, union_id)
        if region_id > 0 and union_id and key not in seen_keys:
            seen_keys.add(key)
            union_keys.append(key)

    departed_count = 0
    joined_count = 0
    processed_unions = 0
    for region_id, union_id in union_keys:
        latest_run = conn.execute(
            '''
            select max(recorded_at)
            from member_union_collection_runs
            where region_id = ? and union_id = ?
            ''',
            (region_id, union_id),
        ).fetchone()[0]
        if latest_run and latest_run > recorded_at:
            continue
        has_baseline = bool(latest_run)
        current = grouped.get((region_id, union_id), {})
        existing_rows = conn.execute(
            '''
            select * from member_union_status
            where region_id = ? and union_id = ?
            ''',
            (region_id, union_id),
        ).fetchall()
        existing = {to_text(row['player_id']): row for row in existing_rows}

        for player_id, row in existing.items():
            if row['departed_at'] is not None or player_id in current:
                continue
            if to_text(row['last_seen_at']) > recorded_at:
                continue
            conn.execute(
                '''
                update member_union_status
                set departed_at = ?
                where region_id = ? and union_id = ? and player_id = ?
                  and departed_at is null and last_seen_at <= ?
                ''',
                (recorded_at, region_id, union_id, player_id, recorded_at),
            )
            conn.execute(
                '''
                insert or ignore into member_union_events (
                  region_id, union_id, player_id, event_type, event_at,
                  player_name, last_power, realm_id
                ) values (?, ?, ?, 'departed', ?, ?, ?, ?)
                ''',
                (
                    region_id,
                    union_id,
                    player_id,
                    recorded_at,
                    row['player_name'],
                    row['last_power'],
                    row['realm_id'],
                ),
            )
            departed_count += 1

        for player_id, member in current.items():
            previous = existing.get(player_id)
            is_join = has_baseline and (previous is None or previous['departed_at'] is not None)
            if is_join:
                conn.execute(
                    '''
                    insert or ignore into member_union_events (
                      region_id, union_id, player_id, event_type, event_at,
                      player_name, last_power, realm_id
                    ) values (?, ?, ?, 'joined', ?, ?, ?, ?)
                    ''',
                    (
                        region_id,
                        union_id,
                        player_id,
                        recorded_at,
                        to_text(member.get('player_name')),
                        to_text(member.get('fight_power') or '0', '0'),
                        to_int(member.get('realm_id'), 0),
                    ),
                )
                joined_count += 1
            conn.execute(
                '''
                insert into member_union_status (
                  region_id, union_id, player_id, server_id, player_name,
                  union_name, last_power, realm_id, position, rate,
                  first_seen_at, last_seen_at, departed_at
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, null)
                on conflict(region_id, union_id, player_id) do update set
                  server_id=excluded.server_id,
                  player_name=excluded.player_name,
                  union_name=excluded.union_name,
                  last_power=excluded.last_power,
                  realm_id=excluded.realm_id,
                  position=excluded.position,
                  rate=case
                    when excluded.rate is null or excluded.rate = '' then member_union_status.rate
                    else excluded.rate
                  end,
                  last_seen_at=excluded.last_seen_at,
                  departed_at=null
                where excluded.last_seen_at >= member_union_status.last_seen_at
                ''',
                (
                    region_id,
                    union_id,
                    player_id,
                    to_int(member.get('server_id')),
                    to_text(member.get('player_name')),
                    to_text(member.get('union_name')),
                    to_text(member.get('fight_power') or '0', '0'),
                    to_int(member.get('realm_id'), 0),
                    to_text(member.get('position')),
                    None if member.get('rate') in (None, '') else to_text(member.get('rate')),
                    recorded_at,
                    recorded_at,
                ),
            )

        conn.execute(
            '''
            insert or ignore into member_union_collection_runs (
              region_id, union_id, recorded_at, member_count
            ) values (?, ?, ?, ?)
            ''',
            (region_id, union_id, recorded_at, len(current)),
        )
        processed_unions += 1
    return {
        'membershipUnions': processed_unions,
        'joinedEvents': joined_count,
        'departedEvents': departed_count,
    }


class _NoCloseConnection:
    """Delegate SQLite operations while keeping a collector-owned connection open."""

    def __init__(self, connection: sqlite3.Connection) -> None:
        self._connection = connection

    def __getattr__(self, name: str) -> Any:
        return getattr(self._connection, name)

    def close(self) -> None:
        return None


def _import_full_member_rows(
    members: Iterable[dict[str, Any]],
    *,
    recorded_at: str,
    successful_unions: Iterable[dict[str, Any]] = (),
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    prefer_latest_union_names: bool = True,
    observe_member_merge: bool = False,
    count_exact_evidence: bool = False,
) -> dict[str, Any]:
    """Upsert daily power/realm and latest-only member attributes."""
    normalized_at = normalize_recorded_at(recorded_at)
    recorded_day = normalized_at[:10]
    daily_rows = 0
    latest_attr_rows = 0
    attr_failures = 0
    persisted_today_power = 0
    persisted_ratings = 0
    normalized_members: list[dict[str, Any]] = []
    merge_observations: list[dict[str, Any]] = []
    with closing(connect_db(db_path)) as conn:
        if count_exact_evidence:
            successful_unions = list(successful_unions)
            conn.execute('BEGIN IMMEDIATE')
            if successful_unions:
                target = successful_unions[0]
                previous = conn.execute(
                    '''select max(recorded_at) from member_union_collection_runs
                       where region_id=? and union_id=?''',
                    (target['region_id'], target['union_id']),
                ).fetchone()[0]
                if previous is not None and previous >= normalized_at:
                    conn.commit()
                    return {
                        'ok': False, 'recordedAt': normalized_at, 'recordedDay': recorded_day,
                        'dailyRows': 0, 'latestAttributeRows': 0, 'attributeFailures': 0,
                        'persistedTodayPowerCount': 0, 'persistedRatingCount': 0, 'persistedRosterCount': 0,
                        'membershipUnions': 0, 'joinedEvents': 0, 'departedEvents': 0,
                    }
        if observe_member_merge:
            from member_merge_observations import observe_collected_member_merges
            members = list(members)
            successful_unions = list(successful_unions)
            # Set the cutoff before writing fresh ratings, including unchanged
            # legitimate grades and rate=0 collected in this same transaction.
            merge_observations = observe_collected_member_merges(
                conn, members, successful_unions, recorded_at=normalized_at,
            )
        latest_union_names = {}
        if prefer_latest_union_names:
            latest_union_names = {
                (to_int(row['region_id'], 0) or 0, to_text(row['union_id'])): to_text(row['union_name'])
                for row in conn.execute(
                    '''
                    select region_id, union_id, union_name
                    from (
                      select region_id, union_id, union_name,
                             row_number() over (
                               partition by region_id, union_id
                               order by recorded_at desc
                             ) as name_rank
                      from union_power_history
                      where union_name is not null and union_name != ''
                    )
                    where name_rank = 1
                    '''
                ).fetchall()
            }
        for member in members:
            player_id = to_text(member.get('player_id') or member.get('playerId')).strip()
            if not player_id:
                continue
            region_id = to_int(member.get('region_id') or member.get('regionId'), 0) or 0
            union_id = to_text(member.get('union_id') or member.get('unionId')).strip()
            if region_id <= 0 or not union_id:
                continue
            attrs_ok = member.get('attrs_ok') is True
            extra_attributes = member_extra_attributes_json(member) if attrs_ok else None
            daily_damage_buff = (
                None
                if member.get('damage_buff') in (None, '')
                else to_text(member.get('damage_buff'))
            ) if attrs_ok else None
            daily_damage_reduction = (
                None
                if member.get('damage_reduction') in (None, '')
                else to_text(member.get('damage_reduction'))
            ) if attrs_ok else None
            daily_latest_values = tuple(
                None
                if not attrs_ok or member.get(column) in (None, '')
                else to_text(member.get(column))
                for column in LATEST_ATTR_COLUMNS[2:]
            )
            daily_combat_values = tuple(
                nullable_raw_text(member.get(column)) if attrs_ok else None
                for column in MEMBER_COMBAT_ATTR_COLUMNS
            )
            level_values = tuple(
                to_int(member.get(column))
                for column in MEMBER_LEVEL_COLUMNS
            )
            union_name = latest_union_names.get(
                (region_id, union_id),
                to_text(member.get('union_name')),
            )
            fight_power = to_text(member.get('fight_power') or member.get('fightValue') or '0', '0')
            has_current_power = not count_exact_evidence or (
                re.fullmatch(r'[0-9]{1,128}', fight_power) is not None and int(fight_power) > 0
            )
            if not has_current_power:
                previous_power = conn.execute(
                    '''select last_power from member_union_status
                       where region_id=? and union_id=? and player_id=?''',
                    (region_id, union_id, player_id),
                ).fetchone()
                fight_power = to_text(previous_power[0] if previous_power else None, '0')
            normalized_members.append({
                'region_id': region_id,
                'union_id': union_id,
                'player_id': player_id,
                'server_id': to_int(member.get('server_id') or member.get('serverId')),
                'player_name': to_text(member.get('player_name') or member.get('name')),
                'union_name': union_name,
                'fight_power': fight_power,
                'realm_id': to_int(member.get('realm_id') or member.get('realmsId'), 0),
                'position': to_text(member.get('position')),
                'rate': None if member.get('rate') in (None, '') else to_text(member.get('rate')),
            })
            daily_write = conn.execute(
                f'''
                insert into member_daily_history (
                  player_id, recorded_day, recorded_at, region_id, union_id,
                  server_id, player_name, union_name, fight_power, realm_id,
                  position, rate, damage_buff, damage_reduction,
                  strong_heal, weak_heal, strong_spirit, weak_spirit,
                  parry, reduce_parry, breaking_armor, reduce_breaking_armor,
                  universe_level, universe_puzzle_level, divine_spinal_level,
                  extra_attributes
                ) select
                  ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                  ?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
                  ?, ?, ?, ?, ?,
                  ?
                where ?
                on conflict(player_id, recorded_day) do update set
                  recorded_at=excluded.recorded_at,
                  region_id=excluded.region_id,
                  union_id=excluded.union_id,
                  server_id=excluded.server_id,
                  player_name=excluded.player_name,
                  union_name=excluded.union_name,
                  fight_power=excluded.fight_power,
                  realm_id=excluded.realm_id,
                  position=excluded.position,
                  rate=case
                    when excluded.rate is null or excluded.rate = '' then member_daily_history.rate
                    else excluded.rate
                  end,
                  damage_buff=case
                    when excluded.damage_buff is null or excluded.damage_buff = '' then member_daily_history.damage_buff
                    else excluded.damage_buff
                  end,
                  damage_reduction=case
                    when excluded.damage_reduction is null or excluded.damage_reduction = '' then member_daily_history.damage_reduction
                    else excluded.damage_reduction
                  end,
                  strong_heal=case
                    when excluded.strong_heal is null or excluded.strong_heal = '' then member_daily_history.strong_heal
                    else excluded.strong_heal
                  end,
                  weak_heal=case
                    when excluded.weak_heal is null or excluded.weak_heal = '' then member_daily_history.weak_heal
                    else excluded.weak_heal
                  end,
                  strong_spirit=case
                    when excluded.strong_spirit is null or excluded.strong_spirit = '' then member_daily_history.strong_spirit
                    else excluded.strong_spirit
                  end,
                  weak_spirit=case
                    when excluded.weak_spirit is null or excluded.weak_spirit = '' then member_daily_history.weak_spirit
                    else excluded.weak_spirit
                  end,
                  parry=case
                    when excluded.parry is null or excluded.parry = '' then member_daily_history.parry
                    else excluded.parry
                  end,
                  reduce_parry=case
                    when excluded.reduce_parry is null or excluded.reduce_parry = '' then member_daily_history.reduce_parry
                    else excluded.reduce_parry
                  end,
                  breaking_armor=case
                    when excluded.breaking_armor is null or excluded.breaking_armor = '' then member_daily_history.breaking_armor
                    else excluded.breaking_armor
                  end,
                  reduce_breaking_armor=case
                    when excluded.reduce_breaking_armor is null or excluded.reduce_breaking_armor = '' then member_daily_history.reduce_breaking_armor
                    else excluded.reduce_breaking_armor
                  end,
                  universe_level=case
                    when excluded.universe_level is null then member_daily_history.universe_level
                    else excluded.universe_level
                  end,
                  universe_puzzle_level=case
                    when excluded.universe_puzzle_level is null then member_daily_history.universe_puzzle_level
                    else excluded.universe_puzzle_level
                  end,
                  divine_spinal_level=case
                    when excluded.divine_spinal_level is null then member_daily_history.divine_spinal_level
                    else excluded.divine_spinal_level
                  end,
                  extra_attributes={merge_extra_sql('member_daily_history')}
                where excluded.recorded_at {'>' if count_exact_evidence else '>='} member_daily_history.recorded_at
                ''',
                (
                    player_id,
                    recorded_day,
                    normalized_at,
                    region_id,
                    union_id,
                    to_int(member.get('server_id') or member.get('serverId')),
                    to_text(member.get('player_name') or member.get('name')),
                    union_name,
                    fight_power,
                    to_int(member.get('realm_id') or member.get('realmsId'), 0),
                    to_text(member.get('position')),
                    None if member.get('rate') in (None, '') else to_text(member.get('rate')),
                    daily_damage_buff,
                    daily_damage_reduction,
                    *daily_latest_values,
                    *daily_combat_values,
                    *level_values,
                    extra_attributes,
                    has_current_power,
                ),
            )
            daily_rows += max(0, daily_write.rowcount) if count_exact_evidence else 1
            if count_exact_evidence and daily_write.rowcount:
                persisted_today_power += 1

            # A successful current-month game response may revise a previously
            # saved grade. Missing fields still never erase a successful grade.
            raw_rate = member.get('rate')
            monthly_rate = normalize_game_rate(raw_rate)
            if monthly_rate is not None and 0 <= monthly_rate <= 4:
                check_key = (normalized_at[:7], region_id, union_id, player_id)
                check_sql = '''
                    select last_success_at, last_rate, source from member_monthly_rating_checks
                    where rating_month=? and region_id=? and union_id=? and player_id=?
                '''
                prior_check = conn.execute(check_sql, check_key).fetchone() if count_exact_evidence else None
                store_monthly_rating(
                    conn,
                    rating_month=normalized_at[:7], region_id=region_id,
                    union_id=union_id, player_id=player_id, rate=monthly_rate,
                    first_success_at=normalized_at, source='full-member',
                    server_id=_rating_server_id(member.get('server_id') or member.get('serverId')),
                    refresh_current=True,
                )
                if count_exact_evidence:
                    accepted_check = conn.execute(check_sql, check_key).fetchone()
                    if (accepted_check is not None
                            and tuple(accepted_check) == (normalized_at, monthly_rate, 'full-member')
                            and (prior_check is None or prior_check[0] != normalized_at)):
                        persisted_ratings += 1

            has_level_data = any(value is not None for value in level_values)
            if attrs_ok or has_level_data:
                attribute_values = tuple(
                    None if not attrs_ok or member.get(column) in (None, '')
                    else to_text(member.get(column))
                    for column in LATEST_ATTR_COLUMNS
                )
                combat_attribute_values = tuple(
                    nullable_raw_text(member.get(column)) if attrs_ok else None
                    for column in MEMBER_COMBAT_ATTR_COLUMNS
                )
                latest_error = '' if attrs_ok else to_text(member.get('attr_error'))[:500]
                conn.execute(
                    f'''
                    insert into member_latest_attributes (
                      player_id, server_id, region_id, union_id, player_name,
                      union_name, damage_buff, damage_reduction, strong_heal,
                      weak_heal, strong_spirit, weak_spirit,
                      parry, reduce_parry, breaking_armor, reduce_breaking_armor,
                      universe_level, universe_puzzle_level, divine_spinal_level,
                      extra_attributes,
                      updated_at, last_error
                    ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    on conflict(player_id) do update set
                      server_id=excluded.server_id,
                      region_id=excluded.region_id,
                      union_id=excluded.union_id,
                      player_name=excluded.player_name,
                      union_name=excluded.union_name,
                      damage_buff=case when excluded.damage_buff is null or excluded.damage_buff = '' then member_latest_attributes.damage_buff else excluded.damage_buff end,
                      damage_reduction=case when excluded.damage_reduction is null or excluded.damage_reduction = '' then member_latest_attributes.damage_reduction else excluded.damage_reduction end,
                      strong_heal=case when excluded.strong_heal is null or excluded.strong_heal = '' then member_latest_attributes.strong_heal else excluded.strong_heal end,
                      weak_heal=case when excluded.weak_heal is null or excluded.weak_heal = '' then member_latest_attributes.weak_heal else excluded.weak_heal end,
                      strong_spirit=case when excluded.strong_spirit is null or excluded.strong_spirit = '' then member_latest_attributes.strong_spirit else excluded.strong_spirit end,
                      weak_spirit=case when excluded.weak_spirit is null or excluded.weak_spirit = '' then member_latest_attributes.weak_spirit else excluded.weak_spirit end,
                      parry=case when excluded.parry is null or excluded.parry = '' then member_latest_attributes.parry else excluded.parry end,
                      reduce_parry=case when excluded.reduce_parry is null or excluded.reduce_parry = '' then member_latest_attributes.reduce_parry else excluded.reduce_parry end,
                      breaking_armor=case when excluded.breaking_armor is null or excluded.breaking_armor = '' then member_latest_attributes.breaking_armor else excluded.breaking_armor end,
                      reduce_breaking_armor=case when excluded.reduce_breaking_armor is null or excluded.reduce_breaking_armor = '' then member_latest_attributes.reduce_breaking_armor else excluded.reduce_breaking_armor end,
                      universe_level=case when excluded.universe_level is null then member_latest_attributes.universe_level else excluded.universe_level end,
                      universe_puzzle_level=case when excluded.universe_puzzle_level is null then member_latest_attributes.universe_puzzle_level else excluded.universe_puzzle_level end,
                      divine_spinal_level=case when excluded.divine_spinal_level is null then member_latest_attributes.divine_spinal_level else excluded.divine_spinal_level end,
                      extra_attributes={merge_extra_sql('member_latest_attributes')},
                      updated_at=excluded.updated_at,
                      last_error=excluded.last_error
                    where excluded.updated_at >= member_latest_attributes.updated_at
                    ''',
                    (
                        player_id,
                        to_int(member.get('server_id') or member.get('serverId')),
                        region_id,
                        union_id,
                        to_text(member.get('player_name') or member.get('name')),
                        union_name,
                        *attribute_values,
                        *combat_attribute_values,
                        *level_values,
                        extra_attributes,
                        normalized_at,
                        latest_error,
                    ),
                )
                latest_attr_rows += 1
            if not attrs_ok:
                attr_failures += 1
                error = to_text(member.get('attr_error'))[:500]
                if not has_level_data:
                    conn.execute(
                        '''
                        update member_latest_attributes
                        set last_error = ?
                        where player_id = ?
                        ''',
                        (error, player_id),
                    )
        membership_result = update_union_membership_status(
            conn,
            normalized_members,
            successful_unions,
            normalized_at,
        )
        conn.commit()
    return {
        'ok': True,
        'recordedAt': normalized_at,
        'recordedDay': recorded_day,
        'dailyRows': daily_rows,
        'latestAttributeRows': latest_attr_rows,
        'attributeFailures': attr_failures,
        **({'memberMergeObservations': merge_observations} if observe_member_merge else {}),
        **({'persistedTodayPowerCount': persisted_today_power, 'persistedRatingCount': persisted_ratings,
            'persistedRosterCount': len(normalized_members) if membership_result['membershipUnions'] else 0}
           if count_exact_evidence else {}),
        **membership_result,
    }


def import_full_member_rows(
    members: Iterable[dict[str, Any]],
    *,
    recorded_at: str,
    successful_unions: Iterable[dict[str, Any]] = (),
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    prefer_latest_union_names: bool = True,
    connection: sqlite3.Connection | None = None,
    observe_member_merge: bool = False,
    count_exact_evidence: bool = False,
) -> dict[str, Any]:
    if connection is None:
        return _import_full_member_rows(
            members,
            recorded_at=recorded_at,
            successful_unions=successful_unions,
            db_path=db_path,
            prefer_latest_union_names=prefer_latest_union_names,
            observe_member_merge=observe_member_merge,
            count_exact_evidence=count_exact_evidence,
        )

    original_connect_db = connect_db
    proxy = _NoCloseConnection(connection)
    globals()["connect_db"] = lambda _path=DEFAULT_DB_PATH: proxy
    try:
        return _import_full_member_rows(
            members,
            recorded_at=recorded_at,
            successful_unions=successful_unions,
            db_path=db_path,
            prefer_latest_union_names=prefer_latest_union_names,
            observe_member_merge=observe_member_merge,
            count_exact_evidence=count_exact_evidence,
        )
    finally:
        globals()["connect_db"] = original_connect_db


def import_full_member_pool_artifact(
    artifact_path: pathlib.Path | str,
    *,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Replay one complete full-member gzip artifact into daily member history."""
    path = pathlib.Path(artifact_path)
    if not path.is_file():
        raise FileNotFoundError(f'full member artifact not found: {path}')
    try:
        with gzip.open(path, 'rt', encoding='utf-8') as handle:
            artifact = json.load(handle)
    except (OSError, UnicodeDecodeError, json.JSONDecodeError) as error:
        raise ValueError(f'invalid full member artifact: {path}') from error
    if not isinstance(artifact, dict):
        raise ValueError(f'invalid full member artifact object: {path}')
    if to_text(artifact.get('status')).strip() != 'complete':
        raise ValueError(f'full member artifact is not complete: {path}')

    members = artifact.get('members')
    member_total = to_int(artifact.get('memberTotal'), 0) or 0
    attribute_success = to_int(artifact.get('attributeSuccess'), 0) or 0
    attribute_failed = to_int(artifact.get('attributeFailed'), 0) or 0
    union_total = to_int(artifact.get('unionTotal'), 0) or 0
    union_success = to_int(artifact.get('unionSuccess'), 0) or 0
    union_failed = to_int(artifact.get('unionFailed'), 0) or 0
    if not isinstance(members, list) or member_total <= 0 or len(members) != member_total:
        raise ValueError(f'full member artifact member count mismatch: {path}')
    if attribute_success != member_total or attribute_failed != 0:
        raise ValueError(f'full member artifact attributes are incomplete: {path}')
    if union_total <= 0 or union_success != union_total or union_failed != 0:
        raise ValueError(f'full member artifact union collection is incomplete: {path}')

    completed_at = normalize_recorded_at(artifact.get('completedAt'))
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}', completed_at):
        raise ValueError(f'full member artifact completion time is invalid: {path}')

    successful_unions: set[tuple[int, str]] = set()
    for member in members:
        if not isinstance(member, dict):
            raise ValueError(f'full member artifact has an invalid member row: {path}')
        region_id = to_int(member.get('region_id') or member.get('regionId'), 0) or 0
        union_id = to_text(member.get('union_id') or member.get('unionId')).strip()
        player_id = to_text(member.get('player_id') or member.get('playerId')).strip()
        if region_id <= 0 or not union_id or not player_id:
            raise ValueError(f'full member artifact has an incomplete member identity: {path}')
        if member.get('attrs_ok') is not True:
            raise ValueError(f'full member artifact has a failed attribute row: {path}')
        if not to_text(member.get('damage_buff')).strip() or not to_text(member.get('damage_reduction')).strip():
            raise ValueError(f'full member artifact has missing damage attributes: {path}')
        successful_unions.add((region_id, union_id))

    result = import_full_member_rows(
        members,
        recorded_at=completed_at,
        successful_unions=[
            {'region_id': region_id, 'union_id': union_id}
            for region_id, union_id in sorted(successful_unions)
        ],
        db_path=db_path,
    )
    return {
        'ok': True,
        'artifact': source_path_text(path),
        'memberRows': len(members),
        'unionSuccess': union_success,
        **result,
    }


def query_current_union_members(
    region_id: int,
    union_id: int | str,
    *,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    rating_month: str | None = None,
) -> list[dict[str, Any]]:
    def member_rows(rows: Iterable[sqlite3.Row]) -> list[dict[str, Any]]:
        result = [dict(row) for row in rows]
        for item in result:
            for column in MEMBER_COMBAT_ATTR_COLUMNS:
                item[column] = nullable_raw_text(item[column])
        # The optional raw/status mode also needs the merge gate. Daily and
        # last-seen times are not proof of a fresh rating. This additionally
        # rescues an independently recorded post-merge observation when a
        # monthly snapshot has not yet been backfilled.
        month = rating_month or dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime('%Y-%m')
        state = _query_union_rating_state(
            conn, region_ids=[int(region_id)], union_id=to_text(union_id),
            rating_month=month,
            server_ids=[item['server_id'] for item in result if isinstance(item.get('server_id'), int) and item['server_id'] > 0],
        )
        if state['invalidatedAt']:
            for item in result:
                rate = state['rates'].get(to_text(item['player_id']))
                item['rate'] = str(rate) if rate is not None else None
        return result

    with closing(connect_db(db_path)) as conn:
        has_membership_run = conn.execute(
            '''
            select 1 from member_union_collection_runs
            where region_id = ? and union_id = ? limit 1
            ''',
            (int(region_id), to_text(union_id)),
        ).fetchone() is not None
        has_active_membership_status = conn.execute(
            '''
            select 1 from member_union_status
            where region_id = ? and union_id = ? and departed_at is null limit 1
            ''',
            (int(region_id), to_text(union_id)),
        ).fetchone() is not None
        if (has_membership_run or has_active_membership_status) and rating_month:
            valid_snapshot = rating_validity_sql(
                conn, 'monthly.region_id', 'monthly.first_success_at',
                rating_month, 'status.server_id',
            )
            rows = conn.execute(
                f'''
                select status.player_id, status.server_id, status.player_name,
                       status.last_power as fight_power, status.realm_id,
                       status.position, cast(monthly.rate as text) as rate,
                       monthly.first_success_at as recorded_at,
                       attrs.damage_buff, attrs.damage_reduction, attrs.strong_heal,
                       attrs.weak_heal, attrs.strong_spirit, attrs.weak_spirit,
                       attrs.parry, attrs.reduce_parry, attrs.breaking_armor,
                       attrs.reduce_breaking_armor,
                       attrs.universe_level, attrs.universe_puzzle_level,
                       attrs.divine_spinal_level, attrs.updated_at as attrs_updated_at,
                       attrs.extra_attributes, attrs.last_error as attr_error
                from member_union_status as status
                left join member_monthly_ratings as monthly
                  on monthly.rating_month = ? and monthly.region_id = status.region_id
                 and monthly.union_id = status.union_id and monthly.player_id = status.player_id
                 and {valid_snapshot}
                left join member_latest_attributes as attrs on attrs.player_id = status.player_id
                where status.region_id = ? and status.union_id = ? and status.departed_at is null
                order by length(status.last_power) desc, status.last_power desc, status.player_id
                ''', (rating_month, int(region_id), to_text(union_id)),
            ).fetchall()
            return member_rows(rows)


        if has_membership_run or has_active_membership_status:
            rows = conn.execute(
                '''
                select status.player_id, status.server_id, status.player_name,
                       status.last_power as fight_power, status.realm_id,
                       status.position, status.rate, status.last_seen_at as recorded_at,
                       attrs.damage_buff, attrs.damage_reduction, attrs.strong_heal,
                       attrs.weak_heal, attrs.strong_spirit, attrs.weak_spirit,
                       attrs.parry, attrs.reduce_parry, attrs.breaking_armor,
                       attrs.reduce_breaking_armor,
                       attrs.universe_level, attrs.universe_puzzle_level,
                       attrs.divine_spinal_level,
                       attrs.updated_at as attrs_updated_at,
                       attrs.extra_attributes, attrs.last_error as attr_error
                from member_union_status as status
                left join member_latest_attributes as attrs on attrs.player_id = status.player_id
                where status.region_id = ? and status.union_id = ?
                  and status.departed_at is null
                order by length(status.last_power) desc, status.last_power desc, status.player_id
                ''',
                (int(region_id), to_text(union_id)),
            ).fetchall()
            return member_rows(rows)
        if rating_month:
            valid_snapshot = rating_validity_sql(
                conn, 'monthly.region_id', 'monthly.first_success_at',
                rating_month, 'daily.server_id',
            )
            rows = conn.execute(
                f'''
                with latest as (
                  select max(recorded_day) as recorded_day from member_daily_history
                  where region_id = ? and union_id = ? and substr(recorded_day, 1, 7) = ?
                )
                select daily.player_id, daily.server_id, daily.player_name,
                       daily.fight_power, daily.realm_id, daily.position,
                       cast(monthly.rate as text) as rate,
                       coalesce(monthly.first_success_at, daily.recorded_at) as recorded_at,
                       attrs.damage_buff, attrs.damage_reduction, attrs.strong_heal,
                       attrs.weak_heal, attrs.strong_spirit, attrs.weak_spirit,
                       attrs.parry, attrs.reduce_parry, attrs.breaking_armor,
                       attrs.reduce_breaking_armor,
                       attrs.universe_level, attrs.universe_puzzle_level,
                       attrs.divine_spinal_level, attrs.updated_at as attrs_updated_at,
                       coalesce(nullif(attrs.extra_attributes, ''), daily.extra_attributes) as extra_attributes,
                       attrs.last_error as attr_error
                from member_daily_history as daily inner join latest
                  on latest.recorded_day = daily.recorded_day
                left join member_monthly_ratings as monthly
                  on monthly.rating_month = ? and monthly.region_id = daily.region_id
                 and monthly.union_id = daily.union_id and monthly.player_id = daily.player_id
                 and {valid_snapshot}
                left join member_latest_attributes as attrs on attrs.player_id = daily.player_id
                where daily.region_id = ? and daily.union_id = ?
                order by length(daily.fight_power) desc, daily.fight_power desc, daily.player_id
                ''', (int(region_id), to_text(union_id), rating_month, rating_month, int(region_id), to_text(union_id)),
            ).fetchall()
        else:
            rows = conn.execute(
            '''
            with latest as (
              select max(recorded_day) as recorded_day
              from member_daily_history
              where region_id = ? and union_id = ?
            )
            select daily.player_id, daily.server_id, daily.player_name,
                   daily.fight_power, daily.realm_id, daily.position, daily.rate,
                   daily.recorded_at, attrs.damage_buff, attrs.damage_reduction,
                   attrs.strong_heal, attrs.weak_heal, attrs.strong_spirit,
                   attrs.weak_spirit, attrs.parry, attrs.reduce_parry,
                   attrs.breaking_armor, attrs.reduce_breaking_armor,
                   attrs.universe_level,
                   attrs.universe_puzzle_level, attrs.divine_spinal_level,
                   attrs.updated_at as attrs_updated_at,
                   coalesce(nullif(attrs.extra_attributes, ''), daily.extra_attributes) as extra_attributes,
                   attrs.last_error as attr_error
            from member_daily_history as daily
            inner join latest on latest.recorded_day = daily.recorded_day
            left join member_latest_attributes as attrs on attrs.player_id = daily.player_id
            where daily.region_id = ? and daily.union_id = ?
            order by length(daily.fight_power) desc, daily.fight_power desc, daily.player_id
            ''',
            (int(region_id), to_text(union_id), int(region_id), to_text(union_id)),
            ).fetchall()
        return member_rows(rows)


def normalize_game_rate(value: Any) -> int | None:
    """Normalize a legal game rating without treating booleans/fractions as ratings.

    The game uses the integer domain 0..4. Some decoded artifacts may carry
    that domain as a decimal string, so accept only the exact string forms
    ``'0'`` through ``'4'`` in addition to actual non-boolean integers.
    """
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        rate = value
    elif isinstance(value, str) and value.strip() in {'0', '1', '2', '3', '4'}:
        rate = int(value.strip())
    else:
        return None
    return rate if 0 <= rate <= 4 else None


def _rating_server_id(value: Any) -> int | None:
    # Legacy roster rows can use 0 to mean "server not returned". The source
    # region still supplies a valid cutoff; don't fail an otherwise legal
    # rating write or mistake this placeholder for an actual server.
    server_id = None if isinstance(value, bool) else to_int(value)
    return server_id if server_id is not None and server_id > 0 else None


def _valid_rating_month(value: Any) -> str:
    month = to_text(value).strip()
    match = re.fullmatch(r'(\d{4})-(\d{2})', month)
    if not match:
        raise ValueError('rating_month must use YYYY-MM format')
    year, month_number = (int(part) for part in match.groups())
    if year < 1 or not 1 <= month_number <= 12:
        raise ValueError('rating_month must be a valid calendar month')
    return month


def _next_month_start(month: str) -> str:
    first = dt.date.fromisoformat(f'{month}-01')
    return (first.replace(day=28) + dt.timedelta(days=4)).replace(day=1).isoformat()


def _rating_evidence_server_sql(conn: sqlite3.Connection, tables: set[str], alias: str) -> str | None:
    # Resolve identity only, never the mutable roster's last-seen timestamp.
    if 'member_union_status' not in tables or not any(
        row[1] == 'server_id' for row in conn.execute('pragma table_info(member_union_status)')
    ):
        return None
    return (
        '(select rating_identity.server_id from member_union_status as rating_identity '
        f'where rating_identity.region_id = {alias}.region_id '
        f'and rating_identity.union_id = {alias}.union_id '
        f'and rating_identity.player_id = {alias}.player_id limit 1)'
    )


def _query_union_rating_state(
    conn: sqlite3.Connection,
    *,
    region_ids: Iterable[int],
    union_id: str,
    rating_month: str,
    server_ids: Iterable[int] = (),
) -> dict[str, Any]:
    """Gate raw JSON by independent game-rating evidence, not its update time."""
    month = _valid_rating_month(rating_month)
    regions = {value for value in region_ids if isinstance(value, int) and not isinstance(value, bool) and value > 0}
    servers = {value for value in server_ids if isinstance(value, int) and not isinstance(value, bool) and value > 0}
    uid = to_text(union_id).strip()
    if not uid or len(regions) > 128 or len(servers) > 1024:
        raise ValueError('invalid rating visibility identity')
    year, number = (int(part) for part in month.split('-'))
    month_end = f'{year + (number == 12):04d}-{1 if number == 12 else number + 1:02d}-01'
    tables = {
        to_text(row[0]) for row in conn.execute(
            "select name from sqlite_master where type = 'table'"
        ).fetchall()
    }
    cutoffs: list[str] = []
    # At most two indexed cutoff lookups, not one query per guild member.
    for table, column, scope in (
        ('rating_merge_invalidations', 'region_id', regions),
        ('rating_merge_server_invalidations', 'server_id', servers),
    ):
        if table in tables and scope:
            placeholders = ','.join('?' for _ in scope)
            value = conn.execute(
                f'select max(invalidated_at) from {table} '
                f'where {column} in ({placeholders}) and invalidated_at < ?',
                [*sorted(scope), month_end],
            ).fetchone()[0]
            if value:
                cutoffs.append(to_text(value))
    cutoff = max(cutoffs, default=None)
    if not cutoff:
        return {'invalidatedAt': None, 'rates': {}}
    result: dict[str, int] = {}
    if 'member_monthly_ratings' in tables:
        valid = rating_validity_sql(
            conn, 'monthly.region_id', 'monthly.first_success_at', month,
            _rating_evidence_server_sql(conn, tables, 'monthly'),
        )
        for row in conn.execute(
            f'''select player_id, rate from member_monthly_ratings as monthly
                where rating_month = ? and union_id = ? and first_success_at >= ?
                  and typeof(rate) = 'integer' and rate between 0 and 4 and {valid}
                order by first_success_at asc, rowid asc''',
            (month, uid, cutoff),
        ):
            result.setdefault(to_text(row[0]), int(row[1]))
    if 'member_rating_observations' in tables:
        valid = rating_validity_sql(
            conn, 'observations.region_id', 'observations.recorded_at', month,
            _rating_evidence_server_sql(conn, tables, 'observations'),
        )
        for row in conn.execute(
            f'''select player_id, rate from member_rating_observations as observations
                where union_id = ? and recorded_at >= ? and recorded_at >= ? and recorded_at < ?
                  and typeof(rate) = 'integer' and rate between 0 and 4 and {valid}
                order by recorded_at asc, rowid asc''',
            (uid, f'{month}-01', cutoff, month_end),
        ):
            result.setdefault(to_text(row[0]), int(row[1]))
    return {'invalidatedAt': cutoff, 'rates': result}


def query_union_rating_state(
    db_path: pathlib.Path | str,
    *,
    region_ids: Iterable[int],
    union_id: str,
    rating_month: str,
    server_ids: Iterable[int] = (),
    quota_home_server_id: int | None = None,
    quota_source_region_ids: Iterable[int] = (),
) -> dict[str, Any]:
    with closing(_connect_db_read_only(db_path)) as conn:
        conn.execute('begin')
        state = _query_union_rating_state(
            conn, region_ids=region_ids, union_id=union_id,
            rating_month=rating_month, server_ids=server_ids,
        )
        if quota_home_server_id is not None:
            from rating_quota_collection import quota_coverage

            target = {
                'unionId': union_id,
                'homeServerId': quota_home_server_id,
                'sourceRegionIds': list(quota_source_region_ids),
            }
            quota = quota_coverage(conn, None, rating_month, [target], include_grades=True)
            state['quotaGrades'] = quota[union_id]['grades']
        return state


def query_monthly_rated_members(
    conn: sqlite3.Connection,
    rating_month: str,
    *,
    union_id: str | None = None,
    required_keys: set[tuple[int, str, str]] | None = None,
) -> dict[tuple[int, str, str], int]:
    """Read valid ratings for one month, preferring snapshots and rescuing from observations.

    This is intentionally a read-only query over the immutable monthly table
    and append-only game observations. Daily history and member status are
    not rating evidence: their ``rate`` fields can be retained across failed
    or later collections and do not identify a trustworthy monthly result.
    """
    month = _valid_rating_month(rating_month)
    # The planner only needs identities with a verified day point. Query their
    # guilds in bounded batches; rescue observations only for missing keys.
    if required_keys is not None:
        if union_id is not None:
            raise ValueError('choose one rating scope')
        if not required_keys:
            return {}
        guilds = sorted({key[1] for key in required_keys})
        if len(guilds) > 400:
            batches: dict[str, int] = {uid: i // 400 for i, uid in enumerate(guilds)}
            grouped = [set() for _ in range((len(guilds) + 399) // 400)]
            for key in required_keys:
                grouped[batches[key[1]]].add(key)
            return {key: rate for group in grouped
                    for key, rate in query_monthly_rated_members(conn, month, required_keys=group).items()}
    guild_filter = 'and union_id = ?' if union_id is not None else ''
    guild_args = (union_id,) if union_id is not None else ()
    if required_keys is not None:
        guild_args = tuple(guilds)
        guild_filter = 'and union_id in (' + ','.join('?' for _ in guild_args) + ')'
    tables = {
        to_text(row[0])
        for row in conn.execute(
            "select name from sqlite_master where type = 'table'"
        ).fetchall()
    }
    rating_tables = {'member_monthly_ratings', 'member_rating_observations'}
    if not (tables & rating_tables):
        raise sqlite3.OperationalError('history database has no monthly rating evidence tables')
    result: dict[tuple[int, str, str], int] = {}
    if 'member_monthly_ratings' in tables:
        valid_snapshot = rating_validity_sql(
            conn, 'monthly.region_id', 'monthly.first_success_at', month,
            _rating_evidence_server_sql(conn, tables, 'monthly'),
        )
        rows = conn.execute(
            f'''
            select region_id, union_id, player_id, rate
            from member_monthly_ratings as monthly
            where rating_month = ?
              {guild_filter}
              and typeof(rate) = 'integer'
              and rate between 0 and 4
              and {valid_snapshot}
            ''',
            (month, *guild_args),
        ).fetchall()
        for row in rows:
            key = (int(row[0]), to_text(row[1]), to_text(row[2]))
            result[key] = int(row[3])

    if required_keys is not None:
        result = {key: value for key, value in result.items() if key in required_keys}
        missing = required_keys.difference(result)
        if not missing:
            return result
        guild_args = tuple(sorted({key[1] for key in missing}))
        guild_filter = 'and union_id in (' + ','.join('?' for _ in guild_args) + ')'
    if 'member_rating_observations' in tables:
        start = f'{month}-01'
        year, month_number = (int(part) for part in month.split('-'))
        next_month_number = 1 if month_number == 12 else month_number + 1
        next_month_year = year + 1 if month_number == 12 else year
        next_month = f'{next_month_year:04d}-{next_month_number:02d}-01'
        valid_observation = rating_validity_sql(
            conn, 'observations.region_id', 'observations.recorded_at', month,
            _rating_evidence_server_sql(conn, tables, 'observations'),
        )
        rows = conn.execute(
            f'''
            select region_id, union_id, player_id, rate
            from member_rating_observations as observations
            where recorded_at >= ? and recorded_at < ?
              {guild_filter}
              and typeof(rate) = 'integer'
              and rate between 0 and 4
              and {valid_observation}
            order by recorded_at asc, rowid asc
            ''',
            (start, next_month, *guild_args),
        ).fetchall()
        for row in rows:
            key = (int(row[0]), to_text(row[1]), to_text(row[2]))
            # A monthly snapshot is the first successful value. Observations
            # rescue missing snapshots only and never overwrite that value.
            if required_keys is None or key in required_keys:
                result.setdefault(key, int(row[3]))
    return result


def _connect_db_read_only(db_path: pathlib.Path | str) -> sqlite3.Connection:
    """Open an existing history database without creating or migrating it."""
    path = pathlib.Path(db_path)
    if not path.is_file():
        raise FileNotFoundError(f'history database is unavailable: {path}')
    conn = sqlite3.connect(f'{path.resolve().as_uri()}?mode=ro', uri=True)
    conn.row_factory = sqlite3.Row
    return conn


def query_monthly_rated_members_from_db(
    db_path: pathlib.Path | str,
    rating_month: str,
) -> dict[tuple[int, str, str], int]:
    """Read monthly rating keys from an existing database without schema writes."""
    month = _valid_rating_month(rating_month)
    with closing(_connect_db_read_only(db_path)) as conn:
        return query_monthly_rated_members(conn, month)


def query_monthly_rating_union_keys(
    db_path: pathlib.Path | str,
    rating_month: str,
) -> list[str]:
    """Return rated region/union identities for one month from valid stored ratings."""
    month = _valid_rating_month(rating_month)
    year, month_number = (int(part) for part in month.split('-'))
    next_month_number = 1 if month_number == 12 else month_number + 1
    next_month_year = year + 1 if month_number == 12 else year
    month_start = f'{month}-01'
    month_end = f'{next_month_year:04d}-{next_month_number:02d}-01'

    with closing(_connect_db_read_only(db_path)) as conn:
        tables = {
            to_text(row[0])
            for row in conn.execute(
                "select name from sqlite_master where type = 'table'"
            ).fetchall()
        }
        has_monthly = 'member_monthly_ratings' in tables
        has_observations = 'member_rating_observations' in tables
        if not has_monthly and not has_observations:
            raise sqlite3.OperationalError(
                'history database has no monthly rating evidence tables'
            )

        selects: list[str] = []
        params: list[str] = []
        if has_monthly:
            valid_snapshot = rating_validity_sql(
                conn, 'monthly.region_id', 'monthly.first_success_at', month,
                _rating_evidence_server_sql(conn, tables, 'monthly'),
            )
            selects.append(
                f'''
                select region_id, union_id
                from member_monthly_ratings as monthly
                where rating_month = ?
                  and typeof(rate) = 'integer'
                  and rate between 0 and 4
                  and {valid_snapshot}
                '''
            )
            params.append(month)
        if has_observations:
            valid_observation = rating_validity_sql(
                conn, 'observations.region_id', 'observations.recorded_at', month,
                _rating_evidence_server_sql(conn, tables, 'observations'),
            )
            selects.append(
                f'''
                select region_id, union_id
                from member_rating_observations as observations
                where recorded_at >= ? and recorded_at < ?
                  and typeof(rate) = 'integer'
                  and rate between 0 and 4
                  and {valid_observation}
                '''
            )
            params.extend((month_start, month_end))
        rows = conn.execute(' union '.join(selects), params).fetchall()

    # Preserve the previous public key format while avoiding player-level
    # materialization; UNION already de-duplicates the region/union pairs.
    return sorted({f'{int(row[0])}:{to_text(row[1])}' for row in rows})


def query_departed_union_members(
    region_id: int,
    union_id: int | str,
    *,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> list[dict[str, Any]]:
    with closing(connect_db(db_path)) as conn:
        rows = conn.execute(
            '''
            select player_id, server_id, player_name, last_power,
                   realm_id, departed_at, last_seen_at
            from member_union_status
            where region_id = ? and union_id = ? and departed_at is not null
            order by departed_at desc, length(last_power) desc, last_power desc, player_id
            ''',
            (int(region_id), to_text(union_id)),
        ).fetchall()
    return [dict(row) for row in rows]


def query_joined_union_members(
    region_id: int,
    union_id: int | str,
    *,
    days: int = 30,
    as_of: str | None = None,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> list[dict[str, Any]]:
    """Observed joins, one latest event per player; baseline sightings are not joins."""
    normalized_as_of = normalize_recorded_at(as_of)
    end = dt.datetime.strptime(normalized_as_of[:19], '%Y-%m-%d %H:%M:%S')
    time_where = 'and event_at <= ?'
    time_params: list[Any] = [normalized_as_of]
    if days > 0:
        cutoff = (end - dt.timedelta(days=days)).strftime('%Y-%m-%d %H:%M:%S')
        time_where += ' and event_at >= ?'
        time_params.append(cutoff)
    with closing(connect_db(db_path)) as conn:
        rows = conn.execute(
            f'''
            with latest_join as (
              select player_id, max(event_at) as joined_at
              from member_union_events
              where region_id = ? and union_id = ? and event_type = 'joined' {time_where}
              group by player_id
            )
            select event.player_id, event.player_name, event.last_power as joined_power,
                   event.realm_id, latest.joined_at,
                   case when status.player_id is null then null
                        when status.departed_at is null then 1 else 0 end as current_member
            from latest_join latest
            join member_union_events event
              on event.region_id = ? and event.union_id = ?
              and event.player_id = latest.player_id and event.event_type = 'joined'
              and event.event_at = latest.joined_at
            left join member_union_status status
              on status.region_id = event.region_id and status.union_id = event.union_id
              and status.player_id = event.player_id
            order by latest.joined_at desc, length(event.last_power) desc,
                     event.last_power desc, event.player_id
            ''',
            [int(region_id), to_text(union_id), *time_params, int(region_id), to_text(union_id)],
        ).fetchall()
    return [dict(row) for row in rows]


def query_union_member_changes(
    region_id: int,
    union_id: int | str,
    *,
    days: int = 30,
    as_of: str | None = None,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> dict[str, int]:
    normalized_as_of = normalize_recorded_at(as_of)
    if days > 0:
        end = dt.datetime.strptime(normalized_as_of[:19], '%Y-%m-%d %H:%M:%S')
        cutoff = (end - dt.timedelta(days=days)).strftime('%Y-%m-%d %H:%M:%S')
        time_where = 'and event_at >= ? and event_at <= ?'
        time_params: list[Any] = [cutoff, normalized_as_of]
    else:
        time_where = 'and event_at <= ?'
        time_params = [normalized_as_of]
    with closing(connect_db(db_path)) as conn:
        rows = conn.execute(
            f'''
            select event_type, count(*) as amount
            from member_union_events
            where region_id = ? and union_id = ? {time_where}
            group by event_type
            ''',
            [int(region_id), to_text(union_id), *time_params],
        ).fetchall()
    counts = {to_text(row['event_type']): int(row['amount']) for row in rows}
    return {
        'days': max(0, int(days)),
        'joined': counts.get('joined', 0),
        'left': counts.get('departed', 0),
    }


def connect_db(
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    *,
    check_same_thread: bool = True,
) -> sqlite3.Connection:
    path = pathlib.Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path, check_same_thread=check_same_thread)
    conn.row_factory = sqlite3.Row
    init_db(conn)
    return conn


def persist_game_ratings(
    rows: Iterable[dict[str, Any]],
    *,
    region_id: int,
    union_id: str | int,
    recorded_at: str,
    job_id: str,
    attempt_sequence: int,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    connection: sqlite3.Connection | None = None,
) -> dict[str, int]:
    """Persist one game's member-rating observation without member-snapshot side effects.

    Only active members already present in ``member_union_status`` are eligible.
    Replaying the same ``(job_id, attempt_sequence, player_id)`` is a no-op.
    A caller-owned connection is never committed by this function.
    """
    materialized_rows = list(rows)
    if isinstance(region_id, bool) or not isinstance(region_id, int) or region_id <= 0:
        raise ValueError('region_id must be a positive integer')
    normalized_union_id = to_text(union_id).strip()
    if not normalized_union_id:
        raise ValueError('union_id is required')
    normalized_job_id = to_text(job_id).strip()
    if not normalized_job_id:
        raise ValueError('job_id is required')
    if (
        isinstance(attempt_sequence, bool)
        or not isinstance(attempt_sequence, int)
        or attempt_sequence <= 0
    ):
        raise ValueError('attempt_sequence must be a positive integer')
    normalized_at = normalize_recorded_at(recorded_at)
    if not re.fullmatch(r'\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}', normalized_at):
        raise ValueError('recorded_at must include a valid date and time')
    recorded_day = normalized_at[:10]

    valid_rows: list[tuple[str, int]] = []
    for row in materialized_rows:
        if not isinstance(row, dict):
            continue
        player_value = row.get('player_id')
        if player_value in (None, ''):
            player_value = row.get('playerId')
        player_id = to_text(player_value).strip()
        rate = row.get('rate')
        if (
            not player_id
            or isinstance(rate, bool)
            or not isinstance(rate, int)
            or rate < 0
            or rate > 4
        ):
            continue
        valid_rows.append((player_id, rate))

    owns_connection = connection is None
    conn = connect_db(db_path) if owns_connection else connection
    assert conn is not None
    started_transaction = False
    savepoint = f'manual_rating_{id(conn):x}'
    savepoint_started = False
    observed = 0
    monthly_updated = 0
    status_updated = 0
    daily_updated = 0
    try:
        if not conn.in_transaction:
            conn.execute('begin immediate' if owns_connection else 'begin')
            started_transaction = True
        conn.execute(f'savepoint {savepoint}')
        savepoint_started = True

        for player_id, rate in valid_rows:
            inserted = conn.execute(
                '''
                insert or ignore into member_rating_observations (
                  job_id, attempt_sequence, region_id, union_id,
                  player_id, rate, recorded_at
                )
                select ?, ?, ?, ?, ?, ?, ?
                from member_union_status
                where region_id = ? and union_id = ? and player_id = ?
                  and departed_at is null
                limit 1
                ''',
                (
                    normalized_job_id,
                    attempt_sequence,
                    region_id,
                    normalized_union_id,
                    player_id,
                    rate,
                    normalized_at,
                    region_id,
                    normalized_union_id,
                    player_id,
                ),
            )
            if inserted.rowcount != 1:
                continue
            observed += 1
            member_server = conn.execute(
                'select server_id from member_union_status '
                'where region_id = ? and union_id = ? and player_id = ?',
                (region_id, normalized_union_id, player_id),
            ).fetchone()
            monthly_updated += store_monthly_rating(
                conn, rating_month=normalized_at[:7], region_id=region_id,
                union_id=normalized_union_id, player_id=player_id, rate=rate,
                first_success_at=normalized_at, source='game',
                server_id=_rating_server_id(member_server[0]) if member_server else None,
                refresh_current=True,
            )
            status_updated += max(0, conn.execute(
                '''
                update member_union_status
                set rate = ?
                where region_id = ? and union_id = ? and player_id = ?
                  and departed_at is null
                ''',
                (str(rate), region_id, normalized_union_id, player_id),
            ).rowcount)
            daily_updated += max(0, conn.execute(
                '''
                update member_daily_history
                set rate = ?
                where player_id = ? and recorded_day = ?
                  and region_id = ? and union_id = ?
                ''',
                (str(rate), player_id, recorded_day, region_id, normalized_union_id),
            ).rowcount)

        conn.execute(f'release savepoint {savepoint}')
        savepoint_started = False
        if owns_connection:
            conn.commit()
        return {
            'received': len(materialized_rows),
            'valid': len(valid_rows),
            'observed': observed,
            'monthlyUpdated': monthly_updated,
            'statusUpdated': status_updated,
            'dailyUpdated': daily_updated,
            'skipped': len(materialized_rows) - observed,
        }
    except Exception:
        if savepoint_started:
            conn.execute(f'rollback to savepoint {savepoint}')
            conn.execute(f'release savepoint {savepoint}')
        if owns_connection or started_transaction:
            conn.rollback()
        raise
    finally:
        if owns_connection:
            conn.close()


def backfill_monthly_ratings(
    *,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> dict[str, int]:
    """Backfill immutable monthly snapshots only from legal game observations.

    The operation is idempotent and partitions observations by their recorded
    month. Daily rates are not game-rating evidence and are never promoted into
    monthly snapshots. Existing monthly rows, including legacy-daily rows, are
    left unchanged unless a confirmed merge expired that period. Expired rows
    are archived before a fresh observation replaces them.
    """
    with closing(connect_db(db_path)) as conn:
        before = conn.execute('select count(*) from member_monthly_ratings').fetchone()[0]
        rows = conn.execute(
            '''
            select region_id, union_id, player_id, rate, recorded_at
            from member_rating_observations
            where typeof(rate) = 'integer' and rate between 0 and 4
            order by recorded_at asc, rowid asc
            ''',
        )
        for row in rows:
            identity = conn.execute(
                'select server_id from member_union_status '
                'where region_id = ? and union_id = ? and player_id = ?',
                (row['region_id'], row['union_id'], row['player_id']),
            ).fetchone()
            store_monthly_rating(
                conn, rating_month=row['recorded_at'][:7], region_id=row['region_id'],
                union_id=row['union_id'], player_id=row['player_id'], rate=row['rate'],
                first_success_at=row['recorded_at'], source='legacy-observation',
                server_id=_rating_server_id(identity[0]) if identity else None,
            )
        conn.commit()
        after = conn.execute('select count(*) from member_monthly_ratings').fetchone()[0]
    return {'before': int(before), 'inserted': int(after - before), 'total': int(after)}


def refresh_current_month_ratings_from_observations(
    *,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    rating_month: str | None = None,
    apply: bool = False,
    expected_plan_sha256: str = '',
) -> dict[str, Any]:
    """Repair already-captured current grades without inventing merge events.

    Only a strictly newer, legal game observation whose grade differs from an
    existing monthly row is considered. Preview is read-only. Applying requires
    its exact preview hash and archives each replaced row through the regular
    writer. No JSON/daily fallback, missing value, or historical month is used.
    """
    current_month = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).strftime('%Y-%m')
    month = _valid_rating_month(rating_month or current_month)
    if month != current_month:
        raise ValueError('refresh is restricted to the current Shanghai month')
    if apply and not re.fullmatch(r'[0-9a-f]{64}', expected_plan_sha256):
        raise ValueError('apply requires the SHA256 from a read-only preview')
    connection = connect_db(db_path) if apply else _connect_db_read_only(db_path)
    with closing(connection) as conn:
        if apply:
            conn.execute('begin immediate')
        has_checks = conn.execute(
            "select 1 from sqlite_master where type='table' and name='member_monthly_rating_checks'"
        ).fetchone() is not None
        checks_join = '''left join member_monthly_rating_checks as checks
            on checks.rating_month = monthly.rating_month
            and checks.region_id = monthly.region_id and checks.union_id = monthly.union_id
            and checks.player_id = monthly.player_id''' if has_checks else ''
        checks_time = 'checks.last_success_at' if has_checks else 'null'
        rows = conn.execute(
            f'''
            with latest as (
              select region_id, union_id, player_id, rate, recorded_at,
                row_number() over (
                  partition by region_id, union_id, player_id
                  order by recorded_at desc, rowid desc
                ) as position
              from member_rating_observations
              where recorded_at >= ? and recorded_at < ?
                and typeof(rate) = 'integer' and rate between 0 and 4
            )
            select observations.region_id, observations.union_id,
              observations.player_id, observations.rate, observations.recorded_at,
              monthly.rate as old_rate, monthly.first_success_at as old_at,
              monthly.source as old_source, status.server_id,
              {checks_time} as last_checked_at
            from latest as observations
            inner join member_monthly_ratings as monthly
              on monthly.rating_month = ?
              and monthly.region_id = observations.region_id
              and monthly.union_id = observations.union_id
              and monthly.player_id = observations.player_id
            left join member_union_status as status
              on status.region_id = observations.region_id
              and status.union_id = observations.union_id
              and status.player_id = observations.player_id
            {checks_join}
            where observations.position = 1
              and observations.recorded_at > monthly.first_success_at
              and observations.recorded_at > coalesce({checks_time}, monthly.first_success_at)
              and observations.rate <> monthly.rate
            order by observations.region_id, observations.union_id, observations.player_id
            ''',
            (f'{month}-01', _next_month_start(month), month),
        ).fetchall()
        material = []
        candidates = []
        guilds: dict[tuple[int, str], int] = {}
        for row in rows:
            server_id = _rating_server_id(row['server_id'])
            cutoff = get_rating_cutoff(conn, row['region_id'], month, server_id)
            if cutoff and row['recorded_at'] < cutoff:
                continue
            candidates.append(row)
            material.append([
                row['region_id'], row['union_id'], row['player_id'],
                row['old_rate'], row['old_at'], row['old_source'],
                row['rate'], row['recorded_at'], server_id, cutoff,
                row['last_checked_at'],
            ])
            key = (row['region_id'], row['union_id'])
            guilds[key] = guilds.get(key, 0) + 1
        digest = hashlib.sha256(json.dumps(
            material, ensure_ascii=False, separators=(',', ':'),
        ).encode('utf-8')).hexdigest()
        result = {
            'ok': True, 'ratingMonth': month, 'applied': apply,
            'candidateMembers': len(candidates), 'candidateGuilds': len(guilds),
            'planSha256': digest, 'updated': 0, 'archived': 0,
            'guilds': [
                {'regionId': region, 'unionId': union, 'members': count}
                for (region, union), count in sorted(guilds.items())
            ],
        }
        if not apply:
            return result
        if candidates and digest != expected_plan_sha256:
            raise ValueError('rating repair preview changed; rerun the read-only preview')
        before_archive = conn.execute(
            'select count(*) from member_monthly_ratings_merge_archive'
        ).fetchone()[0]
        for row in candidates:
            result['updated'] += store_monthly_rating(
                conn, rating_month=month, region_id=row['region_id'],
                union_id=row['union_id'], player_id=row['player_id'], rate=row['rate'],
                first_success_at=row['recorded_at'], source='game-refresh-backfill',
                server_id=_rating_server_id(row['server_id']), refresh_current=True,
            )
        result['archived'] = conn.execute(
            'select count(*) from member_monthly_ratings_merge_archive'
        ).fetchone()[0] - before_archive
        if result['updated'] != len(candidates) or result['archived'] != len(candidates):
            raise RuntimeError('rating repair count mismatch; transaction will roll back')
        conn.commit()
        return result


def load_snapshot(path: pathlib.Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding='utf-8'))


def validate_complete_member_attrs(artifact: dict[str, Any], snapshot_path: pathlib.Path) -> None:
    member_count = to_int(artifact.get('memberCount'), 0) or 0
    ok_count = to_int(artifact.get('okCount'), 0) or 0
    if member_count > 0 and ok_count < member_count:
        raise PartialMemberAttrsError(
            f'成员属性不完整 {ok_count}/{member_count}：{snapshot_path}'
        )
    for detail in artifact.get('unions') or []:
        if not isinstance(detail, dict):
            continue
        detail_member_count = to_int(detail.get('memberCount'), 0) or 0
        detail_ok_count = to_int(detail.get('okCount'), 0) or 0
        if detail_member_count > 0 and detail_ok_count < detail_member_count:
            union = detail.get('union') or {}
            name = union.get('union_name') if isinstance(union, dict) else ''
            raise PartialMemberAttrsError(
                f'成员属性不完整 {detail_ok_count}/{detail_member_count} {name}：{snapshot_path}'
            )


def union_key(union: dict[str, Any]) -> str:
    return to_text(union.get('unionId') or union.get('union_id'))


def union_power(union: dict[str, Any]) -> str:
    return to_text(
        union.get('union_fight_raw')
        or union.get('union_fight_value')
        or union.get('union_fight_text')
        or '0',
        '0',
    )


def union_rows_from_artifact(artifact: dict[str, Any]) -> list[dict[str, Any]]:
    by_key: dict[str, dict[str, Any]] = {}
    for union in artifact.get('topUnions') or []:
        if isinstance(union, dict) and union_key(union):
            by_key[union_key(union)] = dict(union)
    for detail in artifact.get('unions') or []:
        if not isinstance(detail, dict):
            continue
        union = detail.get('union') or {}
        if not isinstance(union, dict) or not union_key(union):
            continue
        merged = {**by_key.get(union_key(union), {}), **union}
        merged['_detailMemberCount'] = detail.get('memberCount')
        merged['_detailOkCount'] = detail.get('okCount')
        by_key[union_key(union)] = merged
    return list(by_key.values())


def selected_raw_value(result: dict[str, Any], key: str) -> str:
    selected = result.get('selectedRaw') or {}
    return to_text(selected.get(key))


def iter_member_rows(artifact: dict[str, Any]) -> Iterable[tuple[dict[str, Any], dict[str, Any]]]:
    for detail in artifact.get('unions') or []:
        if not isinstance(detail, dict):
            continue
        union = detail.get('union') or {}
        if not isinstance(union, dict) or not union_key(union):
            continue
        for result in detail.get('memberResults') or []:
            if isinstance(result, dict):
                yield union, result


def full_member_rows_from_snapshot(
    region_id: int,
    member_rows: Iterable[tuple[dict[str, Any], dict[str, Any]]],
) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for union, result in member_rows:
        member = result.get('member') or {}
        if not isinstance(member, dict):
            continue
        player_id = to_text(member.get('playerId') or member.get('idx_in_response')).strip()
        union_id = union_key(union)
        if not player_id or not union_id:
            continue
        combat_values = member_combat_attribute_values(result, member)
        rows.append({
            'region_id': region_id,
            'union_id': union_id,
            'union_name': to_text(union.get('union_name')),
            'player_id': player_id,
            'server_id': to_int(member.get('serverId')),
            'player_name': to_text(member.get('name')),
            'fight_power': to_text(
                member.get('fight_raw')
                or member.get('fight_value')
                or member.get('fightValue')
                or '0',
                '0',
            ),
            'realm_id': to_int(member.get('realmsId'), 0),
            'position': member.get('position'),
            'rate': member.get('rate'),
            'damage_buff': selected_raw_value(result, '增伤'),
            'damage_reduction': selected_raw_value(result, '减伤'),
            'strong_heal': selected_raw_value(result, '强疗'),
            'weak_heal': selected_raw_value(result, '弱疗'),
            'strong_spirit': selected_raw_value(result, '强灵'),
            'weak_spirit': selected_raw_value(result, '弱灵'),
            **dict(zip(MEMBER_COMBAT_ATTR_COLUMNS, combat_values)),
            'extra_attributes': member_extra_attributes_json(result),
            'universe_level': to_int(result.get('universe_level')),
            'universe_puzzle_level': to_int(result.get('universe_puzzle_level')),
            'divine_spinal_level': to_int(result.get('divine_spinal_level')),
            'attrs_ok': result.get('ok') is True,
            'attr_error': to_text(result.get('error')),
        })
    return rows


def import_snapshot_file(
    snapshot_path: pathlib.Path | str,
    *,
    region_id: int | None = None,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    observe_member_merge: bool = False,
) -> dict[str, Any]:
    path = pathlib.Path(snapshot_path)
    artifact = load_snapshot(path)
    validate_complete_member_attrs(artifact, path)
    region = region_id or to_int(path.parent.name, 0) or 0
    if region <= 0:
        raise ValueError(f'无法从路径推断 regionId：{path}')
    recorded_at = normalize_recorded_at(artifact.get('createdAt')) or timestamp_from_snapshot_name(path)
    if not recorded_at:
        recorded_at = timestamp_from_snapshot_name(path) or normalize_recorded_at('')
    source_path = source_path_text(path)
    unions = union_rows_from_artifact(artifact)
    member_rows = list(iter_member_rows(artifact))
    full_member_rows = full_member_rows_from_snapshot(region, member_rows)
    successful_unions = [
        {'region_id': region, 'union_id': union_key(detail.get('union') or {})}
        for detail in artifact.get('unions') or []
        if isinstance(detail, dict)
        and to_int(detail.get('detailRet'), 0) == 0
        and union_key(detail.get('union') or {})
    ]
    recorded_day = recorded_at[:10]

    with closing(connect_db(db_path)) as conn:
        latest_today = conn.execute(
            '''
            select max(recorded_at)
            from collection_runs
            where region_id = ? and substr(recorded_at, 1, 10) = ?
            ''',
            (region, recorded_day),
        ).fetchone()[0]
        if latest_today and latest_today > recorded_at:
            return {
                'ok': True,
                'skippedOlderToday': True,
                'regionId': region,
                'recordedAt': recorded_at,
                'latestRecordedAt': latest_today,
                'sourcePath': source_path,
                'unionRows': 0,
                'memberRows': 0,
            }

        # Successful direct topology remains a reference independent of member
        # completeness. It cannot clear ratings: only a real member-observed
        # tier upgrade may advance the automatic rating epoch.
        if artifact.get('crossServersRet') == 0 and not isinstance(artifact.get('crossServersRet'), bool):
            record_cross_region_observation(
                conn, region_id=region, server_ids=artifact.get('crossServers') or [],
                recorded_at=recorded_at, response_ret=0, source_path=source_path,
                invalidate_ratings=False,
            )

        # 一次采集代表该跨区当天的完整 topN 与成员集；保留较晚采集时，
        # 必须同时清理旧的运行、妖盟和成员行，避免下榜妖盟/成员残留。
        if latest_today:
            for table in ('collection_runs', 'union_power_history', 'member_attr_history'):
                conn.execute(
                    f'delete from {table} where region_id = ? and substr(recorded_at, 1, 10) = ?',
                    (region, recorded_day),
                )

        conn.execute(
            '''
            insert into collection_runs (
              region_id, recorded_at, source_path, top_n, cross_server_count,
              union_count, member_count, ok_count, snapshot_json
            ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
            on conflict(source_path) do update set
              region_id=excluded.region_id,
              recorded_at=excluded.recorded_at,
              top_n=excluded.top_n,
              cross_server_count=excluded.cross_server_count,
              union_count=excluded.union_count,
              member_count=excluded.member_count,
              ok_count=excluded.ok_count,
              snapshot_json=excluded.snapshot_json,
              imported_at=datetime('now')
            ''',
            (
                region,
                recorded_at,
                source_path,
                to_int(artifact.get('topN')),
                to_int(artifact.get('crossServerCount') or len(artifact.get('crossServers') or [])),
                to_int(artifact.get('unionCount') or len(artifact.get('topUnions') or [])),
                to_int(artifact.get('memberCount')),
                to_int(artifact.get('okCount')),
                json.dumps({
                    'createdAt': artifact.get('createdAt'),
                    'crossServers': artifact.get('crossServers') or [],
                    'topN': artifact.get('topN'),
                }, ensure_ascii=False),
            ),
        )

        for union in unions:
            uid = union_key(union)
            if not uid:
                continue
            conn.execute(
                '''
                insert into union_power_history (
                  region_id, union_id, server_id, union_name, union_rank,
                  total_power, member_count, ok_count, leader_name, recorded_at, source_path
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                on conflict(region_id, union_id, recorded_at) do update set
                  server_id=excluded.server_id,
                  union_name=excluded.union_name,
                  union_rank=excluded.union_rank,
                  total_power=excluded.total_power,
                  member_count=excluded.member_count,
                  ok_count=excluded.ok_count,
                  leader_name=excluded.leader_name,
                  source_path=excluded.source_path
                ''',
                (
                    region,
                    uid,
                    to_int(union.get('serverId')),
                    to_text(union.get('union_name')),
                    to_int(union.get('union_rank')),
                    union_power(union),
                    to_int(union.get('amount') or union.get('_detailMemberCount')),
                    to_int(union.get('_detailOkCount')),
                    to_text(union.get('leaderName')),
                    recorded_at,
                    source_path,
                ),
            )

        for union, result in member_rows:
            member = result.get('member') or {}
            if not isinstance(member, dict):
                continue
            player_id = to_text(member.get('playerId') or member.get('idx_in_response'))
            uid = union_key(union)
            if not uid or not player_id:
                continue
            combat_values = member_combat_attribute_values(result, member)
            conn.execute(
                f'''
                insert into member_attr_history (
                  region_id, union_id, player_id, server_id, player_name, union_name,
                  fight_power, position, rate, realm_id,
                  damage_buff, damage_reduction, strong_heal, weak_heal, strong_spirit, weak_spirit,
                  parry, reduce_parry, breaking_armor, reduce_breaking_armor,
                  universe_level, universe_puzzle_level, divine_spinal_level,
                  extra_attributes,
                  ok, error, recorded_at, source_path
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                on conflict(region_id, union_id, player_id, recorded_at) do update set
                  server_id=excluded.server_id,
                  player_name=excluded.player_name,
                  union_name=excluded.union_name,
                  fight_power=excluded.fight_power,
                  position=excluded.position,
                  rate=excluded.rate,
                  realm_id=excluded.realm_id,
                  damage_buff=excluded.damage_buff,
                  damage_reduction=excluded.damage_reduction,
                  strong_heal=excluded.strong_heal,
                  weak_heal=excluded.weak_heal,
                  strong_spirit=excluded.strong_spirit,
                  weak_spirit=excluded.weak_spirit,
                  parry=case when excluded.parry is null or excluded.parry = '' then member_attr_history.parry else excluded.parry end,
                  reduce_parry=case when excluded.reduce_parry is null or excluded.reduce_parry = '' then member_attr_history.reduce_parry else excluded.reduce_parry end,
                  breaking_armor=case when excluded.breaking_armor is null or excluded.breaking_armor = '' then member_attr_history.breaking_armor else excluded.breaking_armor end,
                  reduce_breaking_armor=case when excluded.reduce_breaking_armor is null or excluded.reduce_breaking_armor = '' then member_attr_history.reduce_breaking_armor else excluded.reduce_breaking_armor end,
                  universe_level=case when excluded.universe_level is null then member_attr_history.universe_level else excluded.universe_level end,
                  universe_puzzle_level=case when excluded.universe_puzzle_level is null then member_attr_history.universe_puzzle_level else excluded.universe_puzzle_level end,
                  divine_spinal_level=case when excluded.divine_spinal_level is null then member_attr_history.divine_spinal_level else excluded.divine_spinal_level end,
                  extra_attributes={merge_extra_sql('member_attr_history')},
                  ok=excluded.ok,
                  error=excluded.error,
                  source_path=excluded.source_path
                ''',
                (
                    region,
                    uid,
                    player_id,
                    to_int(member.get('serverId')),
                    to_text(member.get('name')),
                    to_text(union.get('union_name')),
                    to_text(member.get('fight_raw') or member.get('fight_value') or member.get('fightValue') or '0'),
                    to_text(member.get('position')),
                    to_text(member.get('rate')),
                    to_text(member.get('realmsId')),
                    selected_raw_value(result, '增伤'),
                    selected_raw_value(result, '减伤'),
                    selected_raw_value(result, '强疗'),
                    selected_raw_value(result, '弱疗'),
                    selected_raw_value(result, '强灵'),
                    selected_raw_value(result, '弱灵'),
                    *combat_values,
                    to_int(result.get('universe_level')),
                    to_int(result.get('universe_puzzle_level')),
                    to_int(result.get('divine_spinal_level')),
                    member_extra_attributes_json(result) if result.get('ok') else None,
                    1 if result.get('ok') else 0,
                    to_text(result.get('error')),
                    recorded_at,
                    source_path,
                ),
            )
        conn.commit()

    member_result = import_full_member_rows(
        full_member_rows,
        recorded_at=recorded_at,
        successful_unions=successful_unions,
        db_path=db_path,
        observe_member_merge=observe_member_merge,
    )
    return {
        'ok': True,
        'regionId': region,
        'recordedAt': recorded_at,
        'sourcePath': source_path,
        'unionRows': len(unions),
        'memberRows': len(member_rows),
        'membershipRows': member_result.get('membershipUnions', 0),
    }


def iter_snapshot_files(cross_root: pathlib.Path) -> Iterable[tuple[int, pathlib.Path]]:
    if not cross_root.exists():
        return
    for region_dir in sorted(cross_root.iterdir(), key=lambda p: p.name):
        if not region_dir.is_dir() or not region_dir.name.isdigit():
            continue
        region_id = int(region_dir.name)
        files = sorted(region_dir.glob('cross_top3_union_member_attrs_*.json'))
        for path in files:
            if path.name.endswith('_latest.json'):
                continue
            yield region_id, path


def import_all_snapshots(
    cross_root: pathlib.Path | str = DEFAULT_CROSS_ROOT,
    *,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    with closing(connect_db(db_path)):
        pass
    imported_files = 0
    union_rows = 0
    member_rows = 0
    skipped_partial = 0
    errors: list[dict[str, str]] = []
    for region_id, path in iter_snapshot_files(pathlib.Path(cross_root)) or []:
        try:
            result = import_snapshot_file(path, region_id=region_id, db_path=db_path)
            imported_files += 1
            union_rows += int(result.get('unionRows') or 0)
            member_rows += int(result.get('memberRows') or 0)
        except PartialMemberAttrsError:
            skipped_partial += 1
        except Exception as exc:  # pragma: no cover - CLI 诊断路径
            errors.append({'path': str(path), 'error': f'{type(exc).__name__}: {exc}'})
    return {
        'ok': not errors,
        'importedFiles': imported_files,
        'unionRows': union_rows,
        'memberRows': member_rows,
        'skippedPartial': skipped_partial,
        'errors': errors,
    }


def _import_exact_union_power(
    results: list[Any],
    exact_union_id: str,
    source_path: str,
    db_path: pathlib.Path | str,
) -> dict[str, Any]:
    if not isinstance(exact_union_id, str) or not re.fullmatch(r'[1-9][0-9]{0,31}', exact_union_id):
        raise ValueError('invalid exact union id')
    matches = [
        row for row in results
        if isinstance(row, dict) and to_text(row.get('union_id')) == exact_union_id
    ]
    if len(matches) != 1 or matches[0].get('status') != 'success' or matches[0].get('stale') is True:
        raise ValueError('expected one fresh successful exact union observation')
    row = matches[0]
    region, server = (to_text(row.get(key)) for key in ('source_region_id', 'server_id'))
    power = to_text(row.get('total_power_raw') or row.get('total_power'))
    if not all(re.fullmatch(r'[1-9][0-9]{0,15}', value) for value in (region, server)):
        raise ValueError('missing or invalid exact union region/server')
    if not re.fullmatch(r'[0-9]{1,128}', power) or not int(power):
        raise ValueError('missing or invalid exact union power')
    try:
        observed_at = dt.datetime.fromisoformat(to_text(row.get('queried_at')).replace('Z', '+00:00'))
        if observed_at.tzinfo is None:
            raise ValueError('missing time zone')
        recorded_at = normalize_recorded_at(observed_at.isoformat())
    except (ValueError, OverflowError) as error:
        raise ValueError('missing or invalid exact union observation time') from error
    region_id, server_id = int(region), int(server)

    with closing(connect_db(db_path)) as conn:
        conn.execute('BEGIN IMMEDIATE')
        previous = conn.execute(
            '''select union_rank, union_name, leader_name, recorded_at
               from union_power_history where region_id = ? and union_id = ?
               order by recorded_at desc limit 1''',
            (region_id, exact_union_id),
        ).fetchone()
        skipped = previous is not None and previous['recorded_at'] >= recorded_at
        if not skipped:
            conn.execute(
                '''insert into union_power_history (
                     region_id, union_id, server_id, union_name, union_rank, total_power,
                     member_count, leader_name, recorded_at, source_path
                   ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)''',
                (
                    region_id, exact_union_id, server_id,
                    to_text(row.get('alliance_name')) or (previous['union_name'] if previous else ''),
                    previous['union_rank'] if previous else None, power,
                    to_int(row.get('member_count'), 0),
                    to_text(row.get('leader_name')) or (previous['leader_name'] if previous else ''),
                    recorded_at, f'{source_path}{EXACT_UNION_SOURCE_MARKER}{exact_union_id}',
                ),
            )
        conn.commit()
    return {
        'ok': not skipped,
        'recordedAt': recorded_at,
        'importedRegions': int(not skipped),
        'skippedRegions': int(skipped),
        'unionRows': int(not skipped),
        'quotaRows': 0,
        'sourcePath': source_path,
    }


def import_full_union_pool_file(
    artifact_path: pathlib.Path | str,
    *,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    exact_union_id: str | None = None,
) -> dict[str, Any]:
    """Import current all-union summaries without replacing member history."""
    from rating_quota_collection import persist_quota_observations

    path = pathlib.Path(artifact_path)
    artifact = load_snapshot(path)
    results = artifact.get('results') if isinstance(artifact, dict) else None
    if not isinstance(results, list):
        raise ValueError(f'全妖盟结果缺少 results：{path}')
    source_path = source_path_text(path)
    if exact_union_id is not None:
        return _import_exact_union_power(results, exact_union_id, source_path, db_path)
    recorded_at = normalize_recorded_at(
        artifact.get('completedAt') or artifact.get('startedAt')
    )
    recorded_day = recorded_at[:10]
    by_region: dict[int, list[dict[str, Any]]] = {}
    for result in results:
        if (
            not isinstance(result, dict)
            or result.get('status') != 'success'
            or result.get('stale') is True
        ):
            continue
        region_id = to_int(result.get('source_region_id'), 0) or 0
        if region_id <= 0 or not to_text(result.get('union_id')).strip():
            continue
        by_region.setdefault(region_id, []).append(result)

    imported_regions = 0
    skipped_regions = 0
    union_rows = 0
    with closing(connect_db(db_path)) as conn:
        for region_id, region_results in sorted(by_region.items()):
            latest_today = conn.execute(
                '''
                select max(recorded_at)
                from collection_runs
                where region_id = ? and substr(recorded_at, 1, 10) = ?
                ''',
                (region_id, recorded_day),
            ).fetchone()[0]
            if latest_today and latest_today > recorded_at:
                skipped_regions += 1
                continue

            # This artifact is the authoritative union set for the region/day.
            # Member rows are intentionally retained because this collector does
            # not fetch member attributes.
            conn.execute(
                'delete from collection_runs where region_id = ? and substr(recorded_at, 1, 10) = ?',
                (region_id, recorded_day),
            )
            conn.execute(
                'delete from union_power_history where region_id = ? and substr(recorded_at, 1, 10) = ?',
                (region_id, recorded_day),
            )

            ranked = sorted(
                region_results,
                key=lambda row: to_int(
                    row.get('total_power_raw') or row.get('total_power'), 0
                ) or 0,
                reverse=True,
            )
            region_source = f'{source_path}#region={region_id}'
            member_count = sum(to_int(row.get('member_count'), 0) or 0 for row in ranked)
            server_count = len({
                to_int(row.get('server_id'))
                for row in ranked
                if to_int(row.get('server_id')) is not None
            })
            conn.execute(
                '''
                insert into collection_runs (
                  region_id, recorded_at, source_path, top_n, cross_server_count,
                  union_count, member_count, ok_count, snapshot_json
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ''',
                (
                    region_id,
                    recorded_at,
                    region_source,
                    len(ranked),
                    server_count,
                    len(ranked),
                    member_count,
                    None,
                    json.dumps({
                        'source': 'full-union-pool',
                        'completedAt': artifact.get('completedAt'),
                        'status': artifact.get('status'),
                    }, ensure_ascii=False),
                ),
            )
            for rank, result in enumerate(ranked, 1):
                union_id = to_text(result.get('union_id'))
                union_name = to_text(result.get('alliance_name'))
                conn.execute(
                    '''
                    insert into union_power_history (
                      region_id, union_id, server_id, union_name, union_rank,
                      total_power, member_count, ok_count, leader_name, recorded_at, source_path
                    ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ''',
                    (
                        region_id,
                        union_id,
                        to_int(result.get('server_id')),
                        union_name,
                        rank,
                        to_text(
                            result.get('total_power_raw')
                            or result.get('total_power')
                            or '0'
                        ),
                        to_int(result.get('member_count'), 0),
                        None,
                        to_text(result.get('leader_name')),
                        recorded_at,
                        region_source,
                    ),
                )
                if union_name:
                    conn.execute(
                        '''
                        update member_union_status
                        set union_name = ?
                        where region_id = ? and union_id = ? and departed_at is null
                        ''',
                        (union_name, region_id, union_id),
                    )
                    conn.execute(
                        '''
                        update member_latest_attributes
                        set union_name = ?
                        where region_id = ? and union_id = ?
                        ''',
                        (union_name, region_id, union_id),
                    )
                    conn.execute(
                        '''
                        update member_daily_history
                        set union_name = ?
                        where region_id = ? and union_id = ? and recorded_day = ?
                        ''',
                        (union_name, region_id, union_id, recorded_day),
                    )
                union_rows += 1
            imported_regions += 1
        quota_rows = persist_quota_observations(
            db_path, (row for rows in by_region.values() for row in rows), connection=conn,
        )
        conn.commit()
    return {
        'ok': True,
        'recordedAt': recorded_at,
        'importedRegions': imported_regions,
        'skippedRegions': skipped_regions,
        'unionRows': union_rows,
        'quotaRows': quota_rows,
        'sourcePath': source_path,
    }


def backfill_rating_quotas(
    db_path: pathlib.Path | str,
    outputs_root: pathlib.Path | str,
    rating_month: str,
    *,
    apply: bool = False,
) -> dict[str, Any]:
    """Copy recorded quota evidence into SQLite without rerunning collection."""
    from rating_quota_collection import iter_quota_artifact_rows, persist_quota_observations

    month = _valid_rating_month(rating_month)
    if not pathlib.Path(db_path).is_file():
        raise FileNotFoundError('history database is unavailable')
    observation_count = 0

    def count_observations():
        nonlocal observation_count
        for observation in iter_quota_artifact_rows(outputs_root, month):
            observation_count += 1
            yield observation

    if apply:
        stored = persist_quota_observations(db_path, count_observations())
    else:
        observation_count = sum(1 for _ in iter_quota_artifact_rows(outputs_root, month))
        stored = 0
    return {
        'ok': True,
        'ratingMonth': month,
        'observations': observation_count,
        'stored': stored,
        'applied': apply,
    }


def sync_latest_union_names(
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
    *,
    recorded_day: str = '',
) -> dict[str, Any]:
    """Apply the latest collected alliance name to current member-facing tables."""
    day = recorded_day.strip() or time.strftime('%Y-%m-%d')
    status_rows = 0
    attribute_rows = 0
    daily_rows = 0
    with closing(connect_db(db_path)) as conn:
        latest_names = conn.execute(
            '''
            select region_id, union_id, union_name
            from (
              select region_id, union_id, union_name,
                     row_number() over (
                       partition by region_id, union_id
                       order by recorded_at desc
                     ) as name_rank
              from union_power_history
              where union_name is not null and union_name != ''
            )
            where name_rank = 1
            '''
        ).fetchall()
        for row in latest_names:
            region_id = to_int(row['region_id'], 0) or 0
            union_id = to_text(row['union_id'])
            union_name = to_text(row['union_name'])
            if region_id <= 0 or not union_id or not union_name:
                continue
            status_rows += conn.execute(
                '''
                update member_union_status
                set union_name = ?
                where region_id = ? and union_id = ? and departed_at is null
                  and coalesce(union_name, '') != ?
                ''',
                (union_name, region_id, union_id, union_name),
            ).rowcount
            attribute_rows += conn.execute(
                '''
                update member_latest_attributes
                set union_name = ?
                where region_id = ? and union_id = ?
                  and coalesce(union_name, '') != ?
                ''',
                (union_name, region_id, union_id, union_name),
            ).rowcount
            daily_rows += conn.execute(
                '''
                update member_daily_history
                set union_name = ?
                where region_id = ? and union_id = ? and recorded_day = ?
                  and coalesce(union_name, '') != ?
                ''',
                (union_name, region_id, union_id, day, union_name),
            ).rowcount
        conn.commit()
    return {
        'ok': True,
        'recordedDay': day,
        'knownUnions': len(latest_names),
        'memberStatusRows': status_rows,
        'latestAttributeRows': attribute_rows,
        'memberDailyRows': daily_rows,
    }


def compact_history_to_daily_latest(
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """压缩历史库：运行、妖盟和成员各自仅保留当天最晚记录。"""
    with closing(connect_db(db_path)) as conn:
        removed_union_rows = conn.execute(
            '''
            delete from union_power_history as history
            where exists (
              select 1
              from union_power_history as newer
              where newer.region_id = history.region_id
                and newer.union_id = history.union_id
                and substr(newer.recorded_at, 1, 10) = substr(history.recorded_at, 1, 10)
                and newer.recorded_at > history.recorded_at
            )
            '''
        ).rowcount
        removed_member_rows = conn.execute(
            '''
            delete from member_attr_history as history
            where exists (
              select 1
              from member_attr_history as newer
              where newer.region_id = history.region_id
                and newer.union_id = history.union_id
                and newer.player_id = history.player_id
                and substr(newer.recorded_at, 1, 10) = substr(history.recorded_at, 1, 10)
                and newer.recorded_at > history.recorded_at
            )
            '''
        ).rowcount
        removed_collection_runs = conn.execute(
            '''
            delete from collection_runs as run
            where run.recorded_at <> (
              select max(other.recorded_at)
              from collection_runs as other
              where other.region_id = run.region_id
                and substr(other.recorded_at, 1, 10) = substr(run.recorded_at, 1, 10)
            )
            '''
        ).rowcount

        conn.commit()
    return {
        'ok': True,
        'removedCollectionRuns': removed_collection_runs,
        'removedUnionRows': removed_union_rows,
        'removedMemberRows': removed_member_rows,
    }


def query_union_power_history(
    region_id: int,
    union_id: int | str,
    *,
    days: int = 0,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> list[dict[str, Any]]:
    params: list[Any] = [int(region_id), to_text(union_id)]
    where = 'where region_id = ? and union_id = ?'
    if days and days > 0:
        cutoff = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(time.time() - days * 86400))
        where += ' and recorded_at >= ?'
        params.append(cutoff)
    with closing(connect_db(db_path)) as conn:
        rows = conn.execute(
            f'''
            with filtered as (
              select recorded_at, total_power, member_count, union_name, union_rank, server_id
              from union_power_history
              {where}
            ), latest_per_day as (
              select substr(recorded_at, 1, 10) as day, max(recorded_at) as recorded_at
              from filtered
              group by substr(recorded_at, 1, 10)
            )
            select filtered.recorded_at, filtered.total_power, filtered.member_count,
                   filtered.union_name, filtered.union_rank, filtered.server_id
            from filtered
            inner join latest_per_day
              on latest_per_day.recorded_at = filtered.recorded_at
            order by filtered.recorded_at asc
            ''',
            params,
        ).fetchall()
    return [
        {
            'recorded_at': row['recorded_at'],
            'total_power': row['total_power'],
            'member_count': row['member_count'] or 0,
            'union_name': row['union_name'] or '',
            'union_rank': row['union_rank'],
            'server_id': row['server_id'],
        }
        for row in rows
    ]


def query_union_monthly_trends(
    region_id: int,
    union_id: int | str,
    *,
    month: str = '',
    start_date: str = '',
    end_date: str = '',
    view: str = 'power',
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> dict[str, Any]:
    """Summarize power changes and attribute records set inside an inclusive date range."""
    normalized_month = to_text(month).strip()
    if normalized_month and not re.fullmatch(r'\d{4}-(0[1-9]|1[0-2])', normalized_month):
        raise ValueError('month must use YYYY-MM')

    def parse_date(value: str, label: str) -> dt.date:
        normalized = to_text(value).strip()
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', normalized):
            raise ValueError(f'{label} must use YYYY-MM-DD')
        try:
            return dt.date.fromisoformat(normalized)
        except ValueError as exc:
            raise ValueError(f'{label} must use YYYY-MM-DD') from exc

    normalized_start_date = to_text(start_date).strip()
    normalized_end_date = to_text(end_date).strip()
    if bool(normalized_start_date) != bool(normalized_end_date):
        raise ValueError('start_date and end_date must be provided together')
    use_collected_range = False
    if normalized_start_date:
        range_start = parse_date(normalized_start_date, 'start_date')
        range_end = parse_date(normalized_end_date, 'end_date')
    elif normalized_month:
        range_start = dt.date.fromisoformat(f'{normalized_month}-01')
        range_end = (range_start.replace(day=28) + dt.timedelta(days=4)).replace(day=1) - dt.timedelta(days=1)
    else:
        range_end = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).date()
        range_start = range_end.replace(day=1)
        if range_end.day == 1:
            range_start = (range_start - dt.timedelta(days=1)).replace(day=1)
        else:
            use_collected_range = True
    if range_start > range_end:
        raise ValueError('start_date cannot be after end_date')

    attribute_columns = (*MEMBER_DAILY_ATTR_COLUMNS, *MEMBER_COMBAT_ATTR_COLUMNS)
    attribute_projection = ', '.join(attribute_columns)
    latest_projection = ', '.join(f'attrs.{column}' for column in attribute_columns)
    has_attribute_text = ' or '.join(f"nullif(trim({column}), '') is not null" for column in attribute_columns)

    def optional_int(value: Any) -> int | None:
        text = to_text(value).strip().replace(',', '')
        if not text:
            return None
        try:
            return int(text)
        except ValueError:
            return None

    def parse_attribute(value: Any) -> Decimal | None:
        text = to_text(value).strip().replace(',', '')
        if not re.fullmatch(r'[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)', text):
            return None
        return Decimal(text)

    def attribute_text(value: Decimal) -> str:
        return format(value, 'f') if value else '0'

    def attribute_delta(baseline: Decimal | None, peak: Decimal | None) -> str | None:
        if baseline is None or peak is None:
            return None
        if peak <= baseline:
            return '0'
        # Align decimal scales before subtraction so even very large point
        # values retain every digit, without a fixed Decimal precision cap.
        scale = min(baseline.as_tuple().exponent, peak.as_tuple().exponent)
        with localcontext() as context:
            context.prec = max(baseline.adjusted(), peak.adjusted()) - scale + 2
            return attribute_text(peak - baseline)

    def record_attribute_peak(peaks: dict[str, Decimal], row: sqlite3.Row, columns: Iterable[str]) -> None:
        for column in columns:
            value = parse_attribute(row[column])
            previous = peaks.get(column)
            if value is not None and (previous is None or value > previous):
                peaks[column] = value

    def record_row_attribute_peaks(peaks: dict[str, Decimal], row: sqlite3.Row) -> None:
        record_attribute_peak(peaks, row, attribute_columns)
        for key, value in parse_extra_attribute_values(row_column_value(row, 'extra_attributes')).items():
            previous = peaks.get(key)
            if previous is None or value > previous:
                peaks[key] = value

    def legacy_delta_number(value: str | None) -> int | float | None:
        if value is None:
            return None
        decimal = Decimal(value)
        return int(decimal) if decimal == decimal.to_integral_value() else float(decimal)

    normalized_region_id = int(region_id)
    normalized_union_id = to_text(union_id)
    with closing(connect_db(db_path)) as conn:
        def table_columns(table: str) -> set[str]:
            return {to_text(row[1]) for row in conn.execute(f'pragma table_info({table})')}

        has_daily_extra = 'extra_attributes' in table_columns('member_daily_history')
        has_latest_extra = 'extra_attributes' in table_columns('member_latest_attributes')
        daily_extra_projection = ', extra_attributes' if has_daily_extra else ''
        latest_extra_projection = ', attrs.extra_attributes' if has_latest_extra else ', null as extra_attributes'
        extra_text_condition = " or nullif(trim(extra_attributes), '') is not null" if has_daily_extra else ''
        has_any_attribute_text = f"({has_attribute_text}){extra_text_condition}"
        active_rows = conn.execute(
            f'''
            select status.player_id, status.player_name, status.union_name, {latest_projection}{latest_extra_projection}
            from member_union_status as status
            left join member_latest_attributes as attrs on attrs.player_id = status.player_id
            where status.region_id = ? and status.union_id = ? and status.departed_at is null
            order by status.player_id
            ''',
            (normalized_region_id, normalized_union_id),
        ).fetchall()
        active_members = {
            to_text(row['player_id']): to_text(row['player_name'])
            for row in active_rows
        }
        latest_attributes_by_member = {
            to_text(row['player_id']): {
                'currentDamageBuff': row['damage_buff'],
                'currentDamageReduction': row['damage_reduction'],
                'currentStrongSpirit': row['strong_spirit'],
                'currentWeakSpirit': row['weak_spirit'],
                'currentStrongHeal': row['strong_heal'],
                'currentWeakHeal': row['weak_heal'],
            }
            for row in active_rows
        }
        latest_rows_by_member = {to_text(row['player_id']): row for row in active_rows}
        if not active_members:
            return {
                'month': range_start.strftime('%Y-%m'),
                'months': [],
                'availableDates': [],
                'bonusAvailableDates': [],
                'startDate': range_start.isoformat(),
                'endDate': range_end.isoformat(),
                'guildName': '',
                'memberCount': 0,
                'power': {'sampleCount': 0, 'improvedCount': 0, 'totalDelta': '0', 'highest': None, 'lowest': None, 'rows': []},
                'bonus': {'sampleCount': 0, 'improvedCount': 0, 'damageBuffDeltaTotal': 0, 'damageReductionDeltaTotal': 0, 'highest': None, 'lowest': None, 'rows': []},
            }
        placeholders = ', '.join('?' for _ in active_members)
        available_date_rows = conn.execute(
            f'''
            select distinct recorded_day
            from member_daily_history
            where region_id = ? and union_id = ?
              and player_id in ({placeholders})
              and recorded_day != ''
              and (
                nullif(trim(fight_power), '') is not null
                or nullif(trim(damage_buff), '') is not null
                or nullif(trim(damage_reduction), '') is not null
              )
            order by recorded_day asc
            ''',
            [normalized_region_id, normalized_union_id, *active_members],
        ).fetchall()
        available_dates = [to_text(row['recorded_day']) for row in available_date_rows]
        bonus_available_date_rows = conn.execute(
            f'''
            select recorded_day, {attribute_projection}{daily_extra_projection}
            from member_daily_history
            where region_id = ? and union_id = ?
              and player_id in ({placeholders})
              and recorded_day != ''
              and ({has_any_attribute_text})
            order by recorded_day asc
            ''',
            [normalized_region_id, normalized_union_id, *active_members],
        )
        bonus_days: set[str] = set()
        for row in bonus_available_date_rows:
            day = to_text(row['recorded_day'])
            if day in bonus_days:
                continue
            if (any(parse_attribute(row[column]) is not None for column in attribute_columns)
                    or parse_extra_attribute_values(row_column_value(row, 'extra_attributes'))):
                bonus_days.add(day)
        bonus_available_dates = sorted(bonus_days)
        selected_start_date = range_start.isoformat()
        selected_end_date = range_end.isoformat()
        if use_collected_range:
            if view == 'bonus':
                sampled_days = [day for day in bonus_available_dates if selected_start_date <= day <= selected_end_date]
            else:
                # Historical rows may contain only attributes or a zero placeholder for missing power.
                power_candidates = conn.execute(
                    f'''
                    select recorded_day, fight_power
                    from member_daily_history
                    where region_id = ? and union_id = ?
                      and player_id in ({placeholders})
                      and recorded_day between ? and ?
                      and nullif(trim(fight_power), '') is not null
                    ''',
                    [normalized_region_id, normalized_union_id, *active_members, selected_start_date, selected_end_date],
                )
                sampled_days = sorted({
                    to_text(row['recorded_day']) for row in power_candidates
                    if (optional_int(row['fight_power']) or 0) > 0
                })
            if sampled_days:
                selected_start_date, selected_end_date = sampled_days[0], sampled_days[-1]
        selected_month = selected_start_date[:7]
        month_rows = conn.execute(
            f'''
            select player_id, player_name, recorded_day, recorded_at, fight_power, realm_id,
                   {attribute_projection}{daily_extra_projection}
            from member_daily_history
            where region_id = ? and union_id = ?
              and player_id in ({placeholders})
              and recorded_day >= ? and recorded_day <= ?
            order by recorded_day asc, recorded_at asc, player_id asc
            ''',
            [normalized_region_id, normalized_union_id, *active_members, selected_start_date, selected_end_date],
        ).fetchall()

        period_peaks: dict[str, dict[str, Decimal]] = {}
        for row in month_rows:
            record_row_attribute_peaks(period_peaks.setdefault(to_text(row['player_id']), {}), row)
        # Use the stable player ID, not their current guild, for the historical record.
        # Stream only rows for players with an attribute sample inside the selected range.
        prior_peaks: dict[str, dict[str, Decimal]] = {
            player_id: {} for player_id, peaks in period_peaks.items() if peaks
        }
        if prior_peaks:
            prior_placeholders = ', '.join('?' for _ in prior_peaks)
            prior_rows = conn.execute(
                f'''
                select player_id, {attribute_projection}{daily_extra_projection}
                from member_daily_history
                where player_id in ({prior_placeholders})
                  and recorded_day != '' and recorded_day < ?
                  and ({has_any_attribute_text})
                ''',
                [*prior_peaks, selected_start_date],
            )
            for row in prior_rows:
                player_id = to_text(row['player_id'])
                record_row_attribute_peaks(prior_peaks[player_id], row)

    months = sorted({to_text(row['recorded_day'])[:7] for row in month_rows if to_text(row['recorded_day'])[:7]}, reverse=True)
    rows_by_member: dict[str, list[sqlite3.Row]] = {player_id: [] for player_id in active_members}
    for row in month_rows:
        rows_by_member[to_text(row['player_id'])].append(row)

    power_rows: list[dict[str, Any]] = []
    bonus_rows: list[dict[str, Any]] = []
    overall_power_base = 0
    overall_power_delta = 0
    for player_id, player_name in active_members.items():
        member_rows = rows_by_member.get(player_id, [])
        display_name = next((to_text(row['player_name']) for row in member_rows if to_text(row['player_name'])), player_name)
        power_values = [optional_int(row['fight_power']) for row in member_rows]
        # Collection importers can use 0 for missing battle power. It is not
        # a sample and must not cause a false decline or zero denominator.
        power_values = [value for value in power_values if value is not None and value > 0]
        level_values = [optional_int(row['realm_id']) for row in member_rows]
        level_values = [value for value in level_values if value is not None]
        min_power = min(power_values) if power_values else None
        max_power = max(power_values) if power_values else None
        power_delta = None
        power_delta_percent = None
        if len(power_values) >= 2:
            start_power, end_power = power_values[0], power_values[-1]
            power_delta = max(0, end_power - start_power)
            power_delta_percent = round(power_delta * 100 / start_power, 1)
            overall_power_base += start_power
            overall_power_delta += power_delta
        power_rows.append({
            'name': display_name,
            'minPower': str(min_power) if min_power is not None else None,
            'maxPower': str(max_power) if max_power is not None else None,
            'powerDelta': str(power_delta) if power_delta is not None else None,
            'powerDeltaPercent': power_delta_percent,
            'minLevel': min(level_values) if level_values else None,
            'maxLevel': max(level_values) if level_values else None,
            'levelDelta': max(level_values) - min(level_values) if level_values else None,
        })

        attributes = {}
        baseline = prior_peaks.get(player_id, {})
        peaks = period_peaks.get(player_id, {})
        for column in attribute_columns:
            current = parse_attribute(latest_rows_by_member[player_id][column])
            attributes[column] = {
                'current': attribute_text(current) if current is not None else None,
                'delta': attribute_delta(baseline.get(column), peaks.get(column)),
            }
        extra_current = parse_extra_attribute_values(
            row_column_value(latest_rows_by_member[player_id], 'extra_attributes')
        )
        for key in EXTRA_ATTRIBUTE_KEY_BY_LABEL.values():
            current = extra_current.get(key)
            delta = attribute_delta(baseline.get(key), peaks.get(key))
            if current is None and delta is None:
                continue
            attributes[key] = {
                'current': attribute_text(current) if current is not None else None,
                'delta': delta,
            }
        buff_delta = legacy_delta_number(attributes['damage_buff']['delta'])
        reduction_delta = legacy_delta_number(attributes['damage_reduction']['delta'])
        bonus_rows.append({
            'attributes': attributes,
            'name': display_name,
            **{
                key: optional_int(value)
                for key, value in latest_attributes_by_member[player_id].items()
            },
            'damageBuffDelta': buff_delta,
            'damageReductionDelta': reduction_delta,
            'bonusDelta': buff_delta + reduction_delta if buff_delta is not None and reduction_delta is not None else None,
        })

    power_samples = [row for row in power_rows if row['powerDelta'] is not None]
    power_improved = [row for row in power_samples if int(to_text(row['powerDelta'])) > 0]
    overall_power_delta_percent = (
        ((overall_power_delta * 1000 + overall_power_base // 2) // overall_power_base) / 10
        if overall_power_base > 0 else None
    )
    bonus_samples = [row for row in bonus_rows if row['bonusDelta'] is not None]
    bonus_improved = [row for row in bonus_samples if row['bonusDelta'] > 0]
    power_rows.sort(key=lambda row: (optional_int(row['maxPower']) or -1, row['name']), reverse=True)
    bonus_rows.sort(key=lambda row: (row['bonusDelta'] is not None, row['bonusDelta'] or 0, row['name']), reverse=True)

    def power_summary(row: dict[str, Any] | None) -> dict[str, Any] | None:
        if row is None:
            return None
        return {'name': row['name'], 'powerDelta': row['powerDelta'], 'powerDeltaPercent': row['powerDeltaPercent']}

    def bonus_summary(row: dict[str, Any] | None) -> dict[str, Any] | None:
        if row is None:
            return None
        return {'name': row['name'], 'bonusDelta': row['bonusDelta']}

    return {
        'month': selected_month,
        'months': months,
        'availableDates': available_dates,
        'bonusAvailableDates': bonus_available_dates,
        'startDate': selected_start_date,
        'endDate': selected_end_date,
        'guildName': to_text(active_rows[0]['union_name']) if active_rows else '',
        'memberCount': len(active_members),
        'power': {
            'sampleCount': len(power_samples),
            'improvedCount': len(power_improved),
            'totalDelta': str(overall_power_delta),
            'overallDeltaPercent': overall_power_delta_percent,
            'highest': power_summary(max(power_samples, key=lambda row: int(to_text(row['powerDelta'])), default=None)),
            'lowest': power_summary(min(power_samples, key=lambda row: int(to_text(row['powerDelta'])), default=None)),
            'rows': power_rows,
        },
        'bonus': {
            'sampleCount': len(bonus_samples),
            'improvedCount': len(bonus_improved),
            'damageBuffDeltaTotal': sum(row['damageBuffDelta'] or 0 for row in bonus_samples),
            'damageReductionDeltaTotal': sum(row['damageReductionDelta'] or 0 for row in bonus_samples),
            'highest': bonus_summary(max(bonus_samples, key=lambda row: row['bonusDelta'], default=None)),
            'lowest': bonus_summary(min(bonus_samples, key=lambda row: row['bonusDelta'], default=None)),
            'rows': bonus_rows,
        },
    }


def query_member_power_history(
    region_id: int,
    union_id: int | str,
    player_id: int | str,
    *,
    days: int = 0,
    include_all_attributes: bool = False,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> list[dict[str, Any]]:
    # The HTTP caller resolves the opaque member ID within the requested
    # guild first. Once resolved, personal history follows the same globally
    # stable player_id used by member_daily_history's primary key, not the
    # player's current guild/region. Rating validity remains a separate path.
    params: list[Any] = [to_text(player_id)]
    daily_where = 'where daily.player_id = ?'
    legacy_where = 'where player_id = ?'
    legacy_params = list(params)
    if days and days > 0:
        cutoff_timestamp = time.time() - days * 86400
        daily_where += ' and daily.recorded_day >= ?'
        params.append(time.strftime('%Y-%m-%d', time.localtime(cutoff_timestamp)))
        legacy_where += ' and recorded_at >= ?'
        legacy_params.append(time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(cutoff_timestamp)))
    with closing(connect_db(db_path)) as conn:
        has_provenance = conn.execute(
            "select 1 from sqlite_master where type = 'table' and name = 'member_daily_backfill_provenance'"
        ).fetchone() is not None
        provenance_join = '''
            left join member_daily_backfill_provenance as provenance
              on provenance.player_id = daily.player_id
             and provenance.recorded_day = daily.recorded_day
        ''' if has_provenance else ''
        provenance_fields = '''
            provenance.source_kind, provenance.source_recorded_at
        ''' if has_provenance else "'' as source_kind, '' as source_recorded_at"
        daily_extra = 'daily.extra_attributes' if include_all_attributes else 'null'
        legacy_extra = 'extra_attributes' if include_all_attributes else 'null'
        daily_rows = conn.execute(
            f'''
            select daily.recorded_day, daily.recorded_at, daily.fight_power, daily.realm_id,
                   daily.damage_buff, daily.damage_reduction,
                   daily.strong_heal, daily.weak_heal,
                   daily.strong_spirit, daily.weak_spirit,
                   daily.parry, daily.reduce_parry, daily.breaking_armor,
                   daily.reduce_breaking_armor,
                   {daily_extra} as extra_attributes, {provenance_fields}
            from member_daily_history as daily
            {provenance_join}
            {daily_where}
            order by daily.recorded_day asc
            ''',
            params,
        ).fetchall()
        result: list[dict[str, Any]] = []
        if daily_rows:
            legacy_daily_rows = conn.execute(
                f'''
                with filtered as (
                  select substr(recorded_at, 1, 10) as recorded_day,
                         recorded_at, damage_buff, damage_reduction,
                         strong_heal, weak_heal, strong_spirit, weak_spirit,
                         parry, reduce_parry, breaking_armor, reduce_breaking_armor,
                         {legacy_extra} as extra_attributes,
                         row_number() over (
                           partition by substr(recorded_at, 1, 10)
                           order by recorded_at desc, source_path desc, region_id, union_id
                         ) as day_rank
                  from member_attr_history
                  {legacy_where}
                    and ok = 1
                    and (
                      nullif(damage_buff, '') is not null
                      or nullif(damage_reduction, '') is not null
                      or nullif(strong_heal, '') is not null
                      or nullif(weak_heal, '') is not null
                      or nullif(strong_spirit, '') is not null
                      or nullif(weak_spirit, '') is not null
                      or nullif(parry, '') is not null
                      or nullif(reduce_parry, '') is not null
                      or nullif(breaking_armor, '') is not null
                      or nullif(reduce_breaking_armor, '') is not null
                      or nullif({legacy_extra}, '') is not null
                    )
                )
                select recorded_day, damage_buff, damage_reduction,
                       strong_heal, weak_heal, strong_spirit, weak_spirit,
                       parry, reduce_parry, breaking_armor, reduce_breaking_armor, extra_attributes
                from filtered
                where day_rank = 1
                ''',
                legacy_params,
            ).fetchall()
            legacy_attrs_by_day = {
                row['recorded_day']: {
                    column: row[column]
                    for column in ('damage_buff', 'damage_reduction', *LATEST_ATTR_COLUMNS[2:], *MEMBER_COMBAT_ATTR_COLUMNS, 'extra_attributes')
                }
                for row in legacy_daily_rows
            }
            for row in daily_rows:
                source_kind = to_text(row['source_kind'])
                fallback = source_kind == 'prior-day'
                legacy_attrs = legacy_attrs_by_day.get(
                    row['recorded_day'],
                    {},
                )
                damage_buff = row['damage_buff']
                if damage_buff in (None, ''):
                    damage_buff = (
                        None
                        if legacy_attrs.get('damage_buff') in (None, '')
                        else legacy_attrs['damage_buff']
                    )
                damage_reduction = row['damage_reduction']
                if damage_reduction in (None, ''):
                    damage_reduction = (
                        None
                        if legacy_attrs.get('damage_reduction') in (None, '')
                        else legacy_attrs['damage_reduction']
                    )
                latest_attributes = {
                    column: nullable_raw_text(
                        row[column]
                        if row[column] not in (None, '')
                        else legacy_attrs.get(column)
                    )
                    for column in LATEST_ATTR_COLUMNS[2:]
                }
                combat_values = {
                    column: nullable_raw_text(
                        row[column]
                        if row[column] not in (None, '')
                        else legacy_attrs.get(column)
                    )
                    for column in MEMBER_COMBAT_ATTR_COLUMNS
                }
                item = {
                    'recorded_at': f"{row['recorded_day']}T00:00:00+08:00" if fallback else row['recorded_at'],
                    'power': row['fight_power'] or '0',
                    'role_level': to_int(row['realm_id'], 0) or 0,
                    'damage_buff': damage_buff,
                    'damage_reduction': damage_reduction,
                    **combat_values,
                }
                if include_all_attributes:
                    item.update(latest_attributes)
                    extra = (None if fallback else row['extra_attributes']) or legacy_attrs.get('extra_attributes')
                    if extra:
                        item['extra_attributes'] = extra
                if fallback:
                    item['source_kind'] = source_kind
                    item['source_recorded_at'] = row['source_recorded_at'] or row['recorded_at']
                result.append(item)
        rows = conn.execute(
            f'''
            with filtered as (
              select recorded_at, fight_power, realm_id, damage_buff, damage_reduction,
                     strong_heal, weak_heal, strong_spirit, weak_spirit,
                     parry, reduce_parry, breaking_armor, reduce_breaking_armor,
                     {legacy_extra} as extra_attributes,
                     row_number() over (
                       partition by substr(recorded_at, 1, 10)
                       order by recorded_at desc, source_path desc, region_id, union_id
                     ) as day_rank
              from member_attr_history
              {legacy_where}
            )
            select filtered.recorded_at, filtered.fight_power, filtered.realm_id,
                   filtered.damage_buff, filtered.damage_reduction,
                   filtered.strong_heal, filtered.weak_heal, filtered.strong_spirit, filtered.weak_spirit,
                   filtered.parry, filtered.reduce_parry, filtered.breaking_armor,
                   filtered.reduce_breaking_armor, filtered.extra_attributes
            from filtered
            where day_rank = 1
            order by filtered.recorded_at asc
            ''',
            legacy_params,
        ).fetchall()
    # Older raw snapshots may predate the daily table. Include their missing
    # dates even when newer daily records exist, but keep one point per day
    # and preserve the established daily row/provenance when both exist.
    daily_days = {row['recorded_day'] for row in daily_rows}
    result.extend([
        {
            'recorded_at': row['recorded_at'],
            'power': row['fight_power'] or '0',
            'role_level': to_int(row['realm_id'], 0) or 0,
            'damage_buff': row['damage_buff'],
            'damage_reduction': row['damage_reduction'],
            **({'extra_attributes': row['extra_attributes']} if row['extra_attributes'] else {}),
            **({
                column: nullable_raw_text(row[column])
                for column in LATEST_ATTR_COLUMNS[2:]
            } if include_all_attributes else {}),
            **{
                column: nullable_raw_text(row[column])
                for column in MEMBER_COMBAT_ATTR_COLUMNS
            },
        }
        for row in rows
        if to_text(row['recorded_at'])[:10] not in daily_days
    ])
    return sorted(result, key=lambda row: row['recorded_at'][:10])


SEARCH_SCOPES = {'all', 'alliances', 'members', 'regions'}


def escape_like(value: str) -> str:
    return value.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')


def iter_search_latest_local_data(
    query: str,
    *,
    scope: str = 'all',
    limit: int = 50,
    member_filters: dict | None = None,
    member_query: str | None = None,
    offset: int = 0,
    excluded_unions: list | None = None,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
):
    keyword = to_text(query).strip()
    normalized_scope = to_text(scope).strip().lower() or 'all'
    if normalized_scope not in SEARCH_SCOPES:
        raise ValueError(f'不支持的搜索范围：{scope}')
    if not keyword and member_filters is None:
        yield {'type': 'captured-regions', 'region_ids': [], 'regions': []}
        return
    if not pathlib.Path(db_path).is_file():
        yield {'type': 'captured-regions', 'region_ids': [], 'regions': []}
        yield {'type': 'alliances', 'rows': []}
        if normalized_scope in {'all', 'members'}:
            yield {'type': 'member-total', 'total': 0}
        return

    max_rows = max(1, min(to_int(limit, 50) or 50, 50))
    pattern = f"%{escape_like(keyword)}%"
    exact_union_source_test = f"source_path like '%{EXACT_UNION_SOURCE_MARKER}' || union_id"
    latest_union_runs_sql = f'''
        with latest_runs as (
          select region_id, max(recorded_at) as recorded_at
          from union_power_history
          where not ({exact_union_source_test})
          group by region_id
        ), latest_alliances as (
          select history.*, row_number() over (
            partition by history.region_id, history.union_id order by history.recorded_at desc
          ) as observation_rank
          from union_power_history as history
          left join latest_runs on latest_runs.region_id = history.region_id
          where latest_runs.recorded_at = history.recorded_at
             or (({exact_union_source_test}) and
                 (latest_runs.recorded_at is null or history.recorded_at > latest_runs.recorded_at))
        )
    '''
    # Search must not run schema migrations or write the history database.
    # Pin rows and the later exact total to one WAL snapshot.
    with closing(sqlite3.connect(f'file:{pathlib.Path(db_path).as_posix()}?mode=ro', uri=True)) as conn:
        conn.row_factory = sqlite3.Row
        conn.execute('BEGIN')
        region_rows = conn.execute(
            '''
            select region_id, max(recorded_at) as recorded_at
            from collection_runs
            group by region_id
            order by region_id
            '''
        ).fetchall()
        regions = [
            {'region_id': int(row['region_id']), 'recorded_at': row['recorded_at']}
            for row in region_rows
        ]
        region_ids = [row['region_id'] for row in regions]
        yield {'type': 'captured-regions', 'region_ids': region_ids, 'regions': regions}
        alliances: list[dict[str, Any]] = []

        if keyword and normalized_scope in {'all', 'alliances'}:
            from member_search import compare_decimal, decimal_value
            conn.create_function('decimal_valid', 1, lambda value: int(decimal_value(value) is not None), deterministic=True)
            conn.create_collation('decimal_order', lambda left, right: compare_decimal(left, right) or 0)
            rows = conn.execute(
                latest_union_runs_sql + '''
                select history.region_id, history.union_id, history.server_id, history.union_name,
                       history.union_rank, history.total_power, history.member_count,
                       history.leader_name, history.recorded_at
                from latest_alliances as history
                where history.observation_rank = 1 and (
                   history.union_name like ? escape '\\'
                   or history.union_id like ? escape '\\'
                   or coalesce(history.leader_name, '') like ? escape '\\'
                   or cast(history.server_id as text) like ? escape '\\'
                )
                order by decimal_valid(history.total_power) desc,
                         cast(history.total_power as text) collate decimal_order desc,
                         history.union_name collate nocase asc, history.union_id asc
                limit ?
                ''',
                [pattern, pattern, pattern, pattern, max_rows],
            ).fetchall()
            alliances = [
                {
                    'region_id': int(row['region_id']),
                    'union_id': row['union_id'],
                    'server_id': row['server_id'],
                    'name': row['union_name'] or '',
                    'rank': row['union_rank'],
                    'total_power': row['total_power'] or '0',
                    'member_count': row['member_count'] or 0,
                    'leader_name': row['leader_name'] or '',
                    'recorded_at': row['recorded_at'],
                }
                for row in rows
            ]
        yield {'type': 'alliances', 'rows': alliances}

        if normalized_scope in {'all', 'members'}:
            from member_search import iter_search_members
            with closing(iter_search_members(conn, keyword if member_query is None else member_query, member_filters or {},
                                             limit=max_rows, offset=offset, excluded_unions=excluded_unions or [])) as batches:
                for batch in batches:
                    if batch['type'] == 'member-total':
                        yield batch
                        continue
                    members = [{
                        'region_id': int(row['region_id']),
                        'union_id': row['union_id'],
                        'player_id': row['player_id'],
                        'server_id': row['server_id'],
                        'name': row['player_name'] or '',
                        'union_name': row['union_name'] or '',
                        'power': row['fight_power'] or '0',
                        'role_level': to_int(row['realm_id'], 0) or 0,
                        'position': row['position'] or '',
                        'rate': row['rate'] or '',
                        'recorded_at': row['recorded_at'],
                        'damage_buff': row['damage_buff'] or '',
                        'damage_reduction': row['damage_reduction'] or '',
                        **{
                            column: nullable_raw_text(row[column])
                            for column in MEMBER_COMBAT_ATTR_COLUMNS
                        },
                        'strong_heal': row['strong_heal'] or '',
                        'weak_heal': row['weak_heal'] or '',
                        'strong_spirit': row['strong_spirit'] or '',
                        'weak_spirit': row['weak_spirit'] or '',
                        'universe_level': row['universe_level'],
                        'universe_puzzle_level': row['universe_puzzle_level'],
                        'divine_spinal_level': row['divine_spinal_level'],
                        'attrs_updated_at': row['attrs_updated_at'] or '',
                        'extra_attributes': row['extra_attributes'] if 'extra_attributes' in row.keys() else None,
                    } for row in batch['rows']]
                    yield {'type': 'members', 'rows': members}


def search_latest_local_data(query: str, *, scope: str = 'all', limit: int = 50,
                            member_filters: dict | None = None, member_query: str | None = None,
                            offset: int = 0, excluded_unions: list | None = None,
                            db_path: pathlib.Path | str = DEFAULT_DB_PATH) -> dict[str, Any]:
    result = {
        'alliances': [], 'members': [], 'region_ids': [], 'regions': [], 'member_total': 0,
    }
    for batch in iter_search_latest_local_data(query, scope=scope, limit=limit, member_filters=member_filters,
                                              member_query=member_query, offset=offset,
                                              excluded_unions=excluded_unions, db_path=db_path):
        if batch['type'] == 'captured-regions':
            result['region_ids'], result['regions'] = batch['region_ids'], batch['regions']
        elif batch['type'] == 'member-total':
            result['member_total'] = batch['total']
        else:
            result[batch['type']].extend(batch['rows'])
    return result


def print_json(value: Any) -> None:
    text = json.dumps(value, ensure_ascii=False, indent=2)
    if hasattr(sys.stdout, 'buffer'):
        sys.stdout.buffer.write(text.encode('utf-8'))
        sys.stdout.buffer.write(b'\n')
    else:  # pragma: no cover
        print(text)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='XDDQ local SQLite history database')
    parser.add_argument('--db-path', default=str(DEFAULT_DB_PATH))
    sub = parser.add_subparsers(dest='cmd', required=True)

    sub.add_parser('init')
    sub.add_parser('backfill-monthly-ratings')
    quota_backfill = sub.add_parser('backfill-rating-quotas')
    quota_backfill.add_argument('--outputs-root', required=True)
    quota_backfill.add_argument('--rating-month', required=True)
    quota_backfill.add_argument('--apply', action='store_true')
    refresh_ratings = sub.add_parser('refresh-current-month-ratings')
    refresh_ratings.add_argument('--rating-month', default='')
    refresh_ratings.add_argument('--apply', action='store_true')
    refresh_ratings.add_argument('--expected-plan-sha256', default='')

    import_one = sub.add_parser('import-snapshot')
    import_one.add_argument('--snapshot', required=True)
    import_one.add_argument('--region-id', type=int, default=0)

    import_all = sub.add_parser('import-all')
    import_all.add_argument('--cross-root', default=str(DEFAULT_CROSS_ROOT))

    import_full = sub.add_parser('import-full-union-pool')
    import_full.add_argument('--artifact', required=True)

    import_members = sub.add_parser('import-full-member-pool')
    import_members.add_argument('--artifact', required=True)

    sync_names = sub.add_parser('sync-current-union-names')
    sync_names.add_argument('--day', default='')

    sub.add_parser('compact-daily-history')

    query = sub.add_parser('query-union-history')
    query.add_argument('--region-id', type=int, required=True)
    query.add_argument('--union-id', required=True)
    query.add_argument('--days', type=int, default=0)

    query_member = sub.add_parser('query-member-history')
    query_member.add_argument('--region-id', type=int, required=True)
    query_member.add_argument('--union-id', required=True)
    query_member.add_argument('--player-id', required=True)
    query_member.add_argument('--days', type=int, default=0)
    query_member.add_argument('--all-attributes', action='store_true')

    query_union_members = sub.add_parser('query-union-members')
    query_union_members.add_argument('--region-id', type=int, required=True)
    query_union_members.add_argument('--union-id', required=True)
    query_union_members.add_argument('--rating-month', default='')

    query_rating_state = sub.add_parser('query-union-rating-state')
    query_rating_state.add_argument('--region-ids', default='')
    query_rating_state.add_argument('--union-id', required=True)
    query_rating_state.add_argument('--rating-month', required=True)
    query_rating_state.add_argument('--server-ids', default='')
    query_rating_state.add_argument('--quota-home-server-id', type=int)
    query_rating_state.add_argument('--quota-source-region-ids', default='')

    query_rating_keys = sub.add_parser('query-rating-keys')
    query_rating_keys.add_argument('--rating-month', required=True)

    query_departed = sub.add_parser('query-union-departed')
    query_departed.add_argument('--region-id', type=int, required=True)
    query_departed.add_argument('--union-id', required=True)

    query_changes = sub.add_parser('query-union-member-changes')
    query_changes.add_argument('--region-id', type=int, required=True)
    query_changes.add_argument('--union-id', required=True)
    query_changes.add_argument('--days', type=int, default=30)
    query_changes.add_argument('--include-joined-members', action='store_true')

    query_trends = sub.add_parser('query-union-monthly-trends')
    query_trends.add_argument('--region-id', type=int, required=True)
    query_trends.add_argument('--union-id', required=True)
    query_trends.add_argument('--month', default='')
    query_trends.add_argument('--start-date', default='')
    query_trends.add_argument('--end-date', default='')
    query_trends.add_argument('--view', choices=('power', 'bonus'), default='power')

    search = sub.add_parser('search')
    search.add_argument('--q', required=True)
    search.add_argument('--scope', choices=sorted(SEARCH_SCOPES), default='all')
    search.add_argument('--limit', type=int, default=50)
    search.add_argument('--member-filters', default='{}')
    search.add_argument('--member-query', default=None)
    search.add_argument('--offset', type=int, default=0)
    search.add_argument('--excluded-unions', default='[]')
    search.add_argument('--stream', action='store_true')
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    db_path = pathlib.Path(args.db_path)
    if args.cmd == 'init':
        with closing(connect_db(db_path)):
            pass
        print_json({'ok': True, 'dbPath': str(db_path)})
        return 0
    if args.cmd == 'import-snapshot':
        print_json(import_snapshot_file(args.snapshot, region_id=args.region_id or None, db_path=db_path))
        return 0
    if args.cmd == 'import-all':
        result = import_all_snapshots(args.cross_root, db_path=db_path)
        print_json(result)
        return 0 if result.get('ok') else 1
    if args.cmd == 'import-full-union-pool':
        print_json(import_full_union_pool_file(args.artifact, db_path=db_path))
        return 0
    if args.cmd == 'backfill-rating-quotas':
        print_json(backfill_rating_quotas(db_path, args.outputs_root, args.rating_month, apply=args.apply))
        return 0
    if args.cmd == 'import-full-member-pool':
        print_json(import_full_member_pool_artifact(args.artifact, db_path=db_path))
        return 0
    if args.cmd == 'sync-current-union-names':
        print_json(sync_latest_union_names(db_path, recorded_day=args.day))
        return 0
    if args.cmd == 'compact-daily-history':
        print_json(compact_history_to_daily_latest(db_path))
        return 0
    if args.cmd == 'query-union-history':
        rows = query_union_power_history(args.region_id, args.union_id, days=args.days, db_path=db_path)
        print_json({'rows': rows})
        return 0
    if args.cmd == 'query-member-history':
        rows = query_member_power_history(
            args.region_id,
            args.union_id,
            args.player_id,
            days=args.days,
            include_all_attributes=args.all_attributes,
            db_path=db_path,
        )
        print_json({'rows': rows})
        return 0
    if args.cmd == 'query-union-members':
        print_json({'rows': query_current_union_members(
            args.region_id,
            args.union_id,
            db_path=db_path,
            rating_month=args.rating_month or None,
        )})
        return 0
    if args.cmd == 'query-union-rating-state':
        def integer_list(value: str) -> list[int]:
            if len(value) > 16_384 or (value and not re.fullmatch(r'\d+(?:,\d+)*', value)):
                raise ValueError('invalid rating visibility scope')
            return [int(part) for part in value.split(',') if part]
        print_json(query_union_rating_state(
            db_path, region_ids=integer_list(args.region_ids), union_id=args.union_id,
            rating_month=args.rating_month, server_ids=integer_list(args.server_ids),
            quota_home_server_id=args.quota_home_server_id,
            quota_source_region_ids=integer_list(args.quota_source_region_ids),
        ))
        return 0
    if args.cmd == 'backfill-monthly-ratings':
        print_json(backfill_monthly_ratings(db_path=db_path))
        return 0
    if args.cmd == 'refresh-current-month-ratings':
        print_json(refresh_current_month_ratings_from_observations(
            db_path=db_path, rating_month=args.rating_month or None,
            apply=args.apply, expected_plan_sha256=args.expected_plan_sha256,
        ))
        return 0
    if args.cmd == 'query-rating-keys':
        print_json({'keys': query_monthly_rating_union_keys(db_path, args.rating_month)})
        return 0
    if args.cmd == 'query-union-departed':
        print_json({'rows': query_departed_union_members(
            args.region_id,
            args.union_id,
            db_path=db_path,
        )})
        return 0
    if args.cmd == 'query-union-member-changes':
        as_of = normalize_recorded_at(None)
        changes: dict[str, Any] = query_union_member_changes(
            args.region_id,
            args.union_id,
            days=args.days,
            as_of=as_of,
            db_path=db_path,
        )
        if args.include_joined_members:
            changes['joinedMembers'] = query_joined_union_members(
                args.region_id, args.union_id, days=args.days, as_of=as_of, db_path=db_path,
            )
        print_json(changes)
        return 0
    if args.cmd == 'query-union-monthly-trends':
        print_json(query_union_monthly_trends(
            args.region_id,
            args.union_id,
            month=args.month,
            start_date=args.start_date,
            end_date=args.end_date,
            view=args.view,
            db_path=db_path,
        ))
        return 0
    if args.cmd == 'search':
        options = dict(
            scope=args.scope,
            limit=args.limit,
            member_filters=json.loads(args.member_filters),
            member_query=args.member_query,
            offset=args.offset,
            excluded_unions=json.loads(args.excluded_unions),
            db_path=db_path,
        )
        if args.stream:
            for batch in iter_search_latest_local_data(args.q, **options):
                print(json.dumps(batch, ensure_ascii=False), flush=True)
        else:
            print_json(search_latest_local_data(args.q, **options))
        return 0
    return 2


if __name__ == '__main__':
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(130)
    except Exception as exc:
        print_json({'ok': False, 'error': f'{type(exc).__name__}: {exc}'})
        raise SystemExit(1)
