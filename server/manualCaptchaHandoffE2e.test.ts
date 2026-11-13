import type { ChildProcess } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { manualCaptchaBroker, spawnWithManualCaptcha, withGameLoginRequest } from './manualCaptchaRuntime.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPTS = path.join(ROOT, 'runtime', 'scripts')
const ADMIN = { id: 71, role: 'admin' }
const OTHER_MEMBER = { id: 72, role: 'member' }
const PYTHON_FIXTURE = String.raw`
import json, os, pathlib, socket
import automatic_captcha
import channel_login
from login_diagnostics import LoginStageError

original_connect = socket.socket.connect
external_attempts = 0
auto_calls = 0
forms = []
def loopback_only(self, address):
    global external_attempts
    if not isinstance(address, tuple) or address[0] != '127.0.0.1':
        external_attempts += 1
        raise OSError('external network disabled')
    return original_connect(self, address)
socket.socket.connect = loopback_only
def forbid_auto(*args, **kwargs):
    global auto_calls
    auto_calls += 1
    raise RuntimeError('automatic solver must not run for manual JSON request')
automatic_captcha.AutomaticCaptchaHandler = forbid_auto
def post(form, timeout):
    forms.append(dict(form))
    if len(forms) == 1:
        return {'code':110403}
    return {'code':1,'data':{'app_pst':'SYNTHETIC_SESSION','userinfo':{
        'uid':'synthetic-uid','login_account':'synthetic-account'}}}

status = 'failed'
substage = None
saved = False
try:
    result = channel_login.channel_login(account='synthetic-account',
        password='SYNTHETIC_PASSWORD', sdk_context={'client_id':'fixture'},
        post=post, captcha_timeout=10)
    if result.get('app_pst') == 'SYNTHETIC_SESSION':
        # Fixture persistence only: not a real game session or business action.
        pathlib.Path(os.environ['XDDQ_RUNTIME_ROOT'],'fixture-material.json').write_text(
            json.dumps({'fixture':True,'loginComplete':True}),encoding='utf8')
        saved = True
        status = 'passed'
except LoginStageError as error:
    status, substage = error.status, error.substage
except Exception:
    status = 'unexpected_failure'
proof_keys = ('img_appid','img_ticket','img_randstr','img_code')
bound = len(forms) == 2 and all(forms[1].get(k) == v for k,v in forms[0].items() if k not in proof_keys)
print(json.dumps({'manualMode':os.environ.get('XDDQ_CAPTCHA_MODE') == 'manual',
    'status':status,'substage':substage,'postCount':len(forms),'autoCalls':auto_calls,
    'externalAttempts':external_attempts,'originalFormBound':bound,'saved':saved}))
`

let child: ChildProcess | undefined
let runtimeRoot: string | undefined

async function launch() {
  runtimeRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'xddq-manual-handoff-e2e-'))
  const fixture = path.join(runtimeRoot, 'login_gateway.py')
  await fs.writeFile(fixture, PYTHON_FIXTURE, 'utf8')
  child = await withGameLoginRequest({
    method: 'POST', url: '/local-admin/cross-accounts/synthetic-account/refresh-login-material',
    headers: { 'x-xddq-captcha-mode': 'manual' },
  }, ADMIN, () => spawnWithManualCaptcha(
    process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
    [fixture, '--account-id', 'synthetic-account', '--job-id', 'manual-fixture-job'],
    { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
      ...process.env, PYTHONPATH: SCRIPTS, PYTHONDONTWRITEBYTECODE: '1',
      XDDQ_RUNTIME_ROOT: runtimeRoot, PYTHONIOENCODING: 'utf-8',
      XDDQ_CAPTCHA_MODE: 'auto',
    } },
  ))
  const runningChild = child
  let stdout = ''
  runningChild.stdout?.setEncoding('utf8')
  runningChild.stdout?.on('data', (chunk: string) => { stdout += chunk })
  runningChild.stderr?.resume()
  const completion = new Promise<{ code: number | null; output: string }>((resolve) => {
    runningChild.once('error', () => resolve({ code: -1, output: '' }))
    runningChild.once('close', (code) => resolve({ code, output: stdout }))
  })
  return { completion, root: runtimeRoot }
}

afterEach(async () => {
  if (child && child.exitCode === null) {
    const current = child
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 1000)
      current.once('close', () => { clearTimeout(timer); resolve() })
      current.kill()
    })
  }
  child = undefined
  if (runtimeRoot) await fs.rm(runtimeRoot, { recursive: true, force: true })
  runtimeRoot = undefined
})
afterAll(async () => { await manualCaptchaBroker.close() })

describe('explicit manual JSON handoff, real Node/Python/broker with synthetic upstream', () => {
  it('exposes the owned challenge and resumes the original login once after the human proof', async () => {
    const run = await launch()
    await expect.poll(() => manualCaptchaBroker.list(ADMIN).length, { timeout: 3000 }).toBe(1)
    expect(manualCaptchaBroker.list(OTHER_MEMBER)).toEqual([])
    const challenge = manualCaptchaBroker.list(ADMIN)[0]
    expect(challenge.jobId).toBe('manual-fixture-job')
    expect(challenge.accountLabel).not.toBe('synthetic-account')
    await expect(fs.access(path.join(run.root, 'fixture-material.json'))).rejects.toThrow()
    manualCaptchaBroker.submit(challenge.id, ADMIN, {
      attemptId: challenge.attemptId, appid: challenge.appid, ret: 0,
      ticket: 'SYNTHETIC_HUMAN_TICKET', randstr: 'SYNTHETIC_HUMAN_RANDSTR',
    })
    const completed = await run.completion
    expect(completed.code).toBe(0)
    expect(JSON.parse(completed.output)).toMatchObject({
      manualMode: true, status: 'passed', postCount: 2, autoCalls: 0,
      externalAttempts: 0, originalFormBound: true, saved: true,
    })
    expect(JSON.parse(await fs.readFile(path.join(run.root, 'fixture-material.json'), 'utf8')))
      .toEqual({ fixture: true, loginComplete: true })
    expect(manualCaptchaBroker.list(ADMIN)).toEqual([])
    expect(completed.output).not.toMatch(/SYNTHETIC_|ticket|password|randstr/i)
  }, 15_000)

  it('cancels without continuation or output and releases the waiting challenge', async () => {
    const run = await launch()
    await expect.poll(() => manualCaptchaBroker.list(ADMIN).length, { timeout: 3000 }).toBe(1)
    const challenge = manualCaptchaBroker.list(ADMIN)[0]
    manualCaptchaBroker.cancel(challenge.id, ADMIN)
    const completed = await run.completion
    expect(completed.code).toBe(0)
    expect(JSON.parse(completed.output)).toMatchObject({
      manualMode: true, status: 'failed', substage: 'cancelled', postCount: 1,
      autoCalls: 0, externalAttempts: 0, saved: false,
    })
    await expect(fs.access(path.join(run.root, 'fixture-material.json'))).rejects.toThrow()
    expect(manualCaptchaBroker.list(ADMIN)).toEqual([])
  }, 15_000)
})
