"""Resolve player home servers using the configured source-range width."""
from __future__ import annotations

import re
from typing import Any


def player_server_id(value: Any, expected_range: tuple[int | None, int | None] | None = None) -> int | None:
    text = str(value or '').strip()
    if not re.fullmatch(r'\d{6,}', text):
        return None
    width = 6  # Preserve the legacy convention only when no range is known.
    if expected_range and expected_range[0] is not None and expected_range[1] is not None:
        start, end = expected_range
        if start <= 0 or end < start or len(str(start)) not in (6, 7) or len(str(start)) != len(str(end)):
            return None
        width = len(str(start))
    return int(text[:width]) if len(text) >= width else None
