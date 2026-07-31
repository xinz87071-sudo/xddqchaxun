#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""自动在当前 MuMu 登录指定账号，然后复用现有跨区采集流程。

敏感边界：
- 账号密码只从 secrets/cross_accounts.private.csv 读取。
- stdout/job JSON 使用 redact()，不回显 password/token/app_pst/openId。
- 采集成功后的 token 保存逻辑仍由 collect_cross_region.py 负责。
"""

from __future__ import annotations

import argparse
import json
import pathlib
import re
import sys
import time
import xml.etree.ElementTree as ET
from typing import Any


ROOT = pathlib.Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from scripts import collect_cross_region  # noqa: E402
from scripts.capture_mumu_login_material import (  # noqa: E402
    PACKAGE_NAME,
    adb_shell,
    discover_adb,
    discover_serial,
)
from scripts.refresh_login_material_from_credentials import read_private_rows  # noqa: E402


PRIVATE_CSV = ROOT / 'secrets' / 'cross_accounts.private.csv'
AUTOMATION_CONFIG = ROOT / 'secrets' / 'mumu_login_automation.local.json'
SENSITIVE_KEYS = {'password', 'pwd', 'token', 'app_pst', 'openid', 'authorization', 'data'}
CLEAR_KEYEVENT_REPEATS = 60


def redact(value: Any) -> str:
    def clean(item: Any) -> Any:
        if isinstance(item, dict):
            return {
                str(key): '***' if str(key).lower() in SENSITIVE_KEYS else clean(val)
                for key, val in item.items()
            }
        if isinstance(item, list):
            return [clean(child) for child in item]
        return item

    return json.dumps(clean(value), ensure_ascii=False, sort_keys=True)


def read_private_credentials(csv_path: pathlib.Path, region_id: int) -> dict[str, str]:
    for row in read_private_rows(csv_path):
        if str(row.get('region_id') or '') == str(region_id):
            account = (row.get('account') or '').strip()
            password = (row.get('password') or '').strip()
            if not account or not password:
                raise RuntimeError(f'{region_id} 私密账号或密码为空')
            return {'account': account, 'password': password}
    raise RuntimeError(f'私密 CSV 未找到 region {region_id}')


def escape_adb_text(value: str) -> str:
    escaped = []
    for char in value:
        if char == ' ':
            escaped.append('%s')
        elif char in '\\&|;<>()$`"\'!*[]{}':
            escaped.append('\\' + char)
        else:
            escaped.append(char)
    return ''.join(escaped)


def read_json(path: pathlib.Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except (FileNotFoundError, json.JSONDecodeError):
        return fallback


def load_login_config() -> dict[str, Any]:
    data = read_json(AUTOMATION_CONFIG, {})
    return data if isinstance(data, dict) else {}


def node_bounds(node: ET.Element) -> tuple[int, int] | None:
    bounds = node.attrib.get('bounds', '')
    match = re.match(r'\[(\d+),(\d+)]\[(\d+),(\d+)]', bounds)
    if not match:
        return None
    x1, y1, x2, y2 = [int(part) for part in match.groups()]
    return ((x1 + x2) // 2, (y1 + y2) // 2)


def dump_ui(adb: pathlib.Path, serial: str) -> str:
    adb_shell(adb, serial, 'uiautomator dump /sdcard/window.xml >/dev/null 2>&1', timeout=20)
    return adb_shell(adb, serial, 'cat /sdcard/window.xml 2>/dev/null', timeout=20)


def find_login_controls(xml_text: str) -> dict[str, tuple[int, int] | None]:
    controls: dict[str, tuple[int, int] | None] = {
        'account': None,
        'password': None,
        'accountClear': None,
        'passwordClear': None,
        'agreement': None,
        'login': None,
        'switchAccount': None,
        'accountLogin': None,
    }
    if not xml_text.strip().startswith('<?xml'):
        return controls
    try:
        root = ET.fromstring(xml_text)
    except ET.ParseError:
        return controls

    is_phone_verification_page = False
    for node in root.iter('node'):
        text = (node.attrib.get('text') or node.attrib.get('content-desc') or '').strip()
        resource_id = (node.attrib.get('resource-id') or '').lower()
        if '手机验证登录' in text or resource_id.endswith('/et_common_id_number') or resource_id.endswith('/et_common_code'):
            is_phone_verification_page = True
            break

    edit_nodes = [
        node for node in root.iter('node')
        if node.attrib.get('class') == 'android.widget.EditText' and node_bounds(node)
    ]
    for node in edit_nodes:
        resource_id = (node.attrib.get('resource-id') or '').lower()
        point = node_bounds(node)
        if 'password' in resource_id:
            controls['password'] = point
        elif 'account' in resource_id:
            controls['account'] = point
    if not is_phone_verification_page and not controls['account'] and edit_nodes:
        controls['account'] = node_bounds(edit_nodes[0])
    if not is_phone_verification_page and not controls['password'] and len(edit_nodes) > 1:
        controls['password'] = node_bounds(edit_nodes[1])

    for node in root.iter('node'):
        resource_id = (node.attrib.get('resource-id') or '').lower()
        point = node_bounds(node)
        if not point:
            continue
        if 'account_clean' in resource_id:
            controls['accountClear'] = point
        elif 'password_clean' in resource_id:
            controls['passwordClear'] = point
        elif resource_id.endswith('/btn_common_check') or 'common_check' in resource_id:
            controls['agreement'] = point

        text = (node.attrib.get('text') or node.attrib.get('content-desc') or '').strip()
        if not controls['switchAccount'] and any(marker in text for marker in ('切换账号', '更换账号', '换账号')):
            controls['switchAccount'] = point
        if not controls['accountLogin'] and any(marker in text for marker in ('账号登录', '帐号登录', '密码登录')):
            controls['accountLogin'] = point
        if text in {'登录', '登 录'} or resource_id.endswith('/login') or text.lower() in {'login', 'sign in'}:
            controls['login'] = node_bounds(node)
    return controls


def tap(adb: pathlib.Path, serial: str, point: tuple[int, int]) -> None:
    adb_shell(adb, serial, f'input tap {point[0]} {point[1]}', timeout=10)


def input_text(adb: pathlib.Path, serial: str, text: str) -> None:
    adb_shell(adb, serial, f'input text {escape_adb_text(text)}', timeout=10)


def configured_point(config: dict[str, Any], key: str) -> tuple[int, int] | None:
    value = config.get(key)
    if (
        isinstance(value, list)
        and len(value) == 2
        and all(isinstance(part, int) for part in value)
    ):
        return (value[0], value[1])
    return None


def configured_point_any(config: dict[str, Any], keys: tuple[str, ...]) -> tuple[int, int] | None:
    for key in keys:
        point = configured_point(config, key)
        if point:
            return point
    return None


def wait_from_config(config: dict[str, Any], key: str, default: float) -> float:
    value = config.get(key)
    try:
        parsed = float(value)
    except (TypeError, ValueError):
        return default
    return max(0.0, parsed)


def wait_attempts(config: dict[str, Any], timeout_key: str, default_timeout: float) -> tuple[int, float]:
    interval = wait_from_config(config, 'pollIntervalSeconds', 1.0)
    timeout = wait_from_config(config, timeout_key, default_timeout)
    if timeout <= 0:
        return 1, interval
    return max(1, int(timeout / max(interval, 0.1)) + 1), interval


def controls_show_login_surface(controls: dict[str, tuple[int, int] | None]) -> bool:
    return bool(
        (controls.get('account') and controls.get('password'))
        or controls.get('switchAccount')
        or controls.get('accountLogin')
    )


def wait_for_login_surface(
    adb: pathlib.Path,
    serial: str,
    config: dict[str, Any],
) -> dict[str, tuple[int, int] | None]:
    attempts, interval = wait_attempts(config, 'waitForLoginSurfaceSeconds', 35.0)
    controls = find_login_controls('')
    for index in range(attempts):
        controls = find_login_controls(dump_ui(adb, serial))
        if controls_show_login_surface(controls):
            return controls
        if index < attempts - 1 and interval:
            time.sleep(interval)
    return controls


def wait_for_account_fields(
    adb: pathlib.Path,
    serial: str,
    config: dict[str, Any],
) -> dict[str, tuple[int, int] | None]:
    attempts, interval = wait_attempts(config, 'waitForInputSeconds', 8.0)
    controls = find_login_controls('')
    for index in range(attempts):
        controls = find_login_controls(dump_ui(adb, serial))
        if controls.get('account') and controls.get('password'):
            return controls
        if index < attempts - 1 and interval:
            time.sleep(interval)
    return controls


def stop_game_process(adb: pathlib.Path, serial: str) -> None:
    adb_shell(adb, serial, f'am force-stop {PACKAGE_NAME}', timeout=15)


def stop_current_game_process(adb_path = '', serial = '') -> None:
    adb = discover_adb(str(adb_path or ''))
    serial_id = discover_serial(adb, str(serial or ''))
    stop_game_process(adb, serial_id)


def clear_input_field(
    adb: pathlib.Path,
    serial: str,
    field_point: tuple[int, int],
    clear_point: tuple[int, int] | None = None,
) -> None:
    tap(adb, serial, field_point)
    if clear_point:
        tap(adb, serial, clear_point)
        return
    adb_shell(adb, serial, 'input keyevent 123', timeout=10)
    adb_shell(
        adb,
        serial,
        f'for i in $(seq 1 {CLEAR_KEYEVENT_REPEATS}); do input keyevent 67; done',
        timeout=20,
    )


def tap_optional(
    adb: pathlib.Path,
    serial: str,
    point: tuple[int, int] | None,
    wait_seconds: float,
) -> bool:
    if not point:
        return False
    tap(adb, serial, point)
    if wait_seconds:
        time.sleep(wait_seconds)
    return True


def current_focus(adb: pathlib.Path, serial: str) -> str:
    return adb_shell(adb, serial, 'dumpsys window | grep -E "mCurrentFocus|mFocusedApp"', timeout=10)


def describe_login_blocker(focus_text: str, xml_text: str) -> str:
    if 'IdentifyCodeWebViewActivity' in focus_text or 'web_view_identify_code' in xml_text:
        return '账号登录触发反刷验证页，需要先在 MuMu 里手动完成验证后再采集'
    if 'SDKLoginActivity' in focus_text:
        controls = find_login_controls(xml_text)
        if controls.get('account') and controls.get('password'):
            return '账号登录后仍停留在账号登录页，请检查密码是否正确、协议是否已勾选或是否有登录提示'
        if controls.get('accountLogin'):
            return '账号登录后仍停留在手机验证/登录选择页，未进入游戏'
    return ''


def auto_login(account: str, password: str, *, adb_path = '', serial = '', wait_seconds = 25) -> dict[str, Any]:
    adb = discover_adb(str(adb_path or ''))
    serial_id = discover_serial(adb, str(serial or ''))
    config = load_login_config()
    step_wait = wait_from_config(config, 'waitBetweenStepsSeconds', 1.0)

    stop_game_process(adb, serial_id)
    adb_shell(adb, serial_id, 'logcat -c >/dev/null 2>&1', timeout=15)
    adb_shell(adb, serial_id, f'monkey -p {PACKAGE_NAME} 1 >/dev/null 2>&1', timeout=15)
    time.sleep(wait_from_config(config, 'waitAfterLaunchSeconds', 2.0))

    controls = wait_for_login_surface(adb, serial_id, config)
    used_switch_account = False
    used_account_login_switch = False
    if not controls['account'] or not controls['password']:
        used_switch_account = tap_optional(
            adb,
            serial_id,
            controls['switchAccount'] or configured_point_any(config, ('switchAccountTap', 'switchTap')),
            step_wait,
        )
        if used_switch_account:
            controls = wait_for_login_surface(adb, serial_id, config)
    if not controls['account'] or not controls['password']:
        used_account_login_switch = tap_optional(
            adb,
            serial_id,
            controls['accountLogin'] or configured_point_any(
                config,
                ('accountLoginTap', 'accountPasswordLoginTap', 'switchToAccountLoginTap', 'phoneToAccountLoginTap'),
            ),
            step_wait,
        )
        if used_account_login_switch:
            controls = wait_for_account_fields(adb, serial_id, config)

    account_point = controls['account'] or configured_point(config, 'accountTap')
    password_point = controls['password'] or configured_point(config, 'passwordTap')
    account_clear_point = controls['accountClear'] or configured_point(config, 'accountClearTap')
    password_clear_point = controls['passwordClear'] or configured_point(config, 'passwordClearTap')
    agreement_point = controls['agreement'] or configured_point(config, 'agreementTap')
    login_point = controls['login'] or configured_point(config, 'loginTap')
    if not account_point or not password_point:
        raise RuntimeError(
            '未定位到 MuMu 登录输入框；请确认游戏启动后能看到“切换账号/账号登录”，'
            '或在 mumu_login_automation.local.json 配置 switchAccountTap/accountLoginTap/accountTap/passwordTap/loginTap 坐标'
        )

    clear_input_field(adb, serial_id, account_point, account_clear_point)
    input_text(adb, serial_id, account)
    clear_input_field(adb, serial_id, password_point, password_clear_point)
    input_text(adb, serial_id, password)
    if config.get('tapAgreement', True) is not False:
        tap_optional(adb, serial_id, agreement_point, step_wait)
    if login_point:
        tap(adb, serial_id, login_point)
    else:
        adb_shell(adb, serial_id, 'input keyevent 66', timeout=10)
    time.sleep(int(config.get('waitAfterLoginSeconds') or wait_seconds))
    blocker = describe_login_blocker(current_focus(adb, serial_id), dump_ui(adb, serial_id))
    if blocker:
        raise RuntimeError(blocker)
    return {
        'adbSerial': serial_id,
        'usedUiAutomator': bool(controls['account'] and controls['password']),
        'usedCoordinateFallback': bool((not controls['account'] or not controls['password']) and account_point and password_point),
        'usedSwitchAccount': used_switch_account,
        'usedAccountLoginSwitch': used_account_login_switch,
    }


def account_region(account_id: str) -> int:
    accounts = collect_cross_region.load_accounts()
    account = next((item for item in accounts if item.get('id') == account_id), None)
    if not account:
        raise RuntimeError('未找到跨区账号')
    region_id = int(account.get('regionId') or 0)
    if not region_id:
        raise RuntimeError('跨区账号缺少 regionId')
    return region_id


def write_failed_job(account_id: str, job_id: str, region_id: int, message: str) -> dict[str, Any]:
    job = {
        'id': job_id,
        'accountId': account_id,
        'regionId': region_id,
        'status': 'failed',
        'createdAt': collect_cross_region.now_iso(),
        'finishedAt': collect_cross_region.now_iso(),
        'message': message[:240],
    }
    collect_cross_region.write_job(job_id, job)
    accounts = collect_cross_region.load_accounts()
    account = next((item for item in accounts if item.get('id') == account_id), None)
    if account:
        collect_cross_region.save_account(
            collect_cross_region.apply_job_result(account, ok=False, error=message[:240]),
        )
    return job


def login_and_collect(account_id: str, job_id: str = '', adb_path = '', serial = '') -> dict[str, Any]:
    job_id = job_id or collect_cross_region.uuid.uuid4().hex
    region_id = account_region(account_id)
    login_info: dict[str, Any] = {}
    collect_cross_region.write_job(job_id, {
        'id': job_id,
        'accountId': account_id,
        'regionId': region_id,
        'status': 'running',
        'createdAt': collect_cross_region.now_iso(),
        'finishedAt': None,
        'message': '正在登录 MuMu',
    })
    try:
        cred = read_private_credentials(PRIVATE_CSV, region_id)
        login_info = auto_login(cred['account'], cred['password'], adb_path=adb_path, serial=serial)
        collect_cross_region.write_job(job_id, {
            'id': job_id,
            'accountId': account_id,
            'regionId': region_id,
            'status': 'running',
            'createdAt': collect_cross_region.now_iso(),
            'finishedAt': None,
            'message': 'MuMu 登录完成，正在采集跨服数据',
            'login': json.loads(redact(login_info)),
        })
        return collect_cross_region.collect(account_id, job_id)
    except Exception as exc:
        return write_failed_job(account_id, job_id, region_id, str(exc).replace('\n', ' '))
    finally:
        try:
            stop_current_game_process(adb_path, serial or str(login_info.get('adbSerial') or ''))
        except Exception:
            pass


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Login MuMu account and collect one cross-region')
    parser.add_argument('--account-id', required=True)
    parser.add_argument('--job-id', default='')
    parser.add_argument('--adb', default='')
    parser.add_argument('--serial', default='')
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    job = login_and_collect(args.account_id, args.job_id, args.adb, args.serial)
    print(redact(job))
    return 0 if job.get('status') == 'success' else 1


if __name__ == '__main__':
    raise SystemExit(main())
