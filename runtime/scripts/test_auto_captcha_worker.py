from __future__ import annotations

import io
import json
import unittest
from unittest import mock

import auto_captcha_worker as worker
from auto_captcha.common import CaptchaFailure


class FakeSolver:
    calls = []
    result = {'attemptId': 'attempt-1', 'appid': '190330050', 'ret': 0,
              'ticket': 'ticket-secret', 'randstr': 'rand-secret'}
    error = None
    check_cancelled = False

    def __init__(self, **kwargs):
        self.kwargs = kwargs
        type(self).calls.append(('init', kwargs))

    def __call__(self, challenge):
        type(self).calls.append(('call', challenge))
        if type(self).check_cancelled and self.kwargs['cancelled']():
            failure = RuntimeError('parent process ended')
            failure.reason = 'cancelled'
            raise failure
        if type(self).error:
            raise type(self).error
        return dict(type(self).result)


def payload(**overrides):
    data = {'version': 1,
            'challenge': {'attemptId': 'attempt-1', 'appid': '190330050', 'timeoutSeconds': 30},
            'proxy': {'server': 'http://proxy.example:1234', 'username': 'proxy-user',
                      'password': 'proxy-password-secret'},
            'headless': True}
    data.update(overrides)
    return json.dumps(data, separators=(',', ':')).encode()


class AutoCaptchaWorkerTests(unittest.TestCase):
    def setUp(self):
        FakeSolver.calls = []
        FakeSolver.result = {'attemptId': 'attempt-1', 'appid': '190330050', 'ret': 0,
                             'ticket': 'ticket-secret', 'randstr': 'rand-secret'}
        FakeSolver.error = None
        FakeSolver.check_cancelled = False

    def test_success_returns_only_fixed_proof_envelope(self):
        result = worker.solve_payload(payload(), solver_factory=FakeSolver)
        self.assertEqual(result, {'version': 1, 'ok': True, 'proof': FakeSolver.result})
        self.assertEqual(FakeSolver.calls[0][0], 'init')
        self.assertEqual(FakeSolver.calls[0][1], {
            'headless': True,
            'proxy': {'server': 'http://proxy.example:1234', 'username': 'proxy-user',
                      'password': 'proxy-password-secret'},
            'cancelled': FakeSolver.calls[0][1]['cancelled'],
            'timeout_seconds': 30,
        })
        self.assertTrue(callable(FakeSolver.calls[0][1]['cancelled']))
        self.assertEqual(FakeSolver.calls[1], ('call', {
            'attemptId': 'attempt-1', 'appid': '190330050', 'timeoutSeconds': 30}))

    def test_rejects_account_password_and_unknown_fields(self):
        cases = [
            {'account': 'acct'}, {'password': 'secret'}, {'broker': 'manual'},
            {'challenge': {'attemptId': 'attempt-1', 'appid': '190330050',
                           'timeoutSeconds': 30, 'password': 'secret'}},
            {'proxy': {'server': 'http://proxy.example:1234', 'arbitrary': 'value'}},
        ]
        for change in cases:
            with self.subTest(change=change):
                result = worker.solve_payload(payload(**change), solver_factory=FakeSolver)
                self.assertEqual(result, {'version': 1, 'ok': False, 'reason': 'invalid_configuration'})
        self.assertEqual(FakeSolver.calls, [])

    def test_rejects_oversized_and_duplicate_key_input_before_solver(self):
        self.assertEqual(worker.solve_payload(b' ' * 20000, solver_factory=FakeSolver),
                         {'version': 1, 'ok': False, 'reason': 'invalid_configuration'})
        duplicate = b'{"version":1,"version":1}'
        self.assertEqual(worker.solve_payload(duplicate, solver_factory=FakeSolver),
                         {'version': 1, 'ok': False, 'reason': 'invalid_configuration'})
        self.assertEqual(FakeSolver.calls, [])

    def test_sdk_exception_text_and_secret_are_never_returned(self):
        FakeSolver.error = RuntimeError('ticket-secret rand-secret credential=abc')
        result = worker.solve_payload(payload(), solver_factory=FakeSolver)
        self.assertEqual(result, {'version': 1, 'ok': False, 'reason': 'browser_error'})
        self.assertNotIn('ticket-secret', repr(result))
        self.assertNotIn('credential=abc', repr(result))

    def test_known_fixed_failure_reason_is_preserved_unknown_is_not(self):
        class KnownFailure(Exception):
            reason = 'sdk_frequency'
        FakeSolver.error = KnownFailure('SDK said sdk_frequency ticket-secret')
        self.assertEqual(worker.solve_payload(payload(), solver_factory=FakeSolver),
                         {'version': 1, 'ok': False, 'reason': 'sdk_frequency'})
        FakeSolver.error = KnownFailure('TICKET_SECRET')
        FakeSolver.error.reason = 'not-a-fixed-reason'
        self.assertEqual(worker.solve_payload(payload(), solver_factory=FakeSolver),
                         {'version': 1, 'ok': False, 'reason': 'browser_error'})

    def test_frequency_failure_emits_only_allowlisted_signal_source(self):
        for source in ('page_text', 'frame_text', 'sdk_callback'):
            with self.subTest(source=source):
                failure = RuntimeError('raw-page raw-callback ticket-secret rand-secret')
                failure.reason = 'sdk_frequency'
                failure.signal_source = source
                FakeSolver.error = failure
                result = worker.solve_payload(payload(), solver_factory=FakeSolver)
                expected = {'version': 1, 'ok': False, 'reason': 'sdk_frequency',
                            'signalSource': source}
                self.assertEqual(result, expected)
                output = io.BytesIO()
                worker.write_envelope(output, result)
                self.assertEqual(json.loads(output.getvalue()), expected)
                for secret in ('raw-page', 'raw-callback', 'ticket-secret', 'rand-secret'):
                    self.assertNotIn(secret, output.getvalue().decode())

    def test_rejected_failure_emits_only_bounded_verify_code(self):
        FakeSolver.error = CaptchaFailure('sdk_rejected', verify_code=12)
        result = worker.solve_payload(payload(), solver_factory=FakeSolver)
        expected = {'version': 1, 'ok': False, 'reason': 'sdk_rejected', 'verifyCode': 12}
        self.assertEqual(result, expected)
        output = io.BytesIO()
        worker.write_envelope(output, result)
        self.assertEqual(json.loads(output.getvalue()), expected)
        self.assertEqual(len(FakeSolver.calls), 2)

    def test_failure_contract_keeps_only_sdk_rejected_integer_verify_code(self):
        for code in (1, 12, 999999):
            with self.subTest(code=code):
                failure = CaptchaFailure('sdk_rejected', verify_code=code)
                self.assertEqual(failure.verify_code, code)
                self.assertEqual(failure.response_class, 'captcha_challenge')
                self.assertEqual(str(failure), 'auto_captcha:sdk_rejected')
        for code in (None, True, False, 0, -1, 1000000, '12', 12.0, [], {}):
            with self.subTest(code=code):
                failure = CaptchaFailure('sdk_rejected', verify_code=code)
                self.assertIsNone(failure.verify_code)
        for reason in ('sdk_frequency', 'timeout', 'risk_control', 'unknown'):
            with self.subTest(reason=reason):
                self.assertIsNone(CaptchaFailure(reason, verify_code=12).verify_code)

    def test_solver_drops_invalid_or_inapplicable_verify_code(self):
        for reason, code in [('sdk_rejected', code) for code in
                             (None, True, False, 0, -1, 1000000, '12', 12.0, [], {})] + [
                                 ('sdk_frequency', 12), ('timeout', 12), ('unknown', 12)]:
            with self.subTest(reason=reason, code=code):
                failure = RuntimeError('raw-response ticket-secret rand-secret')
                failure.reason = reason
                failure.verify_code = code
                FakeSolver.error = failure
                self.assertEqual(worker.solve_payload(payload(), solver_factory=FakeSolver), {
                    'version': 1, 'ok': False,
                    'reason': 'browser_error' if reason == 'unknown' else reason})

    def test_writer_rejects_invalid_verify_codes_and_metadata_combinations(self):
        invalid = [dict(version=1, ok=False, reason='sdk_rejected', verifyCode=code)
                   for code in (None, True, False, 0, -1, 1000000, '12', 12.0, [], {})]
        invalid.extend([
            {'version': 1, 'ok': False, 'reason': 'timeout', 'verifyCode': 12},
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'verifyCode': 12},
            {'version': 1, 'ok': False, 'reason': 'sdk_rejected', 'verifyCode': 12,
             'signalSource': 'sdk_callback'},
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'verifyCode': 12,
             'signalSource': 'sdk_callback'},
            {'version': 1, 'ok': False, 'reason': 'sdk_rejected', 'verifyCode': 12,
             'rawResponse': 'ticket-secret'},
            {'version': 1, 'ok': True, 'proof': FakeSolver.result, 'verifyCode': 12},
        ])
        for envelope in invalid:
            with self.subTest(envelope=envelope):
                output = io.BytesIO()
                worker.write_envelope(output, envelope)
                self.assertEqual(json.loads(output.getvalue()),
                                 {'version': 1, 'ok': False, 'reason': 'browser_error'})

    def test_writer_preserves_legacy_rejection_without_verify_code(self):
        envelope = {'version': 1, 'ok': False, 'reason': 'sdk_rejected'}
        output = io.BytesIO()
        worker.write_envelope(output, envelope)
        self.assertEqual(json.loads(output.getvalue()), envelope)

    def test_solver_failure_drops_untrusted_or_inapplicable_signal_metadata(self):
        for reason, source in (
            ('sdk_frequency', 'https://secret.example/?ticket=secret'),
            ('sdk_frequency', {'page_text': 'raw-page'}),
            ('sdk_frequency', ['page_text']),
            ('sdk_frequency', None),
            ('sdk_rejected', 'sdk_callback'),
            ('not-a-fixed-reason', 'page_text'),
        ):
            with self.subTest(reason=reason, source=source):
                failure = RuntimeError('raw-page raw-callback ticket-secret rand-secret')
                failure.reason = reason
                failure.signal_source = source
                FakeSolver.error = failure
                result = worker.solve_payload(payload(), solver_factory=FakeSolver)
                self.assertEqual(result, {
                    'version': 1, 'ok': False,
                    'reason': 'browser_error' if reason == 'not-a-fixed-reason' else reason})

    def test_failure_contract_keeps_only_frequency_source_enum(self):
        for source in ('page_text', 'frame_text', 'sdk_callback'):
            with self.subTest(source=source):
                failure = CaptchaFailure('sdk_frequency', signal_source=source)
                self.assertEqual(failure.signal_source, source)
                self.assertEqual(str(failure), 'auto_captcha:sdk_frequency')
        for reason, source in (
            ('sdk_frequency', 'raw-page'), ('sdk_frequency', ['page_text']),
            ('sdk_frequency', {'raw': 'callback'}), ('sdk_frequency', None),
            ('sdk_rejected', 'sdk_callback'), ('timeout', 'frame_text'),
            ('unknown', 'page_text'),
        ):
            with self.subTest(reason=reason, source=source):
                failure = CaptchaFailure(reason, signal_source=source)
                self.assertIsNone(getattr(failure, 'signal_source', None))
                self.assertNotIn('raw', str(failure))

    def test_writer_rejects_invalid_signal_source_combinations(self):
        for envelope in (
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'signalSource': None},
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'signalSource': True},
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'signalSource': ['page_text']},
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'signalSource': {'raw': 'callback'}},
            {'version': 1, 'ok': False, 'reason': 'sdk_frequency', 'signalSource': 'raw-page ticket-secret'},
            {'version': 1, 'ok': False, 'reason': 'sdk_rejected', 'signalSource': 'sdk_callback'},
            {'version': 1, 'ok': True, 'proof': FakeSolver.result, 'signalSource': 'sdk_callback'},
        ):
            with self.subTest(envelope=envelope):
                output = io.BytesIO()
                worker.write_envelope(output, envelope)
                self.assertEqual(json.loads(output.getvalue()),
                                 {'version': 1, 'ok': False, 'reason': 'browser_error'})

    def test_writer_preserves_legacy_failure_without_source(self):
        envelope = {'version': 1, 'ok': False, 'reason': 'sdk_frequency'}
        output = io.BytesIO()
        worker.write_envelope(output, envelope)
        self.assertEqual(json.loads(output.getvalue()), envelope)

    def test_proof_contract_is_checked_and_extra_sdk_fields_are_dropped(self):
        FakeSolver.result = dict(FakeSolver.result, account='leak', extra='ignored')
        result = worker.solve_payload(payload(), solver_factory=FakeSolver)
        self.assertEqual(set(result['proof']), {'attemptId', 'appid', 'ret', 'ticket', 'randstr'})
        FakeSolver.result = dict(FakeSolver.result, ret=True)
        result = worker.solve_payload(payload(), solver_factory=FakeSolver)
        self.assertEqual(result, {'version': 1, 'ok': False, 'reason': 'invalid_proof'})


    def test_rejects_error_fields_and_tampered_proof_before_dropping_extras(self):
        invalid_results = [
            dict(FakeSolver.result, errorCode=True),
            dict(FakeSolver.result, errorCode="0"),
            dict(FakeSolver.result, errorCode=1),
            dict(FakeSolver.result, trerror="bad"),
            dict(FakeSolver.result, TrErRoR_detail="bad"),
            dict(FakeSolver.result, ticket="prefix-TrErRoR_suffix"),
            dict(FakeSolver.result, randstr="prefix-TrErRoR_suffix"),
            dict(FakeSolver.result, randstr="r" * 513),
        ]
        for proof in invalid_results:
            with self.subTest(proof=proof):
                FakeSolver.result = proof
                result = worker.solve_payload(payload(), solver_factory=FakeSolver)
                self.assertEqual(result, {'version': 1, 'ok': False, 'reason': 'invalid_proof'})
        FakeSolver.result = {'attemptId': 'attempt-1', 'appid': '190330050', 'ret': 0,
                             'ticket': 'ticket-secret', 'randstr': 'rand-secret', 'errorCode': 0}
        result = worker.solve_payload(payload(), solver_factory=FakeSolver)
        self.assertEqual(result['version'], 1)
        self.assertEqual(set(result['proof']), {'attemptId', 'appid', 'ret', 'ticket', 'randstr'})

    def test_parent_liveness_loss_cancels_solver_and_closes_monitor(self):
        class DeadParentMonitor:
            instances = []

            def __init__(self):
                self.closed = False
                type(self).instances.append(self)

            def cancelled(self):
                return True

            def close(self):
                self.closed = True

        FakeSolver.check_cancelled = True
        with mock.patch.object(worker, '_ParentLiveness', DeadParentMonitor):
            result = worker.solve_payload(payload(), solver_factory=FakeSolver)
        self.assertEqual(result, {'version': 1, 'ok': False, 'reason': 'cancelled'})
        self.assertTrue(DeadParentMonitor.instances[-1].closed)

    def test_writer_rejects_unversioned_or_extra_envelope_keys(self):
        for envelope in (
            {'ok': True, 'proof': FakeSolver.result},
            {'version': True, 'ok': True, 'proof': FakeSolver.result},
            {'version': 1, 'ok': True, 'proof': FakeSolver.result, 'extra': 1},
            {'version': 1, 'ok': False, 'reason': 'browser_error', 'extra': 1},
        ):
            output = io.BytesIO()
            with self.subTest(envelope=envelope):
                worker.write_envelope(output, envelope)
                self.assertEqual(json.loads(output.getvalue()),
                                 {'version': 1, 'ok': False, 'reason': 'browser_error'})

    def test_stdout_is_one_bounded_json_envelope_and_logs_are_suppressed(self):
        import io
        import contextlib
        output = io.BytesIO()
        with contextlib.redirect_stdout(io.StringIO()):
            worker.write_envelope(output, {'version': 1, 'ok': True, 'proof': FakeSolver.result})
        raw = output.getvalue()
        self.assertLessEqual(len(raw), worker.MAX_OUTPUT_BYTES)
        self.assertTrue(raw.endswith(b'\n'))
        self.assertEqual(json.loads(raw), {'version': 1, 'ok': True, 'proof': FakeSolver.result})


if __name__ == '__main__':
    unittest.main()
