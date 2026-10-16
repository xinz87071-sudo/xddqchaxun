#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从渠道 SDK 令牌刷新游戏 /player/login 会话。

输入：app_pst/uid/uname/clientId + serverId + device 信息。
输出：后续 WebSocket 脚本可直接复用的 login material JSON。
"""

from __future__ import annotations

import argparse
import json
import pathlib
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from runtime_paths import runtime_root
from login_diagnostics import LoginStageError, material_ready, safe_code

ROOT = runtime_root(__file__)
DEFAULT_OUTPUT_DIR = ROOT / 'secrets' / 'login_materials'


def utc_now() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def local_stamp() -> str:
    return time.strftime('%Y%m%d_%H%M%S')


def build_player_login_payload(
    *,
    app_pst: str,
    uid: str,
    uname: str,
    client_id: str,
    android_id: str,
    model: str,
    package_id: str = '35003001',
) -> dict[str, Any]:
    user_data = {
        'appID': '223',
        'gameId': '23440',
        'pid': '37h5',
        'clientId': client_id,
        'token': app_pst,
        'uid': uid,
        'uname': uname,
        'c_game_id': '23440',
    }
    return {
        'data': urllib.parse.quote(json.dumps(user_data, ensure_ascii=False, separators=(',', ':')), safe='~()*!.'),
        'loginType': 0,
        'deviceplate': 'Android',
        'deviceId': f'{model}-{android_id}',
        'channelId': 31,
        'appid': '37h5',
        'gameId': 223,
        'urlType': 'mainLandAppUrl',
        'packageId': package_id,
        'c_game_id': '23440',
    }


def player_login_rejection_status(response: dict[str, Any]) -> str:
    text = str(response.get('msg') or response.get('message') or '').lower()
    if any(marker in text for marker in ('防刷', '风控', 'anti_abuse', 'anti-abuse')):
        return 'risk_control'
    if '验证码' in text or 'captcha' in text:
        return 'captcha_required'
    return 'rejected'


def normalize_player_login_response(response: dict[str, Any]) -> dict[str, Any]:
    required = ('playerId', 'token', 'wsAddress')
    ret = response.get('ret')
    if type(ret) is not int:
        raise LoginStageError('player_login', 'invalid_response', message='player/login 缺少有效返回码')
    if ret != 0:
        status = player_login_rejection_status(response)
        raise LoginStageError('player_login', status, ret, 'player/login 业务拒绝')
    if not all(response.get(key) for key in required):
        raise LoginStageError('player_login', 'invalid_response', ret, 'player/login 未返回完整登录材料')
    return {
        key: response.get(key)
        for key in (
            'ret', 'playerId', 'token', 'wsAddress', 'openId', 'nickName',
            'roleId', 'realmsId', 'createPlayer', 'white', 'forbiddenEndTime',
        )
    }


def post_player_login(
    server_id: int,
    payload: dict[str, Any],
    timeout: float = 15,
    opener: Any | None = None,
) -> dict[str, Any]:
    url = f'https://proxy-xddq.hdnd01.com/s{int(server_id)}_http/player/login'
    body = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    request = urllib.request.Request(url, data=body, method='POST')
    request.add_header('Content-Type', 'application/json')
    request.add_header('Accept', '*/*')
    request.add_header('User-Agent', 'Mozilla/5.0 (Linux; Android 15; SM-A156E)')
    active_opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with active_opener.open(request, timeout=timeout) as response:
            text = response.read().decode('utf-8', 'ignore')
    except urllib.error.HTTPError as exc:
        text = exc.read().decode('utf-8', 'ignore')
        try:
            parsed_error = json.loads(text)
        except ValueError:
            parsed_error = None
        code = None
        status = 'network_error' if exc.code >= 500 else 'rejected'
        if isinstance(parsed_error, dict):
            code = safe_code(parsed_error.get('ret'))
            explicit_status = player_login_rejection_status(parsed_error)
            if explicit_status in {'risk_control', 'captcha_required'}:
                status = explicit_status
        raise LoginStageError('player_login', status, code,
                              message='player/login HTTP 请求失败', http_status=exc.code) from exc
    except urllib.error.URLError as exc:
        raise LoginStageError('player_login', 'network_error', message='player/login 网络错误') from exc
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise LoginStageError('player_login', 'invalid_response', message='player/login 返回非 JSON') from exc
    if not isinstance(parsed, dict):
        raise LoginStageError('player_login', 'invalid_response', message='player/login 返回结构异常')
    return parsed


def build_login_artifact(
    *,
    region_id: int,
    server_id: int,
    parsed: dict[str, Any],
    source: str = 'sdk-player-login',
) -> dict[str, Any]:
    return {
        'capturedAt': utc_now(),
        'source': source,
        'regionId': int(region_id),
        'serverId': int(server_id),
        'results': [{'parsed': normalize_player_login_response(parsed)}],
    }


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temp.replace(path)


def write_login_material(
    artifact: dict[str, Any],
    output_dir: pathlib.Path = DEFAULT_OUTPUT_DIR,
    *,
    stamp: str | None = None,
) -> pathlib.Path:
    parsed = (artifact.get('results') or [{}])[0].get('parsed') or {}
    player_id = int(parsed['playerId'])
    region_id = int(artifact['regionId'])
    path = pathlib.Path(output_dir) / f'{region_id}-{player_id}-{stamp or local_stamp()}.secrets.json'
    try:
        write_json(path, artifact)
    except OSError as exc:
        raise LoginStageError('material', 'storage_error', message='登录 JSON 保存失败') from exc
    return path


def refresh_game_session(
    *,
    region_id: int,
    server_id: int,
    app_pst: str,
    uid: str,
    uname: str,
    client_id: str,
    android_id: str,
    model: str,
    package_id: str = '35003001',
    output_dir: pathlib.Path = DEFAULT_OUTPUT_DIR,
    timeout: float = 15,
    opener: Any | None = None,
) -> dict[str, Any]:
    missing = [
        name
        for name, value in {
            'app_pst': app_pst,
            'uid': uid,
            'uname': uname,
            'client_id': client_id,
            'android_id': android_id,
            'model': model,
        }.items()
        if not str(value or '').strip()
    ]
    if missing:
        raise ValueError(f'缺少 SDK/player 登录参数：{",".join(missing)}')
    payload = build_player_login_payload(
        app_pst=app_pst,
        uid=uid,
        uname=uname,
        client_id=client_id,
        android_id=android_id,
        model=model,
        package_id=package_id,
    )
    if opener is None:
        parsed_raw = post_player_login(server_id, payload, timeout=timeout)
    else:
        parsed_raw = post_player_login(server_id, payload, timeout=timeout, opener=opener)
    parsed = normalize_player_login_response(parsed_raw)
    artifact = build_login_artifact(
        region_id=region_id,
        server_id=server_id,
        parsed=parsed,
        source='sdk-player-login',
    )
    path = write_login_material(artifact, pathlib.Path(output_dir))
    return {
        'ok': True,
        'regionId': int(region_id),
        'serverId': int(server_id),
        'playerId': int(parsed['playerId']),
        'loginMaterialPath': str(path),
        'wsAddress': parsed['wsAddress'],
        'loginDiagnostics': material_ready(at=artifact['capturedAt']),
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Refresh XDDQ game session from SDK token material')
    parser.add_argument('--region-id', type=int, required=True)
    parser.add_argument('--server-id', type=int, required=True)
    parser.add_argument('--app-pst', required=True)
    parser.add_argument('--uid', required=True)
    parser.add_argument('--uname', required=True)
    parser.add_argument('--client-id', required=True)
    parser.add_argument('--android-id', required=True)
    parser.add_argument('--model', default='Android')
    parser.add_argument('--package-id', default='35003001')
    parser.add_argument('--output-dir', default=str(DEFAULT_OUTPUT_DIR))
    parser.add_argument('--timeout', type=float, default=15)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        result = refresh_game_session(
            region_id=args.region_id,
            server_id=args.server_id,
            app_pst=args.app_pst,
            uid=args.uid,
            uname=args.uname,
            client_id=args.client_id,
            android_id=args.android_id,
            model=args.model,
            package_id=args.package_id,
            output_dir=pathlib.Path(args.output_dir),
            timeout=args.timeout,
        )
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': f'{type(exc).__name__}: {exc}'}, ensure_ascii=False))
        return 1
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
