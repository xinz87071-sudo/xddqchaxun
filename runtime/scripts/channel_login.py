#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""37 渠道 SDK 账号密码登录。

目标：用账号/密码刷新 app_pst、uid、uname 等渠道令牌，供 player/login 生成游戏
WebSocket 登录材料。日志与 stdout 默认不输出密码、app_pst、token。
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import http.cookiejar
import json
import math
import os
import pathlib
import random
import secrets
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from typing import Any, Callable, Mapping, MutableMapping

from runtime_paths import runtime_root
from login_diagnostics import LoginStageError, safe_code

ROOT = runtime_root(__file__)
SECRETS_DIR = ROOT / 'secrets'
DEFAULT_CONTEXT_PATH = SECRETS_DIR / 'channel_sdk_context.local.json'
PACKAGE_NAME = 'com.global.xddq.t3p'
SDK_DATA_PREF = f'/data/data/{PACKAGE_NAME}/shared_prefs/SQH5SDK.DATA.xml'
LOGIN_URL = 'https://mysdk.37.com/index.php?c=api-login&a=act_login'
SENSITIVE_KEYS = {'password', 'pwd', 'app_pst', 'token', 'openid', 'authorization', 'data',
                  'ticket', 'randstr', 'img_ticket', 'img_randstr', 'sess', 'collect', 'eks', 'cookie'}
ADB_CANDIDATES = (
    pathlib.Path(r'C:\Program Files\Netease\MuMuPlayer\nx_device\15.0\shell\adb.exe'),
    pathlib.Path(r'C:\Program Files\Netease\MuMuPlayer\nx_main\adb.exe'),
)
ADB_PORT_CANDIDATES = (16384, 16452, 16453, 5555, 7555)


DEFAULT_SDK_CONTEXT: dict[str, str] = {
    'appid': '913',
    'game_id': '913',
    'sdk_game_id': '223',
    'proxy_game_id': '23440',
    'sub_game_id': 'android.game.xddq_bdpz',
    'publish_platform': '37h5',
    'referer': '37h5',
    'package_name': PACKAGE_NAME,
    'package_version': '3.9.00',
    'package_version_code': '10492',
    'deviceplate': 'Android',
    'language': 'zh',
    'net_type': 'WIFI',
    'os_version': '15',
    'phone_brand': 'samsung',
    'phone_manufacturer': 'samsung',
    'phone_model': 'SM-A156E',
    'phone_model_name': 'SM-A156E',
    'sdk_version': '4.9.16',
    'is_first': '',
    'resolution': '1920*1080',
    'cpu_abi': '[x86_64]',
    'fs_size_total': '',
    'memory_total': '',
    'third_platform': '',
    'pt_code': '',
    'browser': '',
    'platform': '',
    'referer_type': '',
    'referer_param': '',
    'ad_param': '',
    'ad_type': '',
    'bid': '',
    'lid': '',
    'idfa': '',
    'channel_id': '',
    'sdk_is_jrtt': '',
    'sdk_jrtt_appid': '',
    'sdk_jrtt_appname': '',
    'sdk_jrtt_appkey': '',
    'imei': '',
    'mac': '',
    'oaid': '',
    'android_id': '',
    'ue_androidid': '',
    'apps': '',
    'client_id': '',
    'activation_code': '',
    'device_code': '',
    'activation_time': '',
}


def utc_now() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def read_json(path: pathlib.Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, json.JSONDecodeError):
        return fallback


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temp.replace(path)


def encrypt_37_password(password: str, rng: Any | None = None) -> str:
    """复刻 CommonUtils.encryptPwd：8 位随机数 + 前 3 位 + 5 位随机数 + 剩余密码 + 2 位随机数。"""
    if not password:
        raise ValueError('password 不能为空')
    chooser = rng or random.SystemRandom()

    def digits(count: int) -> str:
        return ''.join(str(chooser.randint(0, 9)) for _ in range(count))

    raw = f'{digits(8)}{password[:3]}{digits(5)}{password[3:]}{digits(2)}'
    return base64.b64encode(raw.encode('utf-8')).decode('ascii').strip()


def md5_text(value: str) -> str:
    return hashlib.md5(value.encode('utf-8')).hexdigest() if value else ''


def clean_text(value: Any) -> str:
    return '' if value is None else str(value).strip()


def context_value(ctx: Mapping[str, Any], *keys: str, default: str = '') -> str:
    for key in keys:
        for candidate in (key, key.upper(), key.lower()):
            if candidate in ctx and clean_text(ctx[candidate]) != '':
                return clean_text(ctx[candidate])
    return default


def normalize_sdk_context(context: Mapping[str, Any] | None = None) -> dict[str, str]:
    ctx: dict[str, str] = dict(DEFAULT_SDK_CONTEXT)
    for key, value in (context or {}).items():
        if value is not None:
            ctx[str(key)] = clean_text(value)

    # 兼容从 MuMu 缓存/日志直接导出的字段名。
    aliases = {
        'customUserId': 'client_id',
        'clientId': 'client_id',
        'SQSDK_INSTALLATION': 'apps',
        'first_launch_time': 'activation_time',
        'gxid': 'device_code',
        'ANDROIDID': 'android_id',
        'UEANDROIDID': 'ue_androidid',
        'oaid': 'oaid',
        'pid': 'publish_platform',
        'sqGameId': 'appid',
    }
    for src, dest in aliases.items():
        if clean_text(ctx.get(src)) and not clean_text(ctx.get(dest)):
            ctx[dest] = clean_text(ctx[src])

    if not ctx.get('referer'):
        ctx['referer'] = ctx.get('publish_platform') or DEFAULT_SDK_CONTEXT['referer']
    if not ctx.get('game_id'):
        ctx['game_id'] = ctx.get('appid') or DEFAULT_SDK_CONTEXT['appid']
    if not ctx.get('activation_code'):
        ctx['activation_code'] = ctx.get('client_id', '')
    if not ctx.get('device_code'):
        ctx['device_code'] = ctx.get('client_id', '')
    if not ctx.get('img_equipment'):
        ctx['img_equipment'] = ctx.get('device_code', '')
    if not ctx.get('ue_androidid') and ctx.get('android_id'):
        ctx['ue_androidid'] = ctx['android_id']
    if ctx.get('ue_androidid') and len(ctx.get('android_id', '')) != 32:
        ctx['androidid_md5'] = md5_text(ctx['ue_androidid'])
    elif len(ctx.get('android_id', '')) == 32:
        ctx['androidid_md5'] = ctx['android_id']
    else:
        ctx['androidid_md5'] = ''
    return ctx


def build_channel_login_form(
    *,
    account: str,
    password: str,
    sdk_context: Mapping[str, Any] | None = None,
    img_code: str = '',
    rng: Any | None = None,
) -> dict[str, str]:
    if not clean_text(account):
        raise ValueError('account 不能为空')
    if not password:
        raise ValueError('password 不能为空')
    ctx = normalize_sdk_context(sdk_context)
    appid = context_value(ctx, 'appid', default=DEFAULT_SDK_CONTEXT['appid'])
    game_id = context_value(ctx, 'game_id', default=appid)
    sub_game_id = context_value(ctx, 'sub_game_id', 'c_game_id', default=DEFAULT_SDK_CONTEXT['sub_game_id'])
    publish_platform = context_value(ctx, 'publish_platform', 'pid', default=DEFAULT_SDK_CONTEXT['publish_platform'])
    referer = context_value(ctx, 'referer', default=publish_platform)
    device_code = context_value(ctx, 'device_code', 'img_equipment', default=context_value(ctx, 'client_id'))
    android_id_raw = context_value(ctx, 'ue_androidid', 'android_id')
    android_id_md5 = context_value(ctx, 'androidid_md5', default=md5_text(android_id_raw))
    now = str(int(time.time()))

    form: dict[str, str] = {
        # HttpRequestEntity.putBasicParams()
        'APPS': context_value(ctx, 'apps', 'SQSDK_INSTALLATION'),
        'DEVICEFORM': context_value(ctx, 'deviceplate', default='Android'),
        'IMEI': context_value(ctx, 'imei'),
        'ANDROIDID': android_id_md5,
        'UEANDROIDID': android_id_raw,
        'LANGUAGE': context_value(ctx, 'language', default='zh'),
        'MAC': context_value(ctx, 'mac'),
        'NET_TYPE': context_value(ctx, 'net_type', default='WIFI'),
        'PACKAGE_NAME': context_value(ctx, 'package_name', default=PACKAGE_NAME),
        'OS_VERSION': context_value(ctx, 'os_version', default='15'),
        'OAID': context_value(ctx, 'oaid'),
        'PACKAGE_VERSION': context_value(ctx, 'package_version', default='3.9.00'),
        'PHONEBRAND': context_value(ctx, 'phone_brand', default='samsung'),
        'PHONEMF': context_value(ctx, 'phone_manufacturer', default='samsung'),
        'PHONE_MODEL': context_value(ctx, 'phone_model', default='SM-A156E'),
        'PHONE_MODEL_NAME': context_value(ctx, 'phone_model_name', default='SM-A156E'),
        'PUBLISH_PLATFORM': publish_platform,
        'SDK_VERSION': context_value(ctx, 'sdk_version', default='4.9.16'),
        'GAME_ID': game_id,
        'SUB_GAME_ID': sub_game_id,
        'IS_FIRSTLAUNCH': context_value(ctx, 'is_first'),
        'ACTIVATION_CODE': context_value(ctx, 'activation_code', default=context_value(ctx, 'client_id')),
        'DEVICE_CODE': device_code,
        'ACTIVATION_TIME': context_value(ctx, 'activation_time'),
        'RESOLUTION': context_value(ctx, 'resolution', default='1920*1080'),
        'CPU_ABI': context_value(ctx, 'cpu_abi', default='[x86_64]'),
        'FS_SIZE_TOTAL': context_value(ctx, 'fs_size_total'),
        'MEMORY_TOTAL': context_value(ctx, 'memory_total'),
        'LAUNCH_TIME': now,
        'LAUNCH_GAME': game_id,
        'THIRD_PLATFORM': context_value(ctx, 'third_platform'),
        'PT_CODE': context_value(ctx, 'pt_code'),
        'BROWSER': context_value(ctx, 'browser'),
        'PLAT_FORM': context_value(ctx, 'platform'),
        'REFERER_TYPE': context_value(ctx, 'referer_type'),
        'REFERER': context_value(ctx, 'referer_upper', default=referer),
        'REFERER_PARAM': context_value(ctx, 'referer_param'),
        'AD_PARAM': context_value(ctx, 'ad_param'),
        'AD_TYPE': context_value(ctx, 'ad_type'),
        'BID': context_value(ctx, 'bid'),
        'LID': context_value(ctx, 'lid'),
        'IDFA': context_value(ctx, 'idfa'),
        'CHANNEL_ID': context_value(ctx, 'channel_id'),
        'SDK_IS_JRTT': context_value(ctx, 'sdk_is_jrtt'),
        'SDK_JRTT_APPID': context_value(ctx, 'sdk_jrtt_appid'),
        'SDK_JRTT_APPNAME': context_value(ctx, 'sdk_jrtt_appname'),
        'SDK_JRTT_APPKEY': context_value(ctx, 'sdk_jrtt_appkey'),
        # HttpRequestEntity(Bundle) constructor extras
        'tj_h5tg': f'{context_value(ctx, "pt_code")}|{context_value(ctx, "referer_type")}|',
        'clientid': context_value(ctx, 'client_id', 'activation_code'),
        'appid': appid,
        'game_id': appid,
        # HttpRequestEntity.putUserParams()
        'TJ_GID': game_id,
        'TJ_SGID': sub_game_id,
        'TJ_GSID': '',
        'TJ_FPFM': context_value(ctx, 'platform'),
        'TJ_REFR': context_value(ctx, 'referer_upper', default=referer),
        'TJ_REFRP': context_value(ctx, 'referer_param'),
        'TJ_ADP': context_value(ctx, 'ad_param'),
        'TJ_ADT': context_value(ctx, 'ad_type'),
        'TJ_BID': context_value(ctx, 'bid'),
        'TJ_LID': context_value(ctx, 'lid'),
        'ad_param': context_value(ctx, 'ad_param'),
        'ad_type': context_value(ctx, 'ad_type'),
        'bid': context_value(ctx, 'bid'),
        'lid': context_value(ctx, 'lid'),
        'sub_game_id': sub_game_id,
        'ext': '',
        # LoginManager.normalLogin()
        'login_account': clean_text(account),
        'password': encrypt_37_password(password, rng=rng),
        's': '1',
        'referer': referer,
        'img_code': clean_text(img_code),
        'save_state': '1',
        'ajax': '1',
        'callback': '',
        'tj_way': '1',
        'tj_from': '800',
        'img_ver': '1.0',
        'img_equipment': device_code,
    }
    return {key: clean_text(value) for key, value in form.items()}


def post_channel_login(
    form: Mapping[str, str],
    timeout: float = 20,
    url: str = LOGIN_URL,
    opener: urllib.request.OpenerDirector | None = None,
    user_agent: str = 'Mozilla/5.0 (Linux; Android 15; SM-A156E)',
) -> dict[str, Any]:
    body = urllib.parse.urlencode(dict(form)).encode('utf-8')
    request = urllib.request.Request(url, data=body, method='POST')
    request.add_header('Content-Type', 'application/x-www-form-urlencoded')
    request.add_header('Accept', 'application/json, text/plain, */*')
    request.add_header('User-Agent', user_agent)
    active_opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with active_opener.open(request, timeout=timeout) as response:
            text = response.read().decode('utf-8', 'ignore')
    except urllib.error.HTTPError as exc:
        if exc.code == 429:
            raise LoginStageError('channel', 'risk_control', message='渠道登录被限流，未请求验证码', http_status=429) from None
        text = exc.read().decode('utf-8', 'ignore')
        parsed_error = parse_jsonish(text)
        code = None
        if isinstance(parsed_error, Mapping):
            code = parsed_error.get('code', parsed_error.get('ret', parsed_error.get('status')))
            msg = response_message(parsed_error)
            if is_channel_challenge(code, msg):
                raise LoginStageError('channel', 'captcha_required', code, '渠道登录需要验证码', http_status=exc.code) from exc
            if is_anti_abuse_response(code, msg):
                raise LoginStageError('channel', 'risk_control', code, '渠道登录触发防刷封禁', http_status=exc.code) from exc
            if is_captcha_response(code, msg):
                raise LoginStageError('channel', 'captcha_required', code, '渠道登录需要验证码', http_status=exc.code) from exc
        raise LoginStageError('channel', 'network_error' if exc.code >= 500 else 'rejected', code,
                              message='渠道登录 HTTP 请求失败', http_status=exc.code) from exc
    except urllib.error.URLError as exc:
        raise LoginStageError('channel', 'network_error', message='渠道登录网络错误') from exc
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise LoginStageError('channel', 'invalid_response', message='渠道登录返回非 JSON') from exc
    if not isinstance(parsed, dict):
        raise LoginStageError('channel', 'invalid_response', message='渠道登录返回结构异常')
    return parsed


def parse_jsonish(value: Any) -> Any:
    if isinstance(value, str):
        text = value.strip()
        if text.startswith('{') or text.startswith('['):
            try:
                return json.loads(text)
            except json.JSONDecodeError:
                return value
    return value


def response_message(response: Mapping[str, Any]) -> str:
    for key in ('message', 'msg', 'error', 'error_msg'):
        if response.get(key):
            return clean_text(response.get(key))
    return ''


def is_anti_abuse_response(code: Any, msg: str) -> bool:
    text = f'{clean_text(code)} {clean_text(msg)}'.lower()
    return safe_code(code) == 429 or any(
        marker in text for marker in ('防刷', '封禁', '风控', '频繁', 'too many', 'rate limit', 'blocked'))


def is_captcha_response(code: Any, msg: str) -> bool:
    text = clean_text(msg).lower()
    return '验证码' in msg or 'captcha' in text or clean_text(code) == '110403'


def is_channel_challenge(code: Any, msg: str) -> bool:
    # APK normalLoginCallbackSuccess explicitly routes 110403 to Tencent.
    # Explicit frequency/rate-limit text is still a stop, never an excuse to
    # request more challenges even when the upstream code is 110403.
    lower = msg.lower()
    return (safe_code(code) == 110403 and not any(
        marker in lower for marker in ('频繁', 'too many', 'rate limit')))


def normalize_channel_login_response(
    response: Mapping[str, Any],
    *,
    client_id: str = '',
    account: str = '',
) -> dict[str, Any]:
    code = response.get('code', response.get('ret', response.get('status')))
    msg = response_message(response)
    if is_channel_challenge(code, msg):
        raise LoginStageError('channel', 'captcha_required', code, '渠道登录需要验证码')
    if is_anti_abuse_response(code, msg):
        raise LoginStageError('channel', 'risk_control', code, '渠道登录触发防刷封禁')
    if is_captcha_response(code, msg):
        raise LoginStageError('channel', 'captcha_required', code, '渠道登录需要验证码')
    if safe_code(code) != 1:
        raise LoginStageError('channel', 'rejected' if safe_code(code) is not None else 'invalid_response',
                              code, '渠道登录未返回明确成功码')

    data = parse_jsonish(response.get('data'))
    if not isinstance(data, Mapping):
        data = response
    userinfo = parse_jsonish(data.get('userinfo') if isinstance(data, Mapping) else None)
    if not isinstance(userinfo, Mapping):
        userinfo = data.get('userInfo') if isinstance(data, Mapping) and isinstance(data.get('userInfo'), Mapping) else {}

    app_pst = context_value(data, 'app_pst', 'pst', 'token') if isinstance(data, Mapping) else ''
    uid = context_value(userinfo, 'uid', 'user_id', 'userid') or context_value(data, 'uid')
    uname = (
        context_value(userinfo, 'login_account', 'account', 'uname')
        or context_value(data, 'login_account', 'account', 'uname')
        or clean_text(account)
    )
    normalized_client_id = clean_text(client_id) or context_value(data, 'clientId', 'client_id', 'clientid')

    if not (app_pst and uid and uname):
        raise LoginStageError('channel', 'invalid_response', code, '渠道登录未返回完整渠道登录材料')

    return {
        'ok': True,
        'responseCode': safe_code(code),
        'app_pst': app_pst,
        'uid': uid,
        'uname': uname,
        'login_account': uname,
        'client_id': normalized_client_id,
        'expire_time': context_value(response, 'expire_time') or context_value(data, 'expire_time') if isinstance(data, Mapping) else '',
        'xncd': context_value(data, 'xncd') if isinstance(data, Mapping) else '',
        'gxid': context_value(data, 'gxid') if isinstance(data, Mapping) else '',
    }


def channel_login(
    *,
    account: str,
    password: str,
    sdk_context: Mapping[str, Any] | None = None,
    img_code: str = '',
    timeout: float = 20,
    post: Callable[[Mapping[str, str], float], Mapping[str, Any]] | None = None,
    opener: urllib.request.OpenerDirector | None = None,
    captcha_solver: Any = None,
    captcha_handler: Callable[[Mapping[str, Any]], Mapping[str, Any]] | None = None,
    captcha_timeout: float = 180,
    on_stage: Callable[[str, str, Any], None] | None = None,
    cancelled: Callable[[], bool] = lambda: False,
) -> dict[str, Any]:
    from tencent_captcha import ProtocolSolver, CaptchaProof, settings_from_env
    import manual_captcha

    ctx = normalize_sdk_context(sdk_context)
    # Per-account captcha gate key: hashed, never stored as an identity.
    ctx['_captcha_account_key'] = 'sha256:' + hashlib.sha256(
        (account or '').strip().lower().encode('utf-8')).hexdigest()[:16]
    form = build_channel_login_form(account=account, password=password, sdk_context=ctx, img_code=img_code)
    active_opener = opener or urllib.request.build_opener(
        urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    user_agent = context_value(ctx, 'captcha_user_agent', default='Mozilla/5.0 (Linux; Android 15; SM-A156E)')

    def send(current_form):
        if cancelled():
            raise LoginStageError('channel', 'failed', message='渠道登录已取消')
        if post:
            return post(current_form, timeout)
        return post_channel_login(current_form, timeout=timeout, opener=active_opener, user_agent=user_agent)

    def normalize(response):
        return normalize_channel_login_response(response, client_id=context_value(ctx, 'client_id'), account=account)

    try:
        return normalize(send(form))
    except LoginStageError as exc:
        if (exc.phase != 'channel' or exc.status != 'captcha_required' or exc.numeric_code != 110403):
            raise

    # A manual browser handler takes precedence over the legacy protocol solver.
    # Read environment configuration only after a precise CAPTCHA challenge so
    # ordinary successful logins remain unaffected by an unused partial setup.
    selected_handler = captcha_handler
    if selected_handler is None:
        try:
            selected_handler = manual_captcha.handler_from_env(account=account, cancelled=cancelled)
        except Exception as exc:
            substage = exc.substage if isinstance(exc, manual_captcha.ManualCaptchaError) else 'manual_bridge'
            failure = LoginStageError('captcha', 'failed', 110403,
                                      '人工验证码服务配置无效，已停止', substage=substage)
            if on_stage:
                on_stage('captcha', failure.status, failure.numeric_code)
            raise failure from None

    settings = None
    if selected_handler is None:
        settings = settings_from_env() if captcha_solver is None else None
        if captcha_solver is None and settings is None:
            raise LoginStageError('channel', 'captcha_required', 110403, '渠道登录需要验证码')

    # Exactly one newly acquired proof and one channel resubmission. Preserve the
    # encrypted password, LAUNCH_TIME, CookieJar, SDK context and network profile.
    attempt_id = secrets.token_urlsafe(24)
    if on_stage:
        on_stage('channel', 'captcha_required', 110403)
        on_stage('captcha', 'checking', None)

    if selected_handler is not None:
        try:
            if isinstance(captcha_timeout, bool):
                raise ValueError
            manual_timeout = float(captcha_timeout)
            if not math.isfinite(manual_timeout) or not (0 < manual_timeout <= manual_captcha.MAX_TIMEOUT_SECONDS):
                raise ValueError
        except (TypeError, ValueError, OverflowError):
            failure = LoginStageError('captcha', 'failed', 110403,
                                      '人工验证码等待时间无效，已停止', substage='manual_bridge')
            if on_stage:
                on_stage('captcha', failure.status, failure.numeric_code)
            raise failure from None

        appid = manual_captcha.DEFAULT_APP_ID
        deadline = time.monotonic() + manual_timeout
        challenge = {
            'attemptId': attempt_id,
            'appid': appid,
            'timeoutSeconds': int(math.ceil(manual_timeout)),
        }
        try:
            if cancelled():
                raise manual_captcha.ManualCaptchaError('cancelled')
            proof = selected_handler(dict(challenge))
            if cancelled():
                raise manual_captcha.ManualCaptchaError('cancelled')
            if time.monotonic() >= deadline:
                raise manual_captcha.ManualCaptchaError('manual_timeout')
            validated = manual_captcha.validate_proof(proof, attempt_id=attempt_id, appid=appid)
        except manual_captcha.ManualCaptchaError as exc:
            failure = LoginStageError('captcha', 'failed', 110403,
                                      '人工验证码未完成，已停止', substage=exc.substage)
            if on_stage:
                on_stage('captcha', failure.status, failure.numeric_code)
            raise failure from None
        except Exception:
            failure = LoginStageError('captcha', 'failed', 110403,
                                      '人工验证码桥接失败，已停止', substage='manual_bridge')
            if on_stage:
                on_stage('captcha', failure.status, failure.numeric_code)
            raise failure from None

        resumed = dict(form)
        resumed.update({
            'img_appid': appid,
            'img_ticket': validated['ticket'],
            'img_randstr': validated['randstr'],
            'img_code': '',
        })
        try:
            if cancelled():
                raise manual_captcha.ManualCaptchaError('cancelled')
            if time.monotonic() >= deadline:
                raise manual_captcha.ManualCaptchaError('manual_timeout')
            material = normalize(send(resumed))
        except manual_captcha.ManualCaptchaError as exc:
            failure = LoginStageError('captcha', 'failed', 110403,
                                      '人工验证码未完成，已停止', substage=exc.substage)
            if on_stage:
                on_stage('captcha', failure.status, failure.numeric_code)
            raise failure from None
        except LoginStageError as exc:
            if exc.phase == 'channel' and exc.status == 'captcha_required' and exc.numeric_code == 110403:
                failure = LoginStageError('captcha', 'failed', 110403,
                                          '验证码续交后仍被拒绝，已停止', substage='challenge_rejected')
                if on_stage:
                    on_stage('captcha', failure.status, failure.numeric_code)
                raise failure from None
            if on_stage:
                on_stage(exc.phase, exc.status, exc.numeric_code)
            raise
        except Exception:
            failure = LoginStageError('captcha', 'failed', 110403,
                                      '验证码续交失败，已停止', substage='manual_bridge')
            if on_stage:
                on_stage('captcha', failure.status, failure.numeric_code)
            raise failure from None
        if on_stage:
            # Only mark the CAPTCHA stage passed after the resumed channel login
            # has returned a structurally valid explicit success response.
            on_stage('captcha', 'passed', 0)
        return material

    solver = captcha_solver or ProtocolSolver(settings, opener=active_opener)
    try:
        proof = solver.solve(attempt_id, ctx, cancelled=cancelled)
        if not isinstance(proof, CaptchaProof):
            raise LoginStageError('captcha', 'invalid_response', message='验证码解算器未返回正常验证证明')
        resumed = dict(form)
        resumed.update(proof.consume(attempt_id, solver.settings.appid))
        material = normalize(send(resumed))
        if on_stage:
            on_stage('captcha', 'passed', 0)
        return material
    except LoginStageError as exc:
        if on_stage:
            on_stage(exc.phase, exc.status, exc.numeric_code)
        raise
    except Exception:
        # Preserve a fixed sub-stage label; the exception text/type is not exposed.
        raise LoginStageError('captcha', 'failed', substage='unexpected_exception',
                              message='纯协议验证码处理未完成，已停止且未重试') from None


def redact_value(value: Any) -> Any:
    if value is None or value == '':
        return ''
    return '***'


def redact(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {
            str(key): redact_value(val) if str(key).lower() in SENSITIVE_KEYS else redact(val)
            for key, val in value.items()
        }
    if isinstance(value, list):
        return [redact(item) for item in value]
    return value


def redact_text(text: str) -> str:
    names = r'password|pwd|app_pst|token|openid|authorization|img_ticket|img_randstr|ticket|randstr|sess|collect|eks|cookie'
    text = re.sub(rf'(?i)({names})=([^&\s]+)', r'\1=***', text)
    text = re.sub(rf'(?i)"({names})"\s*:\s*"[^"]*"', r'"\1":"***"', text)
    return text


def parse_xml_preferences(raw: str) -> dict[str, str]:
    if not raw.strip().startswith('<?xml'):
        return {}
    try:
        root = ET.fromstring(raw)
    except ET.ParseError:
        return {}
    values: dict[str, str] = {}
    for child in root:
        name = child.attrib.get('name', '')
        if not name:
            continue
        values[name] = child.text or child.attrib.get('value', '')
    return values


def discover_adb(explicit: str = '') -> pathlib.Path:
    if explicit:
        candidate = pathlib.Path(explicit)
        if candidate.is_file():
            return candidate
        raise RuntimeError(f'ADB 不存在：{candidate}')
    env_path = os.environ.get('XDDQ_ADB_PATH', '')
    if env_path and pathlib.Path(env_path).is_file():
        return pathlib.Path(env_path)
    for candidate in ADB_CANDIDATES:
        if candidate.is_file():
            return candidate
    raise RuntimeError('未找到 MuMu adb.exe；可用 --adb 指定路径')


def run_adb(adb: pathlib.Path, args: list[str], timeout: float = 20) -> str:
    result = subprocess.run(
        [str(adb), *args],
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        timeout=timeout,
        check=False,
    )
    return result.stdout.decode('utf-8', 'ignore').strip()


def connected_devices(adb: pathlib.Path) -> list[str]:
    lines = run_adb(adb, ['devices']).splitlines()[1:]
    return [line.split()[0] for line in lines if line.strip().endswith('\tdevice')]


def discover_serial(adb: pathlib.Path, explicit: str = '') -> str:
    if explicit:
        return explicit
    devices = connected_devices(adb)
    if devices:
        return devices[0]
    for port in ADB_PORT_CANDIDATES:
        run_adb(adb, ['connect', f'127.0.0.1:{port}'])
        devices = connected_devices(adb)
        if devices:
            return devices[0]
    raise RuntimeError('ADB 未发现 MuMu 实例；请确认 MuMu 已启动并开启 ADB')


def adb_shell(adb: pathlib.Path, serial: str, command: str, timeout: float = 30) -> str:
    return run_adb(adb, ['-s', serial, 'shell', command], timeout=timeout)


def extract_init_payload(logcat: str) -> dict[str, str]:
    payloads: list[dict[str, Any]] = []
    for line in logcat.splitlines():
        marker = line.find('{"appID"')
        if marker < 0:
            marker = line.find('{"code"')
        if marker < 0:
            continue
        try:
            parsed = json.loads(line[marker:])
            if isinstance(parsed, dict) and isinstance(parsed.get('data'), str):
                parsed = json.loads(str(parsed['data']))
            if isinstance(parsed, dict) and (parsed.get('clientId') or parsed.get('sqGameId')):
                payloads.append(parsed)
        except (json.JSONDecodeError, TypeError):
            continue
    if not payloads:
        return {}
    candidate = payloads[-1]
    return {str(k): clean_text(v) for k, v in candidate.items()}


def package_info_context(adb: pathlib.Path, serial: str) -> dict[str, str]:
    text = adb_shell(adb, serial, f'dumpsys package {PACKAGE_NAME}', timeout=20)
    ctx: dict[str, str] = {}
    version_name = re.search(r'versionName=([^\s]+)', text)
    version_code = re.search(r'versionCode=(\d+)', text)
    if version_name:
        ctx['package_version'] = version_name.group(1)
    if version_code:
        ctx['package_version_code'] = version_code.group(1)
    return ctx


def load_mumu_sdk_context(adb_path: str = '', serial: str = '') -> dict[str, str]:
    adb = discover_adb(adb_path)
    device = discover_serial(adb, serial)
    pref_raw = adb_shell(adb, device, f'cat {SDK_DATA_PREF} 2>/dev/null', timeout=20)
    if not pref_raw.startswith('<?xml'):
        pref_raw = adb_shell(adb, device, f'su -c "cat {SDK_DATA_PREF}" 2>/dev/null', timeout=20)
    prefs = parse_xml_preferences(pref_raw)
    logcat = adb_shell(adb, device, 'logcat -d -v time -t 30000', timeout=45)
    init_payload = extract_init_payload(logcat)
    android_id = adb_shell(adb, device, 'settings get secure android_id', timeout=20)
    model = adb_shell(adb, device, 'getprop ro.product.model', timeout=20)
    brand = adb_shell(adb, device, 'getprop ro.product.brand', timeout=20)
    manufacturer = adb_shell(adb, device, 'getprop ro.product.manufacturer', timeout=20)
    os_version = adb_shell(adb, device, 'getprop ro.build.version.release', timeout=20)
    ctx = normalize_sdk_context({
        **prefs,
        **init_payload,
        **package_info_context(adb, device),
        'adb_serial': device,
        'android_id': android_id if android_id and android_id != 'null' else '',
        'ue_androidid': android_id if android_id and android_id != 'null' else '',
        'phone_model': (model or DEFAULT_SDK_CONTEXT['phone_model']).replace(' ', ''),
        'phone_model_name': model or DEFAULT_SDK_CONTEXT['phone_model_name'],
        'phone_brand': brand or DEFAULT_SDK_CONTEXT['phone_brand'],
        'phone_manufacturer': manufacturer or DEFAULT_SDK_CONTEXT['phone_manufacturer'],
        'os_version': os_version or DEFAULT_SDK_CONTEXT['os_version'],
        'last_context_refresh_at': utc_now(),
    })
    return ctx


def load_sdk_context(
    path: pathlib.Path = DEFAULT_CONTEXT_PATH,
    *,
    allow_mumu: bool = True,
    adb: str = '',
    serial: str = '',
) -> dict[str, str]:
    stored = read_json(path, {})
    if isinstance(stored, Mapping) and stored:
        return normalize_sdk_context(stored)
    if allow_mumu:
        ctx = load_mumu_sdk_context(adb, serial)
        # 只缓存设备/SDK 上下文，不包含账号密码、app_pst 或游戏 token。
        write_json(path, redact_for_context_file(ctx))
        return ctx
    return normalize_sdk_context({})


def redact_for_context_file(ctx: Mapping[str, Any]) -> dict[str, str]:
    forbidden = {'app_pst', 'token', 'password', 'pwd', 'openid', 'login_account', 'show_account', 'xncd',
                 'ticket', 'randstr', 'img_ticket', 'img_randstr', 'sess', 'collect', 'eks', 'cookie'}
    return {str(k): clean_text(v) for k, v in ctx.items() if str(k).lower() not in forbidden}


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='37 SDK account/password login for XDDQ')
    parser.add_argument('--account', default='')
    parser.add_argument('--password', default='')
    parser.add_argument('--context-json', default=str(DEFAULT_CONTEXT_PATH))
    parser.add_argument('--img-code', default='')
    parser.add_argument('--timeout', type=float, default=20)
    parser.add_argument('--adb', default='')
    parser.add_argument('--serial', default='')
    parser.add_argument('--no-mumu-context', action='store_true')
    parser.add_argument('--dump-context', action='store_true', help='只从 MuMu 刷新/输出脱敏 SDK context，不执行登录')
    return parser.parse_args()


def safe_login_output(material: Mapping[str, Any]) -> dict[str, Any]:
    return {
        'ok': bool(material.get('ok')),
        'uid': '***' if material.get('uid') else '',
        'uname': material.get('uname') or material.get('login_account') or '',
        'hasAppPst': bool(material.get('app_pst')),
        'hasClientId': bool(material.get('client_id')),
        'expireTime': material.get('expire_time') or '',
    }


def main() -> int:
    args = parse_args()
    try:
        context_path = pathlib.Path(args.context_json)
        if args.dump_context:
            ctx = load_mumu_sdk_context(args.adb, args.serial)
            write_json(context_path, redact_for_context_file(ctx))
            print(json.dumps({'ok': True, 'contextPath': str(context_path), 'keys': sorted(redact_for_context_file(ctx).keys())}, ensure_ascii=False))
            return 0
        if not args.account or not args.password:
            raise RuntimeError('执行渠道登录需要 --account 和 --password；只刷新 context 请用 --dump-context')
        context = load_sdk_context(
            context_path,
            allow_mumu=not args.no_mumu_context,
            adb=args.adb,
            serial=args.serial,
        )
        material = channel_login(
            account=args.account,
            password=args.password,
            sdk_context=context,
            img_code=args.img_code,
            timeout=args.timeout,
        )
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': f'{type(exc).__name__}: {redact_text(str(exc))}'}, ensure_ascii=False))
        return 1
    print(json.dumps(safe_login_output(material), ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())


