"""Offline regressions for removing locally imposed login risk restrictions."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from automatic_captcha import CaptchaAdmission
from auto_captcha.common import CaptchaFailure
from session_recovery_budget import RecoveryBudget, REASON_BUSY


class RemovedLocalLoginLimitsTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)

    def test_previous_daily_block_or_bad_state_is_not_read_or_replaced(self):
        path = self.root / 'session-recovery.json'
        for content in [json.dumps({'schema': 1, 'day': '2099-01-01',
                'fallback_attempts': 24, 'fallback_failures': 2,
                'stop': 'blocked', 'accounts': {}}), 'corrupted-legacy-state']:
            path.write_text(content, encoding='utf-8')
            with RecoveryBudget(path).attempt('fixture-account', fallback=True) as attempt:
                self.assertTrue(attempt.allowed, attempt.reason)
                attempt.finish('blocked')
            self.assertEqual(path.read_text(encoding='utf-8'), content)

    def test_repeated_same_account_and_more_than_24_accounts_are_not_quota_limited(self):
        path = self.root / 'session-recovery.json'
        for index in range(30):
            for key in ['same-fixture-account', f'fixture-{index}']:
                with RecoveryBudget(path).attempt(key, fallback=True) as attempt:
                    self.assertTrue(attempt.allowed, attempt.reason)
                    attempt.finish(['failed', 'blocked', 'account_blocked'][index % 3])
        self.assertFalse(path.exists())

    def test_live_recovery_lease_still_excludes_concurrent_owner_and_then_releases(self):
        path = self.root / 'session-recovery.json'
        first, second = RecoveryBudget(path), RecoveryBudget(path)
        with first.attempt('fixture-one', fallback=True) as owner:
            self.assertTrue(owner.allowed)
            with second.attempt('fixture-one', fallback=False) as contender:
                self.assertFalse(contender.allowed)
                self.assertEqual(contender.reason, REASON_BUSY)
            with second.attempt('fixture-two', fallback=False) as independent:
                self.assertTrue(independent.allowed)
                independent.finish('success')
            owner.finish('blocked')
        with second.attempt('fixture-two', fallback=False) as next_owner:
            self.assertTrue(next_owner.allowed, next_owner.reason)
            next_owner.finish('success')

    def test_captcha_same_or_different_accounts_do_not_sleep_after_any_outcome(self):
        path = self.root / 'admission.json'
        sleeps = []
        for account, risk in [('one', False), ('one', True), ('two', False), ('one', True)]:
            gate = CaptchaAdmission(path, account, clock=lambda: 1000,
                                    monotonic=lambda: 1000, sleep=sleeps.append)
            gate.begin()
            gate.finish(risk=risk)
        self.assertEqual(sleeps, [])
        self.assertFalse(path.exists())

    def test_captcha_ignores_legacy_cooldown_and_corrupt_state(self):
        path = self.root / 'admission.json'
        for content in [json.dumps({'version': 1, 'lastNow': 9999999999,
            'global': {'until': 9999999999, 'risk': True}, 'accounts': {}, 'active': None}),
            'corrupted-legacy-state']:
            path.write_text(content, encoding='utf-8')
            gate = CaptchaAdmission(path, 'fixture')
            gate.begin()
            gate.finish(risk=True)
            self.assertEqual(path.read_text(encoding='utf-8'), content)

    def test_captcha_lock_wait_remains_bounded_and_cancelled_requests_do_not_enter(self):
        path = self.root / 'admission.json'
        now = [1000.0]
        owner = CaptchaAdmission(path, 'owner')
        owner.begin()
        def sleep(seconds):
            now[0] += seconds
        try:
            contender = CaptchaAdmission(path, 'owner', monotonic=lambda: now[0],
                                         sleep=sleep, max_wait_seconds=0.3)
            with self.assertRaises(CaptchaFailure) as raised:
                contender.begin()
            self.assertEqual(raised.exception.reason, 'gate_blocked')
            self.assertLessEqual(now[0], 1000.300001)
        finally:
            owner.finish()
        with self.assertRaises(CaptchaFailure) as raised:
            CaptchaAdmission(path, 'cancelled', cancelled=lambda: True).begin()
        self.assertEqual(raised.exception.reason, 'cancelled')
        next_owner = CaptchaAdmission(path, 'next')
        next_owner.begin()
        next_owner.finish()


if __name__ == '__main__':
    unittest.main()
