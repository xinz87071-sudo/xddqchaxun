#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""37 渠道滑块验证码调试辅助。

只负责保存登录返回、提取滑块图片、调用 ddddocr 计算缺口距离；
不提交滑块验证，避免在没有抓清验证接口参数前污染登录链路。
"""

from __future__ import annotations

import base64
import json
import pathlib
import re
import time
from dataclasses import dataclass
from typing import Any, Mapping


SENSITIVE_KEYS = {'password', 'pwd', 'app_pst', 'token', 'openid', 'authorization', 'data'}
BACKGROUND_KEYWORDS = (
    'background',
    'bg',
    'back',
    'big',
    'captchaimg',
    'captcha_image',
    'image',
)
TARGET_KEYWORDS = (
    'target',
    'slider',
    'slide',
    'slice',
    'small',
    'jigsaw',
    'puzzle',
    'block',
    'front',
)
VERIFY_KEYWORDS = (
    'verify',
    'check',
    'validate',
    'captcha',
)


@dataclass(frozen=True)
class ImageCandidate:
    key_path: str
    value: str


@dataclass(frozen=True)
class SliderImageCandidates:
    background: list[ImageCandidate]
    target: list[ImageCandidate]
    verify_fields: dict[str, str]


def utc_stamp() -> str:
    return time.strftime('%Y%m%d_%H%M%S', time.gmtime())


def clean_text(value: Any) -> str:
    return '' if value is None else str(value).strip()


def redact(value: Any) -> Any:
    if isinstance(value, Mapping):
        return {
            str(key): '***' if str(key).lower() in SENSITIVE_KEYS and val else redact(val)
            for key, val in value.items()
        }
    if isinstance(value, list):
        return [redact(item) for item in value]
    return value


def parse_jsonish(value: Any) -> Any:
    if isinstance(value, str):
        text = value.strip()
        if text.startswith('{') or text.startswith('['):
            try:
                return json.loads(text)
            except json.JSONDecodeError:
                return value
    return value


def write_json(path: pathlib.Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2), encoding='utf-8')


def looks_like_image_reference(value: str) -> bool:
    text = value.strip()
    if text.startswith('data:image/'):
        return True
    if re.search(r'https?://', text, flags=re.I) and re.search(r'\.(png|jpe?g|webp|gif)(?:[?#].*)?$', text, flags=re.I):
        return True
    if len(text) > 80 and re.fullmatch(r'[A-Za-z0-9+/=_-]+', text):
        return True
    return False


def decode_inline_image(value: str) -> bytes | None:
    text = clean_text(value)
    if not text:
        return None
    if text.startswith('data:image/'):
        _, _, payload = text.partition(',')
        text = payload
    if not re.fullmatch(r'[A-Za-z0-9+/=_-]+', text):
        return None
    try:
        return base64.b64decode(text + '=' * (-len(text) % 4), validate=False)
    except Exception:
        return None


def walk_values(value: Any, prefix: str = ''):
    value = parse_jsonish(value)
    if isinstance(value, Mapping):
        for key, item in value.items():
            key_text = str(key)
            path = f'{prefix}.{key_text}' if prefix else key_text
            yield from walk_values(item, path)
    elif isinstance(value, list):
        for index, item in enumerate(value):
            path = f'{prefix}[{index}]' if prefix else f'[{index}]'
            yield from walk_values(item, path)
    else:
        yield prefix, value


def path_has_keyword(path: str, keywords: tuple[str, ...]) -> bool:
    low = path.lower()
    return any(keyword in low for keyword in keywords)


def extract_slider_images(response: Mapping[str, Any]) -> SliderImageCandidates:
    background: list[ImageCandidate] = []
    target: list[ImageCandidate] = []
    verify_fields: dict[str, str] = {}

    for path, raw in walk_values(response):
        text = clean_text(raw)
        if not text:
            continue
        lower_path = path.lower()
        if path_has_keyword(lower_path, VERIFY_KEYWORDS) and (
            'url' in lower_path
            or 'id' in lower_path
            or 'token' in lower_path
            or 'key' in lower_path
            or 'ticket' in lower_path
        ):
            verify_fields[path] = text
        if not looks_like_image_reference(text):
            continue
        candidate = ImageCandidate(path, text)
        if path_has_keyword(path, TARGET_KEYWORDS):
            target.append(candidate)
        elif path_has_keyword(path, BACKGROUND_KEYWORDS):
            background.append(candidate)

    return SliderImageCandidates(background=background, target=target, verify_fields=verify_fields)


def image_suffix(image_bytes: bytes) -> str:
    if image_bytes.startswith(b'\x89PNG\r\n\x1a\n'):
        return '.png'
    if image_bytes.startswith(b'\xff\xd8\xff'):
        return '.jpg'
    if image_bytes.startswith(b'RIFF') and image_bytes[8:12] == b'WEBP':
        return '.webp'
    if image_bytes.startswith(b'GIF8'):
        return '.gif'
    return '.bin'


def recognize_slider_offset(target_bytes: bytes, background_bytes: bytes, *, simple_target: bool = True) -> dict[str, Any]:
    try:
        import ddddocr  # type: ignore
    except Exception:
        return {
            'ok': False,
            'error': 'ddddocr_not_installed',
            'message': '缺少 ddddocr，请先运行：pip install ddddocr',
        }

    detector = ddddocr.DdddOcr(det=False, ocr=False, show_ad=False)
    result = detector.slide_match(target_bytes, background_bytes, simple_target=simple_target)
    target = result.get('target') if isinstance(result, Mapping) else None
    distance = target[0] if isinstance(target, (list, tuple)) and target else None
    return {
        'ok': distance is not None,
        'raw': result,
        'target': target,
        'distance': distance,
    }


def write_debug_artifacts(
    output_dir: pathlib.Path,
    *,
    request_form: Mapping[str, Any],
    response: Mapping[str, Any] | str,
    cookies: Mapping[str, str],
    images: Mapping[str, list[tuple[str, bytes]]],
    ocr_result: Mapping[str, Any] | None,
) -> pathlib.Path:
    output_dir.mkdir(parents=True, exist_ok=True)
    write_json(output_dir / 'request.redacted.json', redact(dict(request_form)))
    write_json(output_dir / 'cookies.json', dict(cookies))
    if isinstance(response, Mapping):
        write_json(output_dir / 'login_response.redacted.json', redact(response))
    else:
        (output_dir / 'login_response.raw.txt').write_text(response, encoding='utf-8')

    image_dir = output_dir / 'images'
    saved_images: dict[str, list[dict[str, str]]] = {'background': [], 'target': []}
    for group in ('background', 'target'):
        for index, (key_path, data) in enumerate(images.get(group, []), start=1):
            filename = f'{group}-{index:02d}{image_suffix(data)}'
            path = image_dir / filename
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            saved_images[group].append({'keyPath': key_path, 'path': str(path), 'bytes': str(len(data))})

    summary = {
        'ok': True,
        'createdAt': utc_stamp(),
        'outputDir': str(output_dir),
        'imageCount': {key: len(value) for key, value in saved_images.items()},
        'images': saved_images,
        'ocr': dict(ocr_result or {'ok': False, 'message': '未执行 OCR'}),
    }
    write_json(output_dir / 'summary.json', summary)
    return output_dir
