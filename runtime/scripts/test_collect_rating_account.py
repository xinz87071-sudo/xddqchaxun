import pathlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import collect_rating_account as rating


class CollectRatingAccountTests(unittest.TestCase):
    def test_refreshes_login_then_uses_existing_cross_region_collector(self):
        calls: list[list[str]] = []

        def fake_run(command: list[str]) -> subprocess.CompletedProcess[bytes]:
            calls.append(command)
            return subprocess.CompletedProcess(command, 0, stdout=b"", stderr=b"")

        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(rating, "JOBS_DIR", pathlib.Path(tmp)),
                patch.object(rating, "account_region_id", return_value=408),
                patch.object(rating, "run_child", side_effect=fake_run),
            ):
                result = rating.collect_rating("cross-408", "rating-job")

        self.assertEqual(result["status"], "success")
        self.assertEqual(len(calls), 2)
        self.assertIn("refresh_login_material_from_credentials.py", calls[0][1])
        self.assertIn("collect_cross_region.py", calls[1][1])
        self.assertIn("--use-existing-login", calls[1])

    def test_reports_refresh_failure_for_admin_and_does_not_collect(self):
        with tempfile.TemporaryDirectory() as tmp:
            with (
                patch.object(rating, "JOBS_DIR", pathlib.Path(tmp)),
                patch.object(rating, "account_region_id", return_value=411),
                patch.object(
                    rating,
                    "run_child",
                    return_value=subprocess.CompletedProcess([], 1, stdout=b"", stderr=b""),
                ) as run_child,
                patch.object(rating, "record_account_failure") as record_failure,
            ):
                result = rating.collect_rating("cross-411", "failed-job")

        self.assertEqual(run_child.call_count, 1)
        self.assertEqual(result["status"], "failed")
        self.assertTrue(result["requiresAdminAttention"])
        self.assertIn("刷新失败", result["message"])
        self.assertEqual(result["progress"]["phase"], "refresh-login")
        record_failure.assert_called_once_with("cross-411", result["message"])


if __name__ == "__main__":
    unittest.main()
