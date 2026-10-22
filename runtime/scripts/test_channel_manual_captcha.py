import os
import unittest
import urllib.error
from unittest import mock

import manual_captcha
from channel_login import channel_login
from login_diagnostics import LoginStageError


SUCCESS = {
    "code": 1,
    "data": {
        "app_pst": "fixture-channel-material",
        "userinfo": {"uid": "fixture-uid", "login_account": "fixture-account"},
    },
}


class ManualHandler:
    def __init__(self, *, proof=None, error=None):
        self.calls = []
        self.proof = proof
        self.error = error

    def __call__(self, challenge):
        self.calls.append(dict(challenge))
        if self.error is not None:
            raise self.error
        proof = dict(self.proof or {})
        proof.setdefault("attemptId", challenge["attemptId"])
        proof.setdefault("appid", challenge["appid"])
        proof.setdefault("ret", 0)
        proof.setdefault("ticket", "fixture-ticket")
        proof.setdefault("randstr", "fixture-randstr")
        return proof


class LegacySolver:
    settings = None

    def __init__(self):
        self.calls = 0

    def solve(self, *_args, **_kwargs):
        self.calls += 1
        raise AssertionError("legacy solver must not run")


class ChannelManualCaptchaTests(unittest.TestCase):
    def test_ordinary_success_does_not_call_manual_handler_or_read_environment(self):
        handler = mock.Mock(side_effect=AssertionError("handler must not run"))
        with mock.patch.object(
            manual_captcha, "handler_from_env", side_effect=AssertionError("env must be lazy")
        ):
            result = channel_login(
                account="fixture-account",
                password="fixture-password",
                captcha_handler=handler,
                post=lambda *_args: SUCCESS,
            )
        self.assertTrue(result["ok"])
        self.assertEqual(handler.call_count, 0)

    def test_risk_frequency_and_429_do_not_call_manual_handler(self):
        responses = (
            {"code": 110403, "msg": "操作过于频繁，请稍后再试"},
            {"code": 429, "msg": "too many requests"},
            {"code": 110403, "msg": "rate limit"},
        )
        for response in responses:
            handler = mock.Mock(side_effect=AssertionError("handler must not run"))
            with self.subTest(response=response), self.assertRaises(LoginStageError) as raised:
                channel_login(
                    account="fixture-account",
                    password="fixture-password",
                    captcha_handler=handler,
                    post=lambda *_args, response=response: response,
                )
            self.assertEqual(raised.exception.status, "risk_control")
            self.assertEqual(handler.call_count, 0)

    def test_manual_handler_gets_expected_attempt_and_one_resume_preserves_form_and_opener(self):
        handler = ManualHandler()
        opener = object()
        events = []
        with mock.patch("channel_login.post_channel_login", side_effect=[
            {"code": 110403, "msg": "need captcha"}, SUCCESS,
        ]) as post:
            result = channel_login(
                account="fixture-account",
                password="fixture-password",
                opener=opener,
                captcha_handler=handler,
                on_stage=lambda *event: events.append(event),
            )

        self.assertTrue(result["ok"])
        self.assertEqual(len(handler.calls), 1)
        challenge = handler.calls[0]
        self.assertEqual(set(challenge), {"attemptId", "appid", "timeoutSeconds"})
        self.assertTrue(challenge["attemptId"])
        self.assertEqual(challenge["appid"], "190330050")
        self.assertEqual(challenge["timeoutSeconds"], 180)
        self.assertEqual(post.call_count, 2)
        first = post.call_args_list[0].args[0]
        resumed = post.call_args_list[1].args[0]
        additions = {"img_appid", "img_ticket", "img_randstr"}
        self.assertEqual(set(resumed) - set(first), additions)
        self.assertEqual({k: v for k, v in resumed.items() if k not in additions}, first)
        self.assertEqual(resumed["img_appid"], challenge["appid"])
        self.assertEqual(resumed["img_ticket"], "fixture-ticket")
        self.assertEqual(resumed["img_randstr"], "fixture-randstr")
        self.assertEqual(resumed["img_code"], "")
        self.assertEqual(first["password"], resumed["password"])
        self.assertEqual(first["LAUNCH_TIME"], resumed["LAUNCH_TIME"])
        self.assertTrue(all(call.kwargs["opener"] is opener for call in post.call_args_list))
        self.assertEqual(events[-1], ("captcha", "passed", 0))

    def test_manual_handler_takes_precedence_over_environment_protocol_solver(self):
        handler = ManualHandler()
        solver = LegacySolver()
        with mock.patch.object(manual_captcha, "handler_from_env", return_value=handler):
            result = channel_login(
                account="fixture-account",
                password="fixture-password",
                captcha_solver=solver,
                post=lambda *_args, calls=[]: (calls.append(1) or {"code": 110403}) if len(calls) == 0 else SUCCESS,
            )
        self.assertTrue(result["ok"])
        self.assertEqual(len(handler.calls), 1)
        self.assertEqual(solver.calls, 0)

    def test_environment_handler_is_selected_when_configured_and_injected_handler_absent(self):
        handler = ManualHandler()
        with mock.patch.dict(os.environ, {
            manual_captcha.BROKER_URL_ENV: "http://127.0.0.1:8778",
            manual_captcha.BROKER_TOKEN_ENV: "fixture-token",
        }, clear=True), mock.patch.object(manual_captcha, "handler_from_env", return_value=handler) as factory:
            result = channel_login(
                account="fixture-account",
                password="fixture-password",
                post=lambda *_args, calls=[]: (calls.append(1) or {"code": 110403}) if len(calls) == 0 else SUCCESS,
            )
        self.assertTrue(result["ok"])
        factory.assert_called_once()
        self.assertEqual(factory.call_args.kwargs["account"], "fixture-account")

    def test_partial_environment_configuration_fails_closed_without_protocol_fallback(self):
        solver = LegacySolver()
        calls = []
        with mock.patch.dict(os.environ, {
            manual_captcha.BROKER_URL_ENV: "http://127.0.0.1:8778",
            "XDDQ_CAPTCHA_MODE": "protocol",
        }, clear=True):
            with self.assertRaises(LoginStageError) as raised:
                channel_login(
                    account="fixture-account",
                    password="fixture-password",
                    captcha_solver=solver,
                    post=lambda *_args: calls.append(1) or {"code": 110403},
                )
        self.assertEqual(raised.exception.phase, "captcha")
        self.assertEqual(raised.exception.substage, "manual_bridge")
        self.assertEqual(calls, [1])
        self.assertEqual(solver.calls, 0)

    def test_bad_proofs_timeout_and_cancellation_never_resume(self):
        bad_handler = ManualHandler(proof={"ret": 0, "ticket": "bad proof", "randstr": "fixture-randstr"})
        calls = []
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account="fixture-account", password="fixture-password", captcha_handler=bad_handler,
                post=lambda *_args: calls.append(1) or {"code": 110403},
            )
        self.assertEqual(raised.exception.substage, "manual_bridge")
        self.assertEqual(calls, [1])

        cancelled_handler = ManualHandler(error=manual_captcha.ManualCaptchaError("cancelled"))
        calls.clear()
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account="fixture-account", password="fixture-password", captcha_handler=cancelled_handler,
                post=lambda *_args: calls.append(1) or {"code": 110403},
            )
        self.assertEqual(raised.exception.substage, "cancelled")
        self.assertEqual(calls, [1])

        bridge_handler = ManualHandler(error=RuntimeError("private broker detail"))
        calls.clear()
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account="fixture-account", password="fixture-password", captcha_handler=bridge_handler,
                captcha_solver=LegacySolver(),
                post=lambda *_args: calls.append(1) or {"code": 110403},
            )
        self.assertEqual(raised.exception.substage, "manual_bridge")
        self.assertNotIn("private broker detail", str(raised.exception))
        self.assertEqual(calls, [1])

        slow_handler = ManualHandler()
        calls.clear()
        with mock.patch("channel_login.time.monotonic", side_effect=[10.0, 10.0, 10.2]):
            with self.assertRaises(LoginStageError) as raised:
                channel_login(
                    account="fixture-account", password="fixture-password", captcha_handler=slow_handler,
                    captcha_timeout=0.1,
                    post=lambda *_args: calls.append(1) or {"code": 110403},
                )
        self.assertEqual(raised.exception.substage, "manual_timeout")
        self.assertEqual(calls, [1])

        calls.clear()
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account="fixture-account", password="fixture-password", captcha_handler=ManualHandler(),
                captcha_timeout=181,
                post=lambda *_args: calls.append(1) or {"code": 110403},
            )
        self.assertEqual(raised.exception.substage, "manual_bridge")
        self.assertEqual(calls, [1])

    def test_second_110403_stops_after_one_handler_and_two_channel_posts(self):
        handler = ManualHandler()
        calls = []
        stages = []
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account="fixture-account", password="fixture-password", captcha_handler=handler,
                on_stage=lambda *event: stages.append(event),
                post=lambda *_args: calls.append(1) or {"code": 110403, "msg": "need captcha"},
            )
        self.assertEqual(raised.exception.substage, "challenge_rejected")
        self.assertEqual(len(handler.calls), 1)
        self.assertEqual(calls, [1, 1])
        self.assertNotIn(("captcha", "passed", 0), stages)

    def test_captcha_passed_stage_requires_resumed_channel_success(self):
        for retry_response in (
            {"code": 110403, "msg": "need captcha"},
            {"code": 301, "msg": "invalid credentials"},
        ):
            stages = []
            calls = []
            with self.subTest(retry_response=retry_response), self.assertRaises(LoginStageError):
                channel_login(
                    account="fixture-account", password="fixture-password", captcha_handler=ManualHandler(),
                    on_stage=lambda *event: stages.append(event),
                    post=lambda *_args, retry_response=retry_response: (
                        calls.append(1) or {"code": 110403}
                    ) if len(calls) == 0 else retry_response,
                )
            self.assertNotIn(("captcha", "passed", 0), stages)

        stages = []
        calls = []
        channel_login(
            account="fixture-account", password="fixture-password", captcha_handler=ManualHandler(),
            on_stage=lambda *event: stages.append(event),
            post=lambda *_args: (calls.append(1) or {"code": 110403}) if len(calls) == 0 else SUCCESS,
        )
        self.assertEqual(stages[-1], ("captcha", "passed", 0))

    def test_non_exact_textual_captcha_classification_does_not_start_manual_handler(self):
        handler = mock.Mock(side_effect=AssertionError("handler must not run"))
        with self.assertRaises(LoginStageError) as raised:
            channel_login(
                account="fixture-account", password="fixture-password", captcha_handler=handler,
                post=lambda *_args: {"code": 500, "msg": "captcha required"},
            )
        self.assertEqual(raised.exception.status, "captcha_required")
        self.assertEqual(handler.call_count, 0)

    def test_manual_proof_is_not_added_to_sdk_context_or_errors(self):
        proof_fields = {"attemptId", "appid", "ret", "ticket", "randstr"}
        forms = []
        handler = ManualHandler()

        def post(form, _timeout):
            forms.append(dict(form))
            return {"code": 110403} if len(forms) == 1 else SUCCESS

        context = {"client_id": "fixture-client"}
        result = channel_login(
            account="fixture-account", password="fixture-password", sdk_context=context,
            captcha_handler=handler, post=post,
        )
        self.assertTrue(result["ok"])
        self.assertFalse(proof_fields.intersection(context))
        self.assertNotIn("ticket", forms[0])
        self.assertNotIn("randstr", forms[0])

    def test_broker_setup_error_does_not_leak_configuration_text(self):
        with mock.patch.object(manual_captcha, "handler_from_env", side_effect=RuntimeError("token=private")):
            with self.assertRaises(LoginStageError) as raised:
                channel_login(
                    account="fixture-account", password="fixture-password",
                    post=lambda *_args: {"code": 110403},
                )
        self.assertNotIn("private", str(raised.exception))


if __name__ == "__main__":
    unittest.main()
