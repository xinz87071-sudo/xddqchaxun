import tempfile
import unittest
from pathlib import Path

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


if __name__ == "__main__":
    unittest.main()
