"""Safely import Jiuyou collector packages through the admin HTTP endpoint.

The Jiuyou pool collector deliberately writes credential-free JSON packages and
does not write the site's SQLite database.  This bridge is the separate,
conservative hand-off: it validates every package locally, then calls the
existing ``POST /local-admin/jiuyou/imports`` endpoint one package at a time.

No account, session, cookie, or package contents are printed.  Authentication
is supplied only through an environment variable (normally
``WENDINGTAI_ADMIN_COOKIE``), so it is not accidentally put in a command line,
receipt, or log.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
from datetime import datetime
from typing import Any, Iterable
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit, urlunsplit, quote
from urllib.request import Request, urlopen
import uuid


MAX_PACKAGE_BYTES = 1_048_576
MAX_TEXT = 64
MAX_SAFE_INTEGER = 9_007_199_254_740_991
JIUYOU_ZONE_COUNT = 20
IMPORT_PATH = "/local-admin/jiuyou/imports"
SUCCESS_STATUSES = frozenset({"created", "updated", "duplicate"})
ROOT_FIELDS = frozenset({"format", "version", "exportedAt", "capture"})
CAPTURE_FIELDS = frozenset({
    "eventMonth", "weekIndex", "resultWeekIndex", "createdAt",
    "zone", "half", "detectedZone", "detectedHalf", "primaryGameType",
    "primaryGroupId", "hasSettledScores", "groups",
})
GROUP_FIELDS = frozenset({"gameType", "groupId", "groupLabel", "tier", "alliances"})
LEGACY_ALLIANCE_FIELDS = frozenset({
    "seedRank", "unionId", "name", "leaderName", "power", "score", "overallRank",
})
# Newer collector exports also carry the latest within-group placement and
# city score; older archives with only the legacy fields stay importable.
ALLIANCE_FIELDS = LEGACY_ALLIANCE_FIELDS | frozenset({"groupRank", "cityScore"})


class ImportBridgeError(ValueError):
    """An expected, non-sensitive bridge error with a stable public code."""

    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


class ImportLockBusy(ImportBridgeError):
    def __init__(self):
        super().__init__("import_busy")


class ImportLock:
    """Small cross-platform exclusive lock; an existing lock is never deleted."""

    def __init__(self, path: Path):
        self.path = Path(path)
        self._fd: int | None = None

    def __enter__(self) -> "ImportLock":
        self.path.parent.mkdir(parents=True, exist_ok=True)
        created = False
        try:
            self._fd = os.open(str(self.path), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
            created = True
            os.write(self._fd, b"jiuyou-import-lock\n")
        except FileExistsError:
            raise ImportLockBusy()
        except OSError:
            if self._fd is not None:
                try:
                    os.close(self._fd)
                except OSError:
                    pass
                self._fd = None
            if created:
                try:
                    self.path.unlink()
                except OSError:
                    pass
            raise ImportBridgeError("lock_unavailable")
        return self

    def __exit__(self, _exc_type, _exc, _tb) -> None:
        if self._fd is not None:
            try:
                os.close(self._fd)
            finally:
                self._fd = None
                try:
                    self.path.unlink()
                except FileNotFoundError:
                    pass


def _reject_duplicate_pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ImportBridgeError("duplicate_json_field")
        result[key] = value
    return result


def _load_json(raw: bytes) -> Any:
    try:
        return json.loads(raw.decode("utf-8-sig"), object_pairs_hook=_reject_duplicate_pairs)
    except ImportBridgeError:
        raise
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise ImportBridgeError("invalid_json")


def _exact_fields(value: Any, fields: frozenset[str]) -> None:
    if not isinstance(value, dict) or frozenset(value) != fields:
        raise ImportBridgeError("invalid_fields")


def _text(value: Any, minimum: int, maximum: int, pattern: re.Pattern[str] | None = None) -> str:
    if not isinstance(value, str):
        raise ImportBridgeError("invalid_text")
    result = value.strip()
    if len(result) < minimum or len(result) > maximum or (pattern and not pattern.fullmatch(result)):
        raise ImportBridgeError("invalid_text")
    return result


def _integer(value: Any, minimum: int, maximum: int) -> int:
    # The TypeScript importer accepts JSON numbers and numeric strings.  Keep
    # the same useful compatibility while rejecting booleans and non-integral
    # values before they reach the server.
    if isinstance(value, bool):
        raise ImportBridgeError("invalid_integer")
    if isinstance(value, int):
        result = value
    elif isinstance(value, str) and re.fullmatch(r"[+-]?\d+", value.strip()):
        try:
            result = int(value.strip())
        except ValueError:
            raise ImportBridgeError("invalid_integer")
    else:
        raise ImportBridgeError("invalid_integer")
    if result < minimum or result > maximum:
        raise ImportBridgeError("invalid_integer")
    return result


def _optional_integer(value: Any, minimum: int, maximum: int) -> int | None:
    if value is None:
        return None
    return _integer(value, minimum, maximum)


def _timestamp(value: Any) -> str:
    result = _text(value, 1, 40)
    try:
        # ``fromisoformat`` accepts the ISO forms emitted by the collector and
        # rejects impossible dates.  A timezone is required for an artifact
        # that is going to be imported into a server with a different clock.
        parsed = datetime.fromisoformat(result.replace("Z", "+00:00"))
    except (TypeError, ValueError):
        raise ImportBridgeError("invalid_timestamp")
    if parsed.tzinfo is None:
        raise ImportBridgeError("invalid_timestamp")
    return result


def _month(value: Any) -> str:
    result = _text(value, 7, 7, re.compile(r"\d{4}-\d{2}"))
    try:
        month = int(result[5:7])
    except ValueError:
        raise ImportBridgeError("invalid_month")
    if not 1 <= month <= 12:
        raise ImportBridgeError("invalid_month")
    return result


def _group_location(group_id: int, game_type: int | None = None) -> tuple[int, str]:
    range_index = group_id // 100_000
    if game_type in (3, 4):
        if 16 <= range_index <= 35:
            return (range_index - 15, "upper" if range_index % 2 else "lower")
        if range_index >= 16:
            raise ImportBridgeError("group_id_out_of_range")
    if game_type in (1, 2):
        if not 1 <= range_index <= 40:
            raise ImportBridgeError("group_id_out_of_range")
    return ((range_index + 1) // 2, "upper" if range_index % 2 else "lower")


def _tier(game_type: int) -> str:
    return "divine" if game_type in (2, 4) else "elite"


def validate_package(payload: Any, expected: dict[str, Any] | None = None) -> dict[str, Any]:
    """Validate one package using the server's public import contract.

    The returned value is deliberately an aggregate scope summary, not the
    package itself.  Callers can safely include it in a job result.
    """
    _exact_fields(payload, ROOT_FIELDS)
    if payload.get("format") != "wendingtai-jiuyou-import" or payload.get("version") != 1:
        raise ImportBridgeError("unsupported_package")
    _timestamp(payload.get("exportedAt"))
    capture = payload.get("capture")
    _exact_fields(capture, CAPTURE_FIELDS)
    event_month = _month(capture.get("eventMonth"))
    week_index = _integer(capture.get("weekIndex"), 1, 4)
    result_week_index = _integer(capture.get("resultWeekIndex"), 0, 4)
    _timestamp(capture.get("createdAt"))
    zone = _integer(capture.get("zone"), 1, JIUYOU_ZONE_COUNT)
    half = _text(capture.get("half"), 1, 8)
    detected_zone = _integer(capture.get("detectedZone"), 1, JIUYOU_ZONE_COUNT)
    detected_half = _text(capture.get("detectedHalf"), 1, 8)
    if half not in ("upper", "lower", "final") or detected_half not in ("upper", "lower"):
        raise ImportBridgeError("invalid_scope")
    if (half != "final" and zone != detected_zone) or (half != "final" and half != detected_half):
        raise ImportBridgeError("scope_mismatch")
    primary_game_type = _integer(capture.get("primaryGameType"), 1, 4)
    primary_group_id = _integer(capture.get("primaryGroupId"), 100_000, MAX_SAFE_INTEGER)
    if not isinstance(capture.get("hasSettledScores"), bool):
        raise ImportBridgeError("invalid_settlement_flag")
    raw_groups = capture.get("groups")
    if not isinstance(raw_groups, list) or not 1 <= len(raw_groups) <= 48:
        raise ImportBridgeError("invalid_groups")

    seen_groups: set[tuple[int, int]] = set()
    seen_unions: set[str] = set()
    total_alliances = 0
    primary_present = False
    for raw_group in raw_groups:
        _exact_fields(raw_group, GROUP_FIELDS)
        game_type = _integer(raw_group.get("gameType"), 1, 4)
        group_id = _integer(raw_group.get("groupId"), 100_000, MAX_SAFE_INTEGER)
        if _tier(game_type) != raw_group.get("tier"):
            raise ImportBridgeError("invalid_group")
        try:
            location = _group_location(group_id, game_type)
        except ImportBridgeError:
            raise
        if location != (detected_zone, detected_half) or (half == "final" and game_type not in (3, 4)):
            raise ImportBridgeError("scope_mismatch")
        key = (game_type, group_id)
        if key in seen_groups:
            raise ImportBridgeError("duplicate_group")
        seen_groups.add(key)
        if key == (primary_game_type, primary_group_id):
            primary_present = True
        _text(raw_group.get("groupLabel"), 0, 48)
        alliances = raw_group.get("alliances")
        if not isinstance(alliances, list) or not 1 <= len(alliances) <= 12:
            raise ImportBridgeError("invalid_alliances")
        seed_ranks: set[int] = set()
        for raw_alliance in alliances:
            if (
                not isinstance(raw_alliance, dict)
                or frozenset(raw_alliance) not in (LEGACY_ALLIANCE_FIELDS, ALLIANCE_FIELDS)
            ):
                raise ImportBridgeError("invalid_fields")
            seed_rank = _integer(raw_alliance.get("seedRank"), 1, 12)
            union_id = _text(raw_alliance.get("unionId"), 1, 32, re.compile(r"\d+"))
            _text(raw_alliance.get("name"), 1, MAX_TEXT)
            _text(raw_alliance.get("leaderName"), 0, MAX_TEXT)
            power = raw_alliance.get("power")
            if power is not None:
                _text(power, 1, 40, re.compile(r"\d+"))
            _optional_integer(raw_alliance.get("score"), 0, 10_000)
            _optional_integer(raw_alliance.get("overallRank"), 1, 1_000_000)
            _optional_integer(raw_alliance.get("groupRank"), 1, 12)
            _optional_integer(raw_alliance.get("cityScore"), 0, 1_000_000)
            if seed_rank in seed_ranks or union_id in seen_unions:
                raise ImportBridgeError("duplicate_alliance")
            seed_ranks.add(seed_rank)
            seen_unions.add(union_id)
            total_alliances += 1
    if not primary_present:
        raise ImportBridgeError("primary_group_missing")

    expected = expected or {}
    if expected.get("eventMonth") is not None and event_month != expected["eventMonth"]:
        raise ImportBridgeError("event_month_mismatch")
    for field, value in (("weekIndex", week_index), ("zone", zone), ("half", half)):
        if expected.get(field) is not None and value != expected[field]:
            raise ImportBridgeError(f"{field[0].lower() + field[1:]}_mismatch")
    return {
        "eventMonth": event_month,
        "weekIndex": week_index,
        "zone": zone,
        "half": half,
        "groupCount": len(raw_groups),
        "allianceCount": total_alliances,
    }


def _read_package(path: Path, expected: dict[str, Any] | None = None) -> tuple[dict[str, Any], bytes, str]:
    try:
        raw = path.read_bytes()
    except OSError:
        raise ImportBridgeError("package_unreadable")
    if len(raw) > MAX_PACKAGE_BYTES:
        raise ImportBridgeError("package_too_large")
    payload = _load_json(raw)
    # A collect run directory also contains discovery scope artifacts.  They
    # are valid JSON, but have no import envelope and must be ignored rather
    # than treated as malformed upload packages.
    if isinstance(payload, dict) and "format" not in payload:
        raise ImportBridgeError("not_import_package")
    summary = validate_package(payload, expected)
    body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    if len(body) > MAX_PACKAGE_BYTES:
        raise ImportBridgeError("package_too_large")
    return summary, body, hashlib.sha256(body).hexdigest()


def _input_files(inputs: Iterable[Path]) -> tuple[list[Path], list[str]]:
    files: list[Path] = []
    skipped: list[str] = []
    for raw in inputs:
        path = Path(raw).expanduser()
        if not path.exists():
            raise ImportBridgeError("input_missing")
        if path.is_dir():
            candidates = sorted(item for item in path.rglob("*.json") if item.is_file())
        else:
            candidates = [path]
        for candidate in candidates:
            # The pool writes job.json beside package files.  It is metadata,
            # not an import package, and must not make a valid run fail.
            if candidate.name == "job.json" or candidate.name.startswith("."):
                skipped.append("metadata")
                continue
            files.append(candidate)
    return files, skipped


def _load_receipt(path: Path | None) -> dict[str, Any]:
    if path is None or not path.exists():
        return {"version": 1, "packages": {}}
    try:
        raw = path.read_bytes()
        if len(raw) > MAX_PACKAGE_BYTES:
            raise ImportBridgeError("receipt_too_large")
        value = _load_json(raw)
    except ImportBridgeError:
        raise
    except OSError:
        raise ImportBridgeError("receipt_unreadable")
    if not isinstance(value, dict) or value.get("version") != 1 or not isinstance(value.get("packages"), dict):
        raise ImportBridgeError("invalid_receipt")
    return value


def _write_receipt(path: Path, receipt: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        temporary.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding="utf-8")
        temporary.replace(path)
    except OSError:
        raise ImportBridgeError("receipt_write_failed")
    finally:
        try:
            temporary.unlink()
        except FileNotFoundError:
            pass


def _base_url(value: str) -> tuple[str, str]:
    try:
        parsed = urlsplit(value.strip())
    except ValueError:
        raise ImportBridgeError("invalid_base_url")
    if parsed.scheme not in ("http", "https") or not parsed.netloc or parsed.username or parsed.password:
        raise ImportBridgeError("invalid_base_url")
    if parsed.query or parsed.fragment:
        raise ImportBridgeError("invalid_base_url")
    origin = urlunsplit((parsed.scheme, parsed.netloc, "", "", ""))
    prefix = value.strip().rstrip("/")
    return origin, prefix + IMPORT_PATH


def _cookie_header(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value or any(char in value for char in "\r\n"):
        raise ImportBridgeError("admin_cookie_missing")
    if len(value) > 4096:
        raise ImportBridgeError("admin_cookie_invalid")
    # Accept either a complete Cookie header or the raw session value.  The
    # raw form is convenient for a systemd EnvironmentFile and is never logged.
    if "=" not in value:
        return "wendingtai_session=" + quote(value, safe="")
    if not re.search(r"(?:^|;)\s*wendingtai_session=", value):
        raise ImportBridgeError("admin_cookie_invalid")
    return value


def _safe_server_result(raw: bytes, status_code: int) -> dict[str, Any]:
    if not 200 <= status_code < 300:
        raise ImportBridgeError(f"http_{status_code}")
    if len(raw) > MAX_PACKAGE_BYTES:
        raise ImportBridgeError("server_response_too_large")
    value = _load_json(raw)
    if not isinstance(value, dict) or value.get("ok") is not True:
        raise ImportBridgeError("invalid_server_response")
    status = value.get("status")
    if status not in SUCCESS_STATUSES:
        raise ImportBridgeError("invalid_server_status")
    score_updates = _integer(value.get("scoreUpdateCount", 0), 0, MAX_SAFE_INTEGER)
    settled = _integer(value.get("settledGroupCount", 0), 0, MAX_SAFE_INTEGER)
    return {
        "status": status,
        "scoreUpdateCount": score_updates,
        "settledGroupCount": settled,
    }


def post_package(url: str, cookie: str, body: bytes, timeout: float) -> dict[str, Any]:
    request = Request(url, data=body, method="POST", headers={
        "Accept": "application/json",
        "Content-Type": "application/json; charset=utf-8",
        "Origin": urlsplit(url).scheme + "://" + urlsplit(url).netloc,
        "Cookie": cookie,
    })
    try:
        with urlopen(request, timeout=timeout) as response:
            return _safe_server_result(response.read(MAX_PACKAGE_BYTES + 1), response.status)
    except HTTPError as error:
        # Deliberately collapse the response body; the server may return a
        # diagnostic string that should not end up in unattended job output.
        raise ImportBridgeError(f"http_{error.code}")
    except (URLError, TimeoutError, OSError):
        raise ImportBridgeError("network_error")


def _summary_result(*, dry_run: bool, files: int, valid: int, invalid: int,
                    skipped: int, imported: int, created: int, updated: int,
                    duplicate: int, failed: int, deferred: int,
                    score_updates: int, settled: int, scopes: list[dict[str, Any]],
                    errors: list[dict[str, str]]) -> dict[str, Any]:
    return {
        "ok": invalid == 0 and failed == 0 and deferred == 0,
        "dryRun": dry_run,
        "filesConsidered": files,
        "validPackageCount": valid,
        "invalidPackageCount": invalid,
        "skippedCount": skipped,
        "importedCount": imported,
        "createdCount": created,
        "updatedCount": updated,
        "duplicateCount": duplicate,
        "failedCount": failed,
        "deferredCount": deferred,
        "scoreUpdateCount": score_updates,
        "settledGroupCount": settled,
        "scopes": scopes,
        "errors": errors,
    }


def run(inputs: Iterable[Path], *, expected: dict[str, Any] | None = None,
        base_url: str | None = None, cookie_env: str = "WENDINGTAI_ADMIN_COOKIE",
        dry_run: bool = False, receipt_file: Path | None = None,
        lock_file: Path | None = None, retry_recorded: bool = False,
        request_limit: int = 12, timeout: float = 30.0) -> dict[str, Any]:
    files, skipped = _input_files(inputs)
    valid_items: list[tuple[Path, dict[str, Any], bytes, str]] = []
    errors: list[dict[str, str]] = []
    for path in files:
        try:
            summary, body, fingerprint = _read_package(path, expected)
            valid_items.append((path, summary, body, fingerprint))
        except ImportBridgeError as error:
            if error.code == "not_import_package":
                skipped.append("not_import_package")
            else:
                errors.append({"file": f"#{len(errors) + 1}", "code": error.code})

    if errors:
        return _summary_result(
            dry_run=dry_run, files=len(files), valid=len(valid_items), invalid=len(errors),
            skipped=len(skipped), imported=0, created=0, updated=0, duplicate=0,
            failed=0, deferred=0, score_updates=0, settled=0,
            scopes=[item[1] for item in valid_items], errors=errors,
        )
    if not valid_items:
        return _summary_result(
            dry_run=dry_run, files=len(files), valid=0, invalid=0, skipped=len(skipped),
            imported=0, created=0, updated=0, duplicate=0, failed=0, deferred=0,
            score_updates=0, settled=0, scopes=[], errors=[],
        )
    # Same bytes listed twice are one package, not two requests.
    unique: list[tuple[Path, dict[str, Any], bytes, str]] = []
    seen: set[str] = set()
    for item in valid_items:
        if item[3] in seen:
            skipped.append("duplicate_package")
            continue
        seen.add(item[3])
        unique.append(item)
    valid_items = unique

    if dry_run:
        return _summary_result(
            dry_run=True, files=len(files), valid=len(valid_items), invalid=0, skipped=len(skipped),
            imported=0, created=0, updated=0, duplicate=0, failed=0, deferred=0,
            score_updates=0, settled=0, scopes=[item[1] for item in valid_items], errors=[],
        )
    resolved_package_paths = {item[0].resolve() for item in valid_items}
    if receipt_file is not None and receipt_file.resolve() in resolved_package_paths:
        return {"ok": False, "dryRun": False, "errorType": "configuration_error", "error": "receipt_conflicts_with_package"}
    if lock_file is not None and lock_file.resolve() in resolved_package_paths:
        return {"ok": False, "dryRun": False, "errorType": "configuration_error", "error": "lock_conflicts_with_package"}
    if not base_url:
        return {"ok": False, "dryRun": False, "errorType": "configuration_error", "error": "base_url_missing"}
    if request_limit < 1 or request_limit > 12 or timeout <= 0 or timeout > 120:
        return {"ok": False, "dryRun": False, "errorType": "configuration_error", "error": "invalid_request_limits"}
    try:
        origin, endpoint = _base_url(base_url)
        cookie = _cookie_header(cookie_env)
        receipt = _load_receipt(receipt_file)
    except ImportBridgeError as error:
        return {"ok": False, "dryRun": False, "errorType": "configuration_error", "error": error.code}

    recorded = receipt.get("packages", {})
    pending: list[tuple[Path, dict[str, Any], bytes, str]] = []
    duplicate_recorded = 0
    for item in valid_items:
        entry = recorded.get(item[3]) if isinstance(recorded, dict) else None
        if isinstance(entry, dict) and entry.get("status") in SUCCESS_STATUSES and not retry_recorded:
            duplicate_recorded += 1
        else:
            pending.append(item)
    deferred = max(0, len(pending) - request_limit)
    pending = pending[:request_limit]

    lock_path = lock_file or Path.cwd() / ".jiuyou-import.lock"
    imported = created = updated = duplicate = failed = 0
    score_updates = settled = 0
    errors = []
    with ImportLock(lock_path):
        for pending_index, (path, summary, body, fingerprint) in enumerate(pending):
            try:
                result = post_package(endpoint, cookie, body, timeout)
                imported += 1
                score_updates += result["scoreUpdateCount"]
                settled += result["settledGroupCount"]
                if result["status"] == "created":
                    created += 1
                elif result["status"] == "updated":
                    updated += 1
                else:
                    duplicate += 1
                if receipt_file is not None:
                    recorded[fingerprint] = {
                        "status": result["status"],
                        "processedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
                        "scope": summary,
                    }
                    _write_receipt(receipt_file, receipt)
            except ImportBridgeError as error:
                failed += 1
                errors.append({"file": f"#{pending_index + 1}", "code": error.code})
                deferred += len(pending) - pending_index - 1
                # A failed request is not recorded.  A later run can safely
                # retry it; the server endpoint itself is idempotent.
                break

    return _summary_result(
        dry_run=False, files=len(files), valid=len(valid_items), invalid=0,
        skipped=len(skipped) + duplicate_recorded, imported=imported,
        created=created, updated=updated, duplicate=duplicate, failed=failed,
        deferred=deferred, score_updates=score_updates, settled=settled,
        scopes=[item[1] for item in valid_items], errors=errors,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", nargs="+", type=Path, help="package JSON files or a run directory")
    parser.add_argument("--base-url", help="site origin, for example https://xddqhub.xyz")
    parser.add_argument("--cookie-env", default="WENDINGTAI_ADMIN_COOKIE",
                        help="environment variable holding the admin session cookie")
    parser.add_argument("--event-month", help="required for a live import, YYYY-MM")
    parser.add_argument("--week-index", type=int)
    parser.add_argument("--zone", type=int)
    parser.add_argument("--half", choices=("upper", "lower"))
    parser.add_argument("--dry-run", action="store_true", help="validate only; do not contact the site")
    parser.add_argument("--receipt-file", type=Path,
                        help="optional non-secret local receipt for successful package hashes")
    parser.add_argument("--lock-file", type=Path, help="exclusive lock path; never remove an existing lock")
    parser.add_argument("--retry-recorded", action="store_true",
                        help="re-submit hashes in the optional receipt (server remains idempotent)")
    parser.add_argument("--request-limit", type=int, default=12,
                        help="maximum HTTP imports per invocation (server limit is 12)")
    parser.add_argument("--timeout", type=float, default=30.0)
    args = parser.parse_args(argv)
    expected: dict[str, Any] = {}
    if args.event_month is not None:
        if not re.fullmatch(r"\d{4}-(0[1-9]|1[0-2])", args.event_month):
            print(json.dumps({"ok": False, "errorType": "configuration_error", "error": "invalid_event_month"}, ensure_ascii=False))
            return 2
        expected["eventMonth"] = args.event_month
    if args.week_index is not None:
        if not 1 <= args.week_index <= 4:
            print(json.dumps({"ok": False, "errorType": "configuration_error", "error": "invalid_week_index"}, ensure_ascii=False))
            return 2
        expected["weekIndex"] = args.week_index
    if args.zone is not None:
        if not 1 <= args.zone <= JIUYOU_ZONE_COUNT:
            print(json.dumps({"ok": False, "errorType": "configuration_error", "error": "invalid_zone"}, ensure_ascii=False))
            return 2
        expected["zone"] = args.zone
    if args.half is not None:
        expected["half"] = args.half
    if not args.dry_run and args.event_month is None:
        print(json.dumps({"ok": False, "errorType": "configuration_error", "error": "event_month_required"}, ensure_ascii=False))
        return 2
    try:
        result = run(
            args.inputs, expected=expected, base_url=args.base_url,
            cookie_env=args.cookie_env, dry_run=args.dry_run,
            receipt_file=args.receipt_file, lock_file=args.lock_file,
            retry_recorded=args.retry_recorded, request_limit=args.request_limit,
            timeout=args.timeout,
        )
    except ImportBridgeError as error:
        result = {"ok": False, "dryRun": args.dry_run, "errorType": "runtime_error", "error": error.code}
    print(json.dumps(result, ensure_ascii=False, sort_keys=True))
    if result.get("errorType") == "configuration_error":
        return 2
    return 0 if result.get("ok") else 1


if __name__ == "__main__":
    raise SystemExit(main())
