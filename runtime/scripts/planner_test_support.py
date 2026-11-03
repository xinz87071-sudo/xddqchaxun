from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
import json
from history_db import init_db

@dataclass
class PlannerFixture:
    db_path: Path
    evidence_root: Path
    scope: dict

@contextmanager
def planner_fixture():
    with TemporaryDirectory(prefix='planner-fixture-') as directory:
        root = Path(directory)
        db_path = root / 'history.sqlite3'
        with closing(sqlite3.connect(db_path)) as connection:
            with connection:
                init_db(connection)
        evidence = root / 'evidence'
        evidence.mkdir()
        scope = {
            'target': {'regionId': 101, 'unionId': 'test-a'},
            'asOfDay': '2026-11-03', 'ratingMonth': '2026-11',
            'catalogVersion': 'synthetic-catalog-v1', 'scopeKey': 'synthetic-scope',
            'physicalBounds': {'sequenceKey': 'fixture', 'bid': 310001, 'eid': 310016},
            'sourceRegionIds': [101], 'guilds': [], 'currentQuota': None,
            'populationEvidence': 'known-catalog-only', 'issues': [],
        }
        yield PlannerFixture(db_path, evidence, scope)


def seed_current_scope(fixture):
    stamp = '2026-11-03 10:00:00'
    members = []
    fixture.scope['guilds'] = [
        {'unionId': union, 'sourceRegionIds': [101], 'homeServerId': 310001,
         'expectedMembers': count, 'disposition': 'active', 'queriedAt': stamp}
        for union, count in [('test-a', 2), ('test-b', 1)]
    ]
    fixture.scope['currentQuota'] = [2, 3, 5, 5]
    with closing(sqlite3.connect(fixture.db_path)) as connection, connection:
        for player, union, power, rate in [
            ('synthetic-1', 'test-a', '9007199254740993123', 4),
            ('synthetic-2', 'test-a', '200', 0),
            ('synthetic-3', 'test-b', '300', 2),
        ]:
            connection.execute('''INSERT INTO member_union_status
                (region_id,union_id,player_id,server_id,player_name,last_power,first_seen_at,last_seen_at)
                VALUES (101,?,?,310001,'合成测试',?,?,?)''', (union, player, power, stamp, stamp))
            connection.execute('''INSERT INTO member_daily_history
                (player_id,recorded_day,recorded_at,region_id,union_id,server_id,fight_power)
                VALUES (?,'2026-11-03',?,101,?,310001,?)''', (player, stamp, union, power))
            connection.execute('''INSERT INTO member_monthly_ratings
                (rating_month,region_id,union_id,player_id,rate,first_success_at,source)
                VALUES ('2026-11',101,?,?,?,'2026-11-01 01:00:00','full-member')''', (union, player, rate))
            members.append({'player_id': player, 'region_id': 101, 'union_id': union,
                'server_id': 310001, 'fight_power': power, 'recorded_at': stamp})
        for union, count in [('test-a', 2), ('test-b', 1)]:
            connection.execute('INSERT INTO member_union_collection_runs VALUES (101,?,?,?)', (union, stamp, count))
    (fixture.evidence_root / 'full_member_data_20261103_synthetic.json').write_text(json.dumps({
        'status': 'complete', 'members': members,
    }), encoding='utf-8')
