import hashlib
import types
import unittest
from unittest.mock import patch
import urllib.error

from channel_login import channel_login, normalize_channel_login_response, redact, redact_for_context_file, redact_text
from login_diagnostics import LoginStageError
from tencent_captcha import CaptchaProof, Settings


SUCCESS = {'code': 1, 'data': {'app_pst': 'fixture-channel-token', 'userinfo': {'uid': 'fixture-uid', 'login_account': 'fixture'}}}


class Solver:
    settings = Settings()
    def __init__(self, fail=False, wrong_attempt=False): self.calls, self.fail, self.wrong = [], fail, wrong_attempt
    def solve(self, attempt_id, context, *, cancelled):
        self.calls.append(attempt_id)
        if self.fail: raise LoginStageError('captcha', 'risk_control', 12, '验证码拒绝')
        return CaptchaProof(self.settings.appid, 'fixture-ticket', '@fixture', 'wrong' if self.wrong else attempt_id)


class ChannelCaptchaTests(unittest.TestCase):
    def test_account_gate_key_is_internal_normalized_hash_not_a_request_field(self):
        contexts, forms = [], []

        class ContextSolver(Solver):
            def solve(self, attempt_id, context, *, cancelled):
                contexts.append(dict(context))
                return super().solve(attempt_id, context, cancelled=cancelled)

        def post(form, _timeout):
            forms.append(dict(form))
            return {'code': 110403} if len(forms) == 1 else SUCCESS

        result = channel_login(
            account=' Fixture-User ', password='fixture-pass', post=post,
            sdk_context={'_captcha_account_key': 'untrusted-override'},
            captcha_solver=ContextSolver(),
        )
        self.assertTrue(result['ok'])
        expected = hashlib.sha256(b'fixture-user').hexdigest()[:16]
        self.assertEqual(contexts[0]['_captcha_account_key'], 'sha256:' + expected)
        self.assertTrue(all('_captcha_account_key' not in form for form in forms))
        self.assertTrue(all(expected not in str(form) for form in forms))

    def test_exactly_one_resume_preserves_original_form(self):
        forms, events = [], []
        solver = Solver()
        def post(form, _timeout):
            forms.append(dict(form))
            return {'code': 110403, 'msg': '触发防刷封禁'} if len(forms) == 1 else SUCCESS
        result = channel_login(account='fixture', password='fixture-pass', post=post, captcha_solver=solver,
                               on_stage=lambda *event: events.append(event))
        self.assertTrue(result['ok'])
        self.assertEqual(len(solver.calls), 1)
        self.assertEqual(len(forms), 2)
        self.assertEqual(set(forms[1]) - set(forms[0]), {'img_appid', 'img_ticket', 'img_randstr'})
        self.assertTrue(all(forms[0][key] == forms[1][key] for key in forms[0]))
        self.assertIn(('captcha', 'passed', 0), events)

    def test_feature_off_never_requests_a_challenge(self):
        calls = []
        with patch.dict('os.environ', {'XDDQ_CAPTCHA_MODE': 'off'}), self.assertRaises(LoginStageError):
            channel_login(account='fixture', password='fixture-pass', post=lambda *_args: calls.append(1) or {'code': 110403})
        self.assertEqual(calls, [1])

    def test_success_wrong_password_and_explicit_frequency_do_not_invoke_solver(self):
        for response in (SUCCESS, {'code': 301, 'msg': '账号或密码错误'},
                         {'code': 110403, 'msg': '操作过于频繁，请稍后再试'}):
            solver = Solver()
            try: channel_login(account='fixture', password='fixture-pass', post=lambda *_args: response, captcha_solver=solver)
            except LoginStageError: pass
            self.assertEqual(solver.calls, [])

    def test_solver_failure_or_wrong_binding_never_resubmits(self):
        for solver in (Solver(fail=True), Solver(wrong_attempt=True)):
            calls = []
            with self.assertRaises(LoginStageError):
                channel_login(account='fixture', password='fixture-pass', captcha_solver=solver,
                              post=lambda *_args: calls.append(1) or {'code': 110403})
            self.assertEqual(calls, [1])

    def test_channel_rejecting_valid_proof_does_not_repeat_solver(self):
        solver = Solver(); calls = []
        def post(*_args):
            calls.append(1)
            return {'code': 110403} if len(calls) == 1 else {'code': 301}
        with self.assertRaises(LoginStageError) as exc:
            channel_login(account='fixture', password='fixture-pass', captcha_solver=solver, post=post)
        self.assertEqual(exc.exception.numeric_code, 301)
        self.assertEqual(len(solver.calls), 1)
        self.assertEqual(calls, [1, 1])

    def test_challenge_requested_again_stops_after_one_resume(self):
        solver = Solver(); calls = []
        with self.assertRaises(LoginStageError):
            channel_login(account='fixture', password='fixture-pass', captcha_solver=solver,
                          post=lambda *_args: calls.append(1) or {'code': 110403})
        self.assertEqual(calls, [1, 1])
        self.assertEqual(len(solver.calls), 1)

    def test_context_and_transport_are_the_same_for_initial_and_resume(self):
        opener = object(); solver = Solver()
        with patch('channel_login.post_channel_login', side_effect=[{'code': 110403}, SUCCESS]) as post:
            channel_login(account='fixture', password='fixture-pass', opener=opener, captcha_solver=solver,
                          sdk_context={'captcha_user_agent': 'fixture-UA'})
        self.assertEqual(len(post.call_args_list), 2)
        self.assertTrue(all(call.kwargs['opener'] is opener for call in post.call_args_list))
        self.assertTrue(all(call.kwargs['user_agent'] == 'fixture-UA' for call in post.call_args_list))

    def test_cancellation_stops_before_initial_password_request(self):
        calls = []
        with self.assertRaises(LoginStageError):
            channel_login(account='fixture', password='fixture-pass', captcha_solver=Solver(), cancelled=lambda: True,
                          post=lambda *_args: calls.append(1) or SUCCESS)
        self.assertEqual(calls, [])

    def test_http429_stops_without_requesting_any_challenge(self):
        solver = Solver()
        opener = types.SimpleNamespace(open=lambda *_args, **_kw: (_ for _ in ()).throw(
            urllib.error.HTTPError('https://mysdk.37.com/', 429, 'fixture', {}, None)))
        with self.assertRaises(LoginStageError) as exc:
            channel_login(account='fixture', password='fixture-pass', opener=opener, captcha_solver=solver)
        self.assertEqual((exc.exception.phase, exc.exception.status, exc.exception.http_status),
                         ('channel', 'risk_control', 429))
        self.assertEqual(solver.calls, [])

    def test_proof_fields_never_enter_context_or_redacted_logs(self):
        fields = {key: 'PRIVATE' for key in ('ticket', 'randstr', 'img_ticket', 'img_randstr', 'sess', 'collect', 'eks', 'cookie')}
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


if __name__ == '__main__': unittest.main()
