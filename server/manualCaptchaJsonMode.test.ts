import { EventEmitter } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'

const launch = vi.hoisted(() => vi.fn())
vi.mock('node:child_process', () => ({ spawn: launch }))
import { manualCaptchaBroker, spawnWithManualCaptcha, withGameLoginRequest, withoutManualGameLogin } from './manualCaptchaRuntime.ts'

const request = (account = 'fixture') => ({ method: 'POST',
  url: `/local-admin/cross-accounts/${account}/refresh-login-material`,
  headers: { 'x-xddq-captcha-mode': 'manual' } as Record<string, string> })
const args = (account = 'fixture', job = 'job-fixture') => [
  '/scripts/login_gateway.py', '--account-id', account, '--job-id', job,
]
const admin = { id: 11, role: 'admin' }

function setup() {
  const child = new EventEmitter()
  const close = vi.fn()
  launch.mockReturnValue(child)
  const start = vi.spyOn(manualCaptchaBroker, 'start').mockResolvedValue()
  const create = vi.spyOn(manualCaptchaBroker, 'createSession').mockReturnValue({
    environment: { XDDQ_MANUAL_CAPTCHA_URL: 'http://127.0.0.1:12345',
      XDDQ_MANUAL_CAPTCHA_TOKEN: 'synthetic-new-capability' }, close,
  })
  return { child, close, start, create }
}

afterEach(() => { vi.restoreAllMocks(); launch.mockReset() })

describe('single-account explicit manual JSON capability', () => {
  it('binds an explicit administrator request to its child and releases it on exit', async () => {
    const f = setup()
    await withGameLoginRequest(request(), admin, () => spawnWithManualCaptcha('python', args(), {
      env: { FIXTURE: 'preserved', XDDQ_MANUAL_CAPTCHA_TOKEN: 'stale' }, windowsHide: true,
    }))
    expect(f.create).toHaveBeenCalledWith({ ownerUserId: 11, source: '登录 JSON 刷新', jobId: 'job-fixture' })
    expect(launch.mock.calls[0][2]).toMatchObject({ windowsHide: true, env: {
      FIXTURE: 'preserved', XDDQ_CAPTCHA_MODE: 'manual',
      XDDQ_MANUAL_CAPTCHA_TOKEN: 'synthetic-new-capability',
    } })
    f.child.emit('exit', 0)
    expect(f.close).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['member', { id: 11, role: 'member' }, request()],
    ['anonymous', null, request()],
    ['GET', admin, { ...request(), method: 'GET' }],
    ['other route', admin, { ...request(), url: '/local-admin/full-member-pool/update' }],
    ['old header', admin, { ...request(), headers: { 'x-game-login-mode': 'manual' } }],
    ['bearer', admin, { ...request(), headers: { ...request().headers, authorization: 'Bearer synthetic' } }],
  ])('does not enable manual mode for %s', async (_label, actor, req) => {
    const f = setup()
    await withGameLoginRequest(req, actor, () => spawnWithManualCaptcha('python', args()))
    expect(launch.mock.calls[0][2].env.XDDQ_CAPTCHA_MODE).toBe('auto')
    expect(launch.mock.calls[0][2].env.XDDQ_MANUAL_CAPTCHA_TOKEN).toBeUndefined()
    expect(f.create).not.toHaveBeenCalled()
  })

  it('does not pass manual capability to another account, unrelated script, or background work', async () => {
    const f = setup()
    await withGameLoginRequest(request(), admin, () => {
      spawnWithManualCaptcha('python', args('different'))
      spawnWithManualCaptcha('python', ['/scripts/maintenance.py', '--job-id', 'job-fixture', '--account-id', 'fixture'])
      withoutManualGameLogin(() => spawnWithManualCaptcha('python', args()))
    })
    expect(launch.mock.calls.map(call => call[2].env.XDDQ_CAPTCHA_MODE)).toEqual(['auto', 'auto', 'auto'])
    expect(f.create).not.toHaveBeenCalled()
  })

  it('releases capabilities on synchronous and asynchronous spawn failures', async () => {
    const f = setup()
    launch.mockImplementationOnce(() => { throw new Error('synthetic spawn failure') })
    await expect(withGameLoginRequest(request(), admin,
      () => spawnWithManualCaptcha('python', args()))).rejects.toThrow('synthetic spawn failure')
    expect(f.close).toHaveBeenCalledTimes(1)
    await withGameLoginRequest(request(), admin, () => spawnWithManualCaptcha('python', args()))
    f.child.emit('error', new Error('synthetic launch error'))
    f.child.emit('exit', 1)
    expect(f.close).toHaveBeenCalledTimes(2)
  })

  it('keeps concurrent request ownership separate across awaited work', async () => {
    const f = setup()
    await Promise.all([withGameLoginRequest(request('a'), { id: 11, role: 'admin' }, async () => {
      await Promise.resolve()
      spawnWithManualCaptcha('python', args('a', 'job-a'))
    }), withGameLoginRequest(request('b'), { id: 12, role: 'admin' }, async () => {
      await Promise.resolve()
      spawnWithManualCaptcha('python', args('b', 'job-b'))
    })])
    expect(f.create.mock.calls.map(call => [call[0].ownerUserId, call[0].jobId]).sort())
      .toEqual([[11, 'job-a'], [12, 'job-b']])
  })
})
