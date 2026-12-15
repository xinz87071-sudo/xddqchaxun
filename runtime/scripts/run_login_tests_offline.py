"""Run login regression tests with network, processes and live private files blocked."""
from __future__ import annotations

import builtins
import io
import inspect
import os
import pathlib
import socket
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch


def main() -> int:
    scripts = pathlib.Path(__file__).resolve().parent
    sys.path.insert(0, str(scripts))
    protected = [scripts.parent / name for name in ('secrets', 'data', 'outputs', 'locks')]
    protected += [pathlib.Path(r'D:\桌面\问鼎台5199\runtime') / name for name in ('secrets', 'data', 'outputs')]
    protected += [pathlib.Path(r'D:\桌面\xddq妖盟网页') / name for name in ('secrets', 'data', 'outputs')]
    protected = [path.resolve() for path in protected]
    original_open, original_io_open, original_sqlite = builtins.open, io.open, sqlite3.connect
    original_connect = socket.socket.connect

    def check_file(value):
        if isinstance(value, (str, bytes, os.PathLike)):
            path = pathlib.Path(os.fsdecode(value)).resolve()
            if any(path == root or root in path.parents for root in protected):
                raise AssertionError('Offline login test attempted to access live private runtime')

    def guarded_open(file, *args, **kwargs):
        check_file(file)
        return original_open(file, *args, **kwargs)

    def guarded_io_open(file, *args, **kwargs):
        check_file(file)
        return original_io_open(file, *args, **kwargs)

    def guarded_sqlite(database, *args, **kwargs):
        if database != ':memory:':
            check_file(database)
        return original_sqlite(database, *args, **kwargs)

    def blocked(*_args, **_kwargs):
        raise AssertionError('Network/process execution is forbidden in offline login tests')

    def guarded_connect(sock, address):
        # Windows asyncio builds its internal wake-up pipe via socketpair's
        # stdlib loopback fallback. This is not an application/game connection.
        caller = inspect.currentframe().f_back
        if (caller is not None and caller.f_code.co_name == '_fallback_socketpair'
                and pathlib.Path(caller.f_code.co_filename).resolve() == pathlib.Path(socket.__file__).resolve()
                and isinstance(address, tuple) and address[0] in {'127.0.0.1', '::1'}):
            return original_connect(sock, address)
        return blocked()

    names = sys.argv[1:] or [
        'test_login_diagnostics', 'test_captcha_signal_diagnostics', 'test_login_gateway', 'test_login_architecture', 'test_collection_control',
        'test_guild_overview', 'test_channel_login', 'test_channel_captcha', 'test_tencent_captcha',
        'test_manual_captcha', 'test_channel_manual_captcha', 'test_channel_manual_mode',
        'test_automatic_captcha', 'test_channel_automatic_captcha',
        'test_auto_captcha_process', 'test_auto_captcha_worker',
        'auto_captcha.test_auto_captcha_browser', 'auto_captcha.test_auto_captcha_model',
        'auto_captcha.test_auto_captcha_observation',
        'test_login_and_collect_cross_region',
        'test_captcha_gate_scope', 'test_captcha_image_reason',
        'test_game_server_discovery', 'test_game_session', 'test_ni_login', 'test_ni_login_provider',
        'test_refresh_login_material_from_credentials', 'test_collect_cross_region',
        'test_daily_update_cross_regions', 'test_direct_holyland_union_list_ws',
        'test_direct_cross_top_unions_ws', 'test_capture_mumu_login_material',
        'test_collect_jiuyou_admin_groups', 'test_collect_jiuyou_all_groups',
        'test_jiuyou_baseline', 'test_repair_jiuyou_baselines',
        'test_jiuyou_concurrent_login',
        'test_game_ws_session', 'test_direct_union_detail_ws', 'test_direct_member_attrs_ws',
        'test_session_recovery_budget', 'test_daily_session_recovery_flow', 'test_local_login_limits_removed',
        'test_collect_full_union_pool', 'test_pool_selection_pipeline', 'test_pool_captcha_failure_scope',
        'test_collect_full_member_pool_rating', 'test_collect_full_member_pool_session',
        'test_collect_zone1_jiuyou_power', 'test_collect_cross_union_power',
        'test_direct_guixu_ws', 'test_collect_guixu_admin',
        'test_collect_rating_account', 'test_collect_manual_rating_account',
        'test_collect_manual_rating_backfill', 'test_jiuyou_proxy', 'test_jiuyou_full_pool_flow',
    ]
    with tempfile.TemporaryDirectory(prefix='codex-login-offline-') as tmp, patch.dict(os.environ, {
        'XDDQ_RUNTIME_ROOT': tmp,
        'XDDQ_PRIVATE_WORKBOOK_FILE': str(pathlib.Path(tmp) / 'fixture.xlsx'),
    }), patch('socket.socket.connect', guarded_connect), patch('socket.socket.connect_ex', blocked), \
         patch('socket.create_connection', blocked), patch('subprocess.Popen', blocked), \
         patch('builtins.open', guarded_open), patch('io.open', guarded_io_open), \
         patch('sqlite3.connect', guarded_sqlite):
        suite = unittest.defaultTestLoader.loadTestsFromNames(names)
        result = unittest.TextTestRunner(verbosity=1).run(suite)
        print('Offline guards: external network/process and live private runtime blocked; stdlib asyncio pipe allowed.')
        return 0 if result.wasSuccessful() else 1


if __name__ == '__main__':
    raise SystemExit(main())
