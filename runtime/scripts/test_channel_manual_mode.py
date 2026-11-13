import os
import unittest
from unittest import mock

import automatic_captcha
import manual_captcha
from channel_login import channel_login
from login_diagnostics import LoginStageError

SUCCESS = {'code': 1, 'data': {'app_pst': 'synthetic-session',
           'userinfo': {'uid': 'synthetic-uid', 'login_account': 'synthetic-account'}}}


class ManualModeTests(unittest.TestCase):
    def run_manual(self, responses, handler):
        post = mock.Mock(side_effect=responses)
        with mock.patch.dict(os.environ, {'XDDQ_CAPTCHA_MODE': 'manual'}, clear=True), \
             mock.patch.object(manual_captcha, 'handler_from_env', return_value=handler) as factory, \
             mock.patch.object(automatic_captcha, 'AutomaticCaptchaHandler',
                               side_effect=AssertionError('automatic solver must not run')):
            result = channel_login(account='synthetic-account', password='synthetic-password', post=post)
        return result, post, factory

    @staticmethod
    def proof(challenge):
        return {'attemptId': challenge['attemptId'], 'appid': challenge['appid'],
                'ret': 0, 'ticket': 'synthetic-ticket', 'randstr': 'synthetic-randstr'}

    def test_manual_mode_uses_broker_once_and_preserves_original_form(self):
        handler = mock.Mock(side_effect=self.proof)
        result, post, factory = self.run_manual([{'code': 110403}, SUCCESS], handler)
        self.assertTrue(result['ok'])
        self.assertEqual(handler.call_count, 1)
        self.assertEqual(factory.call_args.kwargs['account'], 'synthetic-account')
        self.assertEqual(post.call_count, 2)
        first, resumed = (call.args[0] for call in post.call_args_list)
        self.assertEqual({k: v for k, v in resumed.items()
                          if k not in {'img_appid', 'img_ticket', 'img_randstr'}}, first)

    def test_no_challenge_does_not_touch_manual_or_automatic_handler(self):
        result, post, factory = self.run_manual([SUCCESS], mock.Mock())
        self.assertTrue(result['ok'])
        self.assertEqual(post.call_count, 1)
        factory.assert_not_called()

    def test_missing_broker_fails_closed_without_resuming(self):
        with mock.patch.dict(os.environ, {'XDDQ_CAPTCHA_MODE': 'manual'}, clear=True), \
             mock.patch.object(automatic_captcha, 'AutomaticCaptchaHandler') as auto:
            post = mock.Mock(return_value={'code': 110403})
            with self.assertRaises(LoginStageError) as caught:
                channel_login(account='synthetic-account', password='synthetic-password', post=post)
            self.assertEqual(caught.exception.substage, 'manual_bridge')
            self.assertEqual(post.call_count, 1)
            auto.assert_not_called()

    def test_partial_broker_configuration_fails_closed(self):
        with mock.patch.dict(os.environ, {'XDDQ_CAPTCHA_MODE': 'manual',
                                         'XDDQ_MANUAL_CAPTCHA_TOKEN': 'SYNTHETIC_SECRET'}, clear=True):
            with self.assertRaises(LoginStageError) as caught:
                channel_login(account='synthetic-account', password='synthetic-password',
                              post=lambda *_: {'code': 110403})
            self.assertEqual(caught.exception.substage, 'manual_bridge')
            self.assertNotIn('SYNTHETIC_SECRET', str(caught.exception))

    def test_cancel_timeout_and_bad_bridge_remain_manual_diagnostics(self):
        for reason in ('cancelled', 'manual_timeout', 'manual_bridge'):
            with self.subTest(reason=reason):
                handler = mock.Mock(side_effect=manual_captcha.ManualCaptchaError(reason))
                with self.assertRaises(LoginStageError) as caught:
                    self.run_manual([{'code': 110403}], handler)
                self.assertEqual(caught.exception.substage, reason)
                self.assertEqual(handler.call_count, 1)

    def test_wrong_attempt_proof_cannot_continue_login(self):
        def wrong(challenge):
            return {**self.proof(challenge), 'attemptId': 'different-attempt'}
        with self.assertRaises(LoginStageError) as caught:
            self.run_manual([{'code': 110403}], wrong)
        self.assertEqual(caught.exception.substage, 'manual_bridge')

    def test_repeated_challenge_does_not_ask_for_another_proof(self):
        handler = mock.Mock(side_effect=self.proof)
        with self.assertRaises(LoginStageError) as caught:
            self.run_manual([{'code': 110403}, {'code': 110403}], handler)
        self.assertEqual(caught.exception.status, 'captcha_required')
        self.assertEqual(handler.call_count, 1)

    def test_real_channel_risk_does_not_open_manual_challenge(self):
        handler = mock.Mock(side_effect=self.proof)
        with self.assertRaises(LoginStageError) as caught:
            self.run_manual([{'code': 429, 'msg': 'too many requests'}], handler)
        self.assertEqual(caught.exception.status, 'risk_control')
        handler.assert_not_called()


if __name__ == '__main__':
    unittest.main()
