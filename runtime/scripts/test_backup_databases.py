import hashlib
import json
import os
import sqlite3
import stat
import sys
import tempfile
import unittest
from contextlib import closing, nullcontext
from pathlib import Path
from unittest.mock import patch

import backup_databases as mod


class BackupRetentionTests(unittest.TestCase):
    def test_keeps_only_seven_newest_automatic_backups_and_preserves_manual_backups(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for index in range(9):
                entry = root / f"backup-2026090{index + 1}T000000Z"
                entry.mkdir()
                entry.joinpath("manifest.json").write_text(str(index), encoding="utf-8")
                entry.touch()

            (root / "pre-import-live-20260904T160902Z").mkdir()

            removed = mod.remove_excess_backups(root, 7)

            self.assertEqual(removed, 2)
            self.assertEqual(len(list(root.glob("backup-*"))), 7)
            self.assertTrue((root / "backup-20260909T000000Z").exists())
            self.assertTrue((root / "backup-20260903T000000Z").exists())
            self.assertFalse((root / "backup-20260902T000000Z").exists())
            self.assertFalse((root / "backup-20260901T000000Z").exists())
            self.assertTrue((root / "pre-import-live-20260904T160902Z").exists())


class BackupDatabaseCliTests(unittest.TestCase):
    def create_database(self, path: Path, value: str = "fixture") -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        with closing(sqlite3.connect(path)) as connection:
            connection.execute("CREATE TABLE fixture (value TEXT NOT NULL)")
            connection.execute("INSERT INTO fixture (value) VALUES (?)", (value,))
            connection.commit()

    def create_required_databases(self, root: Path) -> tuple[Path, Path]:
        history = root / "history.sqlite3"
        auth = root / "auth.sqlite3"
        self.create_database(history, "history")
        self.create_database(auth, "auth")
        return history, auth

    def run_backup(
        self,
        root: Path,
        *,
        outputs_root: Path | None,
        extra_args: tuple[str, ...] = (),
        environment: dict[str, str] | None = None,
    ) -> int:
        history, auth = self.create_required_databases(root)
        argv = [
            "backup_databases.py",
            "--history-db",
            str(history),
            "--auth-db",
            str(auth),
            "--output-dir",
            str(root / "backups"),
            *extra_args,
        ]
        with patch.dict(
            os.environ,
            {
                "XDDQ_OUTPUTS_ROOT": str(outputs_root) if outputs_root is not None else "",
                "XDDQ_RUNTIME_ROOT": str(root / "runtime"),
                "XDDQ_SUPREME_DAILY_DB": "",
                "WENDINGTAI_BACKUP_RETENTION_COUNT": "7",
                "WENDINGTAI_ALERT_WEBHOOK": "",
                **(environment or {}),
            },
        ), patch.object(sys, "argv", argv):
            return mod.main()

    def latest_backup(self, root: Path) -> Path:
        backups = sorted((root / "backups").glob("backup-*"))
        self.assertEqual(len(backups), 1)
        return backups[0]

    def test_defaults_to_overview_database_under_xddq_outputs_root(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            outputs = root / "custom-outputs"
            source = outputs / "guild_overview_records.sqlite3"
            self.create_database(source, "from outputs root")

            self.assertEqual(self.run_backup(root, outputs_root=outputs), 0)

            backup = self.latest_backup(root)
            manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
            record = next(item for item in manifest["databases"] if item["file"] == source.name)
            self.assertEqual(Path(record["source"]), source.absolute())
            self.assertTrue((backup / source.name).is_file())

    def test_falls_back_to_runtime_outputs_when_environment_root_is_empty(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "runtime" / "outputs" / "guild_overview_records.sqlite3"
            self.create_database(source, "from fallback outputs root")
            previous_cwd = Path.cwd()
            try:
                os.chdir(root)
                self.assertEqual(self.run_backup(root, outputs_root=None), 0)
            finally:
                os.chdir(previous_cwd)

            backup = self.latest_backup(root)
            manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
            record = next(item for item in manifest["databases"] if item["file"] == source.name)
            self.assertEqual(Path(record["source"]), source.absolute())

    def test_cli_path_overrides_outputs_root_default(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            outputs = root / "default-outputs"
            self.create_database(outputs / "guild_overview_records.sqlite3", "not selected")
            override = root / "override.sqlite3"
            self.create_database(override, "selected override")

            self.assertEqual(
                self.run_backup(
                    root,
                    outputs_root=outputs,
                    extra_args=("--overview-records-db", str(override)),
                ),
                0,
            )

            backup = self.latest_backup(root)
            manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
            record = next(
                item
                for item in manifest["databases"]
                if item["file"] == "guild_overview_records.sqlite3"
            )
            self.assertEqual(Path(record["source"]), override.absolute())
            with closing(sqlite3.connect(backup / record["file"])) as connection:
                value = connection.execute("SELECT value FROM fixture").fetchone()[0]
            self.assertEqual(value, "selected override")

    def test_missing_optional_database_is_skipped_for_first_deployment(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            outputs = root / "outputs-not-yet-created"

            self.assertEqual(self.run_backup(root, outputs_root=outputs), 0)

            backup = self.latest_backup(root)
            manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
            self.assertEqual(
                {item["file"] for item in manifest["databases"]},
                {"xddq_history.sqlite3", "site_auth.sqlite3"},
            )
            self.assertFalse((backup / "guild_overview_records.sqlite3").exists())
            self.assertFalse((outputs / "guild_overview_records.sqlite3").exists())

    def test_optional_database_backup_is_restorable_and_manifest_hash_and_size_match(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            outputs = root / "outputs"
            source = outputs / "guild_overview_records.sqlite3"
            self.create_database(source, "restored activity record")

            self.assertEqual(self.run_backup(root, outputs_root=outputs), 0)

            backup = self.latest_backup(root)
            manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
            record = next(item for item in manifest["databases"] if item["file"] == source.name)
            restored = backup / record["file"]
            self.assertEqual(record["bytes"], restored.stat().st_size)
            self.assertEqual(record["sha256"], hashlib.sha256(restored.read_bytes()).hexdigest())
            with closing(sqlite3.connect(restored)) as connection:
                integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
                value = connection.execute("SELECT value FROM fixture").fetchone()[0]
            self.assertEqual(integrity, "ok")
            self.assertEqual(value, "restored activity record")

    def assert_failed_optional_source_is_not_published(self, *, directory: bool) -> None:
        with tempfile.TemporaryDirectory() as directory_name:
            root = Path(directory_name)
            outputs = root / "outputs"
            source = outputs / "guild_overview_records.sqlite3"
            if directory:
                source.mkdir(parents=True)
            else:
                source.parent.mkdir(parents=True, exist_ok=True)
                source.write_bytes(b"this is not a sqlite database")

            self.assertEqual(
                self.run_backup(
                    root,
                    outputs_root=outputs,
                    extra_args=("--overview-records-db", str(source)),
                ),
                1,
            )
            backup_root = root / "backups"
            self.assertEqual(list(backup_root.glob("backup-*")), [])
            self.assertEqual(list(backup_root.glob(".backup-*")), [])

    def test_corrupt_optional_database_fails_without_publishing_partial_backup(self):
        self.assert_failed_optional_source_is_not_published(directory=False)

    def test_non_file_optional_path_fails_without_publishing_partial_backup(self):
        self.assert_failed_optional_source_is_not_published(directory=True)

    def assert_supreme_backup(self, root: Path, source: Path) -> None:
        backup = self.latest_backup(root)
        manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
        records = [item for item in manifest["databases"] if item["file"] == "supreme_daily.sqlite3"]
        self.assertEqual(len(records), 1)
        record = records[0]
        self.assertEqual(Path(record["source"]), source.absolute())
        restored = backup / record["file"]
        self.assertEqual(record["bytes"], restored.stat().st_size)
        self.assertEqual(record["sha256"], hashlib.sha256(restored.read_bytes()).hexdigest())
        with closing(sqlite3.connect(restored)) as connection:
            self.assertEqual(connection.execute("PRAGMA integrity_check").fetchone()[0], "ok")
            self.assertEqual(connection.execute("SELECT value FROM fixture").fetchone()[0], "daily result")

    def test_supreme_daily_database_environment_overrides_runtime_root(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "custom-daily.sqlite3"
            self.create_database(source, "daily result")
            self.create_database(root / "runtime" / "data" / "supreme_daily.sqlite3", "not selected")
            self.assertEqual(self.run_backup(root, outputs_root=None, environment={"XDDQ_SUPREME_DAILY_DB": str(source)}), 0)
            self.assert_supreme_backup(root, source)

    def test_supreme_daily_database_defaults_to_runtime_root(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "runtime" / "data" / "supreme_daily.sqlite3"
            self.create_database(source, "daily result")
            self.assertEqual(self.run_backup(root, outputs_root=None), 0)
            self.assert_supreme_backup(root, source)

    def test_supreme_daily_database_falls_back_to_relative_runtime(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "runtime" / "data" / "supreme_daily.sqlite3"
            self.create_database(source, "daily result")
            previous_cwd = Path.cwd()
            try:
                os.chdir(root)
                self.assertEqual(self.run_backup(root, outputs_root=None, environment={"XDDQ_RUNTIME_ROOT": ""}), 0)
            finally:
                os.chdir(previous_cwd)
            self.assert_supreme_backup(root, source)

    def test_supreme_daily_cli_overrides_environment(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "selected.sqlite3"
            other = root / "not-selected.sqlite3"
            self.create_database(source, "daily result")
            self.create_database(other, "not selected")
            self.assertEqual(self.run_backup(root, outputs_root=None, extra_args=("--supreme-daily-db", str(source)), environment={"XDDQ_SUPREME_DAILY_DB": str(other)}), 0)
            self.assert_supreme_backup(root, source)

    def test_missing_supreme_daily_database_is_skipped_without_creating_it(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / "runtime" / "data" / "supreme_daily.sqlite3"
            self.assertEqual(self.run_backup(root, outputs_root=None), 0)
            backup = self.latest_backup(root)
            manifest = json.loads((backup / "manifest.json").read_text(encoding="utf-8"))
            self.assertNotIn("supreme_daily.sqlite3", {item["file"] for item in manifest["databases"]})
            self.assertFalse(source.exists())

    def test_invalid_supreme_daily_source_never_publishes_partial_backup(self):
        for source_kind in ("corrupt", "directory", "symlink"):
            with self.subTest(source_kind=source_kind), tempfile.TemporaryDirectory() as directory:
                root = Path(directory)
                source = root / "runtime" / "data" / "supreme_daily.sqlite3"
                source.parent.mkdir(parents=True)
                source_metadata = nullcontext()
                if source_kind == "directory":
                    source.mkdir()
                elif source_kind == "corrupt":
                    source.write_bytes(b"invalid sqlite database")
                else:
                    target = root / "real.sqlite3"
                    self.create_database(target, "daily result")
                    try:
                        source.symlink_to(target)
                    except OSError:
                        # Exercise link rejection even without Windows symlink privileges.
                        self.create_database(source, "daily result")
                        details = list(source.stat())
                        details[0] = stat.S_IFLNK | 0o600
                        symlink_details = os.stat_result(details)
                        real_lstat = Path.lstat
                        source_metadata = patch.object(
                            Path, "lstat", lambda path: symlink_details if path == source else real_lstat(path)
                        )
                with source_metadata:
                    self.assertEqual(self.run_backup(root, outputs_root=None), 1)
                self.assertEqual(list((root / "backups").iterdir()), [])


if __name__ == "__main__":
    unittest.main()
