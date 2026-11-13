import base64
import pathlib
import tempfile
import unittest
from unittest.mock import patch

from channel_login import (
    build_channel_login_form,
    encrypt_37_password,
    normalize_channel_login_response,
)
from login_diagnostics import LoginStageError


class FixedRng:
    def __init__(self):
        self.values = iter([1,2,3,4,5,6,7,8,9,0,1,2,3,4,5])
    def randint(self, start, end):
        return next(self.values)


class ChannelLoginTests(unittest.TestCase):
    def test_encrypt_37_password_places_random_digits_around_plain_password(self):
        encrypted = encrypt_37_password('abcdef', rng=FixedRng())
        raw = base64.b64decode(encrypted.encode()).decode()
        self.assertEqual(raw, '12345678abc90123def45')

    def test_build_channel_login_form_matches_37sdk_account_login_shape(self):
        form = build_channel_login_form(
            account='acct1',
            password='abcdef',
            sdk_context={
                'appid': '913',
                'publish_platform': '37h5',
                'client_id': 'client-1',
                'device_code': 'device-1',
                'android_id': 'raw-android',
                'oaid': 'oaid-1',
            },
            rng=FixedRng(),
        )

        self.assertEqual(form['login_account'], 'acct1')
        self.assertEqual(form['s'], '1')
        self.assertEqual(form['appid'], '913')
        self.assertEqual(form['referer'], '37h5')
        self.assertEqual(form['img_code'], '')
        self.assertEqual(form['img_equipment'], 'device-1')
        self.assertEqual(form['clientid'], 'client-1')
        self.assertEqual(form['DEVICE_CODE'], 'device-1')
        self.assertEqual(form['PUBLISH_PLATFORM'], '37h5')
        self.assertEqual(form['OAID'], 'oaid-1')
        self.assertNotEqual(form['password'], 'abcdef')
        self.assertEqual(base64.b64decode(form['password']).decode(), '12345678abc90123def45')

    def test_normalize_channel_login_response_extracts_sdk_tokens_without_printing_raw(self):
        normalized = normalize_channel_login_response({
            'code': 1,
            'message': 'success',
            'data': {
                'app_pst': 'sdk-token',
                'userinfo': {
                    'uid': 'uid-1',
                    'login_account': 'acct1',
                },
            },
        }, client_id='client-1')

        self.assertTrue(normalized['ok'])
        self.assertEqual(normalized['app_pst'], 'sdk-token')
        self.assertEqual(normalized['uid'], 'uid-1')
        self.assertEqual(normalized['uname'], 'acct1')
        self.assertEqual(normalized['client_id'], 'client-1')

    def test_normalize_channel_login_response_reports_captcha_or_incomplete_login(self):
        with self.assertRaisesRegex(RuntimeError, '验证码'):
            normalize_channel_login_response({'code': 110403, 'message': 'need captcha'})
        with self.assertRaisesRegex(RuntimeError, '未返回完整渠道登录材料'):
            normalize_channel_login_response({'code': 1, 'data': {'userinfo': {'uid': 'u'}}})

    def test_success_code_and_complete_material_are_not_vetoed_by_descriptive_text(self):
        for message in ('操作频繁，请稍后再试', '触发防刷封禁风控', 'too many requests; rate limit; blocked',
                        '验证码 captcha'):
            with self.subTest(message=message):
                normalized = normalize_channel_login_response({
                    'code': 1, 'message': message,
                    'data': {'app_pst': 'fixture-token',
                             'userinfo': {'uid': 'fixture-uid', 'login_account': 'fixture-account'}},
                })
                self.assertTrue(normalized['ok'])
                self.assertEqual(normalized['responseCode'], 1)
                self.assertEqual(normalized['uname'], 'fixture-account')

    def test_descriptive_text_never_replaces_missing_material_validation(self):
        with self.assertRaises(LoginStageError) as caught:
            normalize_channel_login_response({
                'code': 1, 'msg': '频繁 风控 captcha', 'data': {'userinfo': {'uid': 'fixture-uid'}},
            })
        self.assertEqual(caught.exception.status, 'invalid_response')

    def test_failure_codes_do_not_become_success_with_complete_material(self):
        for code in (301, 429, 500, None, '301', True):
            with self.subTest(code=code):
                with self.assertRaises(LoginStageError) as caught:
                    normalize_channel_login_response({
                        'code': code, 'msg': 'success',
                        'data': {'app_pst': 'fixture-token',
                                 'userinfo': {'uid': 'fixture-uid', 'login_account': 'fixture-account'}},
                    })
                self.assertNotEqual(caught.exception.status, 'passed')

    def test_110403_routes_to_captcha_even_with_legacy_antibrush_wording(self):
        with self.assertRaises(RuntimeError) as ctx:
            normalize_channel_login_response({'code': 110403, 'msg': '触发防刷封禁', 'data': None})

        message = str(ctx.exception)
        self.assertIn('需要验证码', message)
        self.assertEqual(ctx.exception.status, 'captcha_required')
        with self.assertRaises(RuntimeError) as frequency:
            normalize_channel_login_response({'code': 110403, 'msg': '操作频繁，请稍后再试'})
        self.assertEqual(frequency.exception.status, 'captcha_required')


if __name__ == '__main__':
    unittest.main()
