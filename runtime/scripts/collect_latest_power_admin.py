"""Latest ordinary alliance power, using existing pool JSON only.

No credential login, SDK refresh, MuMu, history database, or rating writes.
The host supplies an immutable, per-job target snapshot; all outputs are local
to that job and include a terminal row for every target, including failures.
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import io
import json
import os
import pathlib
import re
import time
import uuid
from collections import deque
from datetime import datetime, timezone
from types import SimpleNamespace
from urllib.parse import urlsplit

from account_task_lock import AccountLease, AccountBusy, account_keys
from jiuyou_existing_login_json import resolve_existing_login_material_data
from game_ws_session import open_authenticated_websocket
from login_diagnostics import LoginStageError
import direct_union_detail_ws as base
import direct_cross_top_unions_ws as cross

DEFAULT_CONCURRENCY = 8
MAX_RETRIES = 3
REQUEST_TIMEOUT = 15
TOTAL_TIMEOUT = 20 * 60
ACTIVITY_HEARTBEAT_INTERVAL = 5
ACTIVITY_MIN_WRITE_INTERVAL = .5
MAX_JSON_BYTES = 32 * 1024 * 1024
SAFE_ERRORS = {'no_usable_json', 'account_busy', 'login_failed', 'query_failed',
               'query_timeout', 'anti_abuse', 'incomplete_detail', 'timeout', 'stopped'}


class CollectionFailure(RuntimeError):
    def __init__(self, code):
        self.code = code if code in SAFE_ERRORS else 'query_failed'
        super().__init__(self.code)


def now():
    return datetime.now(timezone.utc).isoformat(timespec='milliseconds').replace('+00:00', 'Z')


def unsigned_power(value):
    if isinstance(value, bool) or not isinstance(value, (str, int)):
        return None
    text = str(value).strip()
    return str(int(text)) if re.fullmatch(r'[0-9]{1,128}', text) else None


def official_power(union_id, rows):
    matches = [row for row in rows if str((row.get('baseData') or {}).get('unionId')) == str(union_id)]
    return unsigned_power(matches[0].get('fightValue')) if len(matches) == 1 else None


def detail_power(union_id, decoded):
    """Only a same-alliance, complete, unique member list is a valid fallback."""
    info = (decoded.get('otherUnionData') or {}).get('baseData') or {}
    members = decoded.get('memberList') or []
    count = info.get('memberNum')
    if decoded.get('ret') != 0 or str(info.get('unionId')) != str(union_id):
        return None
    if isinstance(count, bool) or not isinstance(count, int) or not 1 <= count <= 1000 or len(members) != count:
        return None
    seen, total = set(), 0
    for member in members:
        player = member.get('playerData') or {}
        identity = unsigned_power(player.get('playerId'))
        power = unsigned_power(player.get('fightValue'))
        if identity in (None, '0') or identity in seen or power is None:
            return None
        seen.add(identity)
        total += int(power)
    return str(total)


def load_accounts(root):
    """Read configured materials without invoking credential/workbook sync helpers."""
    catalog = pathlib.Path(root) / 'secrets' / 'cross_accounts.local.json'
    try:
        if catalog.stat().st_size > 10 * 1024 * 1024:
            return []
        accounts = json.loads(catalog.read_text(encoding='utf-8-sig'))
    except (OSError, ValueError, UnicodeError):
        return []
    if not isinstance(accounts, list):
        return []
    found, seen = [], set()
    ids = [str(row.get('id') or '').strip() for row in accounts if isinstance(row, dict)]
    for account in accounts:
        if not isinstance(account, dict):
            continue
        identity = str(account.get('id') or '').strip()
        if not identity or ids.count(identity) != 1 or account.get('disabled') is True:
            continue
        if str(account.get('tokenStatus') or '').lower() in {'disabled', 'blocked', 'captcha', 'risk_control'}:
            continue
        try:
            material, login = resolve_existing_login_material_data(identity, accounts_file=catalog)
            # Existing materials alone provide the endpoint; do not accept arbitrary
            # browser URLs. Require encrypted WebSocket and no URL credentials.
            url = urlsplit(login['wsAddress'])
            if url.scheme != 'wss' or not url.hostname or url.username or url.password:
                continue
            key = (login['playerId'], str(material.resolve()).casefold())
            if any(('player', key[0]) == item or ('path', key[1]) == item for item in seen):
                continue
            keys = account_keys(identity, accounts_file=catalog, login_path=material)
            found.append({'id': identity, 'path': material, 'login': login, 'keys': keys})
            seen.update({('player', key[0]), ('path', key[1])})
        except (OSError, ValueError, RuntimeError, KeyError, TypeError):
            continue
    return found


async def receive(ws, wanted, timeout=REQUEST_TIMEOUT, *, tolerate_malformed=False):
    # Do not retain raw frames (which can contain login secrets). Bound both the
    # transport frame and the number of unrelated frames per response.
    deadline = time.monotonic() + timeout
    saw_malformed = False
    for _ in range(256):
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        try:
            frame = await asyncio.wait_for(ws.recv(), remaining)
        except asyncio.TimeoutError:
            break
        if not isinstance(frame, bytes):
            continue
        try:
            for message_id, _player, payload, _full in base.split_packets(frame):
                if message_id == wanted:
                    return payload
        except base.ProtoError:
            if not tolerate_malformed:
                raise
            # Match the daily login reader: a frame that cannot be parsed is
            # not the login reply. Continue within the same time/frame budget.
            saw_malformed = True
    if saw_malformed:
        raise base.ProtoError('未收到可解析的登录回包')
    raise CollectionFailure('query_timeout')


def check_ret(decoded, failure):
    code = decoded.get('ret')
    if code == 0 and not isinstance(code, bool):
        return
    # An unknown numeric return code is only a rejection, not evidence of risk.
    raise CollectionFailure(failure)


def failure_code(error, fallback):
    if isinstance(error, CollectionFailure):
        return error.code
    text = str(error).lower()
    if any(marker in text for marker in ('anti_abuse', 'captcha', 'verification', 'too frequent',
            'rate limit', 'anti-bot', 'risk control', '验证码', '频繁', '风控', '防刷')):
        return 'anti_abuse'
    if getattr(error, 'http_status', None) == 429 or getattr(getattr(error, 'response', None), 'status_code', None) == 429:
        return 'anti_abuse'
    return fallback


def connection_failure_bucket(error):
    if isinstance(error, LoginStageError):
        if error.phase == 'wss_connect':
            return 'connect'
        if error.phase == 'wss_login':
            if error.status == 'no_response':
                return 'loginTimeout'
            if error.status in {'rejected', 'expired'} and type(error.numeric_code) is int and error.numeric_code != 0:
                return 'loginRejected'
    return 'other'


async def connect(candidate):
    login = candidate['login']
    async def bounded_receive(ws, wanted, timeout, _frames):
        message_id = next(iter(wanted))
        try:
            payload = await receive(ws, message_id, timeout, tolerate_malformed=True)
        except base.ProtoError:
            raise LoginStageError('wss_login', 'invalid_response') from None
        except CollectionFailure as exc:
            if exc.code == 'query_timeout':
                # The shared login handshake expects TimeoutError to mean no
                # login reply. Keep the normal business receiver unchanged.
                raise TimeoutError from None
            raise
        return message_id, payload, []
    # Delegate authentication to the site's strict, audited handshake; override
    # only the receiver to avoid accumulating raw protocol frames for this job.
    names = ('websockets', 'build_packet', 'S_PLAYER_LOGIN', 'payload_login',
             'R_PLAYER_LOGIN', 'decode_rsp_login')
    protocol = SimpleNamespace(**{name: getattr(base, name) for name in names}, recv_until=bounded_receive)
    owner = SimpleNamespace(_quiet_login_diagnostics=True)
    ws, _response, _frames = await open_authenticated_websocket(protocol, owner,
        ws_url=login['wsAddress'], player_id=login['playerId'], token=login['token'],
        login_timeout=REQUEST_TIMEOUT, connect_kwargs={'open_timeout': 10,
            'max_size': 2 * 1024 * 1024, 'max_queue': 4, 'close_timeout': 2})
    return ws


async def query(ws, player_id, target):
    union_id = int(target['unionId'])
    await ws.send(base.build_packet(cross.S_UNION_LIST, player_id, base.enc_int(1, union_id)))
    decoded = cross.decode_rsp_union_list(await receive(ws, cross.R_UNION_LIST))
    check_ret(decoded, 'query_failed')
    power = official_power(target['unionId'], decoded.get('unionList') or [])
    if power is not None:
        return power, 'official_rank'
    await ws.send(base.build_packet(base.S_UNION_DETAIL, player_id,
        base.payload_union_detail(union_id, target['serverId'])))
    detail = base.decode_rsp_union_detail(await receive(ws, base.R_UNION_DETAIL))
    check_ret(detail, 'query_failed')
    power = detail_power(target['unionId'], detail)
    if power is None:
        raise CollectionFailure('incomplete_detail')
    return power, 'member_detail_sum'


async def close_socket(ws):
    closing = asyncio.create_task(ws.close())
    deadline = time.monotonic() + 3
    try:
        await asyncio.wait_for(asyncio.shield(closing), 3)
    except asyncio.CancelledError:
        # A global stop can arrive while a failed socket is already closing.
        # Keep its lease until bounded cleanup finishes; do not orphan close().
        try:
            await asyncio.wait_for(asyncio.shield(closing), max(0, deadline - time.monotonic()))
        except (Exception, asyncio.CancelledError):
            pass
    except Exception:
        pass
    finally:
        if not closing.done(): closing.cancel()
        await asyncio.gather(closing, return_exceptions=True)


def failure(target, code):
    return {**target, 'power': None, 'method': '', 'ok': False,
            'error': code if code in SAFE_ERRORS else 'query_failed', 'collectedAt': now()}


def validate_concurrency(value):
    if type(value) is not int or not 1 <= value <= 9007199254740991:
        raise ValueError('invalid_concurrency')
    return value


async def collect(targets, root, progress, *, concurrency=DEFAULT_CONCURRENCY, activity=None):
    concurrency = validate_concurrency(concurrency)
    loop = asyncio.get_running_loop()
    deadline = loop.time() + TOTAL_TIMEOUT
    accounts, pending = deque(), deque()
    results = {}
    stop = asyncio.Event()
    stop_reason = 'no_usable_json'
    last_report = 0.0
    completed = 0
    retry_pending = False
    retry_pending_count = 0
    round_number = 0
    activity_stage = 'loading_accounts'
    connection_failures = dict.fromkeys(('connect', 'loginTimeout', 'loginRejected', 'other'), 0)
    connecting_workers = querying_workers = 0
    next_activity_write = 0.0
    activity_timer = None

    def cancel_activity_timer():
        nonlocal activity_timer
        if activity_timer is not None:
            activity_timer.cancel()
            activity_timer = None

    def emit_activity():
        nonlocal next_activity_write
        if activity is None:
            return
        cancel_activity_timer()
        next_activity_write = loop.time() + ACTIVITY_MIN_WRITE_INTERVAL
        try:
            activity({'stage': activity_stage, 'updatedAt': now(), 'round': round_number,
                      'roundTotal': MAX_RETRIES + 1, 'retryPending': retry_pending_count,
                      'failures': dict(connection_failures)})
        except OSError:
            # Diagnostics are best effort; disk/reader contention here must
            # not affect results or change the collection's error handling.
            pass

    def set_activity_stage(stage, *, force=False):
        nonlocal activity_stage, activity_timer
        if activity is None or (stage == activity_stage and not force):
            return
        activity_stage = stage
        if force or loop.time() >= next_activity_write:
            emit_activity()
        elif activity_timer is None:
            # Fast replacement sockets can alternate connect/query many
            # times. Publish only the latest phase, without blocking on I/O
            # at every transition.
            activity_timer = loop.call_at(next_activity_write, emit_activity)

    async def heartbeat():
        while True:
            await asyncio.sleep(ACTIVITY_HEARTBEAT_INTERVAL)
            emit_activity()

    emit_activity()
    account_pool = load_accounts(root)

    def stopped():
        nonlocal stop_reason
        if not stop.is_set() and loop.time() >= deadline:
            stop_reason = 'timeout'; stop.set()
        return stop.is_set()

    def report(*, force=False):
        nonlocal last_report
        current = time.monotonic()
        # Polling is every two seconds. Bound checkpoint I/O and avoid rebuilding
        # a whole 30k-row JSON on every attempt. Flush each round and completion;
        # retryable failure rows remain durable but do not count as completed.
        if force or completed == len(targets) or current - last_report >= .5:
            progress([results[t['unionId']] for t in targets if t['unionId'] in results])
            last_report = current

    def record(row, *, will_retry=False):
        nonlocal completed, retry_pending_count
        previous = results.get(row['unionId'])
        was_pending = bool(previous and previous.get('retryPending'))
        retry_pending_count += int(will_retry) - int(was_pending)
        if will_retry:
            row['retryPending'] = True
        elif previous is None or was_pending:
            completed += 1
        results[row['unionId']] = row
        report()

    async def worker():
        nonlocal stop_reason, connecting_workers, querying_workers
        while accounts and pending and not stopped():
            candidate = accounts.popleft()
            lease, ws = None, None
            reusable = querying = False
            try:
                lock_root = os.environ.get('XDDQ_ACCOUNT_LOCK_ROOT') or pathlib.Path(root) / 'locks' / 'account-task-locks'
                lease = AccountLease(candidate['keys'], root=lock_root).acquire()
                # The shared handshake already bounds connect and receive. Await
                # it in this task so cancellation cannot orphan a returned socket
                # between an outer wait_for task and the owning worker.
                connecting_workers += 1
                try:
                    if not querying_workers:
                        set_activity_stage('connecting')
                    ws = await connect(candidate)
                except Exception as exc:
                    connection_failures[connection_failure_bucket(exc)] += 1
                    raise
                finally:
                    connecting_workers -= 1
                reusable = True
                if pending and not stop.is_set():
                    querying_workers += 1
                    querying = True
                    set_activity_stage('querying')
                while pending and not stopped():
                    target = pending.popleft()
                    try:
                        power, method = await asyncio.wait_for(query(ws, candidate['login']['playerId'], target), REQUEST_TIMEOUT * 2 + 2)
                        record({**target, 'power': power, 'method': method, 'ok': True, 'error': '', 'collectedAt': now()})
                    except asyncio.CancelledError:
                        record(failure(target, stop_reason if stop.is_set() else 'stopped'))
                        raise
                    except Exception as exc:
                        code = failure_code(exc, 'query_timeout' if isinstance(exc, TimeoutError) else 'query_failed')
                        if not stop.is_set(): stop_reason = code
                        if code == 'anti_abuse':
                            stop_reason = code; stop.set()
                        record(failure(target, code), will_retry=retry_pending and not stopped())
                        # Never send another request on a socket whose response may
                        # arrive late and be mistaken for the next target's reply.
                        break
            except asyncio.CancelledError:
                raise
            except AccountBusy:
                if not stop.is_set(): stop_reason = 'account_busy'
            except Exception as exc:
                code = failure_code(exc, 'login_failed')
                if not stop.is_set(): stop_reason = code
                if code == 'anti_abuse':
                    stop.set()
            finally:
                if querying:
                    querying_workers -= 1
                    if not querying_workers and connecting_workers and not stop.is_set():
                        set_activity_stage('connecting')
                if ws is not None:
                    await close_socket(ws)
                if lease is not None:
                    lease.release()
                # A query failure retires only this socket, not all remaining
                # targets. Reacquire the lease and open a fresh connection for
                # another target. Rejected login materials wait until next round.
                if reusable and pending and not stopped():
                    accounts.append(candidate)

    async def run_rounds():
        nonlocal retry_pending, round_number
        if not account_pool:
            return  # No existing JSON: never spin or fall back to SDK refresh.
        for attempt in range(MAX_RETRIES + 1):
            if stopped(): break
            remaining = [target for target in targets if target['unionId'] not in results or results[target['unionId']].get('retryPending')]
            if not remaining: break
            retry_pending = attempt < MAX_RETRIES
            accounts.extend(account_pool)
            pending.extend(remaining)
            round_number = attempt + 1
            set_activity_stage('connecting', force=True)
            await asyncio.gather(*(worker() for _ in range(min(concurrency, len(account_pool), len(remaining)))))
            if stopped(): break
            # Busy/rejected accounts may leave targets unqueried. Preserve their
            # failure too, with the same bounded retry policy and no lost rows.
            while pending:
                record(failure(pending.popleft(), stop_reason), will_retry=retry_pending)
            accounts.clear()
            report(force=True)

    combined = asyncio.create_task(run_rounds())
    watcher = asyncio.create_task(stop.wait())
    ticker = asyncio.create_task(heartbeat()) if activity is not None else None
    try:
        done, _pending = await asyncio.wait([combined, watcher], timeout=max(0, deadline - loop.time()), return_when=asyncio.FIRST_COMPLETED)
        if not done:
            stop_reason = 'timeout'; stop.set()
        if combined in done:
            combined.result()
    except asyncio.CancelledError:
        stop_reason = 'stopped'; stop.set()
        raise
    finally:
        if not combined.done(): combined.cancel()
        watcher.cancel()
        cancel_activity_timer()
        cleanup = [combined, watcher]
        if ticker is not None:
            ticker.cancel()
            cleanup.append(ticker)
        await asyncio.gather(*cleanup, return_exceptions=True)
        for target in targets:
            row = results.get(target['unionId'])
            if row is None:
                record(failure(target, stop_reason))
            elif row.get('retryPending'):
                record(failure(target, stop_reason if stop.is_set() else row['error']))
        set_activity_stage('finishing', force=True)
        report(force=True)
    return [results[target['unionId']] for target in targets]


def csv_text(rows):
    def safe(value):
        text = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]', '', str(value or ''))
        return "'" + text if re.match(r'^\s*[=+\-@]', text) else text
    output = io.StringIO(newline='')
    writer = csv.writer(output)
    writer.writerow(['采集时间', '妖盟编号', '妖盟名称', '精确战力', '战力（万亿）'])
    for row in rows:
        power = row['power']
        if power is not None:
            scaled = (int(power) + 500_000_000) // 1_000_000_000
            display = f'{scaled // 1000}.{scaled % 1000:03d}万亿'
        else:
            display = ''
        writer.writerow([safe(value) for value in [row['collectedAt'], row['unionId'], row['unionName'], power or '', display]])
    return output.getvalue()


def atomic_write(file, text):
    temporary = file.with_name('.' + file.name + '.' + uuid.uuid4().hex + '.tmp')
    try:
        with temporary.open('x', encoding='utf-8', newline='') as handle:
            handle.write(text)
        os.chmod(temporary, 0o600)
        for attempt in range(4):
            try:
                os.replace(temporary, file)
                return
            except PermissionError:
                if attempt == 3: raise
                time.sleep(0.025 * (attempt + 1))
    finally:
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--job-dir', required=True)
    parser.add_argument('--runtime-root', required=True)
    args = parser.parse_args()
    directory = pathlib.Path(args.job_dir).resolve(strict=True)
    root = pathlib.Path(args.runtime_root).resolve(strict=True)
    input_path = directory / 'input.json'
    if input_path.is_symlink() or input_path.stat().st_size > MAX_JSON_BYTES:
        raise ValueError('invalid_input')
    snapshot = json.loads(input_path.read_text(encoding='utf-8-sig'))
    if not isinstance(snapshot, dict):
        raise ValueError('invalid_input')
    concurrency = validate_concurrency(snapshot.get('concurrency', DEFAULT_CONCURRENCY))
    targets = snapshot['targets']
    if not isinstance(targets, list) or not 1 <= len(targets) <= 30000:
        raise ValueError('invalid_targets')
    seen = set()
    for row in targets:
        if not isinstance(row, dict) or not re.fullmatch(r'[1-9][0-9]{9,10}', str(row.get('unionId', ''))):
            raise ValueError('invalid_target')
        if row['unionId'] in seen or not isinstance(row.get('serverId'), int) or not 100000 <= row['serverId'] <= 9999999:
            raise ValueError('invalid_target')
        seen.add(row['unionId'])

    def progress(rows):
        atomic_write(directory / 'results.json', json.dumps(rows, ensure_ascii=False))
        completed = [row for row in rows if not row.get('retryPending')]
        succeeded = sum(row['ok'] for row in completed)
        atomic_write(directory / 'progress.json', json.dumps({'completed': len(completed), 'succeeded': succeeded, 'failed': len(completed) - succeeded}))

    def activity(snapshot):
        atomic_write(directory / 'activity.json', json.dumps(snapshot))

    results = asyncio.run(collect(targets, root, progress, concurrency=concurrency, activity=activity))
    atomic_write(directory / 'result.csv', '\ufeff' + csv_text(results))


if __name__ == '__main__':
    try:
        main()
    except Exception:
        # Process supervisor records a safe failure and fills remaining target rows.
        raise SystemExit(1) from None
