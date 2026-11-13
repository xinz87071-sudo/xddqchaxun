import asyncio
import io
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import Mock, patch

import automatic_captcha
import auto_captcha_process
import auto_captcha_worker
import channel_login as channel
from auto_captcha.common import CaptchaFailure
from login_diagnostics import LoginStageError
from network_profiles import DIRECT_PROFILE

SUCCESS={"code":1,"data":{"app_pst":"synthetic-token","userinfo":{"uid":"synthetic-uid","login_account":"synthetic-account"}}}


class ChannelAutomaticTests(unittest.TestCase):
    def proof(self,challenge):
        return dict(challenge,ret=0,ticket="synthetic-ticket",randstr="synthetic-rand")
    def test_non_manual_environment_uses_automatic_default(self):
        for mode in ("","off","protocol","auto"):
            with self.subTest(mode=mode):
                handler=Mock(side_effect=self.proof)
                with patch.dict(os.environ,{"XDDQ_CAPTCHA_MODE":mode,
                                           "XDDQ_MANUAL_CAPTCHA_URL":"http://127.0.0.1:1",
                                           "XDDQ_MANUAL_CAPTCHA_TOKEN":"synthetic-legacy"}), \
                     patch.object(automatic_captcha,"AutomaticCaptchaHandler",return_value=handler) as factory, \
                     patch.object(channel,"post_channel_login",side_effect=[{"code":110403},SUCCESS]) as post:
                    result=channel.channel_login(account="synthetic-account",password="synthetic-password",
                                                 opener=object(),network_profile=DIRECT_PROFILE)
                self.assertTrue(result["ok"])
                self.assertEqual(post.call_count,2)
                self.assertEqual(handler.call_count,1)
                self.assertEqual(factory.call_args.kwargs["network_profile"],DIRECT_PROFILE)
                handler.finish.assert_called_once_with(risk=False)
    def test_no_challenge_constructs_no_handler_or_gate(self):
        with patch.object(automatic_captcha,"AutomaticCaptchaHandler") as factory:
            result=channel.channel_login(account="synthetic-account",password="synthetic-password",post=lambda *_:SUCCESS)
        self.assertTrue(result["ok"]); factory.assert_not_called()
    def test_only_integer_code_field_can_open_browser(self):
        for response in ({"code":"110403"}, {"code":110403.0}, {"code":True},
                         {"ret":110403}, {"status":110403}):
            handler=Mock(side_effect=self.proof)
            calls=[]
            with self.subTest(response=response), self.assertRaises(LoginStageError):
                channel.channel_login(account="synthetic-account",password="synthetic-password",
                    post=lambda *_:calls.append(1) or dict(response,msg="频繁 captcha"),captcha_handler=handler)
            self.assertEqual(calls,[1])
            handler.assert_not_called()
    def test_same_original_form_opener_and_one_continuation(self):
        handler=Mock(side_effect=self.proof)
        opener=object(); events=[]
        with patch.object(channel,"post_channel_login",side_effect=[{"code":110403},SUCCESS]) as post:
            result=channel.channel_login(account="synthetic-account",password="synthetic-password",
                                         captcha_handler=handler,opener=opener,on_stage=lambda *e:events.append(e))
        self.assertTrue(result["ok"])
        first,resumed=[call.args[0] for call in post.call_args_list]
        self.assertEqual({k:v for k,v in resumed.items() if k not in {"img_appid","img_ticket","img_randstr"}},first)
        self.assertTrue(all(call.kwargs["opener"] is opener for call in post.call_args_list))
        self.assertIn(("captcha","passed",0),events)
    def test_continuation_requires_numeric_one_and_exact_account(self):
        for response in (dict(SUCCESS,code="1"),
                         {"code":1,"data":{"app_pst":"synthetic","userinfo":{"uid":"synthetic","login_account":"different"}}},
                         {"code":1,"data":{"app_pst":"synthetic","userinfo":{"uid":"synthetic"}}},
                         {"code":1,"data":{"userinfo":{"uid":"synthetic","login_account":"synthetic-account"}}},
                         {"code":1,"data":{"app_pst":"synthetic","userinfo":{"login_account":"synthetic-account"}}}):
            responses=iter([{"code":110403},response])
            calls=[]
            handler=Mock(side_effect=self.proof)
            with self.subTest(response=response),self.assertRaises(LoginStageError):
                channel.channel_login(account="synthetic-account",password="synthetic-password",
                    captcha_handler=handler,post=lambda *_:calls.append(1) or next(responses))
            self.assertEqual(calls,[1,1])
            self.assertEqual(handler.call_count,1)

    def test_continuation_failure_code_and_429_never_retry_or_succeed(self):
        for code,status in ((301,"rejected"),(429,"risk_control"),(500,"rejected")):
            handler=Mock(side_effect=self.proof)
            with self.subTest(code=code):
                with patch.object(channel,"post_channel_login",side_effect=[
                         {"code":110403},dict(SUCCESS,code=code,msg="频繁 too many rate limit")]) as post, \
                     self.assertRaises(LoginStageError) as caught:
                    channel.channel_login(account="synthetic-account",password="synthetic-password",
                                          captcha_handler=handler)
                self.assertEqual((caught.exception.numeric_code,caught.exception.status),(code,status))
                self.assertEqual(post.call_count,2)
                self.assertEqual(handler.call_count,1)
    def test_worker_failure_is_fixed_and_never_falls_back_or_resubmits(self):
        handler=Mock(side_effect=CaptchaFailure("dependency_missing"))
        with patch.object(automatic_captcha,"AutomaticCaptchaHandler",return_value=handler), \
             patch.object(channel,"post_channel_login",return_value={"code":110403}) as post, \
             self.assertRaises(LoginStageError) as caught:
            channel.channel_login(account="synthetic-account",password="synthetic-password",network_profile=DIRECT_PROFILE)
        self.assertEqual(caught.exception.substage,"auto_dependency_missing")
        self.assertEqual(post.call_count,1)
        handler.finish.assert_called_once_with(risk=False)

    def test_verify_rejection_roundtrip_reaches_channel_stage_code_without_retry(self):
        solve_calls = []
        post_calls = []
        stages = []

        class RejectedSolver:
            def __init__(self, **kwargs):
                pass

            def __call__(self, challenge):
                solve_calls.append(challenge)
                raise CaptchaFailure('sdk_rejected', verify_code=12)

        def worker_roundtrip(challenge, **kwargs):
            payload = json.dumps({'version': 1, 'challenge': challenge,
                                  'proxy': None, 'headless': True}).encode()
            result = auto_captcha_worker.solve_payload(payload, solver_factory=RejectedSolver)
            stream = io.BytesIO()
            auto_captcha_worker.write_envelope(stream, result)
            return auto_captcha_process._parse_output(stream.getvalue(), challenge)

        def initial_post(form, timeout):
            post_calls.append(form)
            return {'code': 110403}

        with TemporaryDirectory() as directory:
            handler = automatic_captcha.AutomaticCaptchaHandler(
                account='synthetic-account', network_profile=DIRECT_PROFILE,
                gate_path=Path(directory) / 'gate.json', environ={}, solver=worker_roundtrip)
            with patch.object(automatic_captcha, 'AutomaticCaptchaHandler', return_value=handler), \
                 self.assertRaises(LoginStageError) as caught:
                channel.channel_login(
                    account='synthetic-account', password='synthetic-password',
                    post=initial_post, network_profile=DIRECT_PROFILE,
                    on_stage=lambda *stage: stages.append(stage))
        self.assertEqual((caught.exception.phase, caught.exception.status,
                          caught.exception.substage, caught.exception.numeric_code),
                         ('captcha', 'failed', 'auto_sdk_rejected', 12))
        self.assertEqual(stages, [('channel', 'captcha_required', 110403),
                                  ('captcha', 'checking', None), ('captcha', 'failed', 12)])
        self.assertEqual(len(post_calls), 1)
        self.assertEqual(len(solve_calls), 1)
        self.assertNotIn('频率', str(caught.exception))
        self.assertNotIn('synthetic-password', str(caught.exception))
    def test_explicit_risk_and_local_gate_are_distinct(self):
        for reason,status in (("sdk_frequency","risk_control"),("gate_blocked","failed")):
            handler=Mock(side_effect=CaptchaFailure(reason))
            with patch.object(automatic_captcha,"AutomaticCaptchaHandler",return_value=handler), \
                 patch.object(channel,"post_channel_login",return_value={"code":110403}), \
                 self.assertRaises(LoginStageError) as caught:
                channel.channel_login(account="synthetic-account",password="synthetic-password",network_profile=DIRECT_PROFILE)
            self.assertEqual(caught.exception.status,status)
            self.assertEqual(caught.exception.substage,"auto_"+reason)
            handler.finish.assert_called_once_with(risk=status=="risk_control")
    def test_transport_error_after_proof_never_echoes_ticket(self):
        def post(form,_timeout):
            if "img_ticket" in form:
                raise RuntimeError("synthetic-secret-echo-"+form["img_ticket"])
            return {"code":110403}
        with self.assertRaises(LoginStageError) as caught:
            channel.channel_login(account="synthetic-account",password="synthetic-password",
                                  captcha_handler=self.proof,post=post)
        self.assertNotIn("synthetic-secret",str(caught.exception))
        self.assertNotIn("synthetic-ticket",str(caught.exception))
    def test_async_caller_uses_same_automatic_handler_without_sync_playwright(self):
        async def run():
            self.assertTrue(asyncio.get_running_loop().is_running())
            handler=Mock(side_effect=self.proof)
            with patch.object(automatic_captcha,"AutomaticCaptchaHandler",return_value=handler), \
                 patch.object(channel,"post_channel_login",side_effect=[{"code":110403},SUCCESS]):
                return channel.channel_login(account="synthetic-account",password="synthetic-password",network_profile=DIRECT_PROFILE)
        self.assertTrue(asyncio.run(run())["ok"])

    def test_status_storage_failure_is_not_reported_as_a_browser_error(self):
        def record(*_args):
            raise OSError("synthetic-private-path SECRET")
        with self.assertRaises(LoginStageError) as caught:
            channel.channel_login(account="synthetic-account",password="synthetic-password",
                captcha_handler=self.proof,post=lambda *_:{"code":110403},on_stage=record)
        self.assertEqual((caught.exception.phase,caught.exception.status),("account_storage","storage_error"))
        self.assertNotIn("SECRET",str(caught.exception))

    def test_cancellation_raised_by_status_callback_remains_cancellation(self):
        state={"cancelled":False}
        def record(*_args):
            state["cancelled"]=True
            raise RuntimeError("synthetic cancellation")
        with self.assertRaises(LoginStageError) as caught:
            channel.channel_login(account="synthetic-account",password="synthetic-password",
                captcha_handler=self.proof,post=lambda *_:{"code":110403},on_stage=record,
                cancelled=lambda:state["cancelled"])
        self.assertEqual(caught.exception.substage,"auto_cancelled")

    def test_explicit_identity_aliases_remain_exact_and_never_fall_back_to_request(self):
        for key in ("login_account","account","uname"):
            response={"code":1,"data":{"app_pst":"synthetic-token","userInfo":{"uid":"synthetic",key:"synthetic-account"}}}
            responses=iter([{"code":110403},response])
            self.assertTrue(channel.channel_login(account="synthetic-account",password="synthetic-password",
                captcha_handler=self.proof,post=lambda *_:next(responses))["ok"])


if __name__=="__main__":
    unittest.main()
