import http, { type Server } from 'node:http'
import { spawn as spawnProcess, type ChildProcess } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { ManualCaptchaBroker, MANUAL_CAPTCHA_APP_ID } from './manualCaptchaBroker.ts'
import { createManualCaptchaRouteHandler } from './manualCaptchaRoutes.ts'
import { loadSecurityConfig } from './security.ts'
import type { GameLoginActor } from './manualCaptchaRuntime.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const SCRIPTS = path.join(ROOT, 'runtime', 'scripts')
const PUBLIC_PATH = '/api/game-login/captchas'
const FIXTURE_TICKET = 'fixture-ticket-not-a-real-captcha'
const FIXTURE_RANDSTR = 'fixture-randstr-not-a-real-captcha'

const PYTHON_FIXTURE = [
  'import json',
  'import socket',
  'import sys',
  'import channel_login',
  'from login_diagnostics import LoginStageError',
  '',
  'mode = sys.argv[1]',
  'forms = []',
  'real_connect = socket.socket.connect',
  'def loopback_only(sock, address):',
  '    if isinstance(address, tuple) and address and address[0] not in ("127.0.0.1", "::1"):',
  '        raise OSError("fixture socket guard blocked non-loopback connection")',
  '    return real_connect(sock, address)',
  'socket.socket.connect = loopback_only',
  'def forbidden_real_post(*args, **kwargs):',
  '    raise AssertionError("post_channel_login is forbidden in this fixture")',
  'channel_login.post_channel_login = forbidden_real_post',
  '',
  'def fixture_post(form, timeout):',
  '    forms.append(dict(form))',
  '    if len(forms) == 1 or mode == "second_challenge":',
  '        raise LoginStageError("channel", "captcha_required", 110403, "fixture")',
  '    return {',
  '        "code": 1,',
  '        "data": {',
  '            "app_pst": "fixture-pst",',
  '            "userinfo": {"uid": "fixture-uid", "login_account": "fixture-account"},',
  '        },',
  '    }',
  '',
  'try:',
  '    result = channel_login.channel_login(',
  '        account="fixture-account",',
  '        password="fixture-password",',
  '        sdk_context={"client_id": "fixture-client"},',
  '        post=fixture_post,',
  '        captcha_timeout=8,',
  '    )',
  '    ok = result.get("ok") is True and result.get("app_pst") == "fixture-pst" and result.get("uid") == "fixture-uid" and result.get("login_account") == "fixture-account"',
  'except Exception:',
  '    ok = False',
  '',
  'proof_fields = ("img_appid", "img_ticket", "img_randstr")',
  'proof_fields_added = sorted(',
  '    key for key in proof_fields',
  '    if len(forms) == 2 and forms[1].get(key) and forms[0].get(key) != forms[1].get(key)',
  ')',
  'original_fields_preserved = True',
  'if len(forms) == 2:',
  '    original_fields_preserved = all(',
  '        forms[0].get(key) == forms[1].get(key)',
  '        for key in forms[0]',
  '        if key not in proof_fields',
  '    )',
  '    original_fields_preserved = original_fields_preserved and forms[0].get("password") not in (None, "", "fixture-password") and forms[0].get("LAUNCH_TIME") == forms[1].get("LAUNCH_TIME") and bool(forms[0].get("LAUNCH_TIME"))',
  'elif len(forms) == 1:',
  '    original_fields_preserved = forms[0].get("password") not in (None, "", "fixture-password") and bool(forms[0].get("LAUNCH_TIME"))',
  '',
  'print(json.dumps({',
  '    "ok": ok,',
  '    "requests": len(forms),',
  '    "originalFieldsPreserved": original_fields_preserved,',
  '    "proofFieldsAdded": proof_fields_added,',
  '}, separators=(",", ":")))',
].join('\n')

interface HttpResult {
  status: number
  body: Record<string, unknown>
}

interface Harness {
  broker: ManualCaptchaBroker
  session: { environment: NodeJS.ProcessEnv; close(): void }
  server: Server
  baseUrl: string
}

interface PythonRun {
  child: ChildProcess
  result: Promise<Record<string, unknown>>
}

let activeBroker: ManualCaptchaBroker | null = null
let activeSession: Harness['session'] | null = null
let activeServer: Server | null = null
let activeChild: ChildProcess | null = null

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function requestJson(
  baseUrl: string,
  method: string,
  pathname: string,
  options: { cookie?: string; origin?: string; body?: unknown } = {},
): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = { Host: new URL(baseUrl).host }
    if (options.cookie) headers.Cookie = options.cookie
    if (options.origin !== undefined) headers.Origin = options.origin
    if (options.body !== undefined) headers['Content-Type'] = 'application/json'
    const request = http.request(new URL(pathname, baseUrl), { method, headers }, (response) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
      response.once('end', () => {
        try {
          resolve({
            status: response.statusCode || 0,
            body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
          })
        } catch (error) {
          reject(error)
        }
      })
    })
    request.once('error', reject)
    if (options.body !== undefined) request.write(JSON.stringify(options.body))
    request.end()
  })
}

function actorForCookie(cookie: string | undefined): GameLoginActor | null {
  if (cookie === 'wendingtai_session=fixture-owner') return { id: 42, role: 'member' }
  if (cookie === 'wendingtai_session=fixture-other') return { id: 43, role: 'member' }
  if (cookie === 'wendingtai_session=fixture-admin') return { id: 8, role: 'admin' }
  return null
}

async function createHarness(): Promise<Harness> {
  const broker = new ManualCaptchaBroker()
  activeBroker = broker
  await broker.start()
  const session = broker.createSession({ ownerUserId: 42, source: 'fixture-login', jobId: 'fixture-job' })
  activeSession = session
  const route = createManualCaptchaRouteHandler({
    broker,
    config: loadSecurityConfig({ NODE_ENV: 'test', WENDINGTAI_REQUIRE_ORIGIN: 'true' }),
    sendJson: (res, status, value) => {
      res.statusCode = status
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.end(JSON.stringify(value))
    },
  })
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer | string) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)))
    req.once('end', () => {
      const body = chunks.length > 0 ? Buffer.concat(chunks) : undefined
      const pathname = new URL(req.url || '/', 'http://' + req.headers.host).pathname
      const handled = route({
        req,
        res,
        pathname,
        user: actorForCookie(req.headers.cookie),
        body,
      })
      if (!handled && !res.writableEnded) {
        res.statusCode = 404
        res.end()
      }
    })
  })
  activeServer = server
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve())
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Public fixture listener did not bind')
  return { broker, session, server, baseUrl: 'http://127.0.0.1:' + address.port }
}

function startPython(harness: Harness, mode: 'success' | 'second_challenge'): PythonRun {
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3')
  const existingPythonPath = process.env.PYTHONPATH
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...harness.session.environment,
    PYTHONPATH: existingPythonPath
      ? SCRIPTS + path.delimiter + existingPythonPath
      : SCRIPTS,
  }
  const child = spawnProcess(python, ['-c', PYTHON_FIXTURE, mode], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  })
  activeChild = child
  let stdout = ''
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => { stdout += chunk })
  // Deliberately discard stderr: fixture failures must not leak sensitive output.
  child.stderr?.resume()
  const result = new Promise<Record<string, unknown>>((resolve, reject) => {
    child.once('error', () => reject(new Error('Python fixture could not be started')))
    child.once('close', (code) => {
      if (code !== 0) {
        reject(new Error('Python fixture exited unsuccessfully'))
        return
      }
      try {
        resolve(JSON.parse(stdout.trim()) as Record<string, unknown>)
      } catch {
        reject(new Error('Python fixture did not emit the sanitized result shape'))
      }
    })
  })
  void result.catch(() => undefined)
  return { child, result }
}

async function waitForOwnerChallenge(baseUrl: string, child: ChildProcess) {
  const deadline = Date.now() + 4_000
  while (Date.now() < deadline) {
    const response = await requestJson(baseUrl, 'GET', PUBLIC_PATH, { cookie: 'wendingtai_session=fixture-owner' })
    const challenges = response.body.challenges
    if (response.status === 200 && Array.isArray(challenges) && challenges.length > 0) {
      return challenges[0] as Record<string, unknown>
    }
    if (child.exitCode !== null) throw new Error('Python fixture exited before publishing a challenge')
    await sleep(40)
  }
  throw new Error('Python fixture did not publish a challenge in time')
}

async function waitForPython(run: PythonRun, timeoutMs = 5_000) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      run.result,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Python fixture timed out')), timeoutMs)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function proofFor(challenge: Record<string, unknown>) {
  return {
    attemptId: challenge.attemptId,
    appid: MANUAL_CAPTCHA_APP_ID,
    ret: 0,
    ticket: FIXTURE_TICKET,
    randstr: FIXTURE_RANDSTR,
  }
}

function expectSanitizedPythonResult(result: Record<string, unknown>) {
  expect(Object.keys(result).sort()).toEqual([
    'ok',
    'originalFieldsPreserved',
    'proofFieldsAdded',
    'requests',
  ])
  expect(result).not.toHaveProperty('password')
  expect(result).not.toHaveProperty('ticket')
  expect(JSON.stringify(result)).not.toContain(FIXTURE_TICKET)
  expect(JSON.stringify(result)).not.toContain(FIXTURE_RANDSTR)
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
  activeSession?.close()
  activeSession = null
  if (activeServer?.listening) {
    await new Promise<void>((resolve) => {
      activeServer!.close(() => resolve())
      activeServer!.closeAllConnections()
    })
  }
  activeServer = null
  await activeBroker?.close()
  activeBroker = null
})

describe('manual CAPTCHA website-to-Python fixture flow', () => {
  it('routes one 110403 attempt through the public owner-scoped endpoint and resumes the original form once', async () => {
    const harness = await createHarness()
    const run = startPython(harness, 'success')
    const challenge = await waitForOwnerChallenge(harness.baseUrl, run.child)
    expect(challenge).toMatchObject({
      appid: MANUAL_CAPTCHA_APP_ID,
      source: 'fixture-login',
      jobId: 'fixture-job',
      accountLabel: 'f***t',
    })
    const publicStatus = JSON.stringify(challenge)
    for (const secret of ['fixture-account', 'fixture-password', 'fixture-pst', FIXTURE_TICKET, FIXTURE_RANDSTR]) {
      expect(publicStatus).not.toContain(secret)
    }
    expect(challenge).not.toHaveProperty('proof')

    const otherList = await requestJson(harness.baseUrl, 'GET', PUBLIC_PATH, { cookie: 'wendingtai_session=fixture-other' })
    const adminList = await requestJson(harness.baseUrl, 'GET', PUBLIC_PATH, { cookie: 'wendingtai_session=fixture-admin' })
    expect(otherList).toMatchObject({ status: 200, body: { challenges: [] } })
    expect((adminList.body.challenges as unknown[])).toHaveLength(1)

    const proofPath = PUBLIC_PATH + '/' + String(challenge.id) + '/proof'
    const proof = proofFor(challenge)
    expect((await requestJson(harness.baseUrl, 'POST', proofPath, { body: proof, origin: harness.baseUrl })).status).toBe(401)
    expect((await requestJson(harness.baseUrl, 'POST', proofPath, {
      cookie: 'wendingtai_session=fixture-other', body: proof, origin: harness.baseUrl,
    })).status).toBe(403)
    expect((await requestJson(harness.baseUrl, 'POST', proofPath, {
      cookie: 'wendingtai_session=fixture-owner', body: proof,
    })).status).toBe(403)
    expect((await requestJson(harness.baseUrl, 'POST', proofPath, {
      cookie: 'wendingtai_session=fixture-owner', body: proof, origin: 'https://elsewhere.invalid',
    })).status).toBe(403)

    const submitted = await requestJson(harness.baseUrl, 'POST', proofPath, {
      cookie: 'wendingtai_session=fixture-owner',
      body: proof,
      origin: harness.baseUrl,
    })
    expect(submitted).toMatchObject({ status: 202, body: { ok: true } })
    const replay = await requestJson(harness.baseUrl, 'POST', proofPath, {
      cookie: 'wendingtai_session=fixture-owner',
      body: proof,
      origin: harness.baseUrl,
    })
    expect(replay.status).toBe(409)

    const result = await waitForPython(run)
    expectSanitizedPythonResult(result)
    expect(result).toEqual({
      ok: true,
      requests: 2,
      originalFieldsPreserved: true,
      proofFieldsAdded: ['img_appid', 'img_randstr', 'img_ticket'],
    })
  }, 15_000)

  it('cancels a waiting Python handler without making a resumed channel post', async () => {
    const harness = await createHarness()
    const run = startPython(harness, 'success')
    const challenge = await waitForOwnerChallenge(harness.baseUrl, run.child)
    const cancelled = await requestJson(harness.baseUrl, 'POST', PUBLIC_PATH + '/' + String(challenge.id) + '/cancel', {
      cookie: 'wendingtai_session=fixture-owner',
      body: {},
      origin: harness.baseUrl,
    })
    expect(cancelled).toMatchObject({ status: 200, body: { ok: true } })
    const result = await waitForPython(run)
    expectSanitizedPythonResult(result)
    expect(result).toEqual({
      ok: false,
      requests: 1,
      originalFieldsPreserved: true,
      proofFieldsAdded: [],
    })
  }, 15_000)

  it('does not create a second manual challenge when the single resumed post is still 110403', async () => {
    const harness = await createHarness()
    const run = startPython(harness, 'second_challenge')
    const challenge = await waitForOwnerChallenge(harness.baseUrl, run.child)
    const submitted = await requestJson(harness.baseUrl, 'POST', PUBLIC_PATH + '/' + String(challenge.id) + '/proof', {
      cookie: 'wendingtai_session=fixture-owner',
      body: proofFor(challenge),
      origin: harness.baseUrl,
    })
    expect(submitted).toMatchObject({ status: 202, body: { ok: true } })
    const result = await waitForPython(run, 3_000)
    expectSanitizedPythonResult(result)
    expect(result).toEqual({
      ok: false,
      requests: 2,
      originalFieldsPreserved: true,
      proofFieldsAdded: ['img_appid', 'img_randstr', 'img_ticket'],
    })
    const finalList = await requestJson(harness.baseUrl, 'GET', PUBLIC_PATH, { cookie: 'wendingtai_session=fixture-owner' })
    expect(finalList).toMatchObject({ status: 200, body: { challenges: [] } })
  }, 15_000)
})
