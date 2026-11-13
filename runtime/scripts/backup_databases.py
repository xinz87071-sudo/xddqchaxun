from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import pathlib
import shutil
import sqlite3
import stat
import sys
import tempfile
import urllib.request
from contextlib import closing
from typing import Any


def notify_failure(message: str) -> None:
    webhook = os.environ.get("WENDINGTAI_ALERT_WEBHOOK", "").strip()
    if not webhook:
        return
    payload = json.dumps({
        "service": "wendingtai-backup",
        "type": "backup_failed",
        "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
        "detail": {"message": message[:500]},
    }, ensure_ascii=False).encode("utf-8")
    request = urllib.request.Request(
        webhook,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=5):
            pass
    except Exception as exc:
        print(f"backup alert failed: {exc}", file=sys.stderr)


def sha256_file(path: pathlib.Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def backup_database(source: pathlib.Path, destination: pathlib.Path) -> dict[str, Any]:
    if not source.is_file():
        raise FileNotFoundError(f"database not found: {source}")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(f"file:{source.as_posix()}?mode=ro", uri=True)) as src:
        with closing(sqlite3.connect(destination)) as dst:
            src.backup(dst)
            result = dst.execute("pragma integrity_check").fetchone()
            if not result or result[0] != "ok":
                raise RuntimeError(f"integrity check failed for {source}: {result}")
    try:
        destination.chmod(0o600)
    except OSError:
        pass
    return {
        "source": str(source),
        "file": destination.name,
        "bytes": destination.stat().st_size,
        "sha256": sha256_file(destination),
    }


def optional_database_exists_as_regular_file(source: pathlib.Path) -> bool:
    """Return whether an optional database exists, rejecting non-regular paths."""
    try:
        details = source.lstat()
    except FileNotFoundError:
        return False
    if not stat.S_ISREG(details.st_mode):
        raise RuntimeError(f"optional database is not a regular file: {source}")
    return True


def remove_excess_backups(root: pathlib.Path, retention_count: int) -> int:
    automatic = sorted(
        (
            entry
            for entry in root.iterdir()
            if entry.is_dir() and entry.name.startswith("backup-")
        ),
        key=lambda entry: entry.name,
        reverse=True,
    )
    removed = 0
    for entry in automatic[max(1, retention_count):]:
        shutil.rmtree(entry)
        removed += 1
    return removed


def main() -> int:
    parser = argparse.ArgumentParser(description="Create consistent SQLite backups for Wendingtai")
    parser.add_argument(
        "--history-db",
        default=os.environ.get("XDDQ_HISTORY_DB", "runtime/data/xddq_history.sqlite3"),
    )
    parser.add_argument(
        "--auth-db",
        default=os.environ.get("WENDINGTAI_AUTH_DB", "runtime/data/site_auth.sqlite3"),
    )
    outputs_root = os.environ.get("XDDQ_OUTPUTS_ROOT") or "runtime/outputs"
    parser.add_argument(
        "--overview-records-db",
        default=str(pathlib.Path(outputs_root) / "guild_overview_records.sqlite3"),
        help="Optional activity overview records SQLite database",
    )
    runtime_root = os.environ.get("XDDQ_RUNTIME_ROOT") or "runtime"
    parser.add_argument(
        "--supreme-daily-db",
        default=os.environ.get("XDDQ_SUPREME_DAILY_DB")
        or str(pathlib.Path(runtime_root) / "data" / "supreme_daily.sqlite3"),
        help="Optional daily Supreme prediction results SQLite database",
    )
    parser.add_argument(
        "--output-dir",
        default=os.environ.get("WENDINGTAI_BACKUP_ROOT", "runtime/backups"),
    )
    parser.add_argument(
        "--retention-count",
        type=int,
        default=int(os.environ.get("WENDINGTAI_BACKUP_RETENTION_COUNT", "7")),
    )
    args = parser.parse_args()

    now = dt.datetime.now(dt.timezone.utc)
    root = pathlib.Path(args.output_dir).resolve()
    root.mkdir(parents=True, exist_ok=True)
    temporary = pathlib.Path(tempfile.mkdtemp(prefix=".backup-", dir=root))
    final = root / f"backup-{now.strftime('%Y%m%dT%H%M%SZ')}"
    try:
        databases = [
            backup_database(pathlib.Path(args.history_db).resolve(), temporary / "xddq_history.sqlite3"),
            backup_database(pathlib.Path(args.auth_db).resolve(), temporary / "site_auth.sqlite3"),
        ]
        overview_records_source = pathlib.Path(args.overview_records_db).absolute()
        if optional_database_exists_as_regular_file(overview_records_source):
            databases.append(
                backup_database(
                    overview_records_source,
                    temporary / "guild_overview_records.sqlite3",
                )
            )
        supreme_daily_source = pathlib.Path(args.supreme_daily_db).absolute()
        if optional_database_exists_as_regular_file(supreme_daily_source):
            databases.append(
                backup_database(supreme_daily_source, temporary / "supreme_daily.sqlite3")
            )
        manifest = {
            "createdAt": now.isoformat(),
            "databases": databases,
        }
        (temporary / "manifest.json").write_text(
            json.dumps(manifest, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        temporary.replace(final)
        removed = remove_excess_backups(root, max(1, args.retention_count))
        print(json.dumps({"ok": True, "directory": str(final), "removed": removed}, ensure_ascii=False))
        return 0
    except Exception as exc:
        shutil.rmtree(temporary, ignore_errors=True)
        notify_failure(str(exc))
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
