#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""触发一次 37 渠道登录并保存滑块验证码调试材料。

用法示例：
  python scripts/debug_slider_captcha.py --account-id cross-363
  python scripts/debug_slider_captcha.py --region-id 363
  python scripts/debug_slider_captcha.py --account 账号 --password 密码

输出：
  outputs/captcha_debug/<account_id或账号>-YYYYMMDD_HHMMSS/
    request.redacted.json
    login_response.redacted.json / login_response.raw.txt
    cookies.json
    extracted_fields.json
    images/background-01.*
    images/target-01.*
    summary.json
"""

from __future__ import annotations

import argparse
import http.cookiejar
import json
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Mapping

import channel_login
from refresh_login_material_from_credentials import PRIVATE_CSV, read_private_rows, to_int
from slider_captcha_debug import (
    clean_text,
    decode_inline_image,
    extract_slider_images,
    recognize_slider_offset,
    utc_stamp,
    write_debug_artifacts,
    write_json,
)


ROOT = pathlib.Path(__file__).resolve().parents[1]
DEFAULT_OUTPUT_DIR = ROOT / 'outputs' / 'captcha_debug'
USER_AGENT = 'Mozilla/5.0 (Linux; Android 15; SM-A156E)'


def safe_name(value: str) -> str:
    text = clean_text(value) or 'captcha'
    return ''.join(ch if ch.isalnum() or ch in '-_.' else '_' for ch in text)[:80]


def parse_json_response(text: str) -> Mapping[str, Any] | None:
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        return None
    return parsed if isinstance(parsed, Mapping) else None


def find_private_credential(args: argparse.Namespace) -> tuple[str, str, str]:
    rows = read_private_rows(pathlib.Path(args.private_csv))
    target_account_id = clean_text(args.account_id)
    target_region_id = to_int(args.region_id)
    for row in rows:
        row_account_id = clean_text(row.get('account_id'))
        row_region_id = to_int(row.get('region_id'))
        if target_account_id and row_account_id != target_account_id:
            continue
        if target_region_id and row_region_id != target_region_id:
            continue
        account = clean_text(row.get('account'))
        password = clean_text(row.get('password'))
        if not account or not password:
            raise RuntimeError(f'{row_account_id or row_region_id} 账号或密码为空')
        return row_account_id or f'cross-{row_region_id}', account, password
    if target_account_id:
        raise RuntimeError(f'私密 CSV 未找到 account_id={target_account_id}')
    if target_region_id:
        raise RuntimeError(f'私密 CSV 未找到 region_id={target_region_id}')
    raise RuntimeError('请提供 --account-id、--region-id，或直接提供 --account/--password')


def resolve_credentials(args: argparse.Namespace) -> tuple[str, str, str]:
    account = clean_text(args.account)
    password = clean_text(args.password)
    if account or password:
        if not account or not password:
            raise RuntimeError('--account 和 --password 必须同时提供')
        return safe_name(account), account, password
    return find_private_credential(args)


def add_common_headers(request: urllib.request.Request) -> None:
    request.add_header('Content-Type', 'application/x-www-form-urlencoded')
    request.add_header('Accept', 'application/json, text/plain, */*')
    request.add_header('User-Agent', USER_AGENT)
    request.add_header('Referer', 'https://mysdk.37.com/')


def post_login_capture(
    form: Mapping[str, str],
    *,
    timeout: float,
    url: str = channel_login.LOGIN_URL,
) -> tuple[str, int, dict[str, str], dict[str, str], urllib.request.OpenerDirector]:
    body = urllib.parse.urlencode(dict(form)).encode('utf-8')
    cookie_jar = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(
        urllib.request.HTTPCookieProcessor(cookie_jar),
        urllib.request.ProxyHandler({}),
    )
    request = urllib.request.Request(url, data=body, method='POST')
    add_common_headers(request)
    status = 0
    headers: dict[str, str] = {}
    try:
        with opener.open(request, timeout=timeout) as response:
            status = int(getattr(response, 'status', 200))
            headers = {key: value for key, value in response.headers.items()}
            text = response.read().decode('utf-8', 'ignore')
    except urllib.error.HTTPError as exc:
        status = exc.code
        headers = {key: value for key, value in exc.headers.items()}
        text = exc.read().decode('utf-8', 'ignore')
    cookies = {cookie.name: cookie.value for cookie in cookie_jar}
    return text, status, headers, cookies, opener


def fetch_image_reference(
    value: str,
    *,
    opener: urllib.request.OpenerDirector,
    timeout: float,
    base_url: str = channel_login.LOGIN_URL,
) -> bytes | None:
    inline = decode_inline_image(value)
    if inline:
        return inline
    text = clean_text(value)
    if not text:
        return None
    url = urllib.parse.urljoin(base_url, text)
    if not re_url_like(url):
        return None
    request = urllib.request.Request(url, method='GET')
    request.add_header('User-Agent', USER_AGENT)
    request.add_header('Referer', 'https://mysdk.37.com/')
    try:
        with opener.open(request, timeout=timeout) as response:
            return response.read()
    except Exception:
        return None


def re_url_like(value: str) -> bool:
    return bool(urllib.parse.urlparse(value).scheme in {'http', 'https'})


def collect_image_bytes(
    found,
    *,
    opener: urllib.request.OpenerDirector,
    timeout: float,
) -> dict[str, list[tuple[str, bytes]]]:
    images: dict[str, list[tuple[str, bytes]]] = {'background': [], 'target': []}
    for group, candidates in (('background', found.background), ('target', found.target)):
        for candidate in candidates:
            data = fetch_image_reference(candidate.value, opener=opener, timeout=timeout)
            if data:
                images[group].append((candidate.key_path, data))
    return images


def build_output_dir(base: pathlib.Path, label: str) -> pathlib.Path:
    return pathlib.Path(base) / f'{safe_name(label)}-{utc_stamp()}'


def run_debug(args: argparse.Namespace) -> dict[str, Any]:
    label, account, password = resolve_credentials(args)
    context = channel_login.load_sdk_context(
        pathlib.Path(args.context_json),
        allow_mumu=not args.no_mumu_context,
        adb=args.adb,
        serial=args.serial,
    )
    form = channel_login.build_channel_login_form(
        account=account,
        password=password,
        sdk_context=context,
    )
    text, status, headers, cookies, opener = post_login_capture(form, timeout=args.timeout)
    parsed = parse_json_response(text)
    response_for_extract: Mapping[str, Any] = parsed or {'rawText': text}
    found = extract_slider_images(response_for_extract)
    images = collect_image_bytes(found, opener=opener, timeout=args.timeout)

    ocr_result: dict[str, Any] = {'ok': False, 'message': '未找到背景图和滑块图，未执行 OCR'}
    if images['background'] and images['target']:
        ocr_result = recognize_slider_offset(
            images['target'][0][1],
            images['background'][0][1],
            simple_target=not args.full_target,
        )

    out_dir = build_output_dir(pathlib.Path(args.output_dir), label)
    write_debug_artifacts(
        out_dir,
        request_form=form,
        response=parsed or text,
        cookies=cookies,
        images=images,
        ocr_result=ocr_result,
    )
    write_json(out_dir / 'http_meta.json', {
        'status': status,
        'headers': headers,
    })
    write_json(out_dir / 'extracted_fields.json', {
        'background': [{'keyPath': item.key_path, 'value': item.value} for item in found.background],
        'target': [{'keyPath': item.key_path, 'value': item.value} for item in found.target],
        'verifyFields': found.verify_fields,
    })
    return {
        'ok': True,
        'outputDir': str(out_dir),
        'httpStatus': status,
        'hasJson': parsed is not None,
        'backgroundCandidates': len(found.background),
        'targetCandidates': len(found.target),
        'savedBackgroundImages': len(images['background']),
        'savedTargetImages': len(images['target']),
        'verifyFieldCount': len(found.verify_fields),
        'ocr': ocr_result,
    }


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Debug 37 SDK slider captcha payload')
    parser.add_argument('--account-id', default='', help='从私密 CSV 按 account_id 取账号密码')
    parser.add_argument('--region-id', default='', help='从私密 CSV 按 region_id 取账号密码')
    parser.add_argument('--account', default='', help='直接指定账号')
    parser.add_argument('--password', default='', help='直接指定密码')
    parser.add_argument('--private-csv', default=str(PRIVATE_CSV))
    parser.add_argument('--context-json', default=str(channel_login.DEFAULT_CONTEXT_PATH))
    parser.add_argument('--output-dir', default=str(DEFAULT_OUTPUT_DIR))
    parser.add_argument('--timeout', type=float, default=20)
    parser.add_argument('--adb', default='')
    parser.add_argument('--serial', default='')
    parser.add_argument('--no-mumu-context', action='store_true')
    parser.add_argument('--full-target', action='store_true', help='传给 ddddocr.slide_match(simple_target=False)')
    return parser.parse_args()


def main() -> int:
    try:
        result = run_debug(parse_args())
    except Exception as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}, ensure_ascii=False))
        return 1
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
