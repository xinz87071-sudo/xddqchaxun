from contextlib import closing, contextmanager
from dataclasses import dataclass
from pathlib import Path
from tempfile import TemporaryDirectory
import sqlite3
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
