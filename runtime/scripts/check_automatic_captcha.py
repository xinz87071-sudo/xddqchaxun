"""Check the isolated worker without opening Chromium, CAPTCHA or account files."""
from __future__ import annotations

import hashlib
from importlib import metadata
import json
from pathlib import Path
import sys

from auto_captcha.model import EXPECTED_MODEL_SHA256, EXPECTED_SLIDER_PY_SHA256

PACKAGES=("captcha-recognizer","onnxruntime","opencv-python","numpy","shapely","playwright")


def readiness():
    packages={}
    for name in PACKAGES:
        try:
            packages[name]=metadata.version(name)
        except metadata.PackageNotFoundError:
            packages[name]=None
    hashes={"slider.py":False,"slider.onnx":False}
    try:
        dist=metadata.distribution("captcha-recognizer")
        for name,relative,expected in (
            ("slider.py","captcha_recognizer/slider.py",EXPECTED_SLIDER_PY_SHA256),
            ("slider.onnx","captcha_recognizer/models/slider.onnx",EXPECTED_MODEL_SHA256),
        ):
            path=Path(dist.locate_file(relative))
            hashes[name]=path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest()==expected
    except Exception:
        pass
    browser_present=False
    if packages["playwright"]:
        try:
            # Starts only Playwright's local driver to resolve its exact binary;
            # it does not launch Chromium or navigate any page.
            from playwright.sync_api import sync_playwright
            with sync_playwright() as driver:
                browser_present=Path(driver.chromium.executable_path).is_file()
        except Exception:
            pass
    return {
        "python":sys.executable,"packages":packages,"modelHashesMatch":hashes,
        "chromiumBinaryPresent":browser_present,
        "ready":all(packages.values()) and all(hashes.values()) and browser_present,
        "browserLaunched":False,"onlineCaptchaAcceptance":"not_tested",
        "channelAcceptance":"not_tested","gameAcceptance":"not_tested",
    }


if __name__=="__main__":
    report=readiness()
    print(json.dumps(report,ensure_ascii=True,indent=2))
    raise SystemExit(0 if report["ready"] else 1)
