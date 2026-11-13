import os
import types
import unittest
from unittest.mock import Mock, patch
import urllib.error

import automatic_captcha
from auto_captcha.common import CaptchaFailure
from channel_login import channel_login, redact, redact_for_context_file, redact_text
from login_diagnostics import LoginStageError


SUCCESS = {
    'code': 1,
    'data': {
        'app_pst': 'fixture-channel-token',
        'userinfo': {'uid': 'fixture-uid', 'login_account': 'fixture'},
    },
}


class ProofHandler:
    """Explicit test DI that returns the current attempt-bound auto proof shape."""

    def __init__(self, *, overrides=None, error=None):
        self.calls = []
        self.overrides = dict(overrides or {})
        self.error = error

    def __call__(self, challenge):
        self.calls.append(dict(challenge))
        if self.error is not None:
            raise self.error
        proof = {
            'attemptId': challenge['attemptId'],
            'appid': challenge['appid'],
            'ret': 0,
            'ticket': 'fixture-ticket',
            'randstr': 'fixture-randstr',
        }
        proof.update(self.overrides)
        return proof


class ChannelCaptchaTests(unittest.TestCase):
    def test_account_for_gate_comes_from_login_not_sdk_context_override(self):
        handler = Mock(side_effect=ProofHandler())
        forms = []

        def post(form, _timeout):
            forms.append(dict(form))
            return {'code': 110403} if len(forms) == 1 else {
                'code': 1,
                'data': {
                    'app_pst': 'fixture-channel-token',
                    'userinfo': {'uid': 'fixture-uid', 'login_account': 'Fixture-User'},
                },
            }

        with patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler) as factory:
            result = channel_login(
                account=' Fixture-User ', password='fixture-pass', post=post,
                sdk_context={'_captcha_account_key': 'untrusted-override'},
            )

        self.assertTrue(result['ok'])
        self.assertEqual(factory.call_args.kwargs['account'], ' Fixture-User ')
        self.assertTrue(all('_captcha_account_key' not in form for form in forms))
        self.assertTrue(all('untrusted-override' not in str(form) for form in forms))
        self.assertEqual(handler.call_count, 1)

    def test_exactly_one_resume_preserves_original_form_and_attempt_bound_proof(self):
        forms, events = [], []
        handler = ProofHandler()

        def post(form, _timeout):
            forms.append(dict(form))
            return {'code': 110403, 'msg': 'need captcha'} if len(forms) == 1 else SUCCESS

        result = channel_login(account='fixture', password='fixture-pass', post=post,
                               captcha_handler=handler, on_stage=lambda *event: events.append(event))

        self.assertTrue(result['ok'])
        self.assertEqual(len(handler.calls), 1)
        challenge = handler.calls[0]
        self.assertEqual(set(challenge), {'attemptId', 'appid', 'timeoutSeconds'})
        self.assertTrue(challenge['attemptId'])
        self.assertEqual(challenge['appid'], automatic_captcha.APPID)
        self.assertEqual(challenge['timeoutSeconds'], 180)
        self.assertEqual(len(forms), 2)
        additions = {'img_appid', 'img_ticket', 'img_randstr'}
        self.assertEqual(set(forms[1]) - set(forms[0]), additions)
        self.assertTrue(all(forms[0][key] == forms[1][key] for key in forms[0]))
        self.assertEqual(forms[1]['img_appid'], challenge['appid'])
        self.assertEqual(forms[1]['img_ticket'], 'fixture-ticket')
        self.assertEqual(forms[1]['img_randstr'], 'fixture-randstr')
        self.assertEqual(forms[1]['img_code'], '')
        self.assertIn(('captcha', 'passed', 0), events)

    def test_legacy_off_environment_does_not_disable_default_automatic_handler(self):
        handler = Mock(side_effect=ProofHandler())
        calls = []

        def post(*_args):
            calls.append(1)
            return {'code': 110403} if len(calls) == 1 else SUCCESS

        with patch.dict(os.environ, {'XDDQ_CAPTCHA_MODE': 'off'}), \
             patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler) as factory:
            result = channel_login(
                account='fixture', password='fixture-pass', post=post,
            )
        self.assertTrue(result['ok'])
        self.assertEqual(calls, [1, 1])
        factory.assert_called_once()
        self.assertEqual(handler.call_count, 1)

    def test_success_wrong_password_and_real_rate_limit_do_not_construct_handler(self):
        for response in (SUCCESS, {'code': 301, 'msg': '账号或密码错误'},
                         {'code': 429, 'msg': '操作过于频繁，请稍后再试'}):
            handler = Mock()
            with self.subTest(response=response), \
                 patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler) as factory:
                try:
                    channel_login(account='fixture', password='fixture-pass',
                                  post=lambda *_args, response=response: response)
                except LoginStageError:
                    pass
                factory.assert_not_called()
                handler.assert_not_called()

    def test_descriptive_text_on_first_success_never_opens_challenge(self):
        response = dict(SUCCESS, msg='频繁 风控 too many rate limit blocked 验证码 captcha')
        calls = []
        with patch.object(automatic_captcha, 'AutomaticCaptchaHandler') as factory:
            result = channel_login(account='fixture', password='fixture-pass',
                                   post=lambda *_args: calls.append(1) or response)
        self.assertTrue(result['ok'])
        self.assertEqual(calls, [1])
        factory.assert_not_called()

    def test_descriptive_text_after_valid_proof_does_not_veto_success(self):
        handler, calls, stages = ProofHandler(), [], []

        def post(*_args):
            calls.append(1)
            return ({'code': 110403} if len(calls) == 1 else
                    dict(SUCCESS, msg='频繁 风控 too many rate limit blocked 验证码 captcha'))

        result = channel_login(account='fixture', password='fixture-pass', post=post,
                               captcha_handler=handler, on_stage=lambda *event: stages.append(event))
        self.assertTrue(result['ok'])
        self.assertEqual(calls, [1, 1])
        self.assertEqual(len(handler.calls), 1)
        self.assertIn(('captcha', 'passed', 0), stages)

    def test_frequency_description_on_110403_allows_only_one_challenge(self):
        for message in ('操作过于频繁，请稍后再试', 'too many requests', 'rate limit'):
            with self.subTest(message=message):
                handler, calls = ProofHandler(), []

                def post(*_args):
                    calls.append(1)
                    return {'code': 110403, 'msg': message} if len(calls) == 1 else SUCCESS

                result = channel_login(account='fixture', password='fixture-pass', post=post,
                                       captcha_handler=handler)
                self.assertTrue(result['ok'])
                self.assertEqual(calls, [1, 1])
                self.assertEqual(len(handler.calls), 1)

    def test_failed_codes_with_descriptive_text_never_construct_handler(self):
        for code in (301, 429, 500):
            calls = []
            with self.subTest(code=code), \
                 patch.object(automatic_captcha, 'AutomaticCaptchaHandler') as factory, \
                 self.assertRaises(LoginStageError) as caught:
                channel_login(account='fixture', password='fixture-pass',
                              post=lambda *_args: calls.append(1) or {'code': code, 'msg': '频繁 风控 captcha'})
            self.assertEqual(caught.exception.numeric_code, code)
            self.assertEqual(calls, [1])
            factory.assert_not_called()

    def test_legacy_solver_argument_fails_closed_without_invoking_old_solver(self):
        old_solver = Mock()
        calls = []
        handler = Mock()
        with patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler) as factory, \
             self.assertRaises(LoginStageError) as raised:
            channel_login(account='fixture', password='fixture-pass', captcha_solver=old_solver,
                          post=lambda *_args: calls.append(1) or {'code': 110403})
        self.assertEqual(raised.exception.substage, 'auto_invalid_configuration')
        self.assertEqual(calls, [1])
        old_solver.assert_not_called()
        factory.assert_not_called()
        handler.assert_not_called()

    def test_invalid_proof_or_worker_failure_never_resubmits(self):
        cases = (
            (ProofHandler(overrides={'attemptId': 'wrong-attempt'}), 'auto_invalid_proof'),
            (ProofHandler(overrides={'appid': 'wrong-appid'}), 'auto_invalid_proof'),
            (ProofHandler(overrides={'ret': True}), 'auto_invalid_proof'),
            (ProofHandler(error=CaptchaFailure('dependency_missing')), 'auto_dependency_missing'),
        )
        for handler, expected_substage in cases:
            calls = []
            with self.subTest(expected_substage=expected_substage), self.assertRaises(LoginStageError) as raised:
                channel_login(account='fixture', password='fixture-pass', captcha_handler=handler,
                              post=lambda *_args: calls.append(1) or {'code': 110403})
            self.assertEqual(raised.exception.substage, expected_substage)
            self.assertEqual(calls, [1])

    def test_channel_rejecting_valid_proof_does_not_repeat_handler(self):
        handler, calls = ProofHandler(), []

        def post(*_args):
            calls.append(1)
            return {'code': 110403} if len(calls) == 1 else {'code': 301}

        with self.assertRaises(LoginStageError) as raised:
            channel_login(account='fixture', password='fixture-pass', captcha_handler=handler, post=post)
        self.assertEqual(raised.exception.numeric_code, 301)
        self.assertEqual(len(handler.calls), 1)
        self.assertEqual(calls, [1, 1])

    def test_second_challenge_stops_after_one_handler_and_two_posts(self):
        for message in ('', '操作频繁，请稍后再试', 'rate limit'):
            with self.subTest(message=message):
                handler, calls, stages = ProofHandler(), [], []

                def post(*_args):
                    calls.append(1)
                    return {'code': 110403, 'msg': '' if len(calls) == 1 else message}

                with self.assertRaises(LoginStageError) as raised:
                    channel_login(account='fixture', password='fixture-pass', captcha_handler=handler,
                                  on_stage=lambda *event: stages.append(event), post=post)
                self.assertEqual(raised.exception.substage, 'auto_captcha_repeated')
                self.assertEqual(len(handler.calls), 1)
                self.assertEqual(calls, [1, 1])
                self.assertNotIn(('captcha', 'passed', 0), stages)

    def test_timeout_after_proof_stops_before_continuation(self):
        handler, calls = ProofHandler(), []
        with patch('channel_login.time.monotonic', side_effect=[0, 2]), \
             self.assertRaises(LoginStageError) as caught:
            channel_login(account='fixture', password='fixture-pass', captcha_handler=handler,
                          captcha_timeout=1, post=lambda *_args: calls.append(1) or {'code': 110403})
        self.assertEqual(caught.exception.substage, 'auto_timeout')
        self.assertEqual(calls, [1])
        self.assertEqual(len(handler.calls), 1)

    def test_context_user_agent_and_opener_are_the_same_for_initial_and_resume(self):
        handler, opener = ProofHandler(), object()
        with patch('channel_login.post_channel_login', side_effect=[{'code': 110403}, SUCCESS]) as post:
            channel_login(account='fixture', password='fixture-pass', opener=opener, captcha_handler=handler,
                          sdk_context={'captcha_user_agent': 'fixture-UA'})
        self.assertEqual(len(post.call_args_list), 2)
        self.assertTrue(all(call.kwargs['opener'] is opener for call in post.call_args_list))
        self.assertTrue(all(call.kwargs['user_agent'] == 'fixture-UA' for call in post.call_args_list))

    def test_cancellation_stops_before_initial_password_request(self):
        calls, handler = [], ProofHandler()
        with self.assertRaises(LoginStageError) as raised:
            channel_login(account='fixture', password='fixture-pass', captcha_handler=handler,
                          cancelled=lambda: True,
                          post=lambda *_args: calls.append(1) or SUCCESS)
        self.assertEqual(raised.exception.substage, 'auto_cancelled')
        self.assertEqual(calls, [])
        self.assertEqual(handler.calls, [])

    def test_http429_stops_without_constructing_automatic_handler(self):
        handler = Mock()
        opener = types.SimpleNamespace(open=lambda *_args, **_kwargs: (_ for _ in ()).throw(
            urllib.error.HTTPError('https://mysdk.37.com/', 429, 'fixture', {}, None)))
        with patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler) as factory, \
             self.assertRaises(LoginStageError) as raised:
            channel_login(account='fixture', password='fixture-pass', opener=opener)
        self.assertEqual((raised.exception.phase, raised.exception.status, raised.exception.http_status),
                         ('channel', 'risk_control', 429))
        factory.assert_not_called()
        handler.assert_not_called()

    def test_proof_fields_never_enter_context_or_redacted_logs(self):
        fields = {key: 'PRIVATE' for key in (
            'ticket', 'randstr', 'img_ticket', 'img_randstr', 'sess', 'collect', 'eks', 'cookie')}
        self.assertNotIn('PRIVATE', str(redact(fields)))
        self.assertEqual(redact_for_context_file(fields), {})
        self.assertNotIn('PRIVATE', redact_text(' '.join(f'{key}=PRIVATE' for key in fields)))

    def test_any_captcha_phase_failure_stops_batch_without_faking_its_cause(self):
        import collect_jiuyou_admin_groups as admin
        for status in ('rejected', 'failed', 'network_error', 'storage_error'):
            result = admin.safe_failure_details(LoginStageError('captcha', status, 12, 'PRIVATE'))
            self.assertEqual(result['code'], 'risk_control_or_captcha')
            self.assertIn('停止本批', result['message'])
            self.assertNotIn('PRIVATE', str(result))


if __name__ == '__main__':
    unittest.main()
