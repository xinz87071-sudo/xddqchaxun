"""Private NI channel-authorization cache for the login gateway.

Only the login layer may read or write this file. It is never copied into
account catalogues, jobs, logs, API responses or handoff documents. The cache
stores the channel token triple produced by one successful NI channel login
(``app_pst`` from the sdk-login exchange, ``openId``/uid and the login account)
so a later NI task can ask the game HTTP endpoints for a new player session
without repeating the password login (the reference NI project calls this
``loginByToken``).

An entry is only usable while the credential fingerprint still matches the
current private account row. Missing entries or credential changes are a
normal "not authorized yet" result, never an authorization failure.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import stat
import time
import uuid
from typing import Any, Mapping

from runtime_paths import runtime_root

FILE_NAME = 'ni_login_authorizations.local.json'
SCHEMA_VERSION = 1
MAX_FILE_BYTES = 1 * 1024 * 1024
_DIGEST_PREFIX = 'xddq-ni-authorization-v1\0'
_DIGEST_RE = re.compile(r'[0-9a-f]{64}')
_MAX_TOKEN = 4096
_MAX_IDENTITY = 256


class NiAuthorizationStoreError(RuntimeError):
    """A safe, fixed-text failure raised when the private cache cannot be used."""

    def __init__(self, code: str = 'ni_authorization_store_unavailable'):
        self.code = code
        super().__init__('NI 授权缓存不可用')


def default_store_path() -> Path:
    return runtime_root(__file__) / 'secrets' / FILE_NAME


def credential_digest(account: Any, password: Any) -> str:
    material = _DIGEST_PREFIX + str(account or '') + '\0' + str(password or '')
    return hashlib.sha256(material.encode('utf-8')).hexdigest()


def _clean(value: Any) -> str:
    return '' if value is None else str(value).strip()


def _valid_text(value: Any, limit: int) -> str | None:
    text = _clean(value)
    if not text or len(text) > limit or any(ord(ch) < 32 for ch in text):
        return None
    return text


def _empty() -> dict[str, Any]:
    return {'schemaVersion': SCHEMA_VERSION, 'accounts': {}}


def _read_root(path: Path) -> dict[str, Any]:
    try:
        size = path.stat().st_size
    except FileNotFoundError:
        return _empty()
    except OSError:
        raise NiAuthorizationStoreError('ni_authorization_store_unreadable') from None
    if size > MAX_FILE_BYTES:
        raise NiAuthorizationStoreError('ni_authorization_store_invalid')
    try:
        raw = path.read_bytes()
    except OSError:
        raise NiAuthorizationStoreError('ni_authorization_store_unreadable') from None
    if len(raw) > MAX_FILE_BYTES:
        raise NiAuthorizationStoreError('ni_authorization_store_invalid')
    try:
        root = json.loads(raw.decode('utf-8-sig'))
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise NiAuthorizationStoreError('ni_authorization_store_invalid') from None
    if (not isinstance(root, dict) or type(root.get('schemaVersion')) is not int
            or root['schemaVersion'] != SCHEMA_VERSION
            or not isinstance(root.get('accounts'), dict)):
        raise NiAuthorizationStoreError('ni_authorization_store_invalid')
    return root


def _valid_entry(entry: Any) -> dict[str, str] | None:
    if not isinstance(entry, Mapping):
        return None
    digest = _clean(entry.get('credentialDigest')).lower()
    token = _valid_text(entry.get('token'), _MAX_TOKEN)
    uid = _valid_text(entry.get('uid'), _MAX_IDENTITY)
    uname = _valid_text(entry.get('uname'), _MAX_IDENTITY)
    if not (_DIGEST_RE.fullmatch(digest) and token and uid and uname):
        return None
    return {'credentialDigest': digest, 'token': token, 'uid': uid, 'uname': uname}


def load_authorization(
    inventory: Path | str | None,
    account_id: str,
    account: Any,
    password: Any,
) -> dict[str, str] | None:
    """Return a usable private authorization, or ``None``.

    A missing file, missing entry or stale credential fingerprint is a normal
    "not cached" result. A structurally invalid file is reported so it is not
    silently overwritten while debugging.
    """
    account_id = _clean(account_id)
    if not account_id:
        return None
    path = Path(inventory) if inventory is not None else default_store_path()
    root = _read_root(path)
    entry = _valid_entry(root['accounts'].get(account_id))
    if entry is None:
        return None
    expected = credential_digest(account, password)
    if not hmac.compare_digest(entry['credentialDigest'], expected):
        return None
    return {'token': entry['token'], 'uid': entry['uid'], 'uname': entry['uname']}


def _atomic_write(path: Path, payload: Mapping[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temp = path.with_name(f'.{path.name}.{uuid.uuid4().hex}.tmp')
    try:
        temp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding='utf-8')
        try:
            os.chmod(temp, stat.S_IRUSR | stat.S_IWUSR)
        except OSError:
            pass
        temp.replace(path)
    except OSError:
        raise NiAuthorizationStoreError('ni_authorization_store_unwritable') from None
    finally:
        try:
            temp.unlink(missing_ok=True)
        except OSError:
            pass


def save_authorization(
    inventory: Path | str | None,
    account_id: str,
    account: Any,
    password: Any,
    *,
    token: Any,
    uid: Any,
    uname: Any,
) -> bool:
    """Persist one authorization triple. Returns ``False`` when it is incomplete."""
    account_id = _clean(account_id)
    token_text = _valid_text(token, _MAX_TOKEN)
    uid_text = _valid_text(uid, _MAX_IDENTITY)
    uname_text = _valid_text(uname, _MAX_IDENTITY)
    if not (account_id and token_text and uid_text and uname_text):
        return False
    path = Path(inventory) if inventory is not None else default_store_path()
    root = _read_root(path)
    root['accounts'][account_id] = {
        'credentialDigest': credential_digest(account, password),
        'token': token_text,
        'uid': uid_text,
        'uname': uname_text,
        'capturedAt': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime()),
    }
    _atomic_write(path, root)
    return True


def clear_authorization(inventory: Path | str | None, account_id: str) -> bool:
    """Remove one cached authorization. Only the login layer should call this."""
    account_id = _clean(account_id)
    if not account_id:
        return False
    path = Path(inventory) if inventory is not None else default_store_path()
    root = _read_root(path)
    if account_id not in root['accounts']:
        return False
    del root['accounts'][account_id]
    _atomic_write(path, root)
    return True
