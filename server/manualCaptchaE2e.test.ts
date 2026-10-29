import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { manualCaptchaBroker, spawnWithAutomaticCaptcha } from './manualCaptchaRuntime.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPTS = path.join(ROOT, 'runtime', 'scripts')
const FIXTURE_ACCOUNT = 'synthetic-account'
const FIXTURE_PASSWORD = 'SYNTHETIC_PASSWORD_NEVER_OUTPUT'
const FIXTURE_TICKET = 'SYNTHETIC_TICKET_NEVER_OUTPUT'
const FIXTURE_RANDSTR = 'SYNTHETIC_RANDSTR_NEVER_OUTPUT'

// This subprocess uses the real channel_login and AutomaticCaptchaHandler.
// Only auto_captcha_process.solve_challenge_in_worker is replaced with a fixed
// synthetic proof; the channel POST is also a local fixture, never a network call.
const PYTHON_FIXTURE = String.raw`import json
import os
import pathlib
import socket
import sys
import urllib.request

mode = sys.argv[1]
network_connect_count = 0
http_open_count = 0

def block_socket(*args, **kwargs):
    global network_connect_count
    network_connect_count += 1
    raise OSError("network disabled in synthetic CAPTCHA test")

def block_http_open(*args, **kwargs):
    global http_open_count
    http_open_count += 1
    raise OSError("HTTP disabled in synthetic CAPTCHA test")

socket.create_connection = block_socket
socket.socket.connect = block_socket
socket.socket.connect_ex = block_socket
urllib.request.OpenerDirector.open = block_http_open

import auto_captcha_process
import channel_login
from automatic_captcha import CaptchaAdmission
from auto_captcha.common import CaptchaFailure
from login_diagnostics import LoginStageError
from network_profiles import DIRECT_PROFILE

ACCOUNT = "synthetic-account"
PASSWORD = "SYNTHETIC_PASSWORD_NEVER_OUTPUT"
TICKET = "SYNTHETIC_TICKET_NEVER_OUTPUT"
RANDSTR = "SYNTHETIC_RANDSTR_NEVER_OUTPUT"
worker_calls = []
forms = []
captcha_stages = []

def synthetic_worker(challenge, **kwargs):
    worker_calls.append(1)
    if mode == "solver_failure":
        raise CaptchaFailure("dependency_missing")
    return {
        "attemptId": challenge["attemptId"],
        "appid": challenge["appid"],
        "ret": 0,
        "ticket": TICKET,
        "randstr": RANDSTR,
    }

auto_captcha_process.solve_challenge_in_worker = synthetic_worker

def synthetic_post(form, timeout):
    forms.append(dict(form))
    if len(forms) == 1:
        return {"code": 110403}
    if mode == "repeat":
        return {"code": 110403}
    return {
        "code": 1,
        "data": {
            "app_pst": "SYNTHETIC_APP_PST_NEVER_OUTPUT",
            "userinfo": {"uid": "synthetic-uid", "login_account": ACCOUNT},
        },
    }

def record_stage(phase, status, code):
    if phase == "captcha":
        captcha_stages.append(status)

login_result = None
status = "failed"
substage = None
try:
    login_result = channel_login.channel_login(
        account=ACCOUNT,
        password=PASSWORD,
        sdk_context={"client_id": "synthetic-client"},
        post=synthetic_post,
        captcha_timeout=10,
        on_stage=record_stage,
        network_profile=DIRECT_PROFILE,
    )
    status = "passed"
except LoginStageError as error:
    status = error.status
    substage = error.substage

proof_fields = ("img_appid", "img_ticket", "img_randstr")
proof_fields_added = sorted(
    key for key in proof_fields
    if len(forms) == 2 and forms[1].get(key) and key not in forms[0]
)
initial_form_is_safe = bool(forms) and (
    forms[0].get("login_account") == ACCOUNT
    and bool(forms[0].get("password"))
    and forms[0].get("password") != PASSWORD
    and bool(forms[0].get("LAUNCH_TIME"))
)
original_form_bound = initial_form_is_safe
if len(forms) == 2:
    original_form_bound = original_form_bound and all(
        forms[0].get(key) == forms[1].get(key)
        for key in forms[0]
        if key not in proof_fields
    )
    original_form_bound = original_form_bound and (
        forms[1].get("login_account") == ACCOUNT
        and forms[1].get("password") == forms[0].get("password")
        and forms[1].get("LAUNCH_TIME") == forms[0].get("LAUNCH_TIME")
    )

gate_path = pathlib.Path(os.environ["XDDQ_RUNTIME_ROOT"]) / "outputs" / "automatic_captcha" / "admission.json"
gate_released = False
next_gate = CaptchaAdmission(gate_path, "next-synthetic-account", max_wait_seconds=0)
try:
    next_gate.begin()
    gate_released = True
except CaptchaFailure:
    pass
finally:
    next_gate.finish()

print(json.dumps({
    "mode": os.environ.get("XDDQ_CAPTCHA_MODE"),
    "manualEnvAbsent": not any(os.environ.get(name) for name in (
        "XDDQ_MANUAL_CAPTCHA_URL", "XDDQ_MANUAL_CAPTCHA_TOKEN",
    )),
    "postCount": len(forms),
    "workerCount": len(worker_calls),
    "workerProofSynthetic": len(worker_calls) > 0,
    "httpOpenCount": http_open_count,
    "networkConnectCount": network_connect_count,
    "status": status,
    "substage": substage,
    "loginOk": (
        isinstance(login_result, dict)
        and login_result.get("app_pst") == "SYNTHETIC_APP_PST_NEVER_OUTPUT"
        and login_result.get("uid") == "synthetic-uid"
        and login_result.get("login_account") == ACCOUNT
    ),
    "originalFormBound": original_form_bound,
    "proofFieldsAdded": proof_fields_added,
    "gateReleased": gate_released,
    "noPersistentRiskState": not gate_path.exists(),
}, separators=(",", ":")))
`

interface PythonResult {
  mode: string | undefined
  manualEnvAbsent: boolean
  postCount: number
  workerCount: number
  workerProofSynthetic: boolean
  httpOpenCount: number
  networkConnectCount: number
  status: string
  substage: string | null
  loginOk: boolean
  originalFormBound: boolean
  proofFieldsAdded: string[]
  gateReleased: boolean
  noPersistentRiskState: boolean
}

let activeChild: ChildProcess | null = null
let activeRuntimeRoot: string | null = null

async function runAutomaticFixture(mode: 'success' | 'solver_failure' | 'repeat'): Promise<PythonResult> {
  const runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xddq-auto-captcha-e2e-'))
  activeRuntimeRoot = runtimeRoot
  const fixturePath = path.join(runtimeRoot, 'synthetic_login_fixture.py')
  await fs.writeFile(fixturePath, PYTHON_FIXTURE, 'utf8')

  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  const existingPythonPath = process.env.PYTHONPATH
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONPATH: existingPythonPath
      ? [SCRIPTS, runtimeRoot, existingPythonPath].join(path.delimiter)
      : [SCRIPTS, runtimeRoot].join(path.delimiter),
    XDDQ_RUNTIME_ROOT: runtimeRoot,
    // Deliberately pass legacy/manual settings: the shared Node launcher must strip them.
    XDDQ_CAPTCHA_MODE: 'manual',
    XDDQ_MANUAL_CAPTCHA_URL: 'http://127.0.0.1:1/legacy-proof-canary',
    XDDQ_MANUAL_CAPTCHA_TOKEN: 'legacy-session-token-canary',
    XDDQ_AUTO_CAPTCHA_HEADLESS: '1',
    XDDQ_AUTO_CAPTCHA_PYTHON: 'synthetic-worker-not-launched',
  }
  const child = spawnWithAutomaticCaptcha(python, ['-u', fixturePath, mode], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  activeChild = child
  let stdout = ''
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    stdout += chunk
    if (stdout.length > 16_384) child.kill()
  })
  // Discard stderr so an unexpected fixture exception cannot echo any form/proof data.
  child.stderr?.resume()

  const result = await new Promise<PythonResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error('synthetic Python fixture timed out'))
    }, 12_000)
    const finish = (error?: Error, value?: PythonResult) => {
      clearTimeout(timer)
      if (activeChild === child) activeChild = null
      if (error) reject(error)
      else resolve(value!)
    }
    child.once('error', () => finish(new Error('synthetic Python fixture could not start')))
    child.once('close', (code) => {
      if (code !== 0) {
        finish(new Error('synthetic Python fixture exited unsuccessfully'))
        return
      }
      try {
        const parsed = JSON.parse(stdout.trim()) as PythonResult
        finish(undefined, parsed)
      } catch {
        finish(new Error('synthetic Python fixture did not emit the sanitized result shape'))
      }
    })
  })
  return result
}

function installManualBrokerGuards() {
  return {
    start: vi.spyOn(manualCaptchaBroker, 'start'),
    createSession: vi.spyOn(manualCaptchaBroker, 'createSession'),
  }
}

function expectSafeAutomaticResult(result: PythonResult, broker: ReturnType<typeof installManualBrokerGuards>) {
  expect(result.mode).toBe('auto')
  expect(result.manualEnvAbsent).toBe(true)
  expect(result.workerProofSynthetic).toBe(true)
  expect(result.httpOpenCount).toBe(0)
  expect(result.networkConnectCount).toBe(0)
  expect(result.originalFormBound).toBe(true)
  expect(result.gateReleased).toBe(true)
  expect(result.noPersistentRiskState).toBe(true)
  expect(broker.start).not.toHaveBeenCalled()
  expect(broker.createSession).not.toHaveBeenCalled()
  const serialized = JSON.stringify(result)
  for (const secret of [FIXTURE_ACCOUNT, FIXTURE_PASSWORD, FIXTURE_TICKET, FIXTURE_RANDSTR,
    'legacy-proof-canary', 'legacy-session-token-canary']) {
    expect(serialized).not.toContain(secret)
  }
}

afterEach(async () => {
  const child = activeChild
  activeChild = null
  if (child && child.exitCode === null) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 500)
      child.once('close', () => {
        clearTimeout(timer)
        resolve()
      })
      child.kill()
    })
  }
  const runtimeRoot = activeRuntimeRoot
  activeRuntimeRoot = null
  if (runtimeRoot) await fs.rm(runtimeRoot, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('automatic CAPTCHA Node-to-Python E2E (synthetic worker proof; no real browser/SDK)', () => {
  it('forces legacy Node manual env into auto and resumes the original form once', async () => {
    const broker = installManualBrokerGuards()
    const result = await runAutomaticFixture('success')
    expectSafeAutomaticResult(result, broker)
    expect(result).toMatchObject({
      postCount: 2,
      workerCount: 1,
      status: 'passed',
      substage: null,
      loginOk: true,
      proofFieldsAdded: ['img_appid', 'img_randstr', 'img_ticket'],
    })
  }, 15_000)

  it('stops after one fixed synthetic solver failure without resuming the channel post', async () => {
    const broker = installManualBrokerGuards()
    const result = await runAutomaticFixture('solver_failure')
    expectSafeAutomaticResult(result, broker)
    expect(result).toMatchObject({
      postCount: 1,
      workerCount: 1,
      status: 'failed',
      substage: 'auto_dependency_missing',
      loginOk: false,
      proofFieldsAdded: [],
    })
  }, 15_000)

  it('does not invoke a second worker after repeated 110403 and reports auto_captcha_repeated', async () => {
    const broker = installManualBrokerGuards()
    const result = await runAutomaticFixture('repeat')
    expectSafeAutomaticResult(result, broker)
    expect(result).toMatchObject({
      postCount: 2,
      workerCount: 1,
      status: 'failed',
      substage: 'auto_captcha_repeated',
      loginOk: false,
      proofFieldsAdded: ['img_appid', 'img_randstr', 'img_ticket'],
    })
  }, 15_000)
})
