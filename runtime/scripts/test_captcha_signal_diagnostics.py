"""Offline provenance-only checks: no browser, login network, or credentials."""
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import automatic_captcha
from auto_captcha.common import CaptchaFailure
import channel_login
import login_diagnostics as diagnostics
import login_gateway


class CaptchaSignalDiagnosticsTests(unittest.TestCase):
    def test_allowlisted_source_survives_sanitization_and_gateway_projection(self):
        for source in ('page_text', 'frame_text', 'sdk_callback'):
            with self.subTest(source=source):
                raw = {'version': 1, 'stages': {'captcha': {
                    'status': 'risk_control', 'at': '2026-11-13T13:12:20Z',
                    'substage': 'auto_sdk_frequency', 'signalSource': source,
                    'rawText': 'PRIVATE_TEXT', 'ticket': 'PRIVATE_TICKET',
                }}, 'lastFailure': {'phase': 'captcha'}}
                safe = diagnostics.sanitize_diagnostics(raw)
                self.assertEqual(safe['stages']['captcha'].get('signalSource'), source)
                self.assertEqual(safe['lastFailure'].get('signalSource'), source)
                job = login_gateway.decorate_job({'ok': False, 'loginDiagnostics': safe})
                self.assertEqual(job['loginDiagnostics']['lastFailure']['signalSource'], source)
                self.assertNotIn('PRIVATE', json.dumps(job))

    def test_invalid_or_misplaced_sources_are_never_public(self):
        for phase, substage, source in (
            ('channel', 'auto_sdk_frequency', 'page_text'),
            ('captcha', 'auto_sdk_rejected', 'sdk_callback'),
            ('captcha', 'manual_bridge', 'page_text'),
            ('captcha', 'auto_sdk_frequency', 'token=PRIVATE'),
            ('captcha', 'auto_sdk_frequency', {'ticket': 'PRIVATE'}),
            ('captcha', 'auto_sdk_frequency', ['PRIVATE']),
            ('captcha', 'auto_sdk_frequency', None),
        ):
            with self.subTest(phase=phase, substage=substage, source=source):
                safe = diagnostics.sanitize_diagnostics({'version': 1, 'stages': {
                    phase: {'status': 'risk_control', 'at': '2026-11-13T13:12:20Z',
                            'substage': substage, 'signalSource': source},
                }, 'lastFailure': {'phase': phase}})
                self.assertNotIn('signalSource', safe['stages'][phase])
                self.assertNotIn('signalSource', safe['lastFailure'])
                self.assertNotIn('PRIVATE', json.dumps(safe))

    def test_error_source_survives_failure_persistence_without_changing_stop_status(self):
        for source in ('page_text', 'frame_text', 'sdk_callback'):
            with self.subTest(source=source), tempfile.TemporaryDirectory() as directory:
                error = automatic_captcha.failure('sdk_frequency', signal_source=source)
                self.assertEqual((error.phase, error.status, error.substage),
                                 ('captcha', 'risk_control', 'auto_sdk_frequency'))
                self.assertNotIn('\u660e\u786e\u9650\u5236', str(error))
                value = diagnostics.mark_failure(None, error)
                path = Path(directory)/'diagnostics.json'
                path.write_text(json.dumps(value), encoding='utf-8')
                restored = diagnostics.read_diagnostics(path)
                self.assertEqual(restored['lastFailure'].get('signalSource'), source)

    def test_old_error_without_source_is_not_assigned_a_guessed_source(self):
        error = automatic_captcha.failure('sdk_frequency')
        value = diagnostics.mark_failure(None, error)
        self.assertNotIn('signalSource', value['lastFailure'])
        self.assertEqual(value['lastFailure']['status'], 'risk_control')

    def test_channel_stops_after_one_failed_attempt_and_keeps_source(self):
        for source in ('page_text', 'frame_text', 'sdk_callback'):
            error = CaptchaFailure('sdk_frequency')
            error.signal_source = source
            handler = Mock(side_effect=error)
            post = Mock(return_value={'code': 110403})
            with self.subTest(source=source), \
                 patch.dict(os.environ, {'XDDQ_CAPTCHA_MODE': 'auto'}), \
                 patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler):
                with self.assertRaises(diagnostics.LoginStageError) as caught:
                    channel_login.channel_login(account='synthetic-account',
                                                password='synthetic-password', post=post)
            self.assertEqual(caught.exception.status, 'risk_control')
            self.assertEqual(diagnostics.mark_failure(None, caught.exception)['lastFailure']
                             .get('signalSource'), source)
            self.assertEqual(post.call_count, 1)
            self.assertEqual(handler.call_count, 1)
            handler.finish.assert_called_once_with(risk=True)

    def test_other_failures_cannot_claim_frequency_source(self):
        error = diagnostics.LoginStageError('channel', 'risk_control', 429,
                                           signal_source='page_text')
        self.assertNotIn('signalSource', diagnostics.mark_failure(None, error)['lastFailure'])
        self.assertEqual(error.numeric_code, 429)
        error = automatic_captcha.failure('browser_error', signal_source='sdk_callback')
        self.assertNotIn('signalSource', diagnostics.mark_failure(None, error)['lastFailure'])


if __name__ == '__main__':
    unittest.main()
