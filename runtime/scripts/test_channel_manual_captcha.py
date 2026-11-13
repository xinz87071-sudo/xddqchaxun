import os
import unittest
import urllib.error
from unittest import mock

import automatic_captcha
import manual_captcha
from channel_login import channel_login
from login_diagnostics import LoginStageError


SUCCESS = {
    'code': 1,
    'data': {
        'app_pst': 'fixture-channel-material',
        'userinfo': {'uid': 'fixture-uid', 'login_account': 'fixture-account'},
    },
}


class ProofHandler:
    def __init__(self, *, proof=None, error=None):
        self.calls = []
        self.proof = dict(proof or {})
        self.error = error

    def __call__(self, challenge):
        self.calls.append(dict(challenge))
        if self.error is not None:
            raise self.error
        result = {
            'attemptId': challenge['attemptId'],
            'appid': challenge['appid'],
            'ret': 0,
            'ticket': 'fixture-ticket',
            'randstr': 'fixture-randstr',
        }
        result.update(self.proof)
        return result


class ChannelAutomaticCaptchaCompatibilityTests(unittest.TestCase):
    def test_ordinary_success_does_not_construct_default_handler_or_read_manual_env(self):
        with mock.patch.object(
            automatic_captcha, 'AutomaticCaptchaHandler', side_effect=AssertionError('handler must be lazy')
        ) as factory, mock.patch.object(
            manual_captcha, 'handler_from_env', side_effect=AssertionError('legacy manual env must be ignored')
        ) as manual_factory:
            result = channel_login(
                account='fixture-account', password='fixture-password', post=lambda *_args: SUCCESS,
            )
        self.assertTrue(result['ok'])
        factory.assert_not_called()
        manual_factory.assert_not_called()

    def test_authoritative_risk_and_http429_do_not_construct_default_handler(self):
        for response in (
            {'code': 429, 'msg': 'too many requests'},
            {'code': 429, 'msg': '操作过于频繁，请稍后再试'},
        ):
            handler = mock.Mock()
            with self.subTest(response=response), \
                 mock.patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler) as factory, \
                 self.assertRaises(LoginStageError) as raised:
                channel_login(
                    account='fixture-account', password='fixture-password',
                    post=lambda *_args, response=response: response,
                )
            self.assertEqual(raised.exception.status, 'risk_control')
            factory.assert_not_called()
            handler.assert_not_called()

        handler = mock.Mock()
        opener = mock.Mock()
        opener.open.side_effect = urllib.error.HTTPError('https://mysdk.37.com/', 429, 'fixture', {}, None)
        with mock.patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler) as factory, \
             self.assertRaises(LoginStageError) as raised:
            channel_login(account='fixture-account', password='fixture-password', opener=opener)
        self.assertEqual((raised.exception.phase, raised.exception.status, raised.exception.http_status),
                         ('channel', 'risk_control', 429))
        factory.assert_not_called()
        handler.assert_not_called()

    def test_110403_descriptive_frequency_uses_one_challenge_and_one_resume(self):
        for message in ('操作过于频繁，请稍后再试', 'rate limit'):
            handler = mock.Mock(side_effect=ProofHandler())
            with self.subTest(message=message):
                with mock.patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler), \
                     mock.patch('channel_login.post_channel_login', side_effect=[
                         {'code': 110403, 'msg': message}, SUCCESS,
                     ]) as post:
                    result = channel_login(account='fixture-account', password='fixture-password')
                self.assertTrue(result['ok'])
                self.assertEqual(handler.call_count, 1)
                self.assertEqual(post.call_count, 2)
                handler.finish.assert_called_once_with(risk=False)

    def test_explicit_handler_gets_attempt_and_one_resume_preserves_form_and_opener(self):
        handler = ProofHandler()
        opener = object()
        events = []
        with mock.patch('channel_login.post_channel_login', side_effect=[
            {'code': 110403, 'msg': 'need captcha'}, SUCCESS,
        ]) as post:
            result = channel_login(
                account='fixture-account', password='fixture-password', opener=opener,
                captcha_handler=handler, on_stage=lambda *event: events.append(event),
            )

        self.assertTrue(result['ok'])
        self.assertEqual(len(handler.calls), 1)
        challenge = handler.calls[0]
        self.assertEqual(set(challenge), {'attemptId', 'appid', 'timeoutSeconds'})
        self.assertTrue(challenge['attemptId'])
        self.assertEqual(challenge['appid'], automatic_captcha.APPID)
        self.assertEqual(challenge['timeoutSeconds'], 180)
        self.assertEqual(post.call_count, 2)
        first = post.call_args_list[0].args[0]
        resumed = post.call_args_list[1].args[0]
        additions = {'img_appid', 'img_ticket', 'img_randstr'}
        self.assertEqual(set(resumed) - set(first), additions)
        self.assertEqual({key: value for key, value in resumed.items() if key not in additions}, first)
        self.assertEqual(resumed['img_appid'], challenge['appid'])
        self.assertEqual(resumed['img_ticket'], 'fixture-ticket')
        self.assertEqual(resumed['img_randstr'], 'fixture-randstr')
        self.assertEqual(resumed['img_code'], '')
        self.assertEqual(first['password'], resumed['password'])
        self.assertEqual(first['LAUNCH_TIME'], resumed['LAUNCH_TIME'])
        self.assertTrue(all(call.kwargs['opener'] is opener for call in post.call_args_list))
        self.assertEqual(events[-1], ('captcha', 'passed', 0))

    def test_old_manual_environment_modes_are_ignored_and_default_automatic_factory_is_used(self):
        env_cases = (
            {
                'XDDQ_CAPTCHA_MODE': 'auto',
                manual_captcha.BROKER_URL_ENV: 'http://127.0.0.1:8778',
                manual_captcha.BROKER_TOKEN_ENV: 'fixture-token',
            },
            {
                'XDDQ_CAPTCHA_MODE': 'protocol',
                manual_captcha.BROKER_URL_ENV: 'http://127.0.0.1:8778',
            },
            {'XDDQ_CAPTCHA_MODE': 'off'},
        )
        for legacy_env in env_cases:
            with self.subTest(legacy_env=legacy_env):
                handler = mock.Mock(side_effect=ProofHandler())
                calls = []

                def post(*_args):
                    calls.append(1)
                    return {'code': 110403} if len(calls) == 1 else SUCCESS

                with mock.patch.dict(os.environ, legacy_env), \
                     mock.patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler) as factory, \
                     mock.patch.object(
                         manual_captcha, 'handler_from_env', side_effect=AssertionError('manual env must not be read')
                     ) as manual_factory:
                    result = channel_login(account='fixture-account', password='fixture-password', post=post)

                self.assertTrue(result['ok'])
                self.assertEqual(calls, [1, 1])
                factory.assert_called_once()
                self.assertEqual(factory.call_args.kwargs['account'], 'fixture-account')
                self.assertEqual(handler.call_count, 1)
                handler.finish.assert_called_once_with(risk=False)
                manual_factory.assert_not_called()

    def test_bad_proof_cancelled_handler_and_handler_exception_never_resume(self):
        cases = (
            (ProofHandler(proof={'ret': 1}), 'auto_invalid_proof'),
            (ProofHandler(proof={'attemptId': 'wrong-attempt'}), 'auto_invalid_proof'),
            (ProofHandler(error=manual_captcha.ManualCaptchaError('private cancellation detail')),
             'auto_browser_error'),
            (ProofHandler(error=RuntimeError('private handler detail')), 'auto_browser_error'),
        )
        for handler, expected_substage in cases:
            calls = []
            with self.subTest(expected_substage=expected_substage), self.assertRaises(LoginStageError) as raised:
                channel_login(
                    account='fixture-account', password='fixture-password', captcha_handler=handler,
                    post=lambda *_args: calls.append(1) or {'code': 110403},
                )
            self.assertEqual(raised.exception.substage, expected_substage)
            self.assertNotIn('private', str(raised.exception))
            self.assertEqual(calls, [1])

        calls, handler = [], ProofHandler()
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account='fixture-account', password='fixture-password', captcha_handler=handler,
                cancelled=lambda: True,
                post=lambda *_args: calls.append(1) or {'code': 110403},
            )
        self.assertEqual(raised.exception.substage, 'auto_cancelled')
        self.assertEqual(calls, [])
        self.assertEqual(handler.calls, [])

        calls, handler = [], ProofHandler()
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account='fixture-account', password='fixture-password', captcha_handler=handler,
                cancelled=iter((False, False, True)).__next__,
                post=lambda *_args: calls.append(1) or {'code': 110403},
            )
        self.assertEqual(raised.exception.substage, 'auto_cancelled')
        self.assertEqual(calls, [1])
        self.assertEqual(len(handler.calls), 1)

    def test_manual_di_timeout_and_invalid_configuration_use_fixed_auto_substages(self):
        calls, handler = [], ProofHandler()
        with mock.patch('channel_login.time.monotonic', side_effect=[10.0, 10.2]):
            with self.assertRaises(LoginStageError) as raised:
                channel_login(
                    account='fixture-account', password='fixture-password', captcha_handler=handler,
                    captcha_timeout=0.1,
                    post=lambda *_args: calls.append(1) or {'code': 110403},
                )
        self.assertEqual(raised.exception.substage, 'auto_timeout')
        self.assertEqual(calls, [1])

        calls, handler = [], ProofHandler()
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account='fixture-account', password='fixture-password', captcha_handler=handler,
                captcha_timeout=181,
                post=lambda *_args: calls.append(1) or {'code': 110403},
            )
        self.assertEqual(raised.exception.substage, 'auto_invalid_configuration')
        self.assertEqual(calls, [1])
        self.assertEqual(handler.calls, [])

    def test_second_110403_stops_after_one_handler_and_two_channel_posts(self):
        handler = ProofHandler()
        calls, stages = [], []
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account='fixture-account', password='fixture-password', captcha_handler=handler,
                on_stage=lambda *event: stages.append(event),
                post=lambda *_args: calls.append(1) or {'code': 110403, 'msg': 'need captcha'},
            )
        self.assertEqual(raised.exception.substage, 'auto_captcha_repeated')
        self.assertEqual(len(handler.calls), 1)
        self.assertEqual(calls, [1, 1])
        self.assertNotIn(('captcha', 'passed', 0), stages)

    def test_captcha_passed_requires_numeric_success_and_exact_account(self):
        bad_responses = (
            {'code': '1', 'data': {'app_pst': 'fixture-token',
                                   'userinfo': {'uid': 'fixture-uid', 'login_account': 'fixture-account'}}},
            {'code': 1, 'data': {'app_pst': 'fixture-token',
                                 'userinfo': {'uid': 'fixture-uid', 'login_account': 'other-account'}}},
            {'code': 1, 'data': {'app_pst': 'fixture-token', 'userinfo': {'uid': 'fixture-uid'}}},
        )
        for response in bad_responses:
            handler, calls, stages = ProofHandler(), [], []

            def post(*_args):
                calls.append(1)
                return {'code': 110403} if len(calls) == 1 else response

            with self.subTest(response=response), self.assertRaises(LoginStageError) as raised:
                channel_login(
                    account='fixture-account', password='fixture-password', captcha_handler=handler,
                    on_stage=lambda *event: stages.append(event),
                    post=post,
                )
            self.assertEqual(len(handler.calls), 1)
            self.assertEqual(calls, [1, 1])
            self.assertNotIn(('captcha', 'passed', 0), stages)
            self.assertIn(raised.exception.substage,
                          {'auto_sdk_rejected', 'auto_identity_mismatch'})

        handler, calls, stages = ProofHandler(), [], []

        def post_success(*_args):
            calls.append(1)
            return {'code': 110403} if len(calls) == 1 else SUCCESS

        channel_login(
            account='fixture-account', password='fixture-password', captcha_handler=handler,
            on_stage=lambda *event: stages.append(event),
            post=post_success,
        )
        self.assertEqual(calls, [1, 1])
        self.assertEqual(stages[-1], ('captcha', 'passed', 0))

    def test_non_exact_textual_captcha_classification_does_not_start_handler(self):
        handler = mock.Mock(side_effect=AssertionError('handler must not run'))
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account='fixture-account', password='fixture-password', captcha_handler=handler,
                post=lambda *_args: {'code': 500, 'msg': 'captcha required'},
            )
        self.assertEqual(raised.exception.status, 'captcha_required')
        handler.assert_not_called()

    def test_proof_is_not_added_to_sdk_context_and_transport_failures_do_not_leak_it(self):
        proof_fields = {'attemptId', 'appid', 'ret', 'ticket', 'randstr'}
        forms = []
        handler = ProofHandler()

        def post(form, _timeout):
            forms.append(dict(form))
            return {'code': 110403} if len(forms) == 1 else SUCCESS

        context = {'client_id': 'fixture-client'}
        result = channel_login(
            account='fixture-account', password='fixture-password', sdk_context=context,
            captcha_handler=handler, post=post,
        )
        self.assertTrue(result['ok'])
        self.assertFalse(proof_fields.intersection(context))
        self.assertNotIn('ticket', forms[0])
        self.assertNotIn('randstr', forms[0])

        def failing_post(form, _timeout):
            if 'img_ticket' in form:
                raise RuntimeError('synthetic-secret-echo-' + form['img_ticket'])
            return {'code': 110403}

        with self.assertRaises(LoginStageError) as raised:
            channel_login(account='fixture-account', password='fixture-password',
                          captcha_handler=ProofHandler(), post=failing_post)
        self.assertNotIn('synthetic-secret', str(raised.exception))
        self.assertNotIn('fixture-ticket', str(raised.exception))


if __name__ == '__main__':
    unittest.main()
