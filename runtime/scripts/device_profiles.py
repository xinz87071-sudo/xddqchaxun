#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""稳定虚拟 37 SDK 设备画像池。

原则：
  - 画像按账号固定生成/复用，不在每次请求时随机变化。
  - 只保存设备/SDK 上下文字段，不保存账号密码、app_pst 或游戏 token。
  - 可用当前 MuMu context 作为模板补齐版本、机型等稳定字段。
"""

from __future__ import annotations

import hashlib
import json
import pathlib
import time
import uuid
from typing import Any, Mapping

import channel_login
from runtime_paths import runtime_root


ROOT = runtime_root(__file__)
SECRETS_DIR = ROOT / 'secrets'
DEFAULT_DEVICE_PROFILES_PATH = SECRETS_DIR / 'device_profiles.private.json'


def clean_text(value: Any) -> str:
    return '' if value is None else str(value).strip()


def utc_now() -> str:
    return time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())


def stable_hex(seed: str, label: str, length: int) -> str:
    digest = hashlib.sha256(f'{label}:{seed}'.encode('utf-8')).hexdigest()
    while len(digest) < length:
        digest += hashlib.sha256(digest.encode('utf-8')).hexdigest()
    return digest[:length]


def stable_digits(seed: str, label: str, length: int) -> str:
    raw = stable_hex(seed, label, length * 2)
    digits = ''.join(str(int(ch, 16) % 10) for ch in raw)
    return digits[:length]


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


def load_device_profiles(path: pathlib.Path | str = DEFAULT_DEVICE_PROFILES_PATH) -> dict[str, dict[str, str]]:
    data = read_json(pathlib.Path(path), {})
    if isinstance(data, Mapping) and isinstance(data.get('profiles'), Mapping):
        return {
            clean_text(profile_id): channel_login.normalize_sdk_context(profile)
            for profile_id, profile in data['profiles'].items()
            if clean_text(profile_id) and isinstance(profile, Mapping)
        }
    if isinstance(data, Mapping):
        # 兼容直接以 {profile_id: profile} 保存的旧形态。
        return {
            clean_text(profile_id): channel_login.normalize_sdk_context(profile)
            for profile_id, profile in data.items()
            if clean_text(profile_id) and isinstance(profile, Mapping)
        }
    return {}


def save_device_profiles(
    profiles: Mapping[str, Mapping[str, Any]],
    path: pathlib.Path | str = DEFAULT_DEVICE_PROFILES_PATH,
) -> None:
    safe_profiles = {
        clean_text(profile_id): channel_login.redact_for_context_file(
            channel_login.normalize_sdk_context(profile),
        )
        for profile_id, profile in profiles.items()
        if clean_text(profile_id)
    }
    write_json(pathlib.Path(path), {
        'version': 1,
        'updatedAt': utc_now(),
        'profiles': dict(sorted(safe_profiles.items())),
    })


def default_profile_id(account_id: str) -> str:
    safe = ''.join(ch if ch.isalnum() or ch in '-_' else '-' for ch in clean_text(account_id)).strip('-_')
    return f'sdk-{safe or stable_hex(account_id, "profile", 12)}'


def profile_seed(account_id: str, account: str = '') -> str:
    return f'{clean_text(account_id)}:{clean_text(account)}'


def generate_virtual_sdk_profile(
    profile_id: str,
    *,
    seed: str,
    template: Mapping[str, Any] | None = None,
) -> dict[str, str]:
    base = channel_login.normalize_sdk_context(template or {})
    seed_text = clean_text(seed) or clean_text(profile_id)
    client_id = str(uuid.UUID(stable_hex(seed_text, 'client-id', 32)))
    android_id = stable_hex(seed_text, 'android-id', 16)
    device_code = f'GUID{stable_hex(seed_text, "device-code", 27)}'
    # 落在一个稳定、真实设备使用期内的 10 位秒级时间戳。
    activation_time = str(1700000000 + int(stable_hex(seed_text, 'activation-time', 8), 16) % 100000000)

    profile = {
        **base,
        'profile_id': clean_text(profile_id),
        'profile_kind': 'virtual-fixed',
        'client_id': client_id,
        'activation_code': client_id,
        'device_code': device_code,
        'img_equipment': device_code,
        'android_id': android_id,
        'ue_androidid': android_id,
        'androidid_md5': hashlib.md5(android_id.encode('utf-8')).hexdigest(),
        'activation_time': activation_time,
        # 兼容从 MuMu 缓存直接拿到的 SDK 字段名。
        'customUserId': client_id,
        'clientId': client_id,
        'gxid': device_code,
        'first_launch_time': activation_time,
        'created_at': utc_now(),
    }
    return channel_login.normalize_sdk_context(profile)


def ensure_device_profile(
    path: pathlib.Path | str,
    profile_id: str,
    *,
    seed: str,
    template: Mapping[str, Any] | None = None,
) -> dict[str, str]:
    profile_id = clean_text(profile_id)
    if not profile_id:
        raise ValueError('device_profile_id 不能为空')
    profiles = load_device_profiles(path)
    if profile_id in profiles:
        return profiles[profile_id]
    profile = generate_virtual_sdk_profile(profile_id, seed=seed, template=template)
    profiles[profile_id] = profile
    save_device_profiles(profiles, path)
    return profile
