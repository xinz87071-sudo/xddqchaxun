#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Private, stable outbound-network profile configuration for login refreshes."""

from __future__ import annotations

from dataclasses import dataclass
import json
import os
import pathlib
from typing import Any, Mapping


DIRECT_PROFILE_ID = 'direct'


def clean_text(value: Any) -> str:
    return '' if value is None else str(value).strip()


@dataclass(frozen=True)
class NetworkProfile:
    profile_id: str
    protocol: str = 'direct'
    host: str = ''
    port: int = 0
    username_env: str = ''
    password_env: str = ''
    vpn_proxy_host_env: str = ''
    vpn_proxy_port_env: str = ''
    expected_exit_ip: str = ''
    region: str = ''
    sticky: bool = False
    enabled: bool = False
    auth_mode: str = 'password'

    @property
    def is_direct(self) -> bool:
        return self.protocol == 'direct'

    @property
    def uses_vpn_chained_socks5(self) -> bool:
        return self.protocol == 'vpn_chained_socks5'

    @property
    def proxy_url(self) -> str:
        if self.is_direct:
            return ''
        return f'{self.protocol}://{self.host}:{self.port}'

    def credentials(self, environ: Mapping[str, str] | None = None) -> tuple[str, str]:
        if self.is_direct or self.auth_mode == 'whitelist':
            return '', ''
        source = os.environ if environ is None else environ
        username = clean_text(source.get(self.username_env))
        password = clean_text(source.get(self.password_env))
        if not username:
            raise RuntimeError(f'代理 profile {self.profile_id} 缺少环境变量 {self.username_env}')
        if not password:
            raise RuntimeError(f'代理 profile {self.profile_id} 缺少环境变量 {self.password_env}')
        return username, password

    def vpn_http_proxy(self, environ: Mapping[str, str] | None = None) -> tuple[str, int]:
        if not self.uses_vpn_chained_socks5:
            return '', 0
        source = os.environ if environ is None else environ
        host = clean_text(source.get(self.vpn_proxy_host_env))
        port_value = clean_text(source.get(self.vpn_proxy_port_env))
        if not host:
            raise RuntimeError(f'代理 profile {self.profile_id} 缺少环境变量 {self.vpn_proxy_host_env}')
        if not port_value:
            raise RuntimeError(f'代理 profile {self.profile_id} 缺少环境变量 {self.vpn_proxy_port_env}')
        return host, require_port(port_value, self.profile_id)

    def redacted(self) -> dict[str, Any]:
        return {
            'profileId': self.profile_id,
            'type': self.protocol,
            'enabled': self.enabled,
            'sticky': self.sticky,
            'region': self.region,
            'expectedExitIp': self.expected_exit_ip,
            'hasProxy': not self.is_direct,
            'vpnChainedSocks5': self.uses_vpn_chained_socks5,
        }


DIRECT_PROFILE = NetworkProfile(profile_id=DIRECT_PROFILE_ID)


def read_json(path: pathlib.Path) -> Any:
    try:
        return json.loads(path.read_text(encoding='utf-8'))
    except FileNotFoundError:
        return {}
    except json.JSONDecodeError as exc:
        raise RuntimeError(f'代理配置 JSON 无法解析：{path}') from exc


def require_port(value: Any, profile_id: str) -> int:
    try:
        port = int(value)
    except (TypeError, ValueError) as exc:
        raise RuntimeError(f'代理 profile {profile_id} 的 port 无效') from exc
    if not 1 <= port <= 65535:
        raise RuntimeError(f'代理 profile {profile_id} 的 port 超出范围')
    return port


def parse_profile(profile_id: str, raw: Mapping[str, Any]) -> NetworkProfile:
    protocol = clean_text(raw.get('type') or raw.get('protocol') or 'http').lower()
    if protocol == 'direct':
        return DIRECT_PROFILE
    if protocol not in {'http', 'https', 'vpn_chained_socks5'}:
        raise RuntimeError(f'代理 profile {profile_id} 只支持 http、https 或 vpn_chained_socks5')

    host = clean_text(raw.get('host'))
    username_env = clean_text(raw.get('usernameEnv'))
    password_env = clean_text(raw.get('passwordEnv'))
    auth_mode = clean_text(raw.get('authMode') or 'password')
    if auth_mode not in {'password', 'whitelist'}:
        raise RuntimeError('Unsupported proxy authMode')
    if not host:
        raise RuntimeError(f'代理 profile {profile_id} 缺少 host')
    if auth_mode != 'whitelist' and (not username_env or not password_env):
        raise RuntimeError(f'代理 profile {profile_id} 必须配置 usernameEnv 和 passwordEnv')

    vpn_proxy_host_env = clean_text(raw.get('vpnProxyHostEnv'))
    vpn_proxy_port_env = clean_text(raw.get('vpnProxyPortEnv'))
    if protocol == 'vpn_chained_socks5' and (not vpn_proxy_host_env or not vpn_proxy_port_env):
        raise RuntimeError(
            f'代理 profile {profile_id} 必须配置 vpnProxyHostEnv 和 vpnProxyPortEnv'
        )

    return NetworkProfile(
        profile_id=profile_id,
        protocol=protocol,
        host=host,
        port=require_port(raw.get('port'), profile_id),
        username_env=username_env,
        password_env=password_env,
        vpn_proxy_host_env=vpn_proxy_host_env,
        vpn_proxy_port_env=vpn_proxy_port_env,
        expected_exit_ip=clean_text(raw.get('expectedExitIp')),
        region=clean_text(raw.get('region')),
        sticky=bool(raw.get('sticky')),
        enabled=bool(raw.get('enabled')),
        auth_mode=auth_mode,
    )


def load_network_profiles(
    path: pathlib.Path | str,
) -> tuple[dict[str, NetworkProfile], dict[str, str]]:
    raw = read_json(pathlib.Path(path))
    if not isinstance(raw, Mapping):
        raise RuntimeError('代理配置根节点必须是对象')

    profiles: dict[str, NetworkProfile] = {DIRECT_PROFILE_ID: DIRECT_PROFILE}
    raw_profiles = raw.get('profiles', {})
    if not isinstance(raw_profiles, Mapping):
        raise RuntimeError('代理配置 profiles 必须是对象')
    for key, value in raw_profiles.items():
        profile_id = clean_text(key)
        if not profile_id:
            raise RuntimeError('代理 profile ID 不能为空')
        if not isinstance(value, Mapping):
            raise RuntimeError(f'代理 profile {profile_id} 必须是对象')
        if profile_id == DIRECT_PROFILE_ID:
            raise RuntimeError('direct 是保留的代理 profile ID')
        profiles[profile_id] = parse_profile(profile_id, value)

    raw_bindings = raw.get('accountBindings', {})
    if not isinstance(raw_bindings, Mapping):
        raise RuntimeError('代理配置 accountBindings 必须是对象')
    bindings = {
        clean_text(account_id): clean_text(profile_id)
        for account_id, profile_id in raw_bindings.items()
        if clean_text(account_id) and clean_text(profile_id)
    }
    return profiles, bindings


def profile_for_account(
    account_id: str,
    profiles: Mapping[str, NetworkProfile],
    bindings: Mapping[str, str],
    profile_id: str = '',
) -> NetworkProfile:
    selected_id = clean_text(profile_id) or clean_text(bindings.get(clean_text(account_id))) or DIRECT_PROFILE_ID
    profile = profiles.get(selected_id)
    if profile is None:
        raise RuntimeError(f'账号 {clean_text(account_id)} 绑定了不存在的代理 profile {selected_id}')
    return profile
