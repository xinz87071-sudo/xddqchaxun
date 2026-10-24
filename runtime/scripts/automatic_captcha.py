"""Automatic-only CAPTCHA policy shared by every credential-login caller.

Only a precise channel challenge constructs this adapter. It never authenticates,
reads account libraries, opens a browser in the parent, or changes network routes.
"""
from __future__ import annotations

from contextlib import contextmanager
import hashlib
import json
import math
import os
from pathlib import Path
import time
import uuid

from auto_captcha.common import CaptchaFailure, REASONS
from runtime_paths import runtime_root

APPID = "190330050"
MAX_WAIT_SECONDS = 60.
MAX_SOLVE_SECONDS = 180.
ACCOUNT_NORMAL_SECONDS = 60.
GLOBAL_NORMAL_SECONDS = 8.
ACCOUNT_RISK_SECONDS = 1200.
GLOBAL_RISK_SECONDS = 60.


class _Busy(Exception):
    pass


@contextmanager
def _exclusive(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a+b") as handle:
        handle.seek(0, 2)
        if handle.tell() == 0:
            handle.write(b"0"); handle.flush()
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise _Busy() from None
        try:
            yield
        finally:
            handle.seek(0)
            if os.name == "nt":
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)


def _number(value):
    if isinstance(value, bool) or not isinstance(value, (int,float)) or not math.isfinite(value) or value < 0:
        raise CaptchaFailure("gate_blocked")
    return float(value)


class CaptchaAdmission:
    """One cross-process CAPTCHA owner; normal cooldown queues, risk stops.

    This gates the new CAPTCHA branch, not successful no-CAPTCHA authentication.
    The existing login_gateway still serializes the original account login flow.
    """
    def __init__(self, path, account, *, clock=time.time, monotonic=time.monotonic,
                 sleep=time.sleep, cancelled=None, max_wait_seconds=MAX_WAIT_SECONDS):
        if not isinstance(account,str) or not account.strip():
            raise CaptchaFailure("invalid_configuration")
        self.path=Path(path)
        self.key=hashlib.sha256(account.strip().lower().encode("utf-8")).hexdigest()
        self.clock,self.monotonic,self.sleep=clock,monotonic,sleep
        self.cancelled=cancelled
        self.max_wait=min(MAX_WAIT_SECONDS,_number(max_wait_seconds))
        self.guard=None
        self.lease=None

    def _cancel(self):
        if self.cancelled is not None:
            try:
                stop=self.cancelled()
            except Exception:
                raise CaptchaFailure("cancelled") from None
            if stop:
                raise CaptchaFailure("cancelled")

    def _read(self):
        try:
            if not self.path.exists():
                return {"version":1,"lastNow":0,"global":{"until":0,"risk":False},"accounts":{},"active":None}
            if self.path.stat().st_size>1024*1024:
                raise ValueError()
            state=json.loads(self.path.read_text(encoding="utf-8"))
            if state["version"]!=1 or type(state["accounts"]) is not dict:
                raise ValueError()
            _number(state["lastNow"])
            for key,item in [("",state["global"]),*state["accounts"].items()]:
                if key and (len(key)!=64 or any(c not in "0123456789abcdef" for c in key)):
                    raise ValueError()
                _number(item["until"])
                if type(item["risk"]) is not bool:
                    raise ValueError()
            active=state["active"]
            if active is not None:
                if type(active) is not dict or type(active.get("id")) is not str:
                    raise ValueError()
                _number(active["until"])
            return state
        except Exception:
            raise CaptchaFailure("gate_blocked") from None

    def _write(self,state):
        temporary=self.path.with_name(self.path.name+"."+uuid.uuid4().hex+".tmp")
        try:
            with temporary.open("x",encoding="utf-8") as handle:
                json.dump(state,handle,allow_nan=False,sort_keys=True)
                handle.flush(); os.fsync(handle.fileno())
            os.replace(temporary,self.path)
        finally:
            temporary.unlink(missing_ok=True)

    def _pause(self,deadline,seconds=.1):
        self._cancel()
        remaining=deadline-self.monotonic()
        if remaining<=1e-8:
            raise CaptchaFailure("gate_blocked")
        self.sleep(min(seconds,remaining))

    def begin(self):
        if self.guard is not None:
            raise CaptchaFailure("gate_blocked")
        deadline=self.monotonic()+self.max_wait
        while True:
            self._cancel()
            guard=_exclusive(self.path.with_suffix(".lock"))
            entered=False
            keep=False
            wait=.1
            try:
                guard.__enter__(); entered=True
                state=self._read(); now=_number(self.clock())
                if now<state["lastNow"]:
                    raise CaptchaFailure("gate_blocked")
                items=[state["global"],state["accounts"].get(self.key,{"until":0,"risk":False})]
                # Explicit/pessimistic risk never sleeps then silently retries.
                if any(item["risk"] and item["until"]>now for item in items):
                    raise CaptchaFailure("gate_blocked")
                active=state["active"]
                if active is not None and active["until"]>now:
                    raise CaptchaFailure("gate_blocked")
                until=max(item["until"] for item in items)
                if until>now+1e-8:
                    wait=min(.1,until-now)
                else:
                    lease=uuid.uuid4().hex
                    state["accounts"][self.key]={"until":now+ACCOUNT_RISK_SECONDS,"risk":True}
                    state["global"]={"until":now+GLOBAL_RISK_SECONDS,"risk":True}
                    state["active"]={"id":lease,"until":now+MAX_SOLVE_SECONDS+MAX_WAIT_SECONDS}
                    state["lastNow"]=now
                    self._write(state)
                    self.guard,self.lease=guard,lease
                    keep=True
                    return
            except _Busy:
                pass
            except CaptchaFailure:
                raise
            except Exception:
                raise CaptchaFailure("gate_blocked") from None
            finally:
                if entered and not keep:
                    guard.__exit__(None,None,None)
            self._pause(deadline,wait)

    def abandon(self):
        guard,self.guard=self.guard,None
        if guard is not None:
            guard.__exit__(None,None,None)

    def finish(self, *, risk=False):
        if self.guard is None:
            return
        try:
            state=self._read(); now=_number(self.clock())
            if now<state["lastNow"] or not state["active"] or state["active"]["id"]!=self.lease:
                raise CaptchaFailure("gate_blocked")
            state["accounts"][self.key]={"until":now+(ACCOUNT_RISK_SECONDS if risk else ACCOUNT_NORMAL_SECONDS),"risk":bool(risk)}
            state["global"]={"until":now+(GLOBAL_RISK_SECONDS if risk else GLOBAL_NORMAL_SECONDS),"risk":bool(risk)}
            state["lastNow"]=now; state["active"]=None
            self._write(state); self.lease=None
        except CaptchaFailure:
            raise
        except Exception:
            raise CaptchaFailure("gate_blocked") from None
        finally:
            self.abandon()


def browser_proxy(profile,environ):
    if profile is None:
        raise CaptchaFailure("network_profile_unsupported")
    if profile.is_direct:
        return None
    if not profile.enabled or profile.protocol not in {"http","https"}:
        raise CaptchaFailure("network_profile_unsupported")
    try:
        username,password=profile.credentials(environ)
        value={"server":profile.proxy_url}
        if username or password:
            value.update(username=username,password=password)
        return value
    except Exception:
        raise CaptchaFailure("network_profile_unsupported") from None


class AutomaticCaptchaHandler:
    def __init__(self, *, account, network_profile, cancelled=None, on_stage=None,
                 gate_path=None, environ=None, solver=None):
        self.account,self.profile=account,network_profile
        self.cancelled,self.on_stage=cancelled,on_stage
        self.environment=os.environ if environ is None else environ
        self.gate_path=Path(gate_path) if gate_path is not None else (
            runtime_root(__file__)/"outputs"/"automatic_captcha"/"admission.json")
        self.gate=None
        self.solver=solver
        self.used=False

    def __call__(self,challenge):
        if self.used:
            raise CaptchaFailure("captcha_repeated")
        self.used=True
        proxy=browser_proxy(self.profile,self.environment)
        headless=self.environment.get("XDDQ_AUTO_CAPTCHA_HEADLESS","1")
        if headless not in {"0","1"}:
            raise CaptchaFailure("invalid_configuration")
        self.gate=CaptchaAdmission(self.gate_path,self.account,cancelled=self.cancelled)
        self.gate.begin()
        solver=self.solver
        if solver is None:
            from auto_captcha_process import solve_challenge_in_worker
            solver=solve_challenge_in_worker
        return solver(challenge,proxy=proxy,cancelled=self.cancelled,on_stage=self.on_stage,
                      timeout_seconds=challenge["timeoutSeconds"],
                      worker_python=self.environment.get("XDDQ_AUTO_CAPTCHA_PYTHON") or default_worker_python(),
                      headless=headless=="1")

    def finish(self, *, risk=False):
        if self.gate is not None:
            self.gate.finish(risk=risk)


def default_worker_python():
    """Prefer the optional repo-local isolated worker; never install at runtime."""
    # Operational runtime may live outside the checkout/release directory.
    directory=Path(__file__).resolve().parents[2]/".venv-auto-captcha"
    executable=directory/("Scripts/python.exe" if os.name=="nt" else "bin/python")
    return str(executable) if executable.is_file() else None


def validate_proof(value, *, attempt_id, appid):
    if (not isinstance(value,dict) or any(type(key) is not str or key.lower()=="trerror" or
                                        key.lower().startswith("trerror_") for key in value)):
        raise CaptchaFailure("invalid_proof")
    if (type(value.get("attemptId")) is not str or value["attemptId"]!=attempt_id or
            type(value.get("appid")) is not str or value["appid"]!=appid or
            type(value.get("ret")) is not int or value["ret"]!=0 or
            ("errorCode" in value and (type(value["errorCode"]) is not int or value["errorCode"]!=0))):
        raise CaptchaFailure("invalid_proof")
    for field,maximum in (("ticket",4096),("randstr",512)):
        item=value.get(field)
        if (not isinstance(item,str) or not 1<=len(item)<=maximum or
                "trerror_" in item.lower() or any(ord(c)<0x21 or ord(c)>0x7e for c in item)):
            raise CaptchaFailure("invalid_proof")
    return {"ticket":value["ticket"],"randstr":value["randstr"]}


def failure(reason):
    """Project fixed engine reasons into the website's existing diagnostics."""
    from login_diagnostics import LoginStageError
    reason=reason if reason in REASONS else "invalid_configuration"
    risk=reason in {"risk_control","sdk_frequency"}
    return LoginStageError("captcha","risk_control" if risk else "failed",
                           message=("验证码服务明确限制本次请求" if risk else
                                    "本地验证码冷却/排队未结束，验证步骤未执行" if reason=="gate_blocked" else
                                    "自动验证码未完成，已停止"),
                           substage="auto_"+reason)
