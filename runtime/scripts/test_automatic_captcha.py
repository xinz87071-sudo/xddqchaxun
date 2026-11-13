"""Offline admission, proxy, proof and default automatic-path contracts."""
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

from automatic_captcha import CaptchaAdmission, AutomaticCaptchaHandler, validate_proof
from auto_captcha.common import CaptchaFailure
from network_profiles import DIRECT_PROFILE, NetworkProfile
import automatic_captcha


def proof(challenge):
    return dict(challenge, ret=0, ticket="synthetic-ticket", randstr="synthetic-rand")


class AdmissionTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "state.json"
        self.now = 1000.
        self.sleeps = []
    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds
    def gate(self, account="synthetic-a", **kwargs):
        return CaptchaAdmission(self.path, account, clock=lambda:self.now,
                                monotonic=lambda:self.now, sleep=self.sleep, **kwargs)
    def test_normal_completion_does_not_delay_distinct_account(self):
        first = self.gate(); first.begin(); first.finish(risk=False)
        second = self.gate("synthetic-b"); second.begin(); second.finish(risk=False)
        self.assertEqual(self.sleeps, [])
        self.assertFalse(self.path.exists())
    def test_distinct_accounts_can_solve_at_the_same_time(self):
        first = self.gate(); first.begin()
        second = self.gate('synthetic-b', max_wait_seconds=.1)
        try:
            second.begin()
            self.assertEqual(self.sleeps, [])
        finally:
            second.finish()
            first.finish()
    def test_same_account_can_begin_again_without_cooldown(self):
        gate = self.gate()
        gate.begin(); gate.finish(risk=False)
        gate.begin(); gate.finish(risk=False)
        self.assertEqual(self.sleeps, [])
    def test_risk_completion_does_not_block_or_delay_following_account(self):
        gate = self.gate(); gate.begin(); gate.finish(risk=True)
        second = self.gate("synthetic-b"); second.begin(); second.finish(risk=False)
        self.assertEqual(self.sleeps, [])
        self.assertFalse(self.path.exists())
    def test_cancelled_lock_wait_does_not_release_the_existing_owner(self):
        owner = self.gate(); owner.begin()
        try:
            with self.assertRaises(CaptchaFailure) as caught:
                self.gate(cancelled=lambda:self.now>1000).begin()
            self.assertEqual(caught.exception.reason, "cancelled")
            self.assertIsNotNone(owner.guard)
        finally:
            owner.finish()
        second = self.gate("synthetic-b"); second.begin(); second.finish()
    def test_corrupt_legacy_state_and_wall_clock_rollback_are_ignored(self):
        self.path.write_text("broken", encoding="utf-8")
        gate = self.gate(); gate.begin(); gate.finish()
        self.now -= 1
        gate = self.gate(); gate.begin(); gate.finish()
        self.assertEqual(self.path.read_text(), "broken")
        self.assertEqual(self.sleeps, [])
    def test_abandoned_owner_does_not_leave_a_durable_risk_reservation(self):
        gate = self.gate(); gate.begin(); gate.abandon()
        second = self.gate("synthetic-b"); second.begin(); second.finish()
        self.assertFalse(self.path.exists())
        self.assertNotIn(b"synthetic", gate.lock_path.read_bytes())
    def test_live_lock_wait_is_bounded(self):
        gate = self.gate(); gate.begin()
        try:
            with self.assertRaises(CaptchaFailure) as caught:
                self.gate(max_wait_seconds=.3).begin()
            self.assertEqual(caught.exception.reason,"gate_blocked")
            self.assertLessEqual(sum(self.sleeps),.300001)
        finally:
            gate.finish(risk=False)
    def test_gate_error_message_does_not_claim_a_cooldown(self):
        error = automatic_captcha.failure("gate_blocked")
        self.assertIn("执行锁", str(error))
        self.assertNotIn("冷却", str(error))


class HandlerTests(unittest.TestCase):
    def setUp(self):
        self.tmp = TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.path = Path(self.tmp.name) / "state.json"
        self.challenge = {"attemptId":"synthetic-attempt", "appid":"190330050", "timeoutSeconds":180}
    def handler(self, **kwargs):
        return AutomaticCaptchaHandler(account="synthetic-account", network_profile=DIRECT_PROFILE,
                                       gate_path=self.path, environ={}, **kwargs)
    def test_factory_is_lazy_and_only_worker_receives_public_challenge(self):
        solver = Mock(side_effect=lambda challenge,**kw:proof(challenge))
        handler = self.handler(solver=solver)
        self.assertFalse(self.path.exists())
        result = handler(self.challenge)
        handler.finish(risk=False)
        self.assertEqual(result["ret"],0)
        self.assertEqual(solver.call_count,1)
        args,options = solver.call_args
        self.assertEqual(args,(self.challenge,))
        self.assertIsNone(options["proxy"])
        self.assertTrue(options["headless"])
        self.assertNotIn("account",options)
        with self.assertRaises(CaptchaFailure):
            handler(self.challenge)
    def test_unknown_and_chained_network_never_fall_back_to_direct(self):
        for profile in [None, NetworkProfile("fixture",protocol="vpn_chained_socks5",enabled=True)]:
            solver=Mock()
            handler=AutomaticCaptchaHandler(account="synthetic",network_profile=profile,
                                           gate_path=self.path,environ={},solver=solver)
            with self.assertRaises(CaptchaFailure) as caught:
                handler(self.challenge)
            self.assertEqual(caught.exception.reason,"network_profile_unsupported")
            solver.assert_not_called()
    def test_http_proxy_uses_same_resolved_credentials_only_in_worker_options(self):
        profile=NetworkProfile("fixture",protocol="http",host="proxy.invalid",port=1234,enabled=True,
                               username_env="FIXTURE_USER",password_env="FIXTURE_PASS")
        solver=Mock(side_effect=lambda c,**kw:proof(c))
        handler=AutomaticCaptchaHandler(account="synthetic",network_profile=profile,gate_path=self.path,
                    environ={"FIXTURE_USER":"synthetic-user","FIXTURE_PASS":"synthetic-password"},solver=solver)
        handler(self.challenge); handler.finish(risk=False)
        self.assertEqual(solver.call_args.kwargs["proxy"],{
            "server":"http://proxy.invalid:1234","username":"synthetic-user","password":"synthetic-password"})
        self.assertFalse(self.path.exists())
        self.assertNotIn(b"synthetic-password", handler.gate.lock_path.read_bytes())
    def test_invalid_headless_configuration_stops_without_worker_or_state(self):
        solver=Mock()
        handler=AutomaticCaptchaHandler(account="synthetic",network_profile=DIRECT_PROFILE,
                     gate_path=self.path,environ={"XDDQ_AUTO_CAPTCHA_HEADLESS":"invalid"},solver=solver)
        with self.assertRaises(CaptchaFailure):
            handler(self.challenge)
        solver.assert_not_called()
        self.assertFalse(self.path.exists())

    def test_worker_environment_is_resolved_from_code_not_private_runtime_location(self):
        with patch.object(automatic_captcha,"runtime_root",return_value=self.path.parent/"private-state"), \
             patch.object(Path,"is_file",return_value=True):
            actual=automatic_captcha.default_worker_python()
        expected=Path(automatic_captcha.__file__).resolve().parents[2]/".venv-auto-captcha"/(
            "Scripts/python.exe" if automatic_captcha.os.name=="nt" else "bin/python")
        self.assertEqual(actual,str(expected))


class FailureTests(unittest.TestCase):
    def test_sdk_rejected_verify_code_is_preserved_without_frequency_inference(self):
        error = automatic_captcha.failure('sdk_rejected', verify_code=12)
        self.assertEqual((error.phase, error.status, error.substage, error.numeric_code),
                         ('captcha', 'failed', 'auto_sdk_rejected', 12))
        self.assertIsNone(error.signal_source)

    def test_other_reasons_and_invalid_codes_never_gain_numeric_code(self):
        for reason, code in [('sdk_rejected', code) for code in
                             (None, True, False, 0, -1, 1000000, '12', 12.0, [], {})] + [
                                 ('sdk_frequency', 12), ('timeout', 12), ('risk_control', 12)]:
            with self.subTest(reason=reason, code=code):
                self.assertIsNone(automatic_captcha.failure(reason, verify_code=code).numeric_code)


class ProofTests(unittest.TestCase):
    def test_binding_ret_and_material_are_strict(self):
        challenge={"attemptId":"synthetic-attempt","appid":"190330050","timeoutSeconds":180}
        good=proof(challenge)
        self.assertEqual(validate_proof(good,attempt_id=challenge["attemptId"],appid=challenge["appid"]),
                         {"ticket":"synthetic-ticket","randstr":"synthetic-rand"})
        for update in [{"attemptId":"wrong"},{"appid":"wrong"},{"ret":True},{"ret":"0"},
                       {"errorCode":1},{"ticket":"trerror_test"},{"randstr":""},{"ticket":"secret\n"}]:
            with self.subTest(update=update),self.assertRaises(CaptchaFailure):
                validate_proof(dict(good,**update),attempt_id=challenge["attemptId"],appid=challenge["appid"])


if __name__=="__main__":
    unittest.main()
