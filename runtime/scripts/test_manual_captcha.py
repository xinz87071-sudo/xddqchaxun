import json
import os
import time
import unittest
import urllib.request
from unittest import mock

import manual_captcha


class FakeResponse:
    def __init__(self, body=b"{}", status=200):
        self.body = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        self.status = status

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return False

    def read(self, size=-1):
        return self.body[:size]


class FakeOpener:
    def __init__(self, response=None):
        self.response = response or FakeResponse()
        self.calls = []

    def open(self, request, timeout=0):
        self.calls.append((request, timeout))
        return self.response


class BrokenOpener(FakeOpener):
    def open(self, request, timeout=0):
        self.calls.append((request, timeout))
        raise RuntimeError("private broker token")


class ManualCaptchaTests(unittest.TestCase):
    def setUp(self):
        self.base_env = {
            manual_captcha.BROKER_URL_ENV: "http://127.0.0.1:8778",
            manual_captcha.BROKER_TOKEN_ENV: "fixture-broker-token",
        }

    def challenge(self, *, timeout=10, attempt="fixture-attempt", appid="190330050"):
        return {"attemptId": attempt, "appid": appid, "timeoutSeconds": timeout}

    def proof(self, **overrides):
        result = {
            "attemptId": "fixture-attempt",
            "appid": "190330050",
            "ret": 0,
            "ticket": "fixture-ticket",
            "randstr": "fixture-randstr",
        }
        result.update(overrides)
        return result

    def test_env_absent_returns_none_but_partial_configuration_fails_closed(self):
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertIsNone(manual_captcha.handler_from_env(account="fixture-account"))
        with mock.patch.dict(os.environ, {manual_captcha.BROKER_URL_ENV: self.base_env[manual_captcha.BROKER_URL_ENV]}, clear=True):
            with self.assertRaises(manual_captcha.ManualCaptchaError) as raised:
                manual_captcha.handler_from_env(account="fixture-account")
        self.assertEqual(raised.exception.substage, "manual_bridge")

    def test_loopback_root_url_and_bearer_token_are_strictly_validated(self):
        valid_urls = ("http://127.0.0.1:8778", "http://127.0.0.1:8778/")
        for url in valid_urls:
            with self.subTest(url=url), mock.patch.dict(os.environ, self.base_env, clear=True):
                env = dict(self.base_env, **{manual_captcha.BROKER_URL_ENV: url})
                with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(
                    manual_captcha, "_build_opener", return_value=FakeOpener()
                ):
                    handler = manual_captcha.handler_from_env(account="acct")
                    self.assertTrue(callable(handler))

        invalid_urls = (
            "https://127.0.0.1:8778",
            "http://localhost:8778",
            "http://127.0.0.2:8778",
            "http://127.0.0.1",
            "http://127.0.0.1:8778/challenge",
            "http://127.0.0.1:8778/?x=1",
            "http://127.0.0.1:8778?",
            "http://127.0.0.1:8778/#fragment",
            "http://user@127.0.0.1:8778",
            " http://127.0.0.1:8778",
        )
        for url in invalid_urls:
            env = dict(self.base_env, **{manual_captcha.BROKER_URL_ENV: url})
            with self.subTest(url=url), mock.patch.dict(os.environ, env, clear=True):
                with self.assertRaises(manual_captcha.ManualCaptchaError):
                    manual_captcha.handler_from_env(account="acct")

        invalid_tokens = ("", "has whitespace", "bad\rvalue", "x" * (manual_captcha.MAX_TOKEN_LENGTH + 1))
        for token in invalid_tokens:
            env = dict(self.base_env, **{manual_captcha.BROKER_TOKEN_ENV: token})
            with self.subTest(token_length=len(token)), mock.patch.dict(os.environ, env, clear=True):
                with self.assertRaises(manual_captcha.ManualCaptchaError):
                    manual_captcha.handler_from_env(account="acct")

    def test_account_label_is_masked_before_broker_post(self):
        self.assertEqual(manual_captcha.mask_account("private-account"), "p***t")
        self.assertEqual(manual_captcha.mask_account("xy"), "***")
        self.assertEqual(manual_captcha.mask_account(""), "未知账号")

        fake_opener = FakeOpener()
        with mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
            manual_captcha, "_build_opener", return_value=fake_opener
        ), mock.patch.object(manual_captcha, "_request_json", side_effect=[
            {"id": "fixture-id", "attemptId": "fixture-attempt", "appid": "190330050",
             "expiresAt": time.time() + 30},
            {"state": "submitted", "proof": self.proof()},
            {},
        ]) as request_json:
            handler = manual_captcha.handler_from_env(account="private-account")
            accepted = handler(self.challenge())

        self.assertEqual(accepted["ticket"], "fixture-ticket")
        self.assertEqual(request_json.call_count, 3)
        post = request_json.call_args_list[0]
        self.assertEqual(post.args[1], "POST")
        payload = post.args[4]
        self.assertEqual(payload, {
            "attemptId": "fixture-attempt",
            "appid": "190330050",
            "accountLabel": "p***t",
            "timeoutSeconds": 10,
        })
        self.assertNotIn("private-account", json.dumps(payload))
        self.assertEqual(request_json.call_args_list[-1].args[1], "DELETE")

    def test_handler_polls_until_submitted_and_deletes_once(self):
        responses = [
            {"id": "id/with/slash", "attemptId": "fixture-attempt", "appid": "190330050",
             "expiresAt": time.time() + 30},
            {"state": "waiting"},
            {"state": "submitted", "proof": self.proof(errorCode=0)},
            {},
        ]
        fake_opener = FakeOpener()
        with mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
            manual_captcha, "_build_opener", return_value=fake_opener
        ), mock.patch.object(manual_captcha, "_request_json", side_effect=responses) as request_json, mock.patch.object(
            manual_captcha.time, "sleep"
        ) as sleep:
            handler = manual_captcha.handler_from_env(account="acct")
            accepted = handler(self.challenge())

        self.assertEqual(accepted["attemptId"], "fixture-attempt")
        self.assertEqual(accepted["appid"], "190330050")
        self.assertEqual(request_json.call_count, 4)
        self.assertEqual(request_json.call_args_list[0].args[1], "POST")
        self.assertEqual(request_json.call_args_list[1].args[1], "GET")
        self.assertEqual(request_json.call_args_list[1].args[2], "http://127.0.0.1:8778/challenge/id%2Fwith%2Fslash")
        self.assertEqual(request_json.call_args_list[2].args[1], "GET")
        self.assertEqual(request_json.call_args_list[3].args[1], "DELETE")
        sleep.assert_called_once_with(manual_captcha.POLL_INTERVAL_SECONDS)
        self.assertNotIn("ticket", json.dumps(responses[0]))

    def test_broker_handler_consumes_a_proof_only_once(self):
        replies = [
            {"id": "fixture-id", "attemptId": "fixture-attempt", "appid": "190330050",
             "expiresAt": time.time() + 30},
            {"state": "submitted", "proof": self.proof()},
            {},
        ]
        with mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
            manual_captcha, "_build_opener", return_value=FakeOpener()
        ), mock.patch.object(manual_captcha, "_request_json", side_effect=replies) as request_json:
            handler = manual_captcha.handler_from_env(account="acct")
            first = handler(self.challenge())
            self.assertEqual(first["ticket"], "fixture-ticket")
            self.assertEqual(request_json.call_count, 3)
            with self.assertRaises(manual_captcha.ManualCaptchaError) as raised:
                handler(self.challenge())

        self.assertEqual(raised.exception.substage, "manual_bridge")
        self.assertEqual(request_json.call_count, 3)

    def test_status_binding_mismatch_and_invalid_proof_fail_closed(self):
        cases = (
            {"state": "submitted", "attemptId": "other-attempt", "proof": self.proof()},
            {"state": "submitted", "appid": "other-app", "proof": self.proof()},
            {"state": "submitted", "proof": self.proof(attemptId="other-attempt")},
            {"state": "submitted", "proof": self.proof(appid="other-app")},
            {"state": "submitted", "proof": self.proof(ret=False)},
            {"state": "submitted", "proof": self.proof(errorCode=None)},
            {"state": "submitted", "proof": self.proof(ticket="trerror_fallback")},
        )
        for state_response in cases:
            with self.subTest(state_response=state_response):
                fake_opener = FakeOpener()
                replies = [
                    {"id": "fixture-id", "attemptId": "fixture-attempt", "appid": "190330050",
                     "expiresAt": time.time() + 30},
                    state_response,
                    {},
                ]
                with mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
                    manual_captcha, "_build_opener", return_value=fake_opener
                ), mock.patch.object(manual_captcha, "_request_json", side_effect=replies) as request_json:
                    handler = manual_captcha.handler_from_env(account="acct")
                    with self.assertRaises(manual_captcha.ManualCaptchaError) as raised:
                        handler(self.challenge())
                self.assertEqual(raised.exception.substage, "manual_bridge")
                self.assertEqual(request_json.call_args_list[-1].args[1], "DELETE")

    def test_proof_length_whitespace_controls_and_binding_are_rejected(self):
        bad = (
            self.proof(ticket=""),
            self.proof(ticket="has whitespace"),
            self.proof(ticket="bad\nvalue"),
            self.proof(ticket="x" * 4097),
            self.proof(randstr=""),
            self.proof(randstr="has whitespace"),
            self.proof(randstr="x" * 513),
            self.proof(randstr="trerror_unavailable"),
            self.proof(ticket="prefix_trerror_fallback"),
            self.proof(randstr="prefix_trerror_fallback"),
            self.proof(ticket="票据", randstr="随机值"),
            self.proof(ticket="hidden\u200bvalue"),
            self.proof(ret="0"),
            self.proof(errorCode=False),
        )
        for proof in bad:
            with self.subTest(proof_keys=sorted(proof)):
                with self.assertRaises(manual_captcha.ManualCaptchaError):
                    manual_captcha.validate_proof(proof, attempt_id="fixture-attempt", appid="190330050")

    def test_cancel_expire_and_bridge_states_release_challenge(self):
        for state, expected in (("cancelled", "cancelled"), ("expired", "manual_timeout")):
            replies = [
                {"id": "fixture-id", "attemptId": "fixture-attempt", "appid": "190330050",
                 "expiresAt": time.time() + 30},
                {"state": state},
                {},
            ]
            with self.subTest(state=state), mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
                manual_captcha, "_build_opener", return_value=FakeOpener()
            ), mock.patch.object(manual_captcha, "_request_json", side_effect=replies) as request_json:
                handler = manual_captcha.handler_from_env(account="acct")
                with self.assertRaises(manual_captcha.ManualCaptchaError) as raised:
                    handler(self.challenge())
            self.assertEqual(raised.exception.substage, expected)
            self.assertEqual(request_json.call_args_list[-1].args[1], "DELETE")

        replies = [
            {"id": "fixture-id", "attemptId": "fixture-attempt", "appid": "190330050",
             "expiresAt": time.time() - 1},
            {},
        ]
        with mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
            manual_captcha, "_build_opener", return_value=FakeOpener()
        ), mock.patch.object(manual_captcha, "_request_json", side_effect=replies) as request_json:
            handler = manual_captcha.handler_from_env(account="acct")
            with self.assertRaises(manual_captcha.ManualCaptchaError) as raised:
                handler(self.challenge())
        self.assertEqual(raised.exception.substage, "manual_timeout")
        self.assertEqual(request_json.call_args_list[-1].args[1], "DELETE")

    def test_cancel_callback_is_checked_before_broker_post_and_during_poll(self):
        fake_opener = FakeOpener()
        with mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
            manual_captcha, "_build_opener", return_value=fake_opener
        ), mock.patch.object(manual_captcha, "_request_json") as request_json:
            handler = manual_captcha.handler_from_env(account="acct", cancelled=lambda: True)
            with self.assertRaises(manual_captcha.ManualCaptchaError) as raised:
                handler(self.challenge())
        self.assertEqual(raised.exception.substage, "cancelled")
        request_json.assert_not_called()

        replies = [
            {"id": "fixture-id", "attemptId": "fixture-attempt", "appid": "190330050",
             "expiresAt": time.time() + 30},
            {"state": "waiting"},
            {},
        ]
        checks = iter((False, False, True))
        with mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
            manual_captcha, "_build_opener", return_value=FakeOpener()
        ), mock.patch.object(manual_captcha, "_request_json", side_effect=replies) as request_json, mock.patch.object(
            manual_captcha.time, "sleep"
        ):
            handler = manual_captcha.handler_from_env(account="acct", cancelled=lambda: next(checks))
            with self.assertRaises(manual_captcha.ManualCaptchaError) as raised:
                handler(self.challenge())
        self.assertEqual(raised.exception.substage, "cancelled")
        self.assertEqual([call.args[1] for call in request_json.call_args_list], ["POST", "GET", "DELETE"])

    def test_cleanup_error_does_not_replace_original_failure(self):
        replies = [
            {"id": "fixture-id", "attemptId": "fixture-attempt", "appid": "190330050",
             "expiresAt": time.time() + 30},
            {"state": "cancelled"},
        ]

        def request(_opener, method, *_args, **_kwargs):
            if method == "DELETE":
                raise RuntimeError("must-not-escape")
            return replies.pop(0)

        with mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
            manual_captcha, "_build_opener", return_value=FakeOpener()
        ), mock.patch.object(manual_captcha, "_request_json", side_effect=request):
            handler = manual_captcha.handler_from_env(account="acct")
            with self.assertRaises(manual_captcha.ManualCaptchaError) as raised:
                handler(self.challenge())
        self.assertEqual(raised.exception.substage, "cancelled")
        self.assertNotIn("must-not-escape", str(raised.exception))

    def test_broker_network_failure_is_sanitized_and_does_not_retry_post(self):
        opener = BrokenOpener()
        with mock.patch.dict(os.environ, self.base_env, clear=True), mock.patch.object(
            manual_captcha, "_build_opener", return_value=opener
        ):
            handler = manual_captcha.handler_from_env(account="acct")
            with self.assertRaises(manual_captcha.ManualCaptchaError) as raised:
                handler(self.challenge())
        self.assertEqual(raised.exception.substage, "manual_bridge")
        self.assertNotIn("private", str(raised.exception))
        self.assertEqual(len(opener.calls), 1)
        self.assertEqual(opener.calls[0][0].get_method(), "POST")

    def test_opener_disables_proxy_and_redirects(self):
        built = []

        def fake_build_opener(*handlers):
            built.extend(handlers)
            return FakeOpener()

        with mock.patch.object(manual_captcha.urllib.request, "build_opener", side_effect=fake_build_opener):
            manual_captcha._build_opener()
        proxy = next(item for item in built if isinstance(item, urllib.request.ProxyHandler))
        self.assertEqual(proxy.proxies, {})
        self.assertTrue(any(isinstance(item, manual_captcha._NoRedirect) for item in built))

    def test_json_request_uses_bearer_header_direct_timeout_and_no_token_body(self):
        opener = FakeOpener(FakeResponse({"ok": True}))
        result = manual_captcha._request_json(
            opener,
            "POST",
            "http://127.0.0.1:8778/challenge",
            "fixture-broker-token",
            {"accountLabel": "a***t"},
            9,
        )
        request, timeout = opener.calls[0]
        self.assertEqual(result, {"ok": True})
        self.assertEqual(request.get_header("Authorization"), "Bearer fixture-broker-token")
        self.assertEqual(json.loads(request.data.decode("utf-8")), {"accountLabel": "a***t"})
        self.assertNotIn("fixture-broker-token", request.data.decode("utf-8"))
        self.assertEqual(timeout, manual_captcha.MAX_HTTP_TIMEOUT_SECONDS)


if __name__ == "__main__":
    unittest.main()
