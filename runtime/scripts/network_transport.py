#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""HTTP transport sessions bound to a stable network profile."""

from __future__ import annotations

import http.cookiejar
import http.client
import ipaddress
import socket
import ssl
from dataclasses import dataclass
from typing import Any, Callable, Mapping
import urllib.error
import urllib.parse
import urllib.request

from network_profiles import NetworkProfile


@dataclass
class NetworkTransport:
    profile: NetworkProfile
    opener: Any
    cookie_jar: http.cookiejar.CookieJar

    @property
    def uses_proxy(self) -> bool:
        return not self.profile.is_direct

    def redacted_meta(self) -> dict[str, object]:
        return self.profile.redacted()


class ChainedSocks5HTTPSOpener:
    """HTTPS-only opener for VPN HTTP CONNECT followed by authenticated SOCKS5."""

    def __init__(
        self,
        profile: NetworkProfile,
        cookie_jar: http.cookiejar.CookieJar | None,
        environ: Mapping[str, str] | None = None,
        *,
        socket_factory: Callable[[tuple[str, int], float | None], Any] = socket.create_connection,
        ssl_context_factory: Callable[[], ssl.SSLContext] = ssl.create_default_context,
    ):
        if not profile.uses_vpn_chained_socks5:
            raise ValueError('链式 opener 只能用于 vpn_chained_socks5 profile')
        self._profile = profile
        self._cookie_jar = cookie_jar
        self._socks_username, self._socks_password = profile.credentials(environ)
        self._vpn_host, self._vpn_port = profile.vpn_http_proxy(environ)
        self._socket_factory = socket_factory
        self._ssl_context_factory = ssl_context_factory

    @staticmethod
    def _recv_exact(sock: Any, size: int) -> bytes:
        data = bytearray()
        while len(data) < size:
            chunk = sock.recv(size - len(data))
            if not chunk:
                raise OSError('代理在协议响应完成前关闭连接')
            data.extend(chunk)
        return bytes(data)

    @classmethod
    def _read_connect_response(cls, sock: Any) -> None:
        raw = bytearray()
        while not raw.endswith(b'\r\n\r\n'):
            if len(raw) >= 65536:
                raise OSError('VPN HTTP CONNECT 响应头过长')
            raw.extend(cls._recv_exact(sock, 1))
        first_line = raw.split(b'\r\n', 1)[0].decode('iso-8859-1', 'replace')
        parts = first_line.split(' ', 2)
        try:
            status = int(parts[1])
        except (IndexError, ValueError) as exc:
            raise OSError('VPN HTTP CONNECT 返回了无效响应') from exc
        if status != 200:
            raise OSError(f'VPN HTTP CONNECT 被拒绝：HTTP {status}')

    def _connect_socks5(self, sock: Any, host: str, port: int) -> None:
        username = self._socks_username.encode('utf-8')
        password = self._socks_password.encode('utf-8')
        if not username or len(username) > 255 or len(password) > 255:
            raise ValueError('SOCKS5 认证字段长度无效')

        sock.sendall(b'\x05\x01\x02')
        version, method = self._recv_exact(sock, 2)
        if version != 5 or method != 2:
            raise OSError('SOCKS5 网关未接受用户名密码认证')
        sock.sendall(b'\x01' + bytes([len(username)]) + username + bytes([len(password)]) + password)
        auth_version, auth_status = self._recv_exact(sock, 2)
        if auth_version != 1 or auth_status != 0:
            raise OSError('SOCKS5 网关认证失败')

        try:
            parsed_ip = ipaddress.ip_address(host)
        except ValueError:
            domain = host.encode('idna')
            if not domain or len(domain) > 255:
                raise ValueError('目标 HTTPS 域名长度无效')
            address = b'\x03' + bytes([len(domain)]) + domain
        else:
            address = (b'\x01' if parsed_ip.version == 4 else b'\x04') + parsed_ip.packed
        sock.sendall(b'\x05\x01\x00' + address + port.to_bytes(2, 'big'))
        version, reply, _reserved, address_type = self._recv_exact(sock, 4)
        if version != 5:
            raise OSError('SOCKS5 网关返回了无效版本')
        if reply != 0:
            raise OSError(f'SOCKS5 CONNECT 失败：code {reply}')
        if address_type == 1:
            remaining = 4
        elif address_type == 4:
            remaining = 16
        elif address_type == 3:
            remaining = self._recv_exact(sock, 1)[0]
        else:
            raise OSError('SOCKS5 网关返回了未知地址类型')
        self._recv_exact(sock, remaining + 2)

    @staticmethod
    def _request_target(parsed: urllib.parse.SplitResult) -> str:
        target = parsed.path or '/'
        if parsed.query:
            target = f'{target}?{parsed.query}'
        return target

    @staticmethod
    def _host_header(host: str, port: int) -> str:
        return host if port == 443 else f'{host}:{port}'

    @staticmethod
    def _serialize_request(request: urllib.request.Request, parsed: urllib.parse.SplitResult) -> bytes:
        body = request.data or b''
        if isinstance(body, str):
            body = body.encode('utf-8')
        headers = {str(name): str(value) for name, value in request.header_items()}
        lowered = {name.lower() for name in headers}
        host = parsed.hostname or ''
        port = parsed.port or 443
        if 'host' not in lowered:
            headers['Host'] = ChainedSocks5HTTPSOpener._host_header(host, port)
        if body and 'content-length' not in lowered:
            headers['Content-Length'] = str(len(body))
        if 'connection' not in lowered:
            headers['Connection'] = 'close'
        lines = [f'{request.get_method()} {ChainedSocks5HTTPSOpener._request_target(parsed)} HTTP/1.1']
        for name, value in headers.items():
            if '\r' in name or '\n' in name or '\r' in value or '\n' in value:
                raise ValueError('HTTPS 请求头包含非法换行符')
            lines.append(f'{name}: {value}')
        return ('\r\n'.join(lines) + '\r\n\r\n').encode('iso-8859-1') + body

    def open(self, request: urllib.request.Request | str, data: bytes | None = None, timeout: float | None = None) -> http.client.HTTPResponse:
        if isinstance(request, str):
            request = urllib.request.Request(request, data=data)
        parsed = urllib.parse.urlsplit(request.full_url)
        if parsed.scheme.lower() != 'https' or not parsed.hostname:
            raise urllib.error.URLError('VPN 链式 SOCKS5 传输只支持 HTTPS URL')
        host = parsed.hostname
        port = parsed.port or 443
        effective_timeout = float(timeout) if isinstance(timeout, (int, float)) else None
        sock: Any | None = None
        try:
            sock = self._socket_factory((self._vpn_host, self._vpn_port), effective_timeout)
            if effective_timeout is not None:
                sock.settimeout(effective_timeout)
            connect_target = f'{self._profile.host}:{self._profile.port}'
            sock.sendall(
                f'CONNECT {connect_target} HTTP/1.1\r\nHost: {connect_target}\r\nProxy-Connection: keep-alive\r\n\r\n'.encode('ascii')
            )
            self._read_connect_response(sock)
            self._connect_socks5(sock, host, port)
            tls_sock = self._ssl_context_factory().wrap_socket(sock, server_hostname=host)
            if self._cookie_jar is not None:
                self._cookie_jar.add_cookie_header(request)
            tls_sock.sendall(self._serialize_request(request, parsed))
            response = http.client.HTTPResponse(tls_sock)
            response.begin()
            if self._cookie_jar is not None:
                self._cookie_jar.extract_cookies(response, request)
            if response.status >= 400:
                raise urllib.error.HTTPError(request.full_url, response.status, response.reason, response.headers, response)
            return response
        except urllib.error.HTTPError:
            raise
        except (OSError, ssl.SSLError, ValueError) as exc:
            if sock is not None:
                sock.close()
            raise urllib.error.URLError(f'VPN -> SOCKS5 HTTPS 链路失败：{exc}') from exc


def build_transport(
    profile: NetworkProfile,
    environ: Mapping[str, str] | None = None,
) -> NetworkTransport:
    cookie_jar = http.cookiejar.CookieJar()
    handlers: list[urllib.request.BaseHandler] = [
        urllib.request.HTTPCookieProcessor(cookie_jar),
    ]
    if profile.is_direct:
        handlers.append(urllib.request.ProxyHandler({}))
    elif profile.uses_vpn_chained_socks5:
        if not profile.enabled:
            raise RuntimeError(f'代理 profile {profile.profile_id} 未启用')
        return NetworkTransport(
            profile=profile,
            opener=ChainedSocks5HTTPSOpener(profile, cookie_jar, environ),
            cookie_jar=cookie_jar,
        )
    else:
        if not profile.enabled:
            raise RuntimeError(f'代理 profile {profile.profile_id} 未启用')
        username, password = profile.credentials(environ)
        proxy_url = profile.proxy_url
        handlers.append(urllib.request.ProxyHandler({'http': proxy_url, 'https': proxy_url}))
        if username:
            password_manager = urllib.request.HTTPPasswordMgrWithDefaultRealm()
            password_manager.add_password(None, proxy_url, username, password)
            handlers.append(urllib.request.ProxyBasicAuthHandler(password_manager))
    return NetworkTransport(
        profile=profile,
        opener=urllib.request.build_opener(*handlers),
        cookie_jar=cookie_jar,
    )
