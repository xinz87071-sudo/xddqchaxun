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
import json
import pathlib
import re
import sqlite3
import sys
import time
from typing import Any, Iterable


ROOT = pathlib.Path(__file__).resolve().parents[1]
DEFAULT_DB_PATH = ROOT / 'data' / 'xddq_history.sqlite3'
DEFAULT_CROSS_ROOT = ROOT / 'outputs' / 'cross_regions'


class PartialMemberAttrsError(ValueError):
    """快照成员属性不完整，不能入历史库。"""


def to_text(value: Any, default: str = '') -> str:
    if value is None:
        return default
    return str(value)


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
        return time.strftime('%Y-%m-%d %H:%M:%S')
    if re.fullmatch(r'\d{8}_\d{6}', text):
        return f'{text[0:4]}-{text[4:6]}-{text[6:8]} {text[9:11]}:{text[11:13]}:{text[13:15]}'
    if re.match(r'^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}', text):
        return text.replace('T', ' ').replace('Z', '')[:19]
    if re.match(r'^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}', text):
        return text[:19]
    return text


def timestamp_from_snapshot_name(path: pathlib.Path) -> str:
    match = re.search(r'cross_top3_union_member_attrs_(\d{8}_\d{6})\.json$', path.name)
    return normalize_recorded_at(match.group(1)) if match else ''


def source_path_text(path: pathlib.Path) -> str:
    try:
        return str(path.resolve())
    except OSError:
        return str(path)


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
    conn.commit()


def connect_db(db_path: pathlib.Path | str = DEFAULT_DB_PATH) -> sqlite3.Connection:
    path = pathlib.Path(db_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    init_db(conn)
    return conn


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


def import_snapshot_file(
    snapshot_path: pathlib.Path | str,
    *,
    region_id: int | None = None,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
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

    with closing(connect_db(db_path)) as conn:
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
            conn.execute(
                '''
                insert into member_attr_history (
                  region_id, union_id, player_id, server_id, player_name, union_name,
                  fight_power, position, rate, realm_id,
                  damage_buff, damage_reduction, strong_heal, weak_heal, strong_spirit, weak_spirit,
                  ok, error, recorded_at, source_path
                ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
                    1 if result.get('ok') else 0,
                    to_text(result.get('error')),
                    recorded_at,
                    source_path,
                ),
            )
        conn.commit()

    return {
        'ok': True,
        'regionId': region,
        'recordedAt': recorded_at,
        'sourcePath': source_path,
        'unionRows': len(unions),
        'memberRows': len(member_rows),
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
            select recorded_at, total_power, member_count, union_name, union_rank, server_id
            from union_power_history
            {where}
            order by recorded_at asc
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


def query_member_power_history(
    region_id: int,
    union_id: int | str,
    player_id: int | str,
    *,
    days: int = 0,
    db_path: pathlib.Path | str = DEFAULT_DB_PATH,
) -> list[dict[str, Any]]:
    params: list[Any] = [int(region_id), to_text(union_id), to_text(player_id)]
    where = 'where region_id = ? and union_id = ? and player_id = ?'
    if days and days > 0:
        cutoff = time.strftime('%Y-%m-%d %H:%M:%S', time.localtime(time.time() - days * 86400))
        where += ' and recorded_at >= ?'
        params.append(cutoff)
    with closing(connect_db(db_path)) as conn:
        rows = conn.execute(
            f'''
            select recorded_at, fight_power, realm_id
            from member_attr_history
            {where}
            order by recorded_at asc
            ''',
            params,
        ).fetchall()
    return [
        {
            'recorded_at': row['recorded_at'],
            'power': row['fight_power'] or '0',
            'role_level': to_int(row['realm_id'], 0) or 0,
        }
        for row in rows
    ]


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

    import_one = sub.add_parser('import-snapshot')
    import_one.add_argument('--snapshot', required=True)
    import_one.add_argument('--region-id', type=int, default=0)

    import_all = sub.add_parser('import-all')
    import_all.add_argument('--cross-root', default=str(DEFAULT_CROSS_ROOT))

    query = sub.add_parser('query-union-history')
    query.add_argument('--region-id', type=int, required=True)
    query.add_argument('--union-id', required=True)
    query.add_argument('--days', type=int, default=0)

    query_member = sub.add_parser('query-member-history')
    query_member.add_argument('--region-id', type=int, required=True)
    query_member.add_argument('--union-id', required=True)
    query_member.add_argument('--player-id', required=True)
    query_member.add_argument('--days', type=int, default=0)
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
            db_path=db_path,
        )
        print_json({'rows': rows})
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
