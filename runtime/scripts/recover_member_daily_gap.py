#!/usr/bin/env python3
"""Recover a missing member day from local data, then the previous day.

The script never overwrites an existing target-day row. Previous-day rows are
copied with their original recorded_at timestamp and provenance is kept in a
separate table so stale fallback data remains auditable.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import pathlib
import shutil
import sqlite3
from contextlib import closing
from typing import Any


DAILY_COLUMNS = (
    "player_id", "recorded_day", "recorded_at", "region_id", "union_id",
    "server_id", "player_name", "union_name", "fight_power", "realm_id",
    "position", "rate",
)


def backup_database(source: pathlib.Path, destination: pathlib.Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(source)) as source_conn:
        with closing(sqlite3.connect(destination)) as destination_conn:
            source_conn.backup(destination_conn)
            result = destination_conn.execute("pragma integrity_check").fetchone()
            if not result or result[0] != "ok":
                raise RuntimeError(f"backup integrity check failed: {result}")


def ensure_provenance_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        create table if not exists member_daily_backfill_provenance (
          player_id text not null,
          recorded_day text not null,
          source_kind text not null check(source_kind in ('local', 'prior-day')),
          source_day text not null,
          source_recorded_at text not null,
          imported_at text not null,
          primary key (player_id, recorded_day)
        )
        """
    )


def rows_for_day(conn: sqlite3.Connection, day: str) -> list[sqlite3.Row]:
    return conn.execute(
        f"select {', '.join(DAILY_COLUMNS)} from member_daily_history where recorded_day = ?",
        (day,),
    ).fetchall()


def existing_keys(conn: sqlite3.Connection, day: str) -> set[str]:
    return {
        str(row[0])
        for row in conn.execute(
            "select player_id from member_daily_history where recorded_day = ?",
            (day,),
        ).fetchall()
    }


def insert_missing_rows(
    conn: sqlite3.Connection,
    rows: list[sqlite3.Row],
    target_day: str,
    source_kind: str,
    source_day: str,
    imported_at: str,
) -> int:
    inserted = 0
    keys = existing_keys(conn, target_day)
    for row in rows:
        player_id = str(row[0])
        if player_id in keys:
            continue
        values = list(row)
        values[1] = target_day
        conn.execute(
            f"insert into member_daily_history ({', '.join(DAILY_COLUMNS)}) values ({', '.join('?' for _ in DAILY_COLUMNS)})",
            values,
        )
        conn.execute(
            "insert into member_daily_backfill_provenance values (?, ?, ?, ?, ?, ?)",
            (player_id, target_day, source_kind, source_day, str(row[2]), imported_at),
        )
        keys.add(player_id)
        inserted += 1
    return inserted


def unresolved_active_members(conn: sqlite3.Connection, target_day: str) -> int:
    return int(conn.execute(
        """
        select count(*)
        from member_union_status as status
        left join member_daily_history as daily
          on daily.player_id = status.player_id and daily.recorded_day = ?
        where status.departed_at is null and daily.player_id is null
        """,
        (target_day,),
    ).fetchone()[0])


def recover(args: argparse.Namespace) -> dict[str, Any]:
    target = pathlib.Path(args.target_db).resolve()
    local = pathlib.Path(args.local_db).resolve() if args.local_db else None
    if not target.is_file():
        raise FileNotFoundError(f"target database not found: {target}")
    if local and not local.is_file():
        raise FileNotFoundError(f"local database not found: {local}")

    imported_at = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec="seconds")
    with closing(sqlite3.connect(target)) as target_conn:
        target_conn.row_factory = sqlite3.Row
        target_keys_before = existing_keys(target_conn, args.target_day)
        local_rows: list[sqlite3.Row] = []
        if local:
            with closing(sqlite3.connect(f"file:{local.as_posix()}?mode=ro", uri=True)) as local_conn:
                local_conn.row_factory = sqlite3.Row
                local_rows = rows_for_day(local_conn, args.target_day)
        prior_rows = rows_for_day(target_conn, args.fallback_day)
        local_missing = [row for row in local_rows if str(row[0]) not in target_keys_before]
        fallback_missing = [row for row in prior_rows if str(row[0]) not in target_keys_before]
        report: dict[str, Any] = {
            "targetDay": args.target_day,
            "fallbackDay": args.fallback_day,
            "localRows": len(local_rows),
            "localMissing": len(local_missing),
            "fallbackCandidates": len(fallback_missing),
            "applied": bool(args.apply),
        }
        if not args.apply:
            report["unresolvedBeforeApply"] = unresolved_active_members(target_conn, args.target_day)
            return report

        backup_dir = pathlib.Path(args.backup_dir).resolve()
        backup_path = backup_dir / f"member-gap-pre-{imported_at.replace(':', '').replace('+', '_')}.sqlite3"
        backup_database(target, backup_path)
        target_conn.execute("begin immediate")
        try:
            ensure_provenance_table(target_conn)
            local_inserted = insert_missing_rows(
                target_conn, local_missing, args.target_day, "local", args.target_day, imported_at
            )
            fallback_inserted = insert_missing_rows(
                target_conn, fallback_missing, args.target_day, "prior-day", args.fallback_day, imported_at
            )
            report.update({
                "backup": str(backup_path),
                "localInserted": local_inserted,
                "fallbackInserted": fallback_inserted,
                "unresolvedAfterApply": unresolved_active_members(target_conn, args.target_day),
            })
            target_conn.commit()
        except Exception:
            target_conn.rollback()
            raise
        return report


def main() -> int:
    parser = argparse.ArgumentParser(description="Recover a missing member daily snapshot")
    parser.add_argument("--target-db", required=True)
    parser.add_argument("--local-db")
    parser.add_argument("--target-day", required=True)
    parser.add_argument("--fallback-day", required=True)
    parser.add_argument("--backup-dir", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    print(json.dumps(recover(args), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
