"""Opt-in, one-shot, secret-free local geometry observations.

No directories are created by this module. A short-lived marker in the existing
runtime output directory is atomically consumed before a recorder is returned.
Every public operation is best-effort and must never alter solver behaviour.
"""
from __future__ import annotations

import json
import math
from numbers import Real
import os
from pathlib import Path
import secrets
import stat
import threading
import time
from typing import Any

from .common import REASONS

__all__ = ['Observation', 'claim_observation']

_VERSION = 1
_MAX_MARKER_BYTES = 256
_MAX_OUTPUT_BYTES = 16384
_MAX_COORDINATE = 32768.0
_MAX_CANDIDATES = 16
_STAGES = frozenset({'before_drag', 'before_release', 'after_release'})
_OUTCOMES = REASONS | frozenset({'success', 'unknown'})
_CLAIM_TOKEN = object()


def _number(value: Any) -> float:
    if isinstance(value, bool) or not isinstance(value, Real):
        raise ValueError
    result = float(value)
    if not math.isfinite(result):
        raise ValueError
    return result


def _mapping(value: Any) -> dict:
    # Do not call arbitrary Mapping implementations or copy unknown fields.
    if type(value) is not dict:
        raise ValueError
    return value


def _size(value: Any) -> dict[str, float]:
    value = _mapping(value)
    result = {key: _number(value.get(key)) for key in ('width', 'height')}
    if any(not 0 < item <= _MAX_COORDINATE for item in result.values()):
        raise ValueError
    return result


def _rect(value: Any, bounds: dict[str, float]) -> dict[str, float]:
    value = _mapping(value)
    result = {key: _number(value.get(key)) for key in ('x', 'y', 'width', 'height')}
    if (result['x'] < 0 or result['y'] < 0
            or result['width'] <= 0 or result['height'] <= 0
            or result['x'] + result['width'] > bounds['width']
            or result['y'] + result['height'] > bounds['height']):
        raise ValueError
    return result


def _point(value: Any, bounds: dict[str, float]) -> dict[str, float]:
    if type(value) not in (list, tuple) or len(value) != 2:
        raise ValueError
    x, y = (_number(item) for item in value)
    if not 0 <= x <= bounds['width'] or not 0 <= y <= bounds['height']:
        raise ValueError
    return {'x': x, 'y': y}


def _candidates(value: Any, bounds: dict[str, float]) -> list[dict]:
    if type(value) not in (list, tuple):
        raise ValueError
    result = []
    # Bound traversal as well as output; later input is deliberately ignored.
    for item in value[:_MAX_CANDIDATES]:
        try:
            item = _mapping(item)
            is_handle = item.get('is_handle')
            if type(is_handle) is not bool:
                continue
            result.append({'is_handle': is_handle,
                           'rect': _rect(item.get('rect'), bounds)})
        except Exception:
            continue
    return result


def _geometry(value: Any) -> dict:
    value = _mapping(value)
    outer, inner = _mapping(value.get('outer')), _mapping(value.get('inner'))
    root_size, child_size = _size(outer.get('viewport')), _size(inner.get('viewport'))
    frame = _rect(outer.get('frame'), root_size)
    if frame['width'] != child_size['width'] or frame['height'] != child_size['height']:
        raise ValueError
    safe_inner = {'viewport': child_size}
    for key in ('background', 'handle', 'watermark'):
        safe_inner[key] = _rect(inner.get(key), child_size)
    safe_inner['candidates'] = _candidates(inner.get('candidates'), child_size)
    return {'outer': {'frame': frame, 'viewport': root_size}, 'inner': safe_inner}


def _remove(path: Path | None) -> None:
    if path is not None:
        try:
            path.unlink(missing_ok=True)
        except Exception:
            pass


def _strict_object(pairs: list[tuple[str, Any]]) -> dict:
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError
        result[key] = value
    return result


def _same_file(left: os.stat_result, right: os.stat_result) -> bool:
    return left.st_dev == right.st_dev and left.st_ino == right.st_ino


def claim_observation(*, runtime_root: Any = None, now: Any = None) -> Observation | None:
    """Atomically consume one valid opt-in marker, otherwise return ``None``.

    ``now`` is a Unix timestamp override for deterministic offline tests. The
    marker must be a regular, non-symlink file containing exactly version 1 and
    an expiry strictly after now and no more than one hour in the future.
    Missing/invalid/unreadable markers never raise and never create a directory.
    """
    claimed = None
    claimed_owned = False
    descriptor = None
    try:
        observed_at = _number(time.time() if now is None else now)
        if observed_at < 0:
            return None
        root = (Path(__file__).resolve().parents[2] if runtime_root is None
                else Path(runtime_root))
        directory = root / 'outputs' / 'automatic_captcha'
        marker = directory / 'observe-next.json'
        original = marker.lstat()
        if not stat.S_ISREG(original.st_mode):
            return None
        claimed = directory / ('.observe-next.' + secrets.token_hex(16) + '.claimed')
        os.rename(marker, claimed)
        claimed_owned = True
        claimed_stat = claimed.lstat()
        if (not stat.S_ISREG(claimed_stat.st_mode)
                or not _same_file(original, claimed_stat)
                or claimed_stat.st_size > _MAX_MARKER_BYTES):
            return None
        flags = (os.O_RDONLY | getattr(os, 'O_BINARY', 0)
                 | getattr(os, 'O_NOFOLLOW', 0) | getattr(os, 'O_NONBLOCK', 0))
        descriptor = os.open(claimed, flags)
        opened = os.fstat(descriptor)
        latest = claimed.lstat()
        if (not stat.S_ISREG(opened.st_mode) or not stat.S_ISREG(latest.st_mode)
                or not _same_file(claimed_stat, opened)
                or not _same_file(opened, latest)
                or opened.st_size > _MAX_MARKER_BYTES):
            return None
        with os.fdopen(descriptor, 'rb') as stream:
            descriptor = None
            raw = stream.read(_MAX_MARKER_BYTES + 1)
        if len(raw) > _MAX_MARKER_BYTES:
            return None
        marker_data = json.loads(raw.decode('utf-8'), object_pairs_hook=_strict_object)
        if (type(marker_data) is not dict
                or set(marker_data) != {'version', 'expiresAtUnix'}
                or type(marker_data['version']) is not int
                or marker_data['version'] != _VERSION):
            return None
        expires_at = _number(marker_data['expiresAtUnix'])
        if not observed_at < expires_at <= observed_at + 3600:
            return None
        return Observation(directory, observed_at, _token=_CLAIM_TOKEN)
    except Exception:
        return None
    finally:
        if descriptor is not None:
            try:
                os.close(descriptor)
            except Exception:
                pass
        if claimed_owned:
            _remove(claimed)


class Observation:
    """A recorder returned only after a successful one-shot marker claim.

    ``start``/``end`` are root-viewport CSS coordinates (the validated CDP input
    points). Geometry and snapshot payloads are copied by numeric allowlist;
    unknown keys, text and opaque objects are never retained or serialized.
    """

    def __init__(self, directory: Path, observed_at: float, *, _token: object):
        if _token is not _CLAIM_TOKEN:
            raise ValueError
        self._directory = directory
        self._observed_at = observed_at
        self._plan = None
        self._snapshots = []
        self._stages = set()
        self._finished = False
        self._lock = threading.Lock()

    def record_plan(self, start: Any, end: Any, geometry: Any,
                    gap_score: Any = None, piece_score: Any = None) -> None:
        """Keep a sanitized numeric plan; malformed observations are ignored."""
        try:
            with self._lock:
                if self._finished:
                    return
                safe_geometry = _geometry(geometry)
                bounds = safe_geometry['outer']['viewport']
                plan = {'start': _point(start, bounds), 'end': _point(end, bounds),
                        'geometry': safe_geometry}
                for key, raw in (('gapScore', gap_score), ('pieceScore', piece_score)):
                    try:
                        score = _number(raw)
                        if 0 <= score <= 1:
                            plan[key] = score
                    except Exception:
                        pass
                self._plan = plan
        except Exception:
            pass

    def snapshot(self, stage: Any, payload: Any) -> None:
        """Keep at most one snapshot per fixed stage, at most three total."""
        try:
            with self._lock:
                if (self._finished or type(stage) is not str or stage not in _STAGES
                        or stage in self._stages or len(self._snapshots) >= 3):
                    return
                payload = _mapping(payload)
                if payload.get('available') is False:
                    safe = {'stage': stage, 'available': False}
                else:
                    bounds = (self._plan['geometry']['inner']['viewport']
                              if self._plan is not None else
                              {'width': _MAX_COORDINATE, 'height': _MAX_COORDINATE})
                    hit_handle = payload.get('hit_handle')
                    if type(hit_handle) is not bool:
                        return
                    safe = {'stage': stage,
                            'handle': _rect(payload.get('handle'), bounds),
                            'background': _rect(payload.get('background'), bounds),
                            'candidates': _candidates(payload.get('candidates'), bounds),
                            'hit_handle': hit_handle}
                self._snapshots.append(safe)
                self._stages.add(stage)
        except Exception:
            pass

    def finish(self, outcome: Any, verify_code: Any = None,
               callback_called: Any = False, proof_present: Any = False) -> None:
        """Attempt one private atomic output write, without logging or retry."""
        temporary = None
        descriptor = None
        created = False
        try:
            with self._lock:
                if self._finished:
                    return
                self._finished = True
                safe_outcome = (outcome if type(outcome) is str and outcome in _OUTCOMES
                                else 'unknown')
                data = {'version': _VERSION, 'observedAtUnix': self._observed_at,
                        'snapshots': self._snapshots, 'outcome': safe_outcome,
                        'callbackCalled': callback_called if type(callback_called) is bool else False,
                        'proofPresent': proof_present if type(proof_present) is bool else False}
                if self._plan is not None:
                    data['plan'] = self._plan
                if type(verify_code) is int and 1 <= verify_code <= 999999:
                    data['verifyCode'] = verify_code
                raw = json.dumps(data, allow_nan=False, ensure_ascii=True,
                                 separators=(',', ':'), sort_keys=True).encode('utf-8')
                if len(raw) > _MAX_OUTPUT_BYTES:
                    return
                temporary = self._directory / ('.observe-last.' + secrets.token_hex(16) + '.tmp')
                flags = (os.O_WRONLY | os.O_CREAT | os.O_EXCL
                         | getattr(os, 'O_BINARY', 0) | getattr(os, 'O_NOFOLLOW', 0))
                descriptor = os.open(temporary, flags, 0o600)
                created = True
                with os.fdopen(descriptor, 'wb') as stream:
                    descriptor = None
                    stream.write(raw)
                    stream.flush()
                    os.fsync(stream.fileno())
                os.replace(temporary, self._directory / 'observe-last.json')
        except Exception:
            pass
        finally:
            if descriptor is not None:
                try:
                    os.close(descriptor)
                except Exception:
                    pass
            if created:
                _remove(temporary)
