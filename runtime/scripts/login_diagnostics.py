"""Credential-free login evidence. A saved HTTP session is NOT a WSS login.

No network requests or account-library access are performed by this module.
Only allowlisted stages/statuses and numeric codes may leave the private runtime.
"""
from __future__ import annotations

import copy
import datetime as dt
import json
import pathlib
import re
import uuid
import threading
from contextlib import nullcontext
from typing import Any, Mapping

PHASES = frozenset({
    'channel', 'captcha', 'server_list', 'player_login', 'material', 'account_storage',
    'wss_connect', 'wss_login', 'business', 'connection',
})
STATUSES = frozenset({
    'checking', 'passed', 'ready', 'closed', 'not_checked', 'failed',
    'risk_control', 'captcha_required', 'rejected', 'expired',
    'no_response', 'network_error', 'invalid_response', 'storage_error',
})
FAILURES = STATUSES - {'checking', 'passed', 'ready', 'closed', 'not_checked'}
# Allowlisted captcha sub-stage labels. Fixed strings only; never server payload.
SUBSTAGES = frozenset({
    'prehandle', 'challenge_init', 'asset_fetch', 'image_locate', 'pow',
    'image_locate_bad_input', 'image_locate_low_score', 'image_locate_ambiguous',
    'image_locate_dual_mismatch', 'image_locate_dependency',
    'tdc_runtime', 'tdc_execute', 'verify_request', 'verify_response',
    'proof_consume', 'gate', 'cancelled', 'unexpected_exception',
    'manual_timeout', 'manual_bridge', 'challenge_rejected',
    'auto_cancelled', 'auto_dependency_missing', 'auto_model_low_confidence',
    'auto_model_invalid', 'auto_challenge_changed', 'auto_unsupported_layout',
    'auto_sdk_rejected', 'auto_sdk_frequency', 'auto_timeout', 'auto_browser_error',
    'auto_gate_blocked', 'auto_invalid_proof', 'auto_identity_mismatch',
    'auto_captcha_repeated', 'auto_risk_control', 'auto_network_profile_unsupported',
    'auto_invalid_configuration',
})
CAPTCHA_SIGNAL_SOURCES = frozenset({'page_text', 'frame_text', 'sdk_callback'})
MESSAGES = {
    'risk_control': '服务端明确返回防刷/风控限制',
    'captcha_required': '服务端要求验证码',
    'rejected': '服务端拒绝请求',
    'expired': '游戏 WSS 明确返回会话失效',
    'no_response': '未收到游戏登录响应，状态未知',
    'network_error': '连接或网络失败，认证状态未知',
    'invalid_response': '响应缺少必要字段或格式无效',
    'storage_error': '本地登录材料或账号库保存失败',
    'failed': '本阶段未完成',
}


def now_iso() -> str:
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')


def safe_code(value: Any) -> int | None:
    if type(value) is int and abs(value) <= 2**53 - 1:
        return value
    if isinstance(value, str) and re.fullmatch(r'-?\d{1,15}', value.strip()):
        return int(value)
    return None


def safe_time(value: Any) -> str | None:
    if not isinstance(value, str) or len(value) > 40:
        return None
    try:
        parsed = dt.datetime.fromisoformat(value.replace('Z', '+00:00'))
        if parsed.tzinfo is None:
            return None
        return parsed.astimezone(dt.timezone.utc).isoformat(timespec='seconds').replace('+00:00', 'Z')
    except ValueError:
        return None


def safe_signal_source(phase: str, substage: Any, value: Any) -> str | None:
    """Fixed provenance only; never retain provider text or proof data."""
    return value if (phase == 'captcha' and substage == 'auto_sdk_frequency'
                     and isinstance(value, str) and value in CAPTCHA_SIGNAL_SOURCES) else None


def sanitize_diagnostics(value: Any) -> dict[str, Any]:
    result: dict[str, Any] = {'version': 1, 'stages': {}}
    if not isinstance(value, Mapping) or type(value.get('version')) is not int or value['version'] != 1:
        return result
    stages = value.get('stages')
    if not isinstance(stages, Mapping):
        return result
    for phase in PHASES:
        item = stages.get(phase)
        if not isinstance(item, Mapping) or not isinstance(item.get('status'), str) or item['status'] not in STATUSES:
            continue
        at = safe_time(item.get('at'))
        if not at:
            continue
        entry: dict[str, Any] = {'status': item['status'], 'at': at}
        code = safe_code(item.get('code'))
        if phase == 'wss_login' and entry['status'] == 'passed' and code != 0:
            entry['status'] = 'invalid_response'
        if code is not None:
            entry['code'] = code
        http_status = item.get('httpStatus')
        if type(http_status) is int and 100 <= http_status <= 599:
            entry['httpStatus'] = http_status
        substage = item.get('substage')
        if isinstance(substage, str) and substage in SUBSTAGES:
            entry['substage'] = substage
        signal_source = safe_signal_source(phase, entry.get('substage'), item.get('signalSource'))
        if signal_source:
            entry['signalSource'] = signal_source
        result['stages'][phase] = entry
    failure = value.get('lastFailure')
    if isinstance(failure, Mapping):
        phase = failure.get('phase')
        if isinstance(phase, str) and phase in result['stages'] and result['stages'][phase]['status'] in FAILURES:
            result['lastFailure'] = {'phase': phase, **result['stages'][phase]}
    return result


def stage(value: Any, phase: str) -> dict[str, Any]:
    return sanitize_diagnostics(value)['stages'].get(phase, {})


def mark_stage(value: Any, phase: str, status: str, *, code: Any = None, at: str | None = None,
               http_status: int | None = None, substage: str | None = None,
               signal_source: str | None = None) -> dict[str, Any]:
    if phase not in PHASES or status not in STATUSES:
        raise ValueError('Invalid login diagnostic stage/status')
    result = sanitize_diagnostics(value)
    if phase == 'wss_connect' and status == 'checking':
        for key in ('wss_connect', 'wss_login', 'business', 'connection'):
            result['stages'].pop(key, None)
        result.pop('lastFailure', None)
    entry: dict[str, Any] = {'status': status, 'at': safe_time(at) or now_iso()}
    numeric = safe_code(code)
    if numeric is not None:
        entry['code'] = numeric
    if type(http_status) is int and 100 <= http_status <= 599:
        entry['httpStatus'] = http_status
    if isinstance(substage, str) and substage in SUBSTAGES:
        entry['substage'] = substage
    source = safe_signal_source(phase, entry.get('substage'), signal_source)
    if source:
        entry['signalSource'] = source
    result['stages'][phase] = entry
    if status in FAILURES:
        result['lastFailure'] = {'phase': phase, **entry}
    elif result.get('lastFailure', {}).get('phase') == phase:
        result.pop('lastFailure', None)
    return result


def material_ready(value: Any = None, *, at: str | None = None) -> dict[str, Any]:
    # A new material generation invalidates all previous WSS/business proof.
    result = mark_stage(value, 'player_login', 'passed', code=0, at=at)
    result = mark_stage(result, 'material', 'ready', at=at)
    for phase in ('wss_connect', 'wss_login', 'business', 'connection'):
        result['stages'].pop(phase, None)
    if result.get('lastFailure', {}).get('phase') in {'wss_connect', 'wss_login', 'business', 'connection'}:
        result.pop('lastFailure', None)
    return result


class LoginStageError(RuntimeError):
    def __init__(self, phase: str, status: str, code: Any = None, message: str = '',
                 *, http_status: int | None = None, substage: str | None = None,
                 signal_source: str | None = None) -> None:
        if phase not in PHASES or status not in FAILURES:
            raise ValueError('Invalid login failure')
        self.phase = phase
        self.status = status
        self.substage = substage if isinstance(substage, str) and substage in SUBSTAGES else None
        self.signal_source = safe_signal_source(phase, self.substage, signal_source)
        self.numeric_code = safe_code(code)
        self.http_status = http_status if type(http_status) is int and 100 <= http_status <= 599 else None
        # message is a caller-owned fixed description, never a server payload.
        text = message or MESSAGES[status]
        suffix = f' ret={self.numeric_code}' if self.numeric_code is not None else ''
        if self.http_status is not None:
            suffix += f' HTTP {self.http_status}'
        super().__init__(f'{text}{suffix}')


def failure_details(error: Any, default_phase: str = 'business') -> dict[str, Any]:
    if isinstance(error, LoginStageError):
        out = {'phase': error.phase, 'status': error.status, 'code': error.numeric_code,
               'httpStatus': error.http_status}
        if error.substage:
            out['substage'] = error.substage
        source = safe_signal_source(error.phase, error.substage, getattr(error, 'signal_source', None))
        if source:
            out['signalSource'] = source
        return out
    text = str(error)
    lower = text.lower()
    phase = default_phase if default_phase in PHASES else 'business'
    if '账号库' in text or 'account_library' in lower:
        return {'phase': 'account_storage', 'status': 'storage_error', 'code': None}
    if re.search(r'\bwss?\s*登录', text, re.I):
        phase = 'wss_login'
    elif 'player/login' in lower:
        phase = 'player_login'
    elif '渠道登录' in text or 'channel login' in lower:
        phase = 'channel'
    match = re.search(r'\bret\s*=\s*(-?\d+)(?!\d)', lower)
    code = safe_code(match.group(1)) if match else None
    if phase == 'wss_login' and code == 30:
        return {'phase': phase, 'status': 'expired', 'code': code}
    if phase in {'channel', 'player_login'}:
        if any(marker in lower for marker in ('防刷', '风控', '封禁', 'anti_abuse', 'anti-abuse')):
            return {'phase': phase, 'status': 'risk_control', 'code': code}
        if any(marker in lower for marker in ('验证码', 'captcha', '滑块')):
            return {'phase': phase, 'status': 'captcha_required', 'code': code}
    if phase == 'wss_login' and any(marker in text for marker in ('未收到响应', '未命中', '无响应')):
        return {'phase': phase, 'status': 'no_response', 'code': None}
    if phase in {'material', 'account_storage'} and isinstance(error, OSError):
        return {'phase': phase, 'status': 'storage_error', 'code': None}
    if isinstance(error, (TimeoutError, ConnectionError, OSError)) or any(marker in lower for marker in (
        'timeout', 'timed out', '超时', '网络错误', 'connection', 'connect', 'dns', 'ssl', 'tls', 'http ',
    )):
        return {'phase': phase, 'status': 'network_error', 'code': code}
    if code == 0 and phase == 'wss_login':
        return {'phase': default_phase, 'status': 'failed', 'code': None}
    if code is not None and phase in {'channel', 'player_login', 'wss_login'}:
        return {'phase': phase, 'status': 'rejected', 'code': code}
    if phase == 'wss_login' and ('ret=none' in lower or '状态无效' in text):
        return {'phase': phase, 'status': 'invalid_response', 'code': None}
    return {'phase': phase, 'status': 'failed', 'code': code}


def is_explicit_session_expiry(error: Any) -> bool:
    details = failure_details(error)
    return details['phase'] == 'wss_login' and details['status'] == 'expired' and details['code'] == 30


def validate_wss_login_response(response: Any) -> dict[str, Any]:
    if not isinstance(response, dict) or type(response.get('ret')) is not int:
        raise LoginStageError('wss_login', 'invalid_response', message='WSS 登录响应缺少有效返回码')
    ret = response['ret']
    if ret != 0:
        raise LoginStageError('wss_login', 'expired' if ret == 30 else 'rejected', ret, 'WSS 登录拒绝')
    return response


def mark_failure(value: Any, error: Any, default_phase: str = 'business') -> dict[str, Any]:
    details = failure_details(error, default_phase)
    return mark_stage(value, details['phase'], details['status'], code=details['code'],
                      http_status=details.get('httpStatus'), substage=details.get('substage'),
                      signal_source=details.get('signalSource'))


def record_runtime_stage(args: Any, phase: str, status: str, *, code: Any = None,
                         http_status: int | None = None, substage: str | None = None,
                         signal_source: str | None = None) -> dict[str, Any]:
    """Use a dedicated diagnostic file, not untrusted game text on stdout."""
    if getattr(args, '_quiet_login_diagnostics', False):
        return {}
    result = mark_stage(getattr(args, '_login_diagnostics', None), phase, status,
                        code=code, http_status=http_status, substage=substage, signal_source=signal_source)
    args._login_diagnostics = result
    raw_path = str(getattr(args, 'login_diagnostics_file', '') or '').strip()
    if raw_path:
        path = pathlib.Path(raw_path)
        temp = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.tmp')
        try:
            path.parent.mkdir(parents=True, exist_ok=True)
            temp.write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
            temp.replace(path)
        except OSError:
            args._login_diagnostics = mark_stage(result, 'account_storage', 'storage_error')
            raise LoginStageError('account_storage', 'storage_error', message='账号库诊断文件保存失败') from None
        finally:
            try:
                temp.unlink(missing_ok=True)
            except OSError:
                pass
    return result


def read_diagnostics(path: pathlib.Path) -> dict[str, Any]:
    try:
        if path.stat().st_size > 32 * 1024:
            return sanitize_diagnostics(None)
        return sanitize_diagnostics(json.loads(path.read_text(encoding='utf-8')))
    except (OSError, ValueError):
        return sanitize_diagnostics(None)


def merge_account_evidence(account: Mapping[str, Any], incoming: Any) -> dict[str, Any]:
    result = dict(account)
    evidence = sanitize_diagnostics(incoming)
    if not evidence['stages']:
        return result
    current = sanitize_diagnostics(account.get('loginDiagnostics'))
    incoming_connect = evidence['stages'].get('wss_connect')
    previous_connect = current['stages'].get('wss_connect', {})
    if incoming_connect:
        material_at = safe_time(account.get('loginMaterialCapturedAt')) or current['stages'].get('material', {}).get('at', '')
        if material_at and material_at > incoming_connect['at']:
            return result
        if previous_connect.get('at', '') > incoming_connect['at']:
            return result
        for key in ('wss_connect', 'wss_login', 'business', 'connection'):
            current['stages'].pop(key, None)
        current.pop('lastFailure', None)
    current['stages'].update(copy.deepcopy(evidence['stages']))
    if evidence.get('lastFailure'):
        current['lastFailure'] = copy.deepcopy(evidence['lastFailure'])
    result['loginDiagnostics'] = current
    verified = stage(current, 'wss_login')
    if verified.get('status') == 'passed':
        result['lastVerifiedAt'] = verified['at']
    return result


_metadata_lock = threading.RLock()


def persist_account_evidence(owner: Any) -> None:
    """Opt-in, material-bound metadata only. Never read CSV or refresh credentials."""
    if not getattr(owner, 'record_account_diagnostics', False):
        return
    account_id = str(getattr(owner, 'account_id', '') or '').strip()
    source = str(getattr(owner, 'accounts_file', '') or '').strip()
    used_path = str(getattr(owner, '_resolved_login_material_path', '') or '').strip()
    if not (account_id and source and used_path):
        return
    path = pathlib.Path(source)
    temp = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.tmp')
    external_lock = getattr(owner, 'account_library_lock', None)
    from account_task_lock import storage_lock
    try:
        with storage_lock(path.parent), _metadata_lock, (external_lock if external_lock is not None else nullcontext()):
            accounts = json.loads(path.read_text(encoding='utf-8-sig'))
            if not isinstance(accounts, list):
                raise ValueError('Invalid account metadata')
            matches = [index for index, item in enumerate(accounts)
                       if isinstance(item, dict) and item.get('id') == account_id]
            if len(matches) != 1:
                return
            index = matches[0]
            account = accounts[index]
            pointer_text = str(account.get('loginMaterialPath') or '').strip()
            if not pointer_text:
                return
            pointer = pathlib.Path(pointer_text)
            if not pointer.is_absolute():
                pointer = path.parent / pointer
            if pointer.resolve() != pathlib.Path(used_path).resolve():
                return
            updated = merge_account_evidence(account, getattr(owner, '_login_diagnostics', None))
            if updated == account:
                return
            evidence = sanitize_diagnostics(updated.get('loginDiagnostics'))
            verified = evidence['stages'].get('wss_login', {}).get('status') == 'passed'
            failure = evidence.get('lastFailure')
            if verified:
                updated['tokenStatus'] = 'valid'
            if failure:
                updated['lastError'] = MESSAGES[failure['status']]
                if failure['phase'] == 'wss_login' and failure['status'] == 'expired':
                    updated['tokenStatus'] = 'expired'
            elif verified:
                updated['lastError'] = None
            accounts[index] = updated
            temp.write_text(json.dumps(accounts, ensure_ascii=False, indent=2), encoding='utf-8')
            temp.replace(path)
    except (OSError, ValueError):
        record_runtime_stage(owner, 'account_storage', 'storage_error')
    finally:
        try:
            temp.unlink(missing_ok=True)
        except OSError:
            pass
