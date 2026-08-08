import sqlite3
import tempfile
import unittest
from pathlib import Path

from recover_member_daily_gap import recover


SCHEMA = """
create table member_daily_history (
 player_id text not null, recorded_day text not null, recorded_at text not null,
 region_id integer not null, union_id text not null, server_id integer,
 player_name text, union_name text, fight_power text not null, realm_id integer,
 position text, rate text, primary key(player_id, recorded_day)
);
create table member_union_status (
 region_id integer not null, union_id text not null, player_id text not null,
 server_id integer, player_name text, union_name text, last_power text not null,
 realm_id integer, position text, rate text, first_seen_at text not null,
 last_seen_at text not null, departed_at text,
 primary key(region_id, union_id, player_id)
);
"""


class RecoverMemberDailyGapTests(unittest.TestCase):
    def create_db(self, path: Path) -> None:
        conn = sqlite3.connect(path)
        conn.executescript(SCHEMA)
        conn.commit()
        conn.close()

    def test_fallback_is_missing_only_and_auditable(self):
        with tempfile.TemporaryDirectory() as temp:
            target = Path(temp) / 'target.sqlite3'
            local = Path(temp) / 'local.sqlite3'
            backup = Path(temp) / 'backups'
            self.create_db(target)
            self.create_db(local)
            for db in (target, local):
                conn = sqlite3.connect(db)
                conn.execute(
                    "insert into member_union_status values (1, '100', ?, 1, ?, '盟', '10', 1, '0', '0', '2026-08-07', '2026-08-07', null)",
                    ('p1' if db == target else 'p2', '甲' if db == target else '乙'),
                )
                conn.commit()
                conn.close()
            conn = sqlite3.connect(target)
            conn.execute("insert into member_daily_history values ('p1','2026-08-07','2026-08-07 10:00:00',1,'100',1,'甲','盟','10',1,'0',null)")
            conn.commit(); conn.close()
            conn = sqlite3.connect(local)
            conn.execute("insert into member_daily_history values ('p2','2026-08-08','2026-08-08 12:00:00',1,'100',1,'乙','盟','20',1,'0',null)")
            conn.commit(); conn.close()

            report = recover(type('Args', (), {
                'target_db': str(target), 'local_db': str(local),
                'target_day': '2026-08-08', 'fallback_day': '2026-08-07',
                'backup_dir': str(backup), 'apply': True,
            })())
            self.assertEqual(report['localInserted'], 1)
            self.assertEqual(report['fallbackInserted'], 1)
            conn = sqlite3.connect(target)
            self.assertEqual(conn.execute("select count(*) from member_daily_history where recorded_day='2026-08-08'").fetchone()[0], 2)
            self.assertEqual(conn.execute("select source_kind from member_daily_backfill_provenance where player_id='p1'").fetchone()[0], 'prior-day')
            conn.close()


if __name__ == '__main__':
    unittest.main()
