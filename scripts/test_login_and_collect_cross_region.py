#!/usr/bin/env python3
# -*- coding: utf-8 -*-

import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from scripts import login_and_collect_cross_region as mod
from scripts.login_and_collect_cross_region import (
    describe_login_blocker,
    escape_adb_text,
    find_login_controls,
    read_private_credentials,
    redact,
)


class LoginAndCollectTests(unittest.TestCase):
    def test_reads_private_credentials_without_exposing_password_in_redaction(self):
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / 'cross_accounts.private.csv'
            csv_path.write_text(
                'region_id,cross_server_name,server_range,account,password,login_material_path,'
                'player_id,token_status,last_verified_at,note\n'
                '409,泰威17-昆吾-鹿蹄8,311217-311248,acct,secret,,,,pending,\n',
                encoding='utf-8',
            )

            cred = read_private_credentials(csv_path, 409)

            self.assertEqual(cred['account'], 'acct')
            self.assertEqual(cred['password'], 'secret')
            self.assertNotIn('secret', redact({'password': 'secret', 'account': 'acct'}))

    def test_reads_private_credentials_from_gbk_csv(self):
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp) / 'cross_accounts.private.csv'
            csv_path.write_bytes(
                (
                    'region_id,cross_server_name,server_range,account,password,login_material_path,'
                    'player_id,token_status,last_verified_at,note\n'
                    '408,金星5-泰威16,311185-311216,acct,secret,,,,pending,\n'
                ).encode('gbk')
            )

            cred = read_private_credentials(csv_path, 408)

            self.assertEqual(cred['account'], 'acct')
            self.assertEqual(cred['password'], 'secret')

    def test_escape_adb_text_handles_special_characters(self):
        self.assertEqual(escape_adb_text('a b&c'), 'a%sb\\&c')

    def test_phone_verification_fields_are_not_treated_as_account_password(self):
        phone_login_xml = (
            "<?xml version='1.0' encoding='UTF-8'?>"
            '<hierarchy>'
            '<node class="android.widget.TextView" text="手机验证登录" bounds="[313,674][767,721]" />'
            '<node class="android.widget.EditText" resource-id="com.global.xddq.t3p:id/et_common_id_number" '
            'text="" bounds="[286,783][794,824]" />'
            '<node class="android.widget.EditText" resource-id="com.global.xddq.t3p:id/et_common_code" '
            'text="" bounds="[286,890][794,931]" />'
            '<node class="android.widget.TextView" resource-id="com.global.xddq.t3p:id/account_login" '
            'text="账号登录" bounds="[474,1115][605,1149]" />'
            '</hierarchy>'
        )

        controls = find_login_controls(phone_login_xml)

        self.assertIsNone(controls['account'])
        self.assertIsNone(controls['password'])
        self.assertEqual(controls['accountLogin'], (539, 1132))

    def test_describe_login_blocker_reports_identify_code_activity(self):
        message = describe_login_blocker(
            'mCurrentFocus=Window{xx com.global.xddq.t3p/com.sqgame.anit.brush.activity.IdentifyCodeWebViewActivity}',
            '',
        )

        self.assertIn('反刷验证', message)
        self.assertIn('手动完成验证', message)

    def test_auto_login_starts_clean_switches_to_account_login_and_clears_old_fields(self):
        commands: list[str] = []

        def fake_adb_shell(_adb, _serial, command, timeout=30):
            commands.append(command)
            return ''

        with (
            patch.object(mod, 'discover_adb', return_value=Path('adb.exe')),
            patch.object(mod, 'discover_serial', return_value='127.0.0.1:16384'),
            patch.object(mod, 'adb_shell', side_effect=fake_adb_shell),
            patch.object(mod, 'dump_ui', return_value=''),
            patch.object(mod, 'load_login_config', return_value={
                'switchAccountTap': [100, 200],
                'accountLoginTap': [110, 210],
                'accountTap': [300, 400],
                'passwordTap': [300, 500],
                'loginTap': [300, 600],
                'waitAfterLaunchSeconds': 0,
                'waitBetweenStepsSeconds': 0,
                'waitAfterLoginSeconds': 0,
            }),
            patch.object(mod.time, 'sleep'),
        ):
            info = mod.auto_login('acct', 'secret')

        self.assertEqual(info['adbSerial'], '127.0.0.1:16384')
        self.assertLess(
            commands.index(f'am force-stop {mod.PACKAGE_NAME}'),
            commands.index(f'monkey -p {mod.PACKAGE_NAME} 1 >/dev/null 2>&1'),
        )
        self.assertIn('logcat -c >/dev/null 2>&1', commands)
        self.assertIn('input tap 100 200', commands)
        self.assertIn('input tap 110 210', commands)
        self.assertIn('input tap 300 400', commands)
        self.assertIn('input keyevent 123', commands)
        self.assertTrue(any(command.startswith('for i in $(seq 1 ') and 'input keyevent 67' in command for command in commands))
        self.assertIn('input text acct', commands)
        self.assertIn('input text secret', commands)

    def test_auto_login_waits_until_phone_page_then_taps_account_login(self):
        commands: list[str] = []
        empty_xml = ''
        phone_login_xml = (
            "<?xml version='1.0' encoding='UTF-8'?>"
            '<hierarchy><node class="android.widget.TextView" text="账号登录" '
            'bounds="[480,1120][610,1155]" /></hierarchy>'
        )
        account_login_xml = (
            "<?xml version='1.0' encoding='UTF-8'?>"
            '<hierarchy>'
            '<node class="android.widget.EditText" resource-id="com.global.xddq.t3p:id/et_common_account" '
            'text="" bounds="[286,783][794,824]" />'
            '<node class="android.widget.EditText" resource-id="com.global.xddq.t3p:id/et_common_password" '
            'text="" bounds="[286,890][794,931]" />'
            '<node class="android.widget.ImageView" resource-id="com.global.xddq.t3p:id/btn_common_check" '
            'text="" bounds="[286,953][325,992]" />'
            '<node class="android.widget.Button" resource-id="com.global.xddq.t3p:id/login" '
            'text="登录" bounds="[298,1023][781,1090]" />'
            '</hierarchy>'
        )

        def fake_adb_shell(_adb, _serial, command, timeout=30):
            commands.append(command)
            return ''

        with (
            patch.object(mod, 'discover_adb', return_value=Path('adb.exe')),
            patch.object(mod, 'discover_serial', return_value='127.0.0.1:16384'),
            patch.object(mod, 'adb_shell', side_effect=fake_adb_shell),
            patch.object(
                mod,
                'dump_ui',
                side_effect=[empty_xml, empty_xml, empty_xml, phone_login_xml, account_login_xml, account_login_xml],
            ),
            patch.object(mod, 'load_login_config', return_value={
                'waitAfterLaunchSeconds': 0,
                'waitBetweenStepsSeconds': 0,
                'waitForLoginSurfaceSeconds': 4,
                'waitAfterLoginSeconds': 0,
            }),
            patch.object(mod.time, 'sleep'),
        ):
            info = mod.auto_login('acct', 'secret')

        self.assertTrue(info['usedAccountLoginSwitch'])
        self.assertIn('input tap 545 1137', commands)
        self.assertLess(commands.index('input tap 305 972'), commands.index('input tap 539 1056'))
        self.assertIn('input text acct', commands)

    def test_login_and_collect_force_stops_game_after_collection(self):
        commands: list[str] = []

        def fake_adb_shell(_adb, _serial, command, timeout=30):
            commands.append(command)
            return ''

        with (
            patch.object(mod, 'account_region', return_value=371),
            patch.object(mod, 'read_private_credentials', return_value={'account': 'acct', 'password': 'secret'}),
            patch.object(mod, 'auto_login', return_value={'adbSerial': '127.0.0.1:16384'}),
            patch.object(mod.collect_cross_region, 'collect', return_value={'id': 'job1', 'status': 'success'}),
            patch.object(mod.collect_cross_region, 'write_job'),
            patch.object(mod, 'discover_adb', return_value=Path('adb.exe')),
            patch.object(mod, 'discover_serial', return_value='127.0.0.1:16384'),
            patch.object(mod, 'adb_shell', side_effect=fake_adb_shell),
        ):
            job = mod.login_and_collect('cross-371', 'job1')

        self.assertEqual(job['status'], 'success')
        self.assertEqual(commands[-1], f'am force-stop {mod.PACKAGE_NAME}')


if __name__ == '__main__':
    unittest.main()
