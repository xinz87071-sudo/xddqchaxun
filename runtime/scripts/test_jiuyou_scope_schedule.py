import json
import os
import pathlib
import tempfile
import unittest
from contextlib import nullcontext
from unittest.mock import AsyncMock, patch

import jiuyou_scope_schedule as schedule
import collect_jiuyou_all_groups as batch


class ScopeScheduleTests(unittest.TestCase):
    def test_proxy_preparation_failure_is_terminal_without_a_direct_fallback(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            state = {'eventMonth': '2026-10', 'collections': {}}
            jobs = [{'accountId': 'a', 'scopeKey': '1:upper', 'needsRefresh': False}]
            with (patch.object(schedule, 'prepare_legacy_pool_network', side_effect=RuntimeError('offline fixture')),
                  patch.object(batch, 'collection_lock', return_value=nullcontext()),
                  patch.object(batch.collector, 'collect_live', AsyncMock()) as collect):
                result = schedule.execute_manual_scope_jobs(jobs, state, root / 'state.json', root)
            self.assertFalse(result['ok'])
            self.assertEqual(state['collections']['1:upper']['status'], 'failed')
            collect.assert_not_called()

    def test_lock_failure_does_not_leave_running_scope_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            state = {'collections': {}}
            with patch.object(batch, 'collection_lock', side_effect=batch.CollectionLockBusy()):
                result = schedule.execute_manual_scope_jobs([{'accountId': 'a', 'scopeKey': '1:upper'}], state, root / 'state.json', root)
            self.assertFalse(result['ok'])
            self.assertEqual(state['collections']['1:upper']['status'], 'failed')
            pointer = json.loads((root / 'outputs/jiuyou_jobs/schedule-latest.json').read_text())
            self.assertEqual(pointer['id'], result['id'])

    def test_runtime_root_is_scoped_to_the_selected_pool_and_restored(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            async def run(*args, **kwargs):
                self.assertEqual(batch.collection_lock_path(), root / 'locks/daily-collection.lock')
                return {'status': 'success', 'accounts': []}
            with (patch.dict(os.environ, {'XDDQ_RUNTIME_ROOT': 'previous-fixture-root', 'XDDQ_COLLECTION_LOCK_FILE': ''}),
                  patch.object(batch, 'run_batch', side_effect=run),
                  patch.object(batch, 'collection_lock', return_value=nullcontext())):
                schedule.execute_manual_scope_jobs([], {'collections': {}}, root / 'state.json', root)
                self.assertEqual(os.environ['XDDQ_RUNTIME_ROOT'], 'previous-fixture-root')

    def test_manual_timer_uses_same_batch_core_and_persists_scope_results(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            state = {'eventMonth': '2026-10', 'collections': {}}
            jobs = [{'accountId': 'a', 'scopeKey': '1:upper', 'needsRefresh': True},
                    {'accountId': 'b', 'scopeKey': '2:lower', 'needsRefresh': False}]
            result = {'id': 'fixture', 'status': 'success', 'accountFailed': 0, 'finishedAt': '2026-10-24T00:00:00Z',
                      'accounts': [{'index': 1, 'scopeKey': '1:upper', 'status': 'success', 'progress': 100,
                                    'exportRelativePath': '2026-10/week4/a.json'},
                                   {'index': 2, 'scopeKey': '2:lower', 'status': 'success', 'progress': 100}]}
            runner = AsyncMock(return_value=result)
            with patch.object(batch, 'run_batch', runner), patch.object(batch, 'collection_lock', return_value=nullcontext()):
                response = schedule.execute_manual_scope_jobs(jobs, state, root / 'state.json', root)
            self.assertTrue(response['ok'])
            dispatched = runner.call_args.args[1]
            self.assertEqual([row['scopeKey'] for row in dispatched], ['1:upper', '2:lower'])
            self.assertEqual([row['loginMode'] for row in dispatched], ['refresh_credentials', 'existing_json'])
            self.assertTrue(runner.call_args.kwargs['export_packages'])
            self.assertEqual(json.loads((root / 'state.json').read_text())['collections']['1:upper']['status'], 'success')

    def test_wrapper_held_collection_lock_is_not_reacquired(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = pathlib.Path(tmp)
            with (patch.dict(os.environ, {'XDDQ_COLLECTION_LOCK_HELD': '1'}), patch.object(batch, 'collection_lock') as lock,
                  patch.object(batch, 'run_batch', AsyncMock(return_value={'id': 'fixture', 'status': 'success', 'accounts': [], 'finishedAt': ''}))):
                schedule.execute_manual_scope_jobs([], {'collections': {}}, root / 'state.json', root)
            lock.assert_not_called()


if __name__ == '__main__':
    unittest.main()
