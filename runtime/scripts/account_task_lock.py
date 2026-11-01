"""Account-scoped OS leases, shared only by an explicitly inherited task.

Files contain random ownership tokens, never credentials. Every participant holds
its own OS lock, so an exiting parent cannot free a still-running child session.
"""
import contextlib
import contextvars
import csv
import hashlib
import functools
import inspect
import json
import os
import pathlib
import secrets
import time

ENV = 'XDDQ_ACCOUNT_TASK_LEASES'
DEFAULT_ROOT = pathlib.Path(__file__).resolve().parents[1] / 'locks' / 'account-task-locks'
_owners = contextvars.ContextVar('account_task_owners', default={})


class AccountBusy(RuntimeError):
    def __init__(self):
        super().__init__('该游戏账号正在执行其他任务，请等待该账号任务结束')


def _lock(handle, exclusive, blocking=False):
    if os.name != 'nt':
        import fcntl
        fcntl.flock(handle, (fcntl.LOCK_EX if exclusive else fcntl.LOCK_SH)
                    | (0 if blocking else fcntl.LOCK_NB))
        return
    import ctypes
    import msvcrt
    from ctypes import wintypes
    class Overlapped(ctypes.Structure):
        _fields_ = [('Internal', ctypes.c_size_t), ('InternalHigh', ctypes.c_size_t),
                    ('Offset', wintypes.DWORD), ('OffsetHigh', wintypes.DWORD),
                    ('hEvent', wintypes.HANDLE)]
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    fn = kernel.LockFileEx
    fn.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD,
                   wintypes.DWORD, wintypes.DWORD, ctypes.POINTER(Overlapped)]
    fn.restype = wintypes.BOOL
    # Lock beyond the token bytes: the token remains readable under a shared lease.
    overlap = Overlapped(Offset=4096)
    if not fn(msvcrt.get_osfhandle(handle.fileno()),
              (2 if exclusive else 0) | (0 if blocking else 1), 0, 1, 0,
              ctypes.byref(overlap)):
        raise ctypes.WinError(ctypes.get_last_error())


def _unlock(handle):
    if os.name != 'nt':
        import fcntl
        fcntl.flock(handle, fcntl.LOCK_UN)
        return
    import ctypes
    import msvcrt
    from ctypes import wintypes
    class Overlapped(ctypes.Structure):
        _fields_ = [('Internal', ctypes.c_size_t), ('InternalHigh', ctypes.c_size_t),
                    ('Offset', wintypes.DWORD), ('OffsetHigh', wintypes.DWORD),
                    ('hEvent', wintypes.HANDLE)]
    kernel = ctypes.WinDLL('kernel32', use_last_error=True)
    fn = kernel.UnlockFileEx
    fn.argtypes = [wintypes.HANDLE, wintypes.DWORD, wintypes.DWORD,
                   wintypes.DWORD, ctypes.POINTER(Overlapped)]
    fn.restype = wintypes.BOOL
    if not fn(msvcrt.get_osfhandle(handle.fileno()), 0, 1, 0,
              ctypes.byref(Overlapped(Offset=4096))):
        raise ctypes.WinError(ctypes.get_last_error())


def _inherited():
    try:
        value = json.loads(os.environ.get(ENV, '{}'))
        return value if isinstance(value, dict) else {}
    except (TypeError, ValueError):
        return {}


def lease_environment(base=None):
    env = dict(os.environ if base is None else base)
    env[ENV] = json.dumps({**_inherited(), **_owners.get()})
    return env


class AccountLease:
    def __init__(self, keys, *, root=None):
        self.keys = sorted(set(str(key).strip() for key in keys if str(key).strip()))
        if not self.keys:
            raise ValueError('Account identity is required')
        self.root = pathlib.Path(root or os.environ.get('XDDQ_ACCOUNT_LOCK_ROOT') or
            (pathlib.Path(os.environ['XDDQ_RUNTIME_ROOT']) / 'locks' / 'account-task-locks'
             if os.environ.get('XDDQ_RUNTIME_ROOT') else DEFAULT_ROOT)).resolve()
        self.handles = []
        self.tokens = {}
        self.context_token = None

    def acquire(self):
        if self.handles:
            return self
        self.root.mkdir(parents=True, exist_ok=True)
        inherited = {**_inherited(), **_owners.get()}
        try:
            for key in self.keys:
                name = hashlib.sha256(key.encode('utf8')).hexdigest()
                identity = str(self.root / name)
                with (self.root / (name + '.guard')).open('a+b') as guard:
                    _lock(guard, True, True)
                    handle = (self.root / (name + '.lease')).open('a+b', buffering=0)
                    try:
                        try:
                            _lock(handle, True)
                        except OSError:
                            handle.seek(0)
                            token = handle.read(128).decode('ascii')
                            if not token or inherited.get(identity) != token:
                                raise AccountBusy() from None
                            _lock(handle, False)
                        else:
                            token = secrets.token_hex(32)
                            handle.seek(0)
                            handle.truncate()
                            handle.write(token.encode('ascii'))
                            _unlock(handle)
                            _lock(handle, False)
                        self.handles.append(handle)
                        self.tokens[identity] = token
                    except BaseException:
                        handle.close()
                        raise
        except BaseException:
            self.release()
            raise
        return self

    @contextlib.contextmanager
    def activate(self):
        token = _owners.set({**_owners.get(), **self.tokens})
        try:
            yield self
        finally:
            _owners.reset(token)

    def release(self):
        for handle in reversed(self.handles):
            handle.close()
        self.handles.clear()
        self.tokens.clear()

    def __enter__(self):
        self.acquire()
        self.context_token = _owners.set({**_owners.get(), **self.tokens})
        return self

    def __exit__(self, *_):
        if self.context_token is not None:
            _owners.reset(self.context_token)
            self.context_token = None
        self.release()


def account_keys(account_id, *, accounts_file=None, private_csv=None, login_path=None):
    """Resolve aliases without including secrets in messages or filesystem names."""
    keys = []
    account_id = str(account_id or '').strip()
    account = {}
    if accounts_file:
        catalog = pathlib.Path(accounts_file)
        try:
            rows = json.loads(catalog.read_text(encoding='utf-8-sig'))
            if isinstance(rows, dict):
                rows = rows.get('accounts', [])
            account = next((row for row in rows if str(row.get('id', '')) == account_id), {})
        except (OSError, ValueError, TypeError):
            pass
        private_csv = private_csv or catalog.with_name('cross_accounts.private.csv')
    if account_id:
        # Configuration IDs are local to a catalog; real shared identities are
        # joined by username/player/material aliases below, not by a reused ID.
        namespace = str(pathlib.Path(accounts_file or private_csv).resolve()).casefold() if (accounts_file or private_csv) else 'default'
        keys.append('config:' + namespace + ':' + account_id)
    if account.get('playerId'):
        keys.append('player:' + str(account['playerId']))
    if private_csv:
        try:
            with pathlib.Path(private_csv).open(encoding='utf-8-sig', newline='') as handle:
                rows = list(csv.DictReader(handle))
            matches = [row for row in rows if row.get('account_id', '').strip() == account_id]
            if not matches and account_id.startswith('cross-'):
                matches = [row for row in rows if not row.get('account_id', '').strip()
                           and row.get('region_id', '').strip() == account_id[6:]]
                if len(matches) != 1:
                    matches = []
            for row in matches:
                if row.get('account', '').strip():
                    keys.append('37:' + row['account'].strip().casefold())
                if row.get('player_id', '').strip():
                    keys.append('player:' + row['player_id'].strip())
        except (OSError, ValueError):
            pass
    material = login_path or account.get('loginMaterialPath')
    if material:
        path = pathlib.Path(material).resolve()
        keys.append('material:' + str(path).casefold())
        try:
            payload = json.loads(path.read_text(encoding='utf-8-sig'))
            rows = payload.get('results') or []
            for row in rows:
                parsed = row.get('parsed') or {}
                player = str(parsed.get('playerId') or '')
                if parsed.get('ret') == 0 and player.isascii() and player.isdecimal():
                    keys.append('player:' + player)
        except (OSError, ValueError, TypeError, AttributeError):
            pass
    return sorted(set(keys))


def account_lease(account_id, **kwargs):
    return AccountLease(account_keys(account_id, **kwargs))


def cli_account_lease(args):
    """Keep a spawned protocol worker alive under the parent's account lease."""
    keys = account_keys(getattr(args, 'account_id', ''),
                        accounts_file=getattr(args, 'accounts_file', None),
                        login_path=getattr(args, 'login_json', None))
    player_id = getattr(args, 'login_player_id', 0)
    if player_id:
        keys.append('player:' + str(player_id))
    return AccountLease(keys)


def task_lease(resolve_keys, *, on_busy=None):
    """Keep a lease for a complete sync/async operation, not just its login."""
    def decorate(fn):
        signature = inspect.signature(fn)
        def arguments(args, kwargs):
            bound = signature.bind(*args, **kwargs)
            bound.apply_defaults()
            return bound.arguments
        if inspect.iscoroutinefunction(fn):
            @functools.wraps(fn)
            async def asynchronous(*args, **kwargs):
                values = arguments(args, kwargs)
                try:
                    lease = AccountLease(resolve_keys(values)).acquire()
                except AccountBusy:
                    if on_busy:
                        return on_busy(values)
                    raise
                try:
                    with lease.activate():
                        return await fn(*args, **kwargs)
                finally:
                    lease.release()
            return asynchronous
        @functools.wraps(fn)
        def synchronous(*args, **kwargs):
            values = arguments(args, kwargs)
            try:
                lease = AccountLease(resolve_keys(values)).acquire()
            except AccountBusy:
                if on_busy:
                    return on_busy(values)
                raise
            try:
                with lease.activate():
                    return fn(*args, **kwargs)
            finally:
                lease.release()
        return synchronous
    return decorate


def busy_job(values, *, jobs_dir=None):
    """Busy is a skipped task, never bad credentials or expired material."""
    import uuid
    from datetime import datetime, timezone
    job_id = str(values.get('job_id') or uuid.uuid4())
    import re
    if not re.fullmatch(r'[A-Za-z0-9_-]{1,128}', job_id):
        raise ValueError('Invalid job id')
    now = datetime.now(timezone.utc).isoformat()
    result = dict(id=job_id, jobId=job_id, accountId=values.get('account_id', ''),
                  ok=False, status='failed', errorCode='account_busy', skipped=True,
                  message=str(AccountBusy()), error=str(AccountBusy()),
                  createdAt=now, finishedAt=now)
    directory = pathlib.Path(jobs_dir or os.environ.get('XDDQ_OUTPUTS_ROOT') or
                             pathlib.Path(__file__).resolve().parents[1] / 'outputs')
    if jobs_dir is None:
        directory = directory / 'collection_jobs'
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / (job_id + '.json')
    temp = path.with_name('.' + path.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        temp.write_text(json.dumps(result, ensure_ascii=False), encoding='utf8')
        temp.replace(path)
    finally:
        temp.unlink(missing_ok=True)
    return result


@contextlib.contextmanager
def storage_lock(path, *, timeout=15):
    """Short read/modify/write transaction; never hold over network operations."""
    lease = AccountLease(['storage:' + str(pathlib.Path(path).resolve()).casefold()])
    deadline = time.monotonic() + timeout
    while True:
        try:
            lease.acquire()
            break
        except AccountBusy:
            if time.monotonic() >= deadline:
                raise TimeoutError('账号资料写入繁忙，请稍后重试') from None
            time.sleep(.02)
    try:
        with lease.activate():
            yield
    finally:
        lease.release()


def storage_transaction(resolve_path):
    def decorate(fn):
        signature = inspect.signature(fn)
        @functools.wraps(fn)
        def wrapped(*args, **kwargs):
            bound = signature.bind(*args, **kwargs)
            bound.apply_defaults()
            with storage_lock(resolve_path(bound.arguments)):
                return fn(*args, **kwargs)
        return wrapped
    return decorate


if __name__ == '__main__':
    import sys
    if len(sys.argv) != 3 or sys.argv[1] != '--storage-lock':
        raise SystemExit(2)
    with storage_lock(sys.argv[2]):
        # Private IPC only: random ownership tokens, no account data.
        print(json.dumps({'leases': lease_environment()[ENV]}), flush=True)
        sys.stdin.buffer.read(1)
