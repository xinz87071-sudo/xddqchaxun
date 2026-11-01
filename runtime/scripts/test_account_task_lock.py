"""Real file-lock regressions; synthetic identities and temporary files only."""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import unittest
from unittest import mock
import asyncio

import account_task_lock as locks


class AccountTaskLockTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.root = pathlib.Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def lease(self, *keys):
        return locks.AccountLease(keys, root=self.root)

    def test_different_accounts_can_run_together(self):
        with self.lease('37:alpha'), self.lease('37:beta'):
            pass

    def test_same_account_in_an_independent_thread_is_busy(self):
        results = []
        def contender():
            try:
                with self.lease('37:alpha'):
                    results.append('unexpected')
            except locks.AccountBusy:
                results.append('busy')
        with self.lease('37:alpha'):
            thread = threading.Thread(target=contender)
            thread.start()
            thread.join(5)
            self.assertFalse(thread.is_alive())
        self.assertEqual(results, ['busy'])
        with self.lease('37:alpha'):
            pass

    def test_nested_operations_reuse_only_their_own_lease(self):
        with self.lease('37:alpha'):
            with self.lease('37:alpha', 'player:3100019999'):
                pass

    def test_partial_acquisition_failure_releases_other_keys(self):
        with self.lease('held'):
            errors = []
            def contender():
                try:
                    with self.lease('free', 'held'):
                        pass
                except locks.AccountBusy:
                    errors.append(True)
                with self.lease('free'):
                    errors.append(True)
            thread = threading.Thread(target=contender)
            thread.start()
            thread.join(5)
            self.assertFalse(thread.is_alive())
            self.assertEqual(errors, [True, True])

    def test_exception_releases_account(self):
        with self.assertRaises(ValueError):
            with self.lease('37:alpha'):
                raise ValueError('fixture')
        with self.lease('37:alpha'):
            pass

    def test_aliases_in_different_catalogs_use_same_credentials(self):
        for name, account_id in [('a', 'pool-one'), ('b', 'pool-two')]:
            folder = self.root / name
            folder.mkdir()
            (folder / 'cross_accounts.local.json').write_text(json.dumps([
                {'id': account_id, 'playerId': 3100019999}]), encoding='utf8')
            (folder / 'cross_accounts.private.csv').write_text(
                'account_id,account,password\n' + account_id + ',fixture-user,not-used\n', encoding='utf8')
        a = locks.account_keys('pool-one', accounts_file=self.root/'a/cross_accounts.local.json')
        b = locks.account_keys('pool-two', accounts_file=self.root/'b/cross_accounts.local.json')
        self.assertIn('37:fixture-user', set(a) & set(b))
        self.assertIn('player:3100019999', set(a) & set(b))

    def test_same_config_id_in_different_catalogs_does_not_block_distinct_accounts(self):
        keys = []
        for name, player in [('a', 3100019998), ('b', 3100019999)]:
            folder = self.root / name
            folder.mkdir()
            catalog = folder / 'cross_accounts.local.json'
            catalog.write_text(json.dumps([{'id': 'shared-id', 'playerId': player}]), encoding='utf8')
            keys.append(locks.account_keys('shared-id', accounts_file=catalog))
        results = []
        def contender():
            try:
                with locks.AccountLease(keys[1], root=self.root/'locks'):
                    results.append('started')
            except locks.AccountBusy:
                results.append('busy')
        with locks.AccountLease(keys[0], root=self.root/'locks'):
            thread = threading.Thread(target=contender)
            thread.start()
            thread.join(5)
            self.assertFalse(thread.is_alive())
        self.assertEqual(results, ['started'])

    def test_files_do_not_expose_account_identity(self):
        with self.lease('37:private-fixture-name'):
            for path in self.root.rglob('*'):
                self.assertNotIn('private-fixture-name', path.name)
                if path.is_file():
                    self.assertNotIn(b'private-fixture-name', path.read_bytes())

    def test_child_keeps_lease_after_parent_scope_exits(self):
        script = (
            'import sys; from account_task_lock import AccountLease; '
            'lease=AccountLease(["37:alpha"],root=sys.argv[1]); lease.__enter__(); '
            'print("ready",flush=True); sys.stdin.readline(); lease.__exit__(None,None,None)'
        )
        child = None
        try:
            with self.lease('37:alpha'):
                child = subprocess.Popen([sys.executable, '-c', script, str(self.root)],
                    env=locks.lease_environment(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE, text=True, cwd=pathlib.Path(__file__).parent)
                self.assertEqual(child.stdout.readline().strip(), 'ready')
            with self.assertRaises(locks.AccountBusy):
                with self.lease('37:alpha'):
                    pass
            child.stdin.write('stop\n')
            child.stdin.flush()
            self.assertEqual(child.wait(5), 0)
            with self.lease('37:alpha'):
                pass
        finally:
            if child:
                if child.poll() is None:
                    child.kill()
                    child.wait(5)
                for stream in (child.stdin, child.stdout, child.stderr):
                    if stream:
                        stream.close()

    def test_empty_identity_fails_closed(self):
        with self.assertRaises(ValueError):
            with self.lease():
                pass

    def test_busy_refresh_does_not_call_sdk_or_change_account(self):
        import login_gateway
        catalog = self.root / 'accounts.json'
        catalog.write_text('[{"id":"fixture"}]', encoding='utf8')
        implementation = mock.Mock(return_value={'ok': True})
        results = []
        with mock.patch.dict(os.environ, {'XDDQ_ACCOUNT_LOCK_ROOT': str(self.root/'locks')}):
            with locks.account_lease('fixture', accounts_file=catalog):
                def contender():
                    results.append(login_gateway.run_pool_refresh(implementation, 'fixture',
                        accounts_file=catalog, private_csv=self.root/'empty.csv',
                        jobs_dir=self.root/'jobs', job_id='busy-fixture'))
                thread = threading.Thread(target=contender)
                thread.start()
                thread.join(5)
        self.assertFalse(thread.is_alive())
        implementation.assert_not_called()
        self.assertEqual(results[0].get('errorCode'), 'account_busy')
        self.assertEqual(json.loads(catalog.read_text()), [{'id': 'fixture'}])

    def test_pool_session_holds_account_until_socket_closes(self):
        import collect_full_union_pool as pool
        candidate = pool.Candidate('fixture', 1, self.root/'material.json',
                                   3100019999, 'wss://fixture.invalid', 'unused', 0)
        async def run():
            owner = mock.Mock()
            websocket = mock.AsyncMock()
            with mock.patch.dict(os.environ, {'XDDQ_ACCOUNT_LOCK_ROOT': str(self.root/'locks')}), \
                    mock.patch.object(pool.game_ws_session, 'open_authenticated_websocket',
                                      new=mock.AsyncMock(return_value=(websocket, {}, []))), \
                    mock.patch.object(pool.login_diagnostics, 'persist_account_evidence'):
                session = await pool.open_session(candidate, 1)
                errors = []
                def contender():
                    try:
                        with locks.account_lease('fixture', accounts_file=pool.refresh_login.ACCOUNTS_FILE,
                                                 login_path=candidate.login_path):
                            errors.append('unexpected')
                    except locks.AccountBusy:
                        errors.append('busy')
                thread = threading.Thread(target=contender)
                thread.start()
                thread.join(5)
                self.assertEqual(errors, ['busy'])
                await pool.close_session(session)
                with locks.account_lease('fixture', accounts_file=pool.refresh_login.ACCOUNTS_FILE):
                    pass
        asyncio.run(run())

    def test_cross_top_child_keeps_lease_after_parent_scope_exits(self):
        material = self.root / 'login.json'
        material.write_text(json.dumps({'results': [{'parsed': {'ret': 0, 'playerId': 3100019999}}]}), encoding='utf8')
        script = (
            'import sys; import direct_cross_top_unions_ws as worker; '
            'exec("async def fake_run(args):\\n print(\\\"ready\\\",flush=True)\\n sys.stdin.readline()\\n return 0"); '
            'worker.run=fake_run; sys.argv=["fixture","--login-json",sys.argv[1]]; '
            'raise SystemExit(worker.main())'
        )
        child = None
        env = {'XDDQ_ACCOUNT_LOCK_ROOT': str(self.root/'locks')}
        try:
            with mock.patch.dict(os.environ, env):
                with locks.AccountLease(locks.account_keys('', login_path=material)):
                    child = subprocess.Popen([sys.executable, '-c', script, str(material)],
                        env=locks.lease_environment(), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                        stderr=subprocess.PIPE, text=True, cwd=pathlib.Path(__file__).parent)
                    self.assertEqual(child.stdout.readline().strip(), 'ready')
                with self.assertRaises(locks.AccountBusy):
                    with locks.AccountLease(locks.account_keys('', login_path=material)):
                        pass
                child.stdin.write('stop\n'); child.stdin.flush()
                self.assertEqual(child.wait(5), 0)
        finally:
            if child:
                if child.poll() is None: child.kill(); child.wait(5)
                for stream in (child.stdin, child.stdout, child.stderr):
                    if stream: stream.close()
    def test_pool_aliases_with_same_player_share_session_lease_without_catalog(self):
        import collect_full_union_pool as pool
        first = pool.Candidate('alias-a', 1, self.root/'a.json',
                               3100019999, 'wss://fixture.invalid', 'unused', 0)
        second = pool.Candidate('alias-b', 1, self.root/'b.json',
                                3100019999, 'wss://fixture.invalid', 'unused', 0)
        async def run():
            sessions = []
            with mock.patch.dict(os.environ, {'XDDQ_ACCOUNT_LOCK_ROOT': str(self.root/'locks')}), \
                    mock.patch.object(pool.game_ws_session, 'open_authenticated_websocket',
                        new=mock.AsyncMock(return_value=(mock.AsyncMock(), {}, []))) as connect, \
                    mock.patch.object(pool.login_diagnostics, 'persist_account_evidence'):
                try:
                    sessions.append(await pool.open_session(first, 1))
                    with self.assertRaises(locks.AccountBusy):
                        sessions.append(await pool.open_session(second, 1))
                    self.assertEqual(connect.await_count, 1)
                finally:
                    for session in sessions:
                        await pool.close_session(session)
                session = await pool.open_session(second, 1)
                await pool.close_session(session)
        asyncio.run(run())


if __name__ == '__main__':
    unittest.main()
