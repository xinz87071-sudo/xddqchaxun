# -*- coding: utf-8 -*-
"""P0-1 tests: per-account captcha gate.

Run:
  python runtime/scripts/test_captcha_gate_scope.py
"""
from __future__ import annotations

import hashlib
import json
import pathlib
import tempfile
import unittest

import tencent_captcha as tc  # noqa: E402


class Clock:
    def __init__(self, now: float = 1000.0):
        self.now = now

    def __call__(self) -> float:
        return self.now


class GateScopeTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.clock = Clock()
        self.gate = tc.AttemptGate(pathlib.Path(self.tmp.name), clock=self.clock)
        self.settings = tc.Settings(
            minimum_interval=60.0,
            risk_cooldown=1200.0,
            global_interval=8.0,
            risk_global_interval=60.0,
        )

    def tearDown(self):
        self.tmp.cleanup()

    def test_different_accounts_are_spaced_only_by_global_interval(self):
        with self.gate.reserve(self.settings, account_key="account-a"):
            pass
        self.clock.now += 7.9
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(self.settings, account_key="account-b"):
                pass
        self.clock.now += 0.2
        with self.gate.reserve(self.settings, account_key="account-b"):
            pass

    def test_same_account_waits_minimum_interval(self):
        with self.gate.reserve(self.settings, account_key="account-a"):
            pass
        self.clock.now += 8.0
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(self.settings, account_key="account-a"):
                pass
        self.clock.now += 52.0
        with self.gate.reserve(self.settings, account_key="account-a"):
            pass

    def test_code12_cooldown_is_account_scoped_after_global_pause(self):
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(self.settings, account_key="account-a"):
                raise tc.error("rejected", "fixture", 12)
        self.clock.now += 61.0
        with self.gate.reserve(self.settings, account_key="account-b"):
            pass
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(self.settings, account_key="account-a"):
                pass

    def test_legacy_without_key_keeps_single_gate(self):
        with self.gate.reserve(self.settings):
            pass
        self.clock.now += 59.0
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(self.settings):
                pass
        self.clock.now += 1.0
        with self.gate.reserve(self.settings):
            pass

    def test_account_key_is_hashed_in_filename(self):
        with self.gate.reserve(self.settings, account_key="account-a"):
            pass
        names = [p.name for p in pathlib.Path(self.tmp.name).glob("gate*")]
        self.assertTrue(any(n.startswith("gate.") and n.endswith(".json") for n in names), names)
        self.assertFalse(any("account-a" in n for n in names), names)

    def write_until(self, name, until):
        (pathlib.Path(self.tmp.name) / name).write_text(json.dumps({
            'version': 1, 'nextAllowedAt': until,
        }), encoding='utf-8')

    def read_until(self, name):
        return json.loads((pathlib.Path(self.tmp.name) / name).read_text())['nextAllowedAt']

    def test_active_legacy_cooldown_is_migrated_without_shortening(self):
        self.write_until('gate.json', 2200)
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(self.settings, account_key='account-a'):
                self.fail('active legacy cooldown must block')
        self.assertEqual(self.read_until('gate.global.json'), 2200)
        self.assertEqual(self.read_until('gate.json'), 2200)

    def test_existing_global_file_does_not_hide_newer_legacy_cooldown(self):
        self.write_until('gate.global.json', 999)
        self.write_until('gate.json', 2200)
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(self.settings, account_key='account-a'):
                self.fail('existing global file must not bypass legacy cooldown')
        self.assertEqual(self.read_until('gate.global.json'), 2200)

    def test_legacy_call_honors_scoped_global_risk_pause(self):
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(self.settings, account_key='account-a'):
                raise tc.error('risk_control', 'fixture', 12)
        self.clock.now += 1
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(self.settings):
                self.fail('global risk pause must apply to legacy calls')
        self.clock.now += 59
        with self.gate.reserve(self.settings):
            pass
        self.assertEqual(self.read_until('gate.json'), 1120)

    def test_risk_save_cannot_shorten_an_existing_longer_interval(self):
        settings = tc.Settings(global_interval=90, risk_global_interval=60)
        with self.assertRaises(tc.LoginStageError):
            with self.gate.reserve(settings, account_key='account-a'):
                raise tc.error('risk_control', 'fixture', 12)
        self.assertEqual(self.read_until('gate.global.json'), 1090)

    def test_channel_digest_is_not_hashed_twice(self):
        digest = hashlib.sha256(b'fixture-user').hexdigest()[:16]
        with self.gate.reserve(self.settings, account_key='sha256:' + digest):
            pass
        self.assertTrue((pathlib.Path(self.tmp.name) / f'gate.{digest}.json').is_file())

    def test_raw_hex_key_is_not_mistaken_for_a_prehashed_digest(self):
        account = 'deadbeefdeadbeef'
        with self.gate.reserve(self.settings, account_key=account):
            pass
        names = [path.name for path in pathlib.Path(self.tmp.name).glob('gate*.json')]
        self.assertNotIn(f'gate.{account}.json', names)
        digest = hashlib.sha256(account.encode()).hexdigest()[:16]
        self.assertIn(f'gate.{digest}.json', names)

    def test_corrupt_legacy_state_with_existing_global_fails_closed(self):
        self.write_until('gate.global.json', 999)
        (pathlib.Path(self.tmp.name) / 'gate.json').write_text('[]')
        with self.assertRaises(tc.LoginStageError) as caught:
            with self.gate.reserve(self.settings, account_key='account-a'):
                self.fail('corrupt legacy state must not be ignored')
        self.assertEqual(caught.exception.status, 'storage_error')

    def test_intervals_require_positive_finite_values(self):
        for name in ('XDDQ_CAPTCHA_GLOBAL_INTERVAL', 'XDDQ_CAPTCHA_RISK_GLOBAL_INTERVAL'):
            for value in ('0', '-1', 'NaN', 'inf', 'invalid'):
                with self.subTest(name=name, value=value), self.assertRaises(tc.LoginStageError):
                    tc.settings_from_env({'XDDQ_CAPTCHA_MODE': 'protocol', name: value})
        settings = tc.settings_from_env({
            'XDDQ_CAPTCHA_MODE': 'protocol',
            'XDDQ_CAPTCHA_GLOBAL_INTERVAL': '3.5',
            'XDDQ_CAPTCHA_RISK_GLOBAL_INTERVAL': '90',
        })
        self.assertEqual(settings.global_interval, 3.5)
        self.assertEqual(settings.risk_global_interval, 90)

    def test_old_positional_settings_keep_node_argument(self):
        settings = tc.Settings(tc.DEFAULT_APP_ID, 20, 60, 1200, 'fixture-node')
        self.assertEqual(settings.node, 'fixture-node')
        self.assertEqual(settings.global_interval, 8)


if __name__ == "__main__":
    unittest.main(verbosity=2)
