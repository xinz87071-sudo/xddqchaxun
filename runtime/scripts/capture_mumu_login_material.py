#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从已登录的 MuMu 寻道大千实例生成可复用的 player/login 登录材料。

仅在本机保存 token；stdout 和 masked 输出都不会回显 token、SDK app_pst 或 openId。
"""

from __future__ import annotations

import argparse
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass
from typing import Any, Callable, TextIO


ROOT = pathlib.Path(__file__).resolve().parents[1]
SECRETS_DIR = ROOT / 'secrets' / 'login_materials'
OUTPUT_DIR = ROOT / 'outputs' / 'login_captures'
PACKAGE_NAME = 'com.global.xddq.t3p'
PREF_PATH = f'/data/data/{PACKAGE_NAME}/shared_prefs/SQH5SDK.DATA.xml'
ADB_CANDIDATES = (
    pathlib.Path(r'C:\Program Files\Netease\MuMuPlayer\nx_device\15.0\shell\adb.exe'),
    pathlib.Path(r'C:\Program Files\Netease\MuMuPlayer\nx_main\adb.exe'),
)
ADB_PORT_CANDIDATES = (16384, 16452, 16453)
SENSITIVE_KEYS = {'token', 'app_pst', 'openid', 'password', 'pwd', 'authorization', 'data'}
PROGRESS_MARKER = '__XDDQ_PROGRESS__'
CAPTURE_STEPS = (
    '定位 ADB',
    '连接 MuMu',
    '读取 SDK 缓存',
    '读取 logcat',
    '解析登录缓存',
    '识别当前 serverId',
    '请求 player/login',
    '写入登录材料',
)
SECRET_ASSIGN_RE = re.compile(
    r'(?i)\b(token|password|pwd|app_pst|openid|authorization|data)\s*=\s*([^\s&]+)'
)


@dataclass(frozen=True)
class CaptureResult:
    login_material_path: pathlib.Path
    masked_path: pathlib.Path
    player_id: int
    server_id: int
    ws_address: str


def utc_now() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def local_stamp() -> str:
    return time.strftime('%Y%m%d_%H%M%S')


def sanitize_progress_message(message: object) -> str:
    text = str(message).replace('\r', ' ').replace('\n', ' ').strip()
    text = re.sub(r'\s+', ' ', text)
    return SECRET_ASSIGN_RE.sub(lambda m: f'{m.group(1)}=***', text)


def format_progress_line(current: int, total: int, message: str) -> str:
    safe_total = max(1, int(total))
    safe_current = min(max(0, int(current)), safe_total)
    payload = {
        'current': safe_current,
        'total': safe_total,
        'percent': round(safe_current * 100 / safe_total),
        'message': sanitize_progress_message(message),
    }
    return f'{PROGRESS_MARKER} {json.dumps(payload, ensure_ascii=False, separators=(",", ":"))}'


def emit_progress(current: int, total: int, message: str, stream: TextIO = sys.stderr) -> None:
    print(format_progress_line(current, total, message), file=stream, flush=True)


def build_login_request(
    app_pst: str,
    uid: str,
    uname: str,
    client_id: str,
    android_id: str,
    model: str,
    package_id: str,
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


def normalize_login_response(response: dict[str, Any]) -> dict[str, Any]:
    required = ('playerId', 'token', 'wsAddress')
    if response.get('ret') != 0 or not all(response.get(key) for key in required):
        raise ValueError('player/login 未返回完整登录材料')
    return {
        key: response.get(key)
        for key in (
            'ret', 'playerId', 'token', 'wsAddress', 'openId', 'nickName',
            'roleId', 'realmsId', 'createPlayer', 'white', 'forbiddenEndTime',
        )
    }


def mask_value(value: Any) -> str:
    text = '' if value is None else str(value)
    if not text:
        return ''
    return '***'


def redact(value: Any) -> str:
    def clean(item: Any) -> Any:
        if isinstance(item, dict):
            return {
                str(key): mask_value(val) if str(key).lower() in SENSITIVE_KEYS else clean(val)
                for key, val in item.items()
            }
        if isinstance(item, list):
            return [clean(child) for child in item]
        return item

    return json.dumps(clean(value), ensure_ascii=False, sort_keys=True)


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


def build_adb_shell_args(serial: str, command: str) -> list[str]:
    return ['-s', serial, 'shell', command]


def adb_shell(adb: pathlib.Path, serial: str, command: str, timeout: float = 30) -> str:
    return run_adb(adb, build_adb_shell_args(serial, command), timeout=timeout)


def read_preferences(adb: pathlib.Path, serial: str) -> dict[str, str]:
    raw = adb_shell(adb, serial, f'cat {PREF_PATH} 2>/dev/null')
    if not raw.startswith('<?xml'):
        raw = adb_shell(adb, serial, f'su -c "cat {PREF_PATH}" 2>/dev/null')
    if not raw.startswith('<?xml'):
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


def extract_sdk_payload(logcat: str) -> dict[str, str]:
    payloads: list[dict[str, Any]] = []
    for line in logcat.splitlines():
        marker = line.find('{"code":')
        if marker < 0 or '"data"' not in line:
            continue
        try:
            outer = json.loads(line[marker:])
            data = outer.get('data')
            if isinstance(data, str):
                inner = json.loads(data)
                if isinstance(inner, dict) and inner.get('token') and inner.get('uid'):
                    payloads.append(inner)
        except (json.JSONDecodeError, TypeError):
            continue
    if not payloads:
        return {}
    candidate = payloads[-1]
    return {
        'app_pst': str(candidate.get('token', '')),
        'uid': str(candidate.get('uid', '')),
        'uname': str(candidate.get('uname', '')),
        'client_id': str(candidate.get('clientId', '')),
    }


def extract_server_id(logcat: str, preferences: dict[str, str], explicit: int = 0) -> int:
    if explicit:
        return explicit
    for key in ('lastServerId', 'serverId', 'curSelectServer'):
        value = preferences.get(key, '')
        match = re.search(r'\d{6,7}(?!\d)', value)
        if match:
            return int(match.group())
    hits = re.findall(r'"serverId"\s*:\s*"?(\d{6,7})(?!\d)', logcat)
    if hits:
        return int(hits[-1])
    raise RuntimeError('未能从当前登录缓存或 logcat 识别 serverId；可用 --server-id 指定')


def post_player_login(server_id: int, payload: dict[str, Any], timeout: float = 15) -> dict[str, Any]:
    url = f'https://proxy-xddq.hdnd01.com/s{server_id}_http/player/login'
    body = json.dumps(payload, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    request = urllib.request.Request(url, data=body, method='POST')
    request.add_header('Content-Type', 'application/json')
    request.add_header('Accept', '*/*')
    request.add_header('User-Agent', 'Mozilla/5.0 (Linux; Android 15; SM-A156E)')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            text = response.read().decode('utf-8', 'ignore')
    except urllib.error.HTTPError as exc:
        text = exc.read().decode('utf-8', 'ignore')
        raise RuntimeError(f'player/login HTTP {exc.code}: {text[:160]}') from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f'player/login 网络错误：{exc.reason}') from exc
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError as exc:
        raise RuntimeError('player/login 返回非 JSON') from exc
    if not isinstance(parsed, dict):
        raise RuntimeError('player/login 返回结构异常')
    return parsed


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_suffix(path.suffix + '.tmp')
    temp.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')
    temp.replace(path)


def capture(
    args: argparse.Namespace,
    progress: Callable[[int, int, str], None] | None = None,
) -> CaptureResult:
    def step(index: int, message: str) -> None:
        if progress:
            progress(index, len(CAPTURE_STEPS), message)

    step(1, CAPTURE_STEPS[0])
    adb = discover_adb(args.adb)
    step(2, CAPTURE_STEPS[1])
    serial = discover_serial(adb, args.serial)
    step(3, CAPTURE_STEPS[2])
    preferences = read_preferences(adb, serial)
    step(4, CAPTURE_STEPS[3])
    logcat = adb_shell(adb, serial, 'logcat -d -v time -t 30000', timeout=45)
    step(5, CAPTURE_STEPS[4])
    sdk = extract_sdk_payload(logcat)
    app_pst = sdk.get('app_pst') or preferences.get('app_pst', '')
    client_id = sdk.get('client_id') or preferences.get('customUserId', '')
    uid = args.uid or sdk.get('uid', '')
    uname = args.uname or sdk.get('uname', '') or preferences.get('login_account', '')
    if not all((app_pst, client_id, uid, uname)):
        raise RuntimeError('未找到完整 SDK 登录缓存；请在 MuMu 内重新登录后重试')

    step(6, CAPTURE_STEPS[5])
    server_id = extract_server_id(logcat, preferences, args.server_id)
    android_id = adb_shell(adb, serial, 'settings get secure android_id') or 'unknown'
    model = adb_shell(adb, serial, 'getprop ro.product.model') or 'Android'
    request_payload = build_login_request(app_pst, uid, uname, client_id, android_id, model, args.package_id)
    step(7, CAPTURE_STEPS[6])
    parsed = normalize_login_response(post_player_login(server_id, request_payload, args.timeout))

    step(8, CAPTURE_STEPS[7])
    stamp = local_stamp()
    player_id = int(parsed['playerId'])
    secret_path = SECRETS_DIR / f'{args.region_id}-{player_id}-{stamp}.secrets.json'
    masked_path = OUTPUT_DIR / f'{args.region_id}-{stamp}.masked.txt'
    artifact = {
        'capturedAt': utc_now(),
        'source': 'mumu-current-login',
        'regionId': args.region_id,
        'serverId': server_id,
        'results': [{'parsed': parsed}],
    }
    write_json(secret_path, artifact)
    masked_path.parent.mkdir(parents=True, exist_ok=True)
    masked_path.write_text(
        '\n'.join((
            f'capturedAt={artifact["capturedAt"]}',
            f'regionId={args.region_id}',
            f'adbSerial={serial}',
            f'serverId={server_id}',
            f'playerId={player_id}',
            f'wsAddress={parsed["wsAddress"]}',
            f'token={mask_value(parsed["token"])}',
            f'login={redact(parsed)}',
        )),
        encoding='utf-8',
    )
    return CaptureResult(secret_path, masked_path, player_id, server_id, str(parsed['wsAddress']))


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Capture current MuMu XDDQ player/login material')
    parser.add_argument('--region-id', type=int, required=True)
    parser.add_argument('--adb', default='')
    parser.add_argument('--serial', default='')
    parser.add_argument('--server-id', type=int, default=0)
    parser.add_argument('--uid', default='')
    parser.add_argument('--uname', default='')
    parser.add_argument('--package-id', default='35003001')
    parser.add_argument('--timeout', type=float, default=15)
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    try:
        result = capture(args, progress=emit_progress)
    except Exception as exc:
        print(f'[ERR] {type(exc).__name__}: {exc}', file=sys.stderr)
        return 1
    print(json.dumps({
        'ok': True,
        'regionId': args.region_id,
        'serverId': result.server_id,
        'playerId': result.player_id,
        'loginMaterialPath': str(result.login_material_path),
        'maskedPath': str(result.masked_path),
    }, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
