import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { sanitizeLoginGatewayJob } from '../src/localData/loginGateway.ts'
import { loginDiagnosticLines } from '../src/localData/loginDiagnostics.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE = String.raw`
import io, json, os, socket, sys
from auto_captcha.common import CaptchaFailure
import auto_captcha_worker as worker
from auto_captcha_process import _parse_output
from channel_login import channel_login
from login_diagnostics import LoginStageError, mark_failure
from login_gateway import decorate_job

def no_network(*args, **kwargs):
    raise RuntimeError('network forbidden in diagnostic fixture')
socket.socket.connect = no_network
socket.create_connection = no_network
source = sys.argv[1]
posts = 0

class FailureFixture:
    def __init__(self, **kwargs): pass
    def __call__(self, challenge):
        raise CaptchaFailure('sdk_frequency', signal_source=source)

def diagnostic_worker(challenge):
    payload = json.dumps({'version':1, 'challenge':challenge, 'proxy':None, 'headless':True}).encode()
    envelope = worker.solve_payload(payload, solver_factory=FailureFixture)
    wire = io.BytesIO()
    worker.write_envelope(wire, envelope)
    return _parse_output(wire.getvalue(), challenge)

def post(form, timeout):
    global posts
    posts += 1
    return {'code':110403}

try:
    channel_login(account='synthetic-account', password='SYNTHETIC_PASSWORD',
                  post=post, captcha_handler=diagnostic_worker)
    raise RuntimeError('failure fixture must not succeed')
except LoginStageError as error:
    job = decorate_job({'ok':False, 'id':'synthetic-job', 'accountId':'synthetic-account',
        'loginDiagnostics':mark_failure(None,error)})
    print(json.dumps({'posts':posts,'job':job}))
`

describe('source-only CAPTCHA diagnostics across real Python and public Node projection', () => {
  it.each([
    ['page_text', '页面文字'], ['frame_text', '验证码框文字'], ['sdk_callback', 'SDK回调'],
  ])('keeps %s provenance and the failed terminal state without a login continuation', (source, label) => {
    const runtime = fs.mkdtempSync(path.join(os.tmpdir(), 'xddq-diagnostic-only-'))
    try {
      const output = execFileSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'),
        ['-B', '-c', FIXTURE, source], { cwd: ROOT, encoding: 'utf8', timeout: 15000,
          windowsHide: true, env: { ...process.env, PYTHONPATH: path.join(ROOT, 'runtime', 'scripts'),
            PYTHONIOENCODING: 'utf-8', XDDQ_RUNTIME_ROOT: runtime, XDDQ_CAPTCHA_MODE: 'auto',
            XDDQ_PRIVATE_WORKBOOK_FILE: path.join(runtime, 'synthetic.xlsx') } })
      const result = JSON.parse(output)
      expect(result.posts).toBe(1)
      const job = sanitizeLoginGatewayJob(result.job)
      expect(job).toMatchObject({ status: 'failed', state: 'failed',
        material: { materialPathPresent: false }, loginDiagnostics: {
          lastFailure: { phase: 'captcha', status: 'risk_control', substage: 'auto_sdk_frequency', signalSource: source },
        } })
      expect(loginDiagnosticLines(job?.loginDiagnostics)).toContainEqual(expect.objectContaining({
        phase: 'captcha', text: expect.stringContaining(`来源：${label}`),
      }))
      expect(JSON.stringify(job)).not.toMatch(/SYNTHETIC_PASSWORD|ticket|randstr/)
      expect(fs.readdirSync(runtime)).toEqual([])
    } finally {
      fs.rmSync(runtime, { recursive: true, force: true })
    }
  })
})
