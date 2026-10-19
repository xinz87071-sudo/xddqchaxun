import asyncio
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

import collection_control as control


class CollectionControlTests(unittest.IsolatedAsyncioTestCase):
    async def test_stop_before_start_never_enters_collector(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / 'fixture.stop'
            marker.touch()
            calls = []
            async def collect(): calls.append(True)
            with self.assertRaises(control.CollectionStopped):
                await control.run_stoppable(collect, str(marker), interval=.001)
            self.assertEqual(calls, [])
            self.assertIsNone(control.current_stop_event())

    async def test_stop_cancels_work_runs_cleanup_and_preserves_committed_fixture(self):
        with tempfile.TemporaryDirectory() as tmp:
            marker = Path(tmp) / 'fixture.stop'
            committed = Path(tmp) / 'committed.json'
            cleaned = []
            events = []
            async def collect():
                events.append(control.current_stop_event())
                try:
                    control.atomic_job_write(committed, {'persistedMembers': 42})
                    marker.touch()
                    await asyncio.sleep(100)
                finally: cleaned.append(True)
            with self.assertRaises(control.CollectionStopped):
                await control.run_stoppable(collect, str(marker), interval=.001)
            self.assertEqual(cleaned, [True])
            self.assertTrue(events[0].is_set())
            self.assertEqual(json.loads(committed.read_text()), {'persistedMembers': 42})
            self.assertEqual(list(Path(tmp).glob('*.tmp')), [])
            self.assertIsNone(control.current_stop_event())

    async def test_normal_completion_and_errors_are_not_reclassified_as_stopped(self):
        with tempfile.TemporaryDirectory() as tmp:
            async def success(): return 7
            async def failure(): raise ValueError('fixture')
            self.assertEqual(await control.run_stoppable(success, str(Path(tmp)/'fixture.stop')), 7)
            with self.assertRaises(ValueError):
                await control.run_stoppable(failure, str(Path(tmp)/'fixture.stop'))

    async def test_without_marker_keeps_legacy_cli_behavior(self):
        async def success(): return 0
        self.assertEqual(await control.run_stoppable(success), 0)

    async def test_windows_sharing_violation_retries_only_local_atomic_rename(self):
        with tempfile.TemporaryDirectory() as tmp:
            original = Path.replace
            calls = []
            def replace(path, target):
                calls.append(True)
                if len(calls) < 3: raise PermissionError('fixture reader')
                return original(path, target)
            target = Path(tmp) / 'fixture.json'
            with patch.object(Path, 'replace', replace), patch.object(control.time, 'sleep'):
                control.atomic_job_write(target, {'status': 'running'})
            self.assertEqual(len(calls), 3)
            self.assertEqual(json.loads(target.read_text()), {'status': 'running'})


if __name__ == '__main__': unittest.main()
