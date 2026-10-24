import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

const launched = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn: launched }))
import {
  manualCaptchaBroker, manualCaptchaWaitBudgetMs, spawnWithManualCaptcha,
  withGameLoginActor, withGameLoginRequest, withoutManualGameLogin,
} from './manualCaptchaRuntime.ts'

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  launched.mockReset()
})

describe('website game login automatic CAPTCHA policy', () => {
  it('forces automatic mode for anonymous, background, and stale-manual-capability launches', async () => {
    const start = vi.spyOn(manualCaptchaBroker, 'start')
    const create = vi.spyOn(manualCaptchaBroker, 'createSession')
    const child = new EventEmitter()
    launched.mockReturnValue(child)

    const anonymous = spawnWithManualCaptcha('python', ['maintenance.py'], {
      env: {
        XDDQ_CAPTCHA_MODE: 'off',
        XDDQ_MANUAL_CAPTCHA_URL: 'http://127.0.0.1:1',
        XDDQ_MANUAL_CAPTCHA_TOKEN: 'stale-manual-token',
        FIXTURE: 'anonymous-preserved',
      },
      cwd: 'D:\\fixture',
      windowsHide: true,
      stdio: 'pipe',
    })
    expect(anonymous).toBe(child)
    expect(launched.mock.calls[0]).toEqual(['python', ['maintenance.py'], {
      env: { XDDQ_CAPTCHA_MODE: 'auto', FIXTURE: 'anonymous-preserved' },
      cwd: 'D:\\fixture',
      windowsHide: true,
      stdio: 'pipe',
    }])

    const background = await withGameLoginActor({ id: 11, role: 'member' }, () =>
      withoutManualGameLogin(async () => {
        expect(manualCaptchaWaitBudgetMs()).toBe(240_000)
        return spawnWithManualCaptcha('python', ['collect_full_union_pool.py'], {
          env: { XDDQ_CAPTCHA_MODE: 'protocol', FIXTURE: 'background-preserved' },
        })
      }))
    expect(background).toBe(child)
    expect(launched.mock.calls[1][2]).toEqual({
      env: { XDDQ_CAPTCHA_MODE: 'auto', FIXTURE: 'background-preserved' },
    })
    expect(start).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('overrides process-level legacy policy using a private environment copy without mutating process.env', () => {
    vi.stubEnv('XDDQ_CAPTCHA_MODE', 'off-protocol')
    vi.stubEnv('XDDQ_MANUAL_CAPTCHA_URL', 'http://127.0.0.1:1')
    vi.stubEnv('XDDQ_MANUAL_CAPTCHA_TOKEN', 'legacy-process-token')
    const expected: NodeJS.ProcessEnv = { ...process.env, XDDQ_CAPTCHA_MODE: 'auto' }
    delete expected.XDDQ_MANUAL_CAPTCHA_URL
    delete expected.XDDQ_MANUAL_CAPTCHA_TOKEN
    const processEnvironmentBeforeLaunch = { ...process.env }
    const child = new EventEmitter()
    launched.mockReturnValue(child)

    expect(spawnWithManualCaptcha('python', ['login_gateway.py'])).toBe(child)

    expect(launched.mock.calls[0][2]).toEqual({ env: expected })
    expect({ ...process.env }).toEqual(processEnvironmentBeforeLaunch)
    expect(process.env.XDDQ_CAPTCHA_MODE).toBe('off-protocol')
    expect(process.env.XDDQ_MANUAL_CAPTCHA_URL).toBe('http://127.0.0.1:1')
    expect(process.env.XDDQ_MANUAL_CAPTCHA_TOKEN).toBe('legacy-process-token')
  })

  it('ignores stale manual request headers and routes without starting or creating a broker session', async () => {
    const start = vi.spyOn(manualCaptchaBroker, 'start')
    const create = vi.spyOn(manualCaptchaBroker, 'createSession')
    const child = new EventEmitter()
    launched.mockReturnValue(child)
    const actor = { id: 22, role: 'admin' }

    await withGameLoginRequest({
      method: 'POST',
      url: '/local-admin/cross-accounts/fixture/refresh-login-material',
      headers: { 'x-game-login-mode': 'manual' },
    }, actor, () => {
      expect(manualCaptchaWaitBudgetMs()).toBe(240_000)
      spawnWithManualCaptcha('python', ['login_gateway.py'], {
        env: { XDDQ_CAPTCHA_MODE: 'protocol', FIXTURE: 'manual-header-ignored' },
      })
    })

    await withGameLoginRequest({
      method: 'POST', url: '/api/registration/discovery', headers: {},
    }, actor, () => {
      expect(manualCaptchaWaitBudgetMs()).toBe(240_000)
      spawnWithManualCaptcha('python', ['registration.py'], {
        env: { XDDQ_CAPTCHA_MODE: 'off', FIXTURE: 'registration-auto' },
      })
    })

    await withGameLoginRequest({
      method: 'POST', url: '/local-admin/full-union-pool/update', headers: {},
    }, null, () => {
      expect(manualCaptchaWaitBudgetMs()).toBe(240_000)
      spawnWithManualCaptcha('python', ['collect_full_union_pool.py'], {
        env: { XDDQ_CAPTCHA_MODE: 'protocol', FIXTURE: 'anonymous-route-auto' },
      })
    })

    expect(launched.mock.calls.map(([, , options]) => options.env)).toEqual([
      { XDDQ_CAPTCHA_MODE: 'auto', FIXTURE: 'manual-header-ignored' },
      { XDDQ_CAPTCHA_MODE: 'auto', FIXTURE: 'registration-auto' },
      { XDDQ_CAPTCHA_MODE: 'auto', FIXTURE: 'anonymous-route-auto' },
    ])
    expect(start).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('returns one CAPTCHA wait budget for interactive, background, and unscoped work', async () => {
    expect(manualCaptchaWaitBudgetMs()).toBe(240_000)
    await withGameLoginActor({ id: 11, role: 'member' }, async () => {
      expect(manualCaptchaWaitBudgetMs()).toBe(240_000)
      await withoutManualGameLogin(async () => {
        expect(manualCaptchaWaitBudgetMs()).toBe(240_000)
      })
      expect(manualCaptchaWaitBudgetMs()).toBe(240_000)
    })
  })

  it('preserves spawn errors and options without logging arguments or touching the broker', () => {
    const start = vi.spyOn(manualCaptchaBroker, 'start')
    const create = vi.spyOn(manualCaptchaBroker, 'createSession')
    const log = vi.spyOn(console, 'log')
    const error = new Error('fixture-spawn-failure')
    launched.mockImplementation(() => { throw error })
    const args = ['login_gateway.py', '--password', 'must-not-be-logged']
    const options = {
      env: { XDDQ_CAPTCHA_MODE: 'off', XDDQ_MANUAL_CAPTCHA_TOKEN: 'stale', FIXTURE: 'kept' },
      cwd: 'D:\\fixture',
      windowsHide: true,
      stdio: 'ignore' as const,
    }

    expect(() => spawnWithManualCaptcha('python', args, options)).toThrow(error)
    expect(launched.mock.calls[0]).toEqual(['python', args, {
      ...options,
      env: { XDDQ_CAPTCHA_MODE: 'auto', FIXTURE: 'kept' },
    }])
    expect(log).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('wires every credential-login Node launcher under the compatible helper name', () => {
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
