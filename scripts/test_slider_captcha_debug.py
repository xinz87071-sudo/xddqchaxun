import base64
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from slider_captcha_debug import (
    decode_inline_image,
    extract_slider_images,
    recognize_slider_offset,
    write_debug_artifacts,
)


class SliderCaptchaDebugTests(unittest.TestCase):
    def test_extracts_nested_background_and_target_images(self):
        response = {
            'code': '110403',
            'data': {
                'captcha': {
                    'bg': 'https://example.test/bg.png',
                    'slice': 'data:image/png;base64,aW1hZ2U=',
                    'verify_url': 'https://example.test/check',
                },
            },
        }

        found = extract_slider_images(response)

        self.assertEqual(found.background[0].key_path, 'data.captcha.bg')
        self.assertEqual(found.background[0].value, 'https://example.test/bg.png')
        self.assertEqual(found.target[0].key_path, 'data.captcha.slice')
        self.assertEqual(found.verify_fields['data.captcha.verify_url'], 'https://example.test/check')

    def test_extracts_images_from_json_string_fields(self):
        response = {
            'code': '110403',
            'data': '{"captcha":{"bg":"https://example.test/bg.png","slider":"https://example.test/slider.png"}}',
        }

        found = extract_slider_images(response)

        self.assertEqual(found.background[0].key_path, 'data.captcha.bg')
        self.assertEqual(found.target[0].key_path, 'data.captcha.slider')

    def test_decodes_data_url_image(self):
        encoded = base64.b64encode(b'png-bytes').decode('ascii')

        decoded = decode_inline_image(f'data:image/png;base64,{encoded}')

        self.assertEqual(decoded, b'png-bytes')

    def test_recognize_slider_offset_reports_missing_dependency(self):
        with patch.dict('sys.modules', {'ddddocr': None}):
            result = recognize_slider_offset(b'target', b'background')

        self.assertFalse(result['ok'])
        self.assertEqual(result['error'], 'ddddocr_not_installed')
        self.assertIn('pip install ddddocr', result['message'])

    def test_write_debug_artifacts_saves_summary_and_images(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = write_debug_artifacts(
                Path(tmp),
                request_form={'login_account': 'acct', 'password': 'encrypted'},
                response={'code': '110403', 'msg': '需要验证码'},
                cookies={'sid': 'cookie'},
                images={
                    'background': [('data.captcha.bg', b'bg')],
                    'target': [('data.captcha.slice', b'target')],
                },
                ocr_result={'ok': True, 'target': [123, 4, 160, 44], 'distance': 123},
            )

            self.assertTrue((out / 'summary.json').exists())
            self.assertTrue((out / 'login_response.redacted.json').exists())
            self.assertTrue((out / 'images' / 'background-01.bin').exists())
            self.assertTrue((out / 'images' / 'target-01.bin').exists())


if __name__ == '__main__':
    unittest.main()
