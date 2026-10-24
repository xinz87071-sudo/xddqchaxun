"""One JSON server-list request using an existing channel session, never a login loop."""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.request
import zlib
from typing import Any, Callable, Mapping

from login_diagnostics import LoginStageError

SERVER_LIST_URL = 'https://login-xddq-cn.ap3615.com/server/list'
MAX_RESPONSE_BYTES = 524_288
MAX_CANDIDATES = 256
DEFAULT_USER_AGENT = 'Mozilla/5.0 (Linux; Android 15; SM-A156E)'
# Public request shape observed in the isolated research flow, not an account profile.
_REQUEST_CONFIG = {
    'clientVersion': '3.9.00', 'pFullVersion': '3.9.00', 'platform': 'yq',
    'channelId': 31, 'urlType': '', 'packageMark': '31003001', 'language': 'zh_cn',
}


def _invalid() -> LoginStageError:
    return LoginStageError('server_list', 'invalid_response', message='区服列表响应格式、范围或大小无效，已停止')


def decode_http_body(data: bytes, encoding: str, limit: int) -> bytes:
    """Bounded server-list decoding, independent of any CAPTCHA implementation."""
    encoding = encoding.strip().lower()
    if encoding not in ('', 'identity', 'gzip', 'x-gzip', 'deflate') or len(data) > limit:
        raise _invalid()
    is_gzip = encoding in ('gzip', 'x-gzip') or data[:2] == b'\x1f\x8b'
    if not is_gzip and encoding != 'deflate':
        return data

    def inflate(wbits):
        decoder = zlib.decompressobj(wbits)
        result = decoder.decompress(data, limit + 1)
        if len(result) > limit or decoder.unconsumed_tail or not decoder.eof or decoder.unused_data:
            raise _invalid()
        return result

    try:
        if is_gzip:
            return inflate(zlib.MAX_WBITS | 16)
        try:
            return inflate(zlib.MAX_WBITS)
        except zlib.error:
            return inflate(-zlib.MAX_WBITS)
    except zlib.error:
        raise _invalid() from None


def parse_role_servers(value: Any) -> list[int]:
    if not isinstance(value, Mapping):
        raise _invalid()
    if 'ret' in value:
        if type(value['ret']) is not int:
            raise _invalid()
        if value['ret'] != 0:
            raise LoginStageError('server_list', 'rejected', value['ret'], '区服列表服务拒绝请求')
    raw = value.get('playerServerList')
    if not isinstance(raw, list) or len(raw) > MAX_CANDIDATES:
        raise _invalid()
    result = []
    for item in raw:
        if isinstance(item, str) and re.fullmatch(r'[0-9]{6,7}', item):
            item = int(item)
        if type(item) is not int or not 100_000 <= item <= 9_999_999:
            raise _invalid()
        if item not in result:
            result.append(item)
    return result


class ServerSelectionError(LoginStageError):
    def __init__(self, code: str, candidates: list[int]):
        descriptions = {
            'server_no_roles': '区服列表未返回角色候选，未执行游戏登录',
            'server_scope_mismatch': '区服候选不在账号维护范围，未执行游戏登录',
            'server_selection_required': '无法唯一确定目标区服，请明确选择 serverId；未遍历登录',
        }
        if code not in descriptions:
            raise ValueError('Invalid server selection error')
        self.error_code = code
        self.candidates = tuple(parse_role_servers({'playerServerList': candidates}))
        super().__init__('server_list', 'rejected', message=descriptions[code])


def select_role_server(servers: list[int], *, preferred: int | None = None,
                       server_range: tuple[int, int] | None = None) -> int:
    servers = parse_role_servers({'playerServerList': servers})
    if not servers:
        raise ServerSelectionError('server_no_roles', [])
    if server_range is not None:
        start, end = server_range
        if type(start) is not int or type(end) is not int or not 100_000 <= start <= end <= 9_999_999:
            raise _invalid()
        eligible = [sid for sid in servers if start <= sid <= end]
        if not eligible:
            raise ServerSelectionError('server_scope_mismatch', [])
    else:
        eligible = servers
    if preferred is not None:
        if type(preferred) is int and preferred in eligible:
            return preferred
        raise ServerSelectionError('server_selection_required', eligible)
    if len(eligible) == 1:
        return eligible[0]
    raise ServerSelectionError('server_selection_required', eligible)


class ServerListRedirectGuard(urllib.request.HTTPRedirectHandler):
    # Run before urllib's default redirect handler. Otherwise the default may
    # follow a request (and its body) before this handler sees it.
    handler_order = 90

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if getattr(req, '_xddq_server_list_request', False):
            raise LoginStageError('server_list', 'invalid_response', message='区服列表重定向已阻止，未重试')
        return None  # Let other handlers own channel/captcha redirects.


def fetch_role_servers(uid: str, *, opener: Any, timeout: float = 15,
                        user_agent: str = DEFAULT_USER_AGENT,
                        cancelled: Callable[[], bool] = lambda: False) -> list[int]:
    def check():
        if cancelled():
            raise LoginStageError('server_list', 'failed', message='区服查询已取消，未继续请求')
    check()
    if not isinstance(uid, str) or not uid.strip() or len(uid) > 256 or opener is None:
        raise LoginStageError('server_list', 'invalid_response', message='当前渠道身份或传输缺失，未查询区服')
    if hasattr(opener, 'add_handler') and not getattr(opener, '_xddq_server_list_redirect_guard', False):
        opener.add_handler(ServerListRedirectGuard())
        opener._xddq_server_list_redirect_guard = True
    request = urllib.request.Request(
        SERVER_LIST_URL, data=json.dumps({**_REQUEST_CONFIG, 'openId': uid}, separators=(',', ':')).encode('utf-8'),
        method='POST', headers={'Content-Type': 'application/json', 'Accept': 'application/json',
                                'Accept-Encoding': 'identity', 'User-Agent': user_agent},
    )
    request._xddq_server_list_request = True
    try:
        with opener.open(request, timeout=timeout) as response:
            check()
            if hasattr(response, 'geturl') and response.geturl() != SERVER_LIST_URL:
                raise _invalid()
            status = getattr(response, 'status', 200)
            if type(status) is not int or not 100 <= status <= 599:
                raise _invalid()
            if status != 200:
                raise LoginStageError('server_list', 'risk_control' if status == 429 else
                                      'network_error' if status >= 500 else 'rejected',
                                      message='区服列表 HTTP 请求失败，未重试', http_status=status)
            data = response.read(MAX_RESPONSE_BYTES + 1)
            encoding = str(response.headers.get('Content-Encoding') or '')
    except urllib.error.HTTPError as exc:
        # No error body, URL or exception text is copied into diagnostics.
        raise LoginStageError('server_list', 'risk_control' if exc.code == 429 else
                              'network_error' if exc.code >= 500 else 'rejected',
                              message='区服列表 HTTP 请求失败，未重试', http_status=exc.code) from None
    except (urllib.error.URLError, TimeoutError, OSError):
        raise LoginStageError('server_list', 'network_error', message='区服列表网络失败，未重试') from None
    except ValueError:
        raise _invalid() from None
    check()
    try:
        # Reuse the byte-budget decoder, but keep server-list errors separate
        # from captcha errors. Never invoke any captcha solver here.
        data = decode_http_body(data, encoding, MAX_RESPONSE_BYTES)
        payload = json.loads(data.decode('utf-8', 'strict'))
    except (LoginStageError, ValueError):
        raise _invalid() from None
    return parse_role_servers(payload)
