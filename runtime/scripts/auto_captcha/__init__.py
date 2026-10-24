"""Lazy, gate-free standalone CAPTCHA solver package.

Importing this package does not load browser/model dependencies or launch a browser.
"""
from __future__ import annotations

from importlib import import_module as _import_module

__all__ = ["CaptchaFailure", "StandaloneBrowserSolver", "browser", "common", "model",
           "slider_geometry", "slider_input"]


def __getattr__(name: str):
    if name in {"browser", "common", "model", "slider_geometry", "slider_input"}:
        return _import_module(f".{name}", __name__)
    if name == "CaptchaFailure":
        return _import_module(".common", __name__).CaptchaFailure
    if name == "StandaloneBrowserSolver":
        return _import_module(".browser", __name__).StandaloneBrowserSolver
    raise AttributeError(name)
