"""Convert cumulative Guixu season experience into player level."""

from __future__ import annotations

from bisect import bisect_right
from functools import cache
import json
from pathlib import Path


_TABLE_PATH = Path(__file__).with_name("guixu_level_thresholds.json")
_SHARED_LEVEL_LIMIT = 1200


@cache
def _thresholds() -> tuple[tuple[int, ...], tuple[int, ...]]:
    """Load the bundled experience-only projection of WarSeasonLevelDB."""
    doc = json.loads(_TABLE_PATH.read_text(encoding="utf-8"))
    tables: list[tuple[int, ...]] = []
    for mode, length in (("0", 1999), ("1", 2000)):
        values = doc[mode]
        if (
            not isinstance(values, list) or len(values) != length
            or any(type(value) is not int or value <= 0 for value in values)
            or any(left >= right for left, right in zip(values, values[1:]))
        ):
            raise ValueError("归墟累计经验门槛表无效")
        tables.append(tuple(values))
    return tables[0], tables[1]


def infer_guixu_level(exp: object, model: object = None) -> int | None:
    """Use the selected curve; default to the user-verified 1/2 shared range."""
    if model is not None and (type(model) is not int or model not in (0, 1, 2)):
        return None
    if isinstance(exp, str) and exp.isascii() and exp.isdecimal():
        try:
            exp = int(exp)
        except ValueError:
            return None
    if type(exp) is not int or exp < 0:
        return None

    mode_zero, mode_one = _thresholds()
    if model == 0:
        # Mode 0 has an explicit exp=0 at row 2000 (no next level).
        # Its bundled curve contains only the first 1999 real thresholds.
        return bisect_right(mode_zero, exp) + 1

    # Row L stores the cumulative experience required to leave level L.
    # Mode 2 is identical to the first 1200 rows of mode 1. The final rows
    # are not cap sentinels: they do not establish the next level's upper bound.
    limit = len(mode_one) if model == 1 else _SHARED_LEVEL_LIMIT
    if exp >= mode_one[limit - 1]:
        return None
    return bisect_right(mode_one, exp, hi=limit) + 1
