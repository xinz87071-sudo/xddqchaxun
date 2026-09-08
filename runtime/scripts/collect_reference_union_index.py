#!/usr/bin/env python3
"""Collect the public alliance/union index from the reference site."""

from __future__ import annotations

import argparse
import csv
import datetime as dt
import gzip
import json
import pathlib
import time
import urllib.parse
import urllib.request
from typing import Any


DEFAULT_API = "https://xddq.com.cn/api/alliance-distribution"
DEFAULT_MOUNTAINS_API = "https://xddq.com.cn/api/mountains"
DEFAULT_OUTPUT_DIR = pathlib.Path(__file__).resolve().parents[1] / "outputs" / "reference_union_index"


def decode_json_response(body: bytes, content_encoding: str = "") -> dict[str, Any]:
    encoding = content_encoding.strip().lower()
    if "gzip" in encoding or body.startswith(b"\x1f\x8b"):
        body = gzip.decompress(body)
    return json.loads(body.decode("utf-8"))


def fetch_json(api_url: str, timeout: float) -> dict[str, Any]:
    request = urllib.request.Request(
        api_url,
        headers={
            "Accept": "application/json",
            "Accept-Encoding": "identity",
            "User-Agent": "WendingtaiUnionIndex/1.0",
        },
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        if response.status != 200:
            raise RuntimeError(f"HTTP {response.status}")
        return decode_json_response(
            response.read(),
            response.headers.get("Content-Encoding", ""),
        )


def fetch_page(api_url: str, offset: int, limit: int, timeout: float) -> dict[str, Any]:
    query = urllib.parse.urlencode({"offset": offset, "limit": limit})
    return fetch_json(f"{api_url}?{query}", timeout)


def server_id_from_union_id(value: Any) -> int:
    text = str(value or "").strip()
    if not text.isdigit() or len(text) < 6:
        return 0
    return int(text[:7] if len(text) >= 11 else text[:6])


def normalize_mountain_catalog(payload: dict[str, Any]) -> tuple[list[dict[str, Any]], int]:
    source = payload.get("mountains") or []
    if not isinstance(source, list):
        raise RuntimeError("invalid response: mountains is not a list")
    by_sid: dict[int, dict[str, Any]] = {}
    for item in source:
        if not isinstance(item, dict):
            continue
        try:
            sid = int(item.get("sid") or 0)
        except (TypeError, ValueError):
            continue
        name = str(item.get("name") or "").strip()
        if sid > 0 and name:
            by_sid[sid] = {"sid": sid, "name": name}
    mountains = [by_sid[sid] for sid in sorted(by_sid)]
    try:
        declared_max = int(payload.get("maxSid") or 0)
    except (TypeError, ValueError):
        declared_max = 0
    max_sid = max(declared_max, max(by_sid, default=0))
    return mountains, max_sid


def collect(api_url: str, page_size: int, timeout: float, delay: float) -> list[dict[str, Any]]:
    regions: list[dict[str, Any]] = []
    seen_region_ids: set[int] = set()
    offset = 0

    for _ in range(1000):
        page = fetch_page(api_url, offset, page_size, timeout)
        page_regions = page.get("regions") or []
        if not isinstance(page_regions, list):
            raise RuntimeError("invalid response: regions is not a list")

        added = 0
        for region in page_regions:
            region_id = int(region.get("id") or 0)
            if region_id and region_id not in seen_region_ids:
                seen_region_ids.add(region_id)
                regions.append(region)
                added += 1

        print(
            f"page offset={offset} received={len(page_regions)} "
            f"added={added} hasMore={bool(page.get('hasMore'))}"
        )
        if not page.get("hasMore"):
            break
        if not page_regions or added == 0:
            raise RuntimeError("pagination stopped making progress")
        offset += len(page_regions)
        if delay > 0:
            time.sleep(delay)
    else:
        raise RuntimeError("pagination exceeded safety limit")

    return regions


def iter_alliances(regions: list[dict[str, Any]]) -> list[tuple[dict[str, Any], dict[str, Any]]]:
    records: list[tuple[dict[str, Any], dict[str, Any]]] = []
    for region in regions:
        if not isinstance(region, dict):
            continue
        alliances = region.get("alliances") or []
        if not isinstance(alliances, list):
            continue
        records.extend(
            (region, alliance)
            for alliance in alliances
            if isinstance(alliance, dict)
        )
    return records


def build_missing_union_candidates(
    regions: list[dict[str, Any]],
    captured_at: str,
) -> list[dict[str, Any]]:
    candidates: list[dict[str, Any]] = []
    for region, alliance in iter_alliances(regions):
        if str(alliance.get("union_id") or "").strip():
            continue
        candidates.append(
            {
                "alliance_id": alliance.get("id", ""),
                "alliance_name": alliance.get("name", ""),
                "total_power": alliance.get("total_power", ""),
                "parent_alliance": alliance.get("parent_alliance", ""),
                "region_id": region.get("id", ""),
                "region_size": region.get("size", ""),
                "band_label": region.get("bandLabel", ""),
                "region_label": region.get("label", ""),
                "min_sid": region.get("min_sid", ""),
                "max_sid": region.get("max_sid", ""),
                "captured_at": captured_at,
                "reason": "missing_union_id",
            }
        )
    candidates.sort(
        key=lambda row: (
            int(row["region_id"]) if str(row["region_id"] or "").isdigit() else 0,
            int(row["alliance_id"]) if str(row["alliance_id"] or "").isdigit() else 0,
            str(row["alliance_name"] or ""),
        )
    )
    return candidates


def assess_catalog(
    regions: list[dict[str, Any]],
    rows: list[dict[str, Any]],
    captured_at: str,
) -> tuple[dict[str, Any], list[dict[str, Any]]]:
    candidates = build_missing_union_candidates(regions, captured_at)
    alliance_count = len(iter_alliances(regions))
    missing_union_id = len(candidates)
    if alliance_count == 0:
        status = "empty_catalog"
    elif missing_union_id:
        status = "schema_missing_union_id"
    else:
        status = "ok"
    quality = {
        "status": status,
        "publishable": bool(alliance_count and not missing_union_id and rows),
        "allianceCount": alliance_count,
        "missingUnionId": missing_union_id,
        "candidateCount": len(candidates),
    }
    return quality, candidates


def flatten(regions: list[dict[str, Any]], captured_at: str) -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    seen_union_ids: set[str] = set()
    for region, alliance in iter_alliances(regions):
        union_id = str(alliance.get("union_id") or "").strip()
        if not union_id or union_id in seen_union_ids:
            continue
        seen_union_ids.add(union_id)
        server_id = server_id_from_union_id(union_id)
        rows.append(
            {
                "union_id": union_id,
                "server_id": server_id,
                "alliance_id": alliance.get("id", ""),
                "alliance_name": alliance.get("name", ""),
                "total_power": alliance.get("total_power", ""),
                "region_id": region.get("id", ""),
                "region_size": region.get("size", ""),
                "band_label": region.get("bandLabel", ""),
                "region_label": region.get("label", ""),
                "min_sid": region.get("min_sid", ""),
                "max_sid": region.get("max_sid", ""),
                "parent_alliance": alliance.get("parent_alliance", ""),
                "captured_at": captured_at,
            }
        )
    rows.sort(key=lambda row: (int(row["server_id"] or 0), int(row["union_id"] or 0)))
    return rows


def write_outputs(
    output_dir: pathlib.Path,
    api_url: str,
    mountains_api_url: str,
    regions: list[dict[str, Any]],
    rows: list[dict[str, Any]],
    mountains: list[dict[str, Any]],
    mountain_max_sid: int,
    captured_at: str,
) -> tuple[
    pathlib.Path,
    pathlib.Path,
    pathlib.Path,
    pathlib.Path,
    pathlib.Path,
    pathlib.Path,
    dict[str, Any],
]:
    output_dir.mkdir(parents=True, exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d_%H%M%S")
    json_path = output_dir / f"reference_union_index_{stamp}.json"
    csv_path = output_dir / f"reference_union_index_{stamp}.csv"
    ids_path = output_dir / f"reference_union_ids_{stamp}.txt"
    regions_path = output_dir / f"reference_cross_regions_{stamp}.csv"
    candidates_path = output_dir / f"reference_union_candidates_{stamp}.json"
    status_path = output_dir / f"reference_union_index_status_{stamp}.json"
    quality, candidates = assess_catalog(regions, rows, captured_at)

    artifact = {
        "source": api_url,
        "mountainSource": mountains_api_url,
        "capturedAt": captured_at,
        "regionCount": len(regions),
        "unionCount": len(rows),
        "mountainCount": len(mountains),
        "mountainMaxSid": mountain_max_sid,
        "catalogStatus": quality["status"],
        "publishable": quality["publishable"],
        "allianceCount": quality["allianceCount"],
        "missingUnionId": quality["missingUnionId"],
        "candidateCount": quality["candidateCount"],
        "mountains": mountains,
        "regions": regions,
        "unions": rows,
    }
    json_text = json.dumps(artifact, ensure_ascii=False, indent=2)
    json_path.write_text(json_text, encoding="utf-8")

    fieldnames = list(rows[0].keys()) if rows else ["union_id"]
    with csv_path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=fieldnames)
        writer.writeheader()
        writer.writerows(rows)

    ids_text = "\n".join(str(row["union_id"]) for row in rows) + "\n"
    ids_path.write_text(ids_text, encoding="utf-8")

    region_rows = []
    for region in regions:
        alliances = region.get("alliances") or []
        union_ids = [
            str(alliance.get("union_id") or "").strip()
            for alliance in alliances
            if str(alliance.get("union_id") or "").strip()
        ]
        region_rows.append(
            {
                "region_id": region.get("id", ""),
                "region_size": region.get("size", ""),
                "band_label": region.get("bandLabel", ""),
                "region_label": region.get("label", ""),
                "min_sid": region.get("min_sid", ""),
                "max_sid": region.get("max_sid", ""),
                "alliance_count": len(alliances),
                "union_ids": " ".join(union_ids),
            }
        )
    region_rows.sort(key=lambda row: int(row["region_id"] or 0))
    region_fields = list(region_rows[0].keys()) if region_rows else ["region_id"]
    with regions_path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=region_fields)
        writer.writeheader()
        writer.writerows(region_rows)

    candidate_artifact = {
        "source": api_url,
        "capturedAt": captured_at,
        "status": quality["status"],
        "candidateCount": len(candidates),
        "candidates": candidates,
    }
    candidates_path.write_text(
        json.dumps(candidate_artifact, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    candidate_csv_path = output_dir / f"reference_union_candidates_{stamp}.csv"
    candidate_fields = list(candidates[0].keys()) if candidates else ["alliance_id", "alliance_name", "region_id", "reason"]
    with candidate_csv_path.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.DictWriter(stream, fieldnames=candidate_fields)
        writer.writeheader()
        writer.writerows(candidates)

    status_artifact = {
        "source": api_url,
        "capturedAt": captured_at,
        **quality,
        "publishedLatest": bool(quality["publishable"]),
        "indexArtifact": str(json_path),
        "candidateArtifact": str(candidates_path),
    }
    status_path.write_text(
        json.dumps(status_artifact, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    (output_dir / "reference_union_candidates_latest.json").write_bytes(candidates_path.read_bytes())
    (output_dir / "reference_union_candidates_latest.csv").write_bytes(candidate_csv_path.read_bytes())
    (output_dir / "reference_union_index_status_latest.json").write_bytes(status_path.read_bytes())

    if quality["publishable"]:
        (output_dir / "reference_union_index_latest.json").write_text(json_text, encoding="utf-8")
        (output_dir / "reference_union_index_latest.csv").write_bytes(csv_path.read_bytes())
        (output_dir / "reference_union_ids_latest.txt").write_text(ids_text, encoding="utf-8")
        (output_dir / "reference_cross_regions_latest.csv").write_bytes(regions_path.read_bytes())
    return json_path, csv_path, ids_path, regions_path, candidates_path, status_path, quality


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--api-url", default=DEFAULT_API)
    parser.add_argument("--mountains-api-url", default=DEFAULT_MOUNTAINS_API)
    parser.add_argument("--page-size", type=int, default=100)
    parser.add_argument("--timeout", type=float, default=20)
    parser.add_argument("--delay", type=float, default=0.1)
    parser.add_argument("--output-dir", type=pathlib.Path, default=DEFAULT_OUTPUT_DIR)
    args = parser.parse_args()

    captured_at = dt.datetime.now(dt.timezone(dt.timedelta(hours=8))).isoformat(timespec="seconds")
    regions = collect(args.api_url, max(1, min(args.page_size, 200)), args.timeout, args.delay)
    rows = flatten(regions, captured_at)
    mountains, mountain_max_sid = normalize_mountain_catalog(
        fetch_json(args.mountains_api_url, args.timeout)
    )
    json_path, csv_path, ids_path, regions_path, candidates_path, status_path, quality = write_outputs(
        args.output_dir,
        args.api_url,
        args.mountains_api_url,
        regions,
        rows,
        mountains,
        mountain_max_sid,
        captured_at,
    )
    print(
        f"done regions={len(regions)} unions={len(rows)} "
        f"mountains={len(mountains)}/{mountain_max_sid} "
        f"status={quality['status']} missingUnionId={quality['missingUnionId']} "
        f"publishedLatest={quality['publishable']}"
    )
    print(f"json={json_path}")
    print(f"csv={csv_path}")
    print(f"ids={ids_path}")
    print(f"regions={regions_path}")
    print(f"candidates={candidates_path}")
    print(f"status={status_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
