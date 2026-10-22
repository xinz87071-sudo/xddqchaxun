import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

const launched = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn: launched }))
import {
  manualCaptchaBroker, manualCaptchaWaitBudgetMs, spawnWithManualCaptcha,
  withGameLoginActor, withGameLoginRequest, withoutManualGameLogin,
} from './manualCaptchaRuntime.ts'

afterEach(() => { vi.restoreAllMocks(); launched.mockReset() })

describe('website game login spawn capability', () => {
  it('isolates concurrent actors, preserves child options, and revokes on exit/error', async () => {
    const closeA = vi.fn(), closeB = vi.fn()
    const create = vi.spyOn(manualCaptchaBroker, 'createSession')
      .mockReturnValueOnce({ environment: { XDDQ_MANUAL_CAPTCHA_URL: 'http://127.0.0.1:1', XDDQ_MANUAL_CAPTCHA_TOKEN: 'a' }, close: closeA })
      .mockReturnValueOnce({ environment: { XDDQ_MANUAL_CAPTCHA_URL: 'http://127.0.0.1:1', XDDQ_MANUAL_CAPTCHA_TOKEN: 'b' }, close: closeB })
    const first = new EventEmitter(), second = new EventEmitter()
    launched.mockReturnValueOnce(first).mockReturnValueOnce(second)
    await Promise.all([
      withGameLoginActor({ id: 11, role: 'member' }, async () => {
        await Promise.resolve()
        spawnWithManualCaptcha('python', ['collect_guild_overview.py'], { stdio: 'pipe', env: { FIXTURE: 'preserved' } })
      }),
      withGameLoginActor({ id: 22, role: 'admin' }, async () => {
        await Promise.resolve()
        spawnWithManualCaptcha('python', ['login_gateway.py', '--job-id', 'fixture-job'], { windowsHide: true })
      }),
    ])
    expect(create.mock.calls.map(([input]) => input.ownerUserId)).toEqual([11, 22])
    expect(create.mock.calls[1][0].jobId).toBe('fixture-job')
    expect(launched.mock.calls[0][2]).toMatchObject({ stdio: 'pipe', env: { FIXTURE: 'preserved', XDDQ_MANUAL_CAPTCHA_TOKEN: 'a' } })
    expect(launched.mock.calls[1][2].env.XDDQ_MANUAL_CAPTCHA_TOKEN).toBe('b')
    first.emit('exit', 0)
    second.emit('error', new Error('fixture'))
    expect(closeA).toHaveBeenCalled()
    expect(closeB).toHaveBeenCalled()
  })

  it('does not inherit a stale capability into anonymous or unrelated work', () => {
    const create = vi.spyOn(manualCaptchaBroker, 'createSession')
    launched.mockReturnValue(new EventEmitter())
    withGameLoginActor(null, () => spawnWithManualCaptcha('python', ['maintenance.py'], {
      env: { XDDQ_MANUAL_CAPTCHA_URL: 'http://127.0.0.1:1', XDDQ_MANUAL_CAPTCHA_TOKEN: 'stale', OTHER: 'kept' },
    }))
    withGameLoginActor({ id: 11, role: 'member' }, () => spawnWithManualCaptcha('python', ['history_db.py'], {}))
    expect(create).not.toHaveBeenCalled()
    const environment = launched.mock.calls.at(-2)?.[2].env
    expect(environment).toEqual({ OTHER: 'kept' })
  })

  it('keeps automatic registration/background work on the old path even inside a manual parent', async () => {
    const create = vi.spyOn(manualCaptchaBroker, 'createSession')
    launched.mockReturnValue(new EventEmitter())
    await withGameLoginActor({ id: 11, role: 'member' }, () => withoutManualGameLogin(async () => {
      await Promise.resolve()
      expect(manualCaptchaWaitBudgetMs()).toBe(0)
      spawnWithManualCaptcha('python', ['collect_full_union_pool.py'], { env: { XDDQ_CAPTCHA_MODE: 'protocol' } })
    }))
    expect(create).not.toHaveBeenCalled()
    expect(launched.mock.lastCall?.[2].env).toEqual({ XDDQ_CAPTCHA_MODE: 'protocol' })
  })

  it('requires explicit request intent as well as a known task-start route and valid actor', async () => {
    const start = vi.spyOn(manualCaptchaBroker, 'start').mockResolvedValue()
    const create = vi.spyOn(manualCaptchaBroker, 'createSession')
      .mockReturnValue({ environment: { XDDQ_MANUAL_CAPTCHA_TOKEN: 'interactive-token' }, close: vi.fn() })
    launched.mockReturnValue(new EventEmitter())
    const actor = { id: 22, role: 'admin' }
    const url = '/local-admin/cross-accounts/fixture/refresh-login-material'
    const request = { method: 'POST', url, headers: { 'x-game-login-mode': 'manual' } }
    const launch = () => spawnWithManualCaptcha('python', ['login_gateway.py'], { env: { XDDQ_CAPTCHA_MODE: 'protocol' } })
    await withGameLoginRequest(request, actor, () => {
      expect(manualCaptchaWaitBudgetMs()).toBe(180_000)
      launch()
    })
    expect(start).toHaveBeenCalledTimes(1)
    expect(create).toHaveBeenCalledTimes(1)
    expect(launched.mock.lastCall?.[2].env).toEqual({
      XDDQ_CAPTCHA_MODE: 'protocol', XDDQ_MANUAL_CAPTCHA_TOKEN: 'interactive-token',
    })

    create.mockClear(); start.mockClear(); launched.mockClear()
    for (const requestWithoutManualIntent of [
      { ...request, headers: {} },
      { ...request, headers: { 'x-game-login-mode': 'auto' } },
      { ...request, method: 'GET' },
      { ...request, url: '/api/registration/discovery' },
      { ...request, url: '/api/admin/managed-alliances' },
      { ...request, url: '/local-admin/jiuyou/schedule' },
      { ...request, url: '/api/game-login/captchas' },
    ]) {
      // A nested automatic request must clear the parent's inherited ALS context.
      await withGameLoginActor(actor, () => withGameLoginRequest(requestWithoutManualIntent, actor, () => {
        expect(manualCaptchaWaitBudgetMs()).toBe(0)
        launch()
      }))
      expect(launched.mock.lastCall?.[2].env).toEqual({ XDDQ_CAPTCHA_MODE: 'protocol' })
    }
    await withGameLoginRequest(request, null, launch)
    await withGameLoginRequest(request, { id: 11, role: 'user' }, launch)
    expect(start).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('does not silently fall back from a marked manual task when its broker cannot start', async () => {
    vi.spyOn(manualCaptchaBroker, 'start').mockRejectedValue(new Error('fixture-broker-unavailable'))
    launched.mockReturnValue(new EventEmitter())
    const launch = () => spawnWithManualCaptcha('python', ['login_gateway.py'], {})
    await expect(withGameLoginRequest({
      method: 'POST', url: '/local-admin/full-union-pool/update', headers: { 'x-game-login-mode': 'manual' },
    }, { id: 22, role: 'admin' }, launch)).rejects.toThrow('fixture-broker-unavailable')
    expect(launched).not.toHaveBeenCalled()
    await withGameLoginRequest({ method: 'POST', url: '/local-admin/full-union-pool/update', headers: {} },
      { id: 22, role: 'admin' }, launch)
    expect(launched).toHaveBeenCalledTimes(1)
  })

  it('wires every credential-login Node launcher, including the overview allowlist runner', () => {
    for (const name of ['application.ts', 'guildOverview.ts', 'guixu.ts']) {
      const source = fs.readFileSync(new URL(name, import.meta.url), 'utf8')
      expect(source).toContain('spawnWithManualCaptcha as spawn')
    }
    const application = fs.readFileSync(new URL('application.ts', import.meta.url), 'utf8')
    expect(application).toContain('withGameLoginRequest(req, requestSiteUser(req), next)')
    expect(application).toContain('manualCaptchaRouteHandler({ req, res, pathname, user: localUser, body })')
    expect(application).toContain('gameLoginContextMiddleware(), ...assembly.slice(1)')
    expect(application).toContain('withoutManualGameLogin(() => runRegistrationDiscovery(jobId, unionId))')
    expect(application).not.toContain('withSystemGameLogin')
    const overview = fs.readFileSync(new URL('guildOverview.ts', import.meta.url), 'utf8')
    expect(overview).toContain('const QUERY_TIMEOUT_MS = 150_000')
    expect(overview).toContain('QUERY_TIMEOUT_MS + manualCaptchaWaitBudgetMs()')
  })
})
