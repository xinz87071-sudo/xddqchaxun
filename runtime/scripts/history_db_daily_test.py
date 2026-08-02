#!/usr/bin/env python3
"""验证历史曲线每天只保留最晚一次采集。"""

from __future__ import annotations

from contextlib import closing
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import sys

sys.path.insert(0, str(Path(__file__).parent))
import history_db  # noqa: E402


def seed_history(db_path: Path) -> None:
    with closing(history_db.connect_db(db_path)) as conn:
        conn.executemany(
            '''
            insert into collection_runs (region_id, recorded_at, source_path)
            values (?, ?, ?)
            ''',
            [
                (408, '2026-07-29 09:00:00', 'run-first.json'),
                (408, '2026-07-29 22:30:00', 'run-late.json'),
                (408, '2026-07-30 08:00:00', 'run-next.json'),
            ],
        )
        conn.executemany(
            '''
            insert into union_power_history (
              region_id, union_id, total_power, member_count, recorded_at, source_path
            ) values (?, ?, ?, ?, ?, ?)
            ''',
            [
                (408, '4081', '100', 60, '2026-07-29 09:00:00', 'first.json'),
                (408, '4081', '110', 61, '2026-07-29 22:30:00', 'late.json'),
                (408, '4081', '120', 62, '2026-07-30 08:00:00', 'next.json'),
            ],
        )
        conn.executemany(
            '''
            insert into member_attr_history (
              region_id, union_id, player_id, fight_power, realm_id, recorded_at, source_path
            ) values (?, ?, ?, ?, ?, ?, ?)
            ''',
            [
                (408, '4081', '1001', '10', '1', '2026-07-29 09:00:00', 'member-first.json'),
                (408, '4081', '1001', '11', '2', '2026-07-29 22:30:00', 'member-late.json'),
                (408, '4081', '1001', '12', '3', '2026-07-30 08:00:00', 'member-next.json'),
            ],
        )
        conn.commit()


def write_snapshot(path: Path, recorded_at: str, power: str, member_power: str) -> None:
    path.write_text(
        json.dumps(
            {
                'createdAt': recorded_at,
                'memberCount': 1,
                'okCount': 1,
                'topUnions': [
                    {
                        'unionId': '4081',
                        'union_name': '无极',
                        'union_fight_raw': power,
                        'amount': 1,
                    }
                ],
                'unions': [
                    {
                        'union': {
                            'unionId': '4081',
                            'union_name': '无极',
                            'union_fight_raw': power,
                            'amount': 1,
                        },
                        'memberCount': 1,
                        'okCount': 1,
                        'memberResults': [
                            {
                                'ok': True,
                                'member': {
                                    'playerId': '1001',
                                    'name': '甲',
                                    'fight_raw': member_power,
                                },
                                'selectedRaw': {},
                            }
                        ],
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding='utf-8',
    )


def assert_import_keeps_only_daily_latest(db_path: Path) -> None:
    first = db_path.parent / 'first.json'
    late = db_path.parent / 'late.json'
    write_snapshot(first, '2026-07-31 09:00:00', '100', '10')
    write_snapshot(late, '2026-07-31 22:00:00', '110', '11')

    history_db.import_snapshot_file(first, region_id=408, db_path=db_path)
    history_db.import_snapshot_file(late, region_id=408, db_path=db_path)

    with closing(history_db.connect_db(db_path)) as conn:
        assert conn.execute('select count(*) from collection_runs').fetchone()[0] == 1
        assert conn.execute('select count(*) from union_power_history').fetchone()[0] == 1
        assert conn.execute('select count(*) from member_attr_history').fetchone()[0] == 1
        assert conn.execute('select total_power from union_power_history').fetchone()[0] == '110'
        assert conn.execute('select fight_power from member_attr_history').fetchone()[0] == '11'


def main() -> int:
    with TemporaryDirectory() as temp_dir:
        db_path = Path(temp_dir) / 'history.sqlite3'
        seed_history(db_path)

        unions = history_db.query_union_power_history(408, '4081', db_path=db_path)
        members = history_db.query_member_power_history(408, '4081', '1001', db_path=db_path)

        assert [(row['recorded_at'], row['total_power']) for row in unions] == [
            ('2026-07-29 22:30:00', '110'),
            ('2026-07-30 08:00:00', '120'),
        ]
        assert [(row['recorded_at'], row['power']) for row in members] == [
            ('2026-07-29 22:30:00', '11'),
            ('2026-07-30 08:00:00', '12'),
        ]

    with TemporaryDirectory() as temp_dir:
        assert_import_keeps_only_daily_latest(Path(temp_dir) / 'history.sqlite3')

    with TemporaryDirectory() as temp_dir:
        db_path = Path(temp_dir) / 'history.sqlite3'
        seed_history(db_path)
        result = history_db.compact_history_to_daily_latest(db_path)
        assert result['removedCollectionRuns'] == 1
        assert result['removedUnionRows'] == 1
        assert result['removedMemberRows'] == 1
        with closing(history_db.connect_db(db_path)) as conn:
            assert conn.execute('select count(*) from collection_runs').fetchone()[0] == 2
            assert conn.execute('select count(*) from union_power_history').fetchone()[0] == 2
            assert conn.execute('select count(*) from member_attr_history').fetchone()[0] == 2
    print('history_db_daily_test: ok')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
