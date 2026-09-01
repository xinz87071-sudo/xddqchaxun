"""Resolve writable runtime paths when collector scripts run from an immutable release."""

from __future__ import annotations

import os
import pathlib


def runtime_root(script_file: str | pathlib.Path) -> pathlib.Path:
    configured = os.environ.get('XDDQ_RUNTIME_ROOT', '').strip()
    if configured:
        return pathlib.Path(configured)
    return pathlib.Path(script_file).resolve().parents[1]
