#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""NI 登录提供方的底层协议实现（对照参考工程 ``ni`` 的 AuthServiceImpl）。

常规登录（channel_login.py）使用完整 Android SDK 表单直连渠道；
本模块按参考工程的真实链路执行 NI 登录：

    完整登录（NI allLogin）:
      1. 渠道绑定  POST mysdk.37.com  index.php?c=api-login&a=act_login
      2. 渠道登录  POST apimyh5.37.com index.php?c=sdk-login&a=act_login
      3. 区服目录  POST login-xddq.hdnd01.com/server/list
      4. 角色登录  POST {区服 address}/player/login

    授权续登（NI loginByToken）:
      只用已保存的渠道令牌 / openId / 登录账号执行第 3、4 步，不重复提交密码。

每次调用只发送一次请求，不重试、不处理验证码；失败以固定文案的
LoginStageError 抛出。返回值与异常都不包含密码、app_pst、游戏 token 或 openId。
"""
from __future__ import annotations

import base64
import json
import pathlib
import random
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from typing import Any, Mapping

import game_server_discovery
import game_session
from login_diagnostics import LoginStageError, material_ready, safe_code

BIND_URL = 'https://mysdk.37.com/index.php?c=api-login&a=act_login'
LOGIN_URL = 'https://apimyh5.37.com/index.php?c=sdk-login&a=act_login'
SERVER_LIST_URL = 'https://login-xddq.hdnd01.com/server/list'
DEFAULT_USER_AGENT = 'Mozilla/5.0 (Linux; Android 15; SM-A156E)'
# WebSocketInVo 默认值（参考工程 ni/.../dto/WebSocketInVo.java）。
DEFAULT_DEVICE_ID = 'AOSP on Intel Platform-0787F482E7F5B944644303EF8647003B5F1B392D'
MAX_RESPONSE_BYTES = 524_288
MAX_SERVERS = 4096
MAX_CANDIDATES = 256
LOCAL_HOSTS = ('127.0.0.1', 'localhost', '[::1]')


def clean_text(value: Any) -> str:
    return '' if value is None else str(value).strip()


def encrypt_password(password: str, rng: Any | None = None) -> str:
    """复刻 NI AuthServiceImpl.encryptPwd：8+前3位+5+其余+2 位随机数字后 Base64。"""
    if not password:
        raise ValueError('password 不能为空')
    chooser = rng or random.SystemRandom()

    def digits(count: int) -> str:
        return ''.join(str(chooser.randint(0, 9)) for _ in range(count))

    raw = f'{digits(8)}{password[:3]}{digits(5)}{password[3:]}{digits(2)}'
    return base64.b64encode(raw.encode('utf-8')).decode('ascii').strip()


def _truthy(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return value != 0
    return clean_text(value).lower() in {'1', 'true', 'yes'}


def _parse_json(text: str) -> Any:
    candidate = text.strip().lstrip('\ufeff')
    if not candidate:
        return None
    try:
        return json.loads(candidate)
    except ValueError:
        return None


def _mapping(value: Any) -> Mapping[str, Any]:
    if isinstance(value, Mapping):
        return value
    if isinstance(value, str):
        parsed = _parse_json(value)
        if isinstance(parsed, Mapping):
            return parsed
    return {}


def _response_code(payload: Mapping[str, Any]) -> int | None:
    for key in ('code', 'ret', 'status'):
        code = safe_code(payload.get(key))
        if code is not None:
            return code
    return None


def _response_message(payload: Mapping[str, Any]) -> str:
    for key in ('msg', 'message', 'error', 'error_msg', 'text_smerr', 'xwsm'):
        text = clean_text(payload.get(key))
        if text:
            return text
    return ''


def _rejection_status(payload: Mapping[str, Any]) -> str | None:
    code = _response_code(payload)
    message = _response_message(payload)
    lower = message.lower()
    if code == 110403:
        return 'captcha_required'
    if code == 429 or any(marker in message for marker in ('防刷', '风控', '封禁')) or any(
            marker in lower for marker in ('anti_abuse', 'anti-abuse')):
        return 'risk_control'
    if '验证码' in message or 'captcha' in lower:
        return 'captcha_required'
    return None


def _host_allowed(url: str) -> bool:
    # 区服 address 来自目录响应；只允许 http(s)，阻断把请求发往 file:/其他 scheme。
    return isinstance(url, str) and url.startswith(('http://', 'https://'))


def _post_jsonish(
    url: str,
    *,
    body: bytes,
    content_type: str,
    timeout: float,
    opener: Any,
    user_agent: str,
    phase: str,
) -> Mapping[str, Any]:
    if not _host_allowed(url):
        raise LoginStageError(phase, 'invalid_response', message='登录请求地址格式无效')
    request = urllib.request.Request(url, data=body, method='POST')
    request.add_header('Content-Type', content_type)
    request.add_header('Accept', 'application/json, text/plain, */*')
    request.add_header('User-Agent', user_agent)
    active_opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with active_opener.open(request, timeout=timeout) as response:
            raw = response.read(MAX_RESPONSE_BYTES + 1)
    except urllib.error.HTTPError as exc:
        raw = exc.read(MAX_RESPONSE_BYTES + 1)
        parsed = _parse_json(raw.decode('utf-8', 'ignore'))
        code = _response_code(parsed) if isinstance(parsed, Mapping) else None
        status = 'risk_control' if exc.code == 429 else 'network_error' if exc.code >= 500 else 'rejected'
        if isinstance(parsed, Mapping):
            explicit = _rejection_status(parsed)
            if explicit:
                status = explicit
        raise LoginStageError(phase, status, code, '登录 HTTP 请求失败', http_status=exc.code) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise LoginStageError(phase, 'network_error', message='登录网络请求失败') from None
    if len(raw) > MAX_RESPONSE_BYTES:
        raise LoginStageError(phase, 'invalid_response', message='登录响应超出大小限制')
    parsed = _parse_json(raw.decode('utf-8', 'ignore'))
    if not isinstance(parsed, Mapping):
        raise LoginStageError(phase, 'invalid_response', message='登录响应不是 JSON 对象')
    return parsed


def _require_success(payload: Mapping[str, Any], *, phase: str, failure_message: str) -> int:
    code = _response_code(payload)
    if code != 1:
        status = _rejection_status(payload)
        if status:
            raise LoginStageError(phase, status, code, failure_message)
        raise LoginStageError(phase, 'rejected' if code is not None else 'invalid_response', code, failure_message)
    return code


def bind_channel(
    *,
    account: str,
    password: str,
    timeout: float = 20,
    opener: Any | None = None,
    user_agent: str = DEFAULT_USER_AGENT,
) -> dict[str, Any]:
    """第 1 步：渠道绑定。返回绑定得到的 app_pst 与 login_account。"""
    account = clean_text(account)
    if not account or not password:
        raise ValueError('account/password 不能为空')
    form = urllib.parse.urlencode({
        'login_account': account,
        'password': encrypt_password(password),
    }).encode('utf-8')
    payload = _post_jsonish(
        BIND_URL, body=form, content_type='application/x-www-form-urlencoded',
        timeout=timeout, opener=opener, user_agent=user_agent, phase='channel',
    )
    code = _require_success(payload, phase='channel', failure_message='渠道绑定被拒绝')
    data = _mapping(payload.get('data'))
    userinfo = _mapping(data.get('userinfo')) or _mapping(data.get('userInfo'))
    app_pst = clean_text(data.get('app_pst') or data.get('appPst') or data.get('pst'))
    login_account = clean_text(
        userinfo.get('login_account') or userinfo.get('loginAccount')
        or userinfo.get('account') or userinfo.get('uname'))
    if not app_pst or not login_account:
        raise LoginStageError('channel', 'invalid_response', code, '渠道绑定未返回完整材料')
    return {'app_pst': app_pst, 'login_account': login_account, 'responseCode': code}


def exchange_channel_token(
    *,
    app_pst: str,
    puid: str,
    timeout: float = 20,
    opener: Any | None = None,
    user_agent: str = DEFAULT_USER_AGENT,
) -> dict[str, Any]:
    """第 2 步：渠道登录换取 uid（openId）与最终 app_pst。"""
    app_pst = clean_text(app_pst)
    puid = clean_text(puid)
    if not app_pst or not puid:
        raise LoginStageError('channel', 'invalid_response', message='渠道绑定材料不完整，未执行渠道登录')
    form = urllib.parse.urlencode({
        'is_self': '1',
        'pid': '37h5',
        'ptoken': app_pst,
        'puid': puid,
    }).encode('utf-8')
    payload = _post_jsonish(
        LOGIN_URL, body=form, content_type='application/x-www-form-urlencoded',
        timeout=timeout, opener=opener, user_agent=user_agent, phase='channel',
    )
    code = _require_success(payload, phase='channel', failure_message='渠道登录被拒绝')
    data = _mapping(payload.get('data'))
    userinfo = _mapping(data.get('userinfo')) or _mapping(data.get('userInfo'))
    token = clean_text(data.get('app_pst') or data.get('appPst') or data.get('pst'))
    uid = clean_text(userinfo.get('uid') or userinfo.get('openId') or userinfo.get('user_id'))
    if not token or not uid:
        raise LoginStageError('channel', 'invalid_response', code, '渠道登录未返回完整材料')
    return {'app_pst': token, 'uid': uid, 'responseCode': code}


def full_channel_login(
    *,
    account: str,
    password: str,
    timeout: float = 20,
    opener: Any | None = None,
    user_agent: str = DEFAULT_USER_AGENT,
) -> dict[str, Any]:
    """NI allLogin 的渠道部分：绑定 + 渠道登录。"""
    bound = bind_channel(account=account, password=password, timeout=timeout, opener=opener, user_agent=user_agent)
    exchanged = exchange_channel_token(
        app_pst=bound['app_pst'], puid=bound['login_account'],
        timeout=timeout, opener=opener, user_agent=user_agent,
    )
    return {
        'ok': True,
        'app_pst': exchanged['app_pst'],
        'uid': exchanged['uid'],
        'uname': clean_text(account),
        'login_account': bound['login_account'],
        'responseCode': exchanged['responseCode'],
    }


def _server_id(value: Any) -> int | None:
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        sid = value
    elif isinstance(value, str) and re.fullmatch(r'[0-9]{1,12}', value.strip()):
        sid = int(value.strip())
    else:
        return None
    return sid if 100_000 <= sid <= 9_999_999 else None


def _server_candidates(root: Mapping[str, Any]) -> list[int]:
    raw = root.get('playerServerList')
    if not isinstance(raw, list) or len(raw) > MAX_CANDIDATES:
        raise LoginStageError('server_list', 'invalid_response', message='区服目录缺少有效的角色区服列表')
    result: list[int] = []
    for item in raw:
        if isinstance(item, Mapping):
            item = item.get('serverId')
        if isinstance(item, str) and re.fullmatch(r'[0-9]{6,7}', item.strip()):
            item = int(item.strip())
        if type(item) is not int or not 100_000 <= item <= 9_999_999:
            raise LoginStageError('server_list', 'invalid_response', message='区服目录的角色区服编号无效')
        if item not in result:
            result.append(item)
    return result


def fetch_server_directory(
    open_id: str,
    *,
    timeout: float = 15,
    opener: Any | None = None,
    user_agent: str = DEFAULT_USER_AGENT,
) -> dict[str, Any]:
    """第 3 步：区服目录。返回 serverId → {serverId, serverName, address} 与角色候选。"""
    if not isinstance(open_id, str) or not open_id.strip() or len(open_id) > 256:
        raise LoginStageError('server_list', 'invalid_response', message='渠道身份缺失，未查询区服')
    body = json.dumps({'openId': open_id.strip(), 'channelId': 31}, separators=(',', ':')).encode('utf-8')
    payload = _post_jsonish(
        SERVER_LIST_URL, body=body, content_type='application/json',
        timeout=timeout, opener=opener, user_agent=user_agent, phase='server_list',
    )
    if 'ret' in payload:
        ret = safe_code(payload.get('ret'))
        if ret is None:
            raise LoginStageError('server_list', 'invalid_response', message='区服目录响应缺少有效返回码')
        if ret != 0:
            status = _rejection_status(payload)
            raise LoginStageError('server_list', status or 'rejected', ret, '区服目录服务拒绝请求')
    root = payload.get('server') if isinstance(payload.get('server'), Mapping) else payload
    raw_servers = root.get('serverList') if isinstance(root, Mapping) else None
    if not isinstance(raw_servers, list) or len(raw_servers) > MAX_SERVERS:
        raise LoginStageError('server_list', 'invalid_response', message='区服目录响应缺少区服列表')
    servers: dict[int, dict[str, Any]] = {}
    for entry in raw_servers:
        if not isinstance(entry, Mapping):
            continue
        sid = _server_id(entry.get('serverId'))
        if sid is None:
            continue
        servers[sid] = {
            'serverId': sid,
            'serverName': clean_text(entry.get('serverName')),
            'address': clean_text(entry.get('address')),
        }
    candidates = _server_candidates(root)
    return {
        'servers': servers,
        'playerServerIds': candidates,
        'recommendServerId': clean_text(root.get('recommendServerId')) or None,
    }


def select_server(
    directory: Mapping[str, Any],
    *,
    preferred: int | None = None,
    server_range: tuple[int, int] | None = None,
) -> tuple[int, str]:
    """按现有区服选择规则确定目标区服，并取出其 player/login 地址。"""
    server_id = game_server_discovery.select_role_server(
        list(directory.get('playerServerIds') or []),
        preferred=preferred,
        server_range=server_range,
    )
    entry = (directory.get('servers') or {}).get(server_id) or {}
    address = clean_text(entry.get('address'))
    if not address:
        raise LoginStageError('server_list', 'invalid_response', message='区服目录未返回目标区服地址')
    return server_id, address


def build_player_login_payload(
    *,
    token: str,
    uid: str,
    uname: str,
    client_id: str | None = None,
    now_sec: int | float | None = None,
) -> dict[str, Any]:
    """复刻 NI requestWsInfo 的 WebSocketInVo 载荷（字段顺序与默认值一致）。"""
    data = {
        'appid': '223',
        'gameId': '23400',
        'pid': '37h5',
        'clientId': clean_text(client_id) or str(uuid.uuid4()),
        'oaid': '',
        'sqGameId': '913',
        'token': token,
        'uid': uid,
        'uname': uname,
        'time': str(int(time.time() if now_sec is None else now_sec)),
        'c_game_id': '23440',
    }
    encoded = urllib.parse.quote_plus(json.dumps(data, ensure_ascii=False, separators=(',', ':')))
    return {
        'data': encoded,
        'loginType': 0,
        'channelId': 31,
        'appid': '37h5',
        'gameId': 223,
        'deviceplate': 'Android',
        'deviceId': DEFAULT_DEVICE_ID,
        'urlType': 'mainLandAppUrl',
        'packageId': '31003001',
        'c_game_id': '23440',
    }


def _request_player_login(
    address: str,
    payload: Mapping[str, Any],
    *,
    timeout: float = 15,
    opener: Any | None = None,
    user_agent: str = DEFAULT_USER_AGENT,
) -> Mapping[str, Any]:
    url = clean_text(address).rstrip('/') + '/player/login'
    body = json.dumps(dict(payload), ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    return _post_jsonish(
        url, body=body, content_type='application/json',
        timeout=timeout, opener=opener, user_agent=user_agent, phase='player_login',
    )


def player_login(
    *,
    address: str,
    token: str,
    uid: str,
    uname: str,
    region_id: int,
    server_id: int,
    output_dir: pathlib.Path,
    timeout: float = 15,
    opener: Any | None = None,
    user_agent: str = DEFAULT_USER_AGENT,
    client_id: str | None = None,
    now_sec: int | float | None = None,
) -> dict[str, Any]:
    """第 4 步：角色登录并写入登录材料。失败时不写文件。"""
    payload = build_player_login_payload(
        token=token, uid=uid, uname=uname, client_id=client_id, now_sec=now_sec)
    raw = _request_player_login(address, payload, timeout=timeout, opener=opener, user_agent=user_agent)
    parsed = game_session.normalize_player_login_response(dict(raw))
    if _truthy(parsed.get('createPlayer')):
        raise LoginStageError('player_login', 'invalid_response', parsed.get('ret'), '所选区服没有现有角色（createPlayer=true）')
    player_id_text = clean_text(parsed.get('playerId'))
    if player_id_text and not player_id_text.startswith(str(server_id)):
        raise LoginStageError('player_login', 'invalid_response', parsed.get('ret'), '返回的 playerId 与目标区服不一致')
    if not clean_text(parsed.get('openId')):
        raise LoginStageError('player_login', 'invalid_response', parsed.get('ret'), 'player/login 未返回 openId')
    artifact = game_session.build_login_artifact(
        region_id=region_id,
        server_id=server_id,
        parsed=parsed,
        source='ni-player-login',
    )
    path = game_session.write_login_material(artifact, pathlib.Path(output_dir))
    return {
        'ok': True,
        'regionId': int(region_id),
        'serverId': int(server_id),
        'playerId': int(parsed['playerId']),
        'loginMaterialPath': str(path),
        'wsAddress': parsed['wsAddress'],
        'token': parsed['token'],
        'loginDiagnostics': material_ready(at=artifact['capturedAt']),
    }
