import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createLocalAdminLoginResponse,
  isLocalAdminToken,
  localAdminMeResponse,
} from './adminAuth'

describe('local admin auth', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('accepts configured local admin credentials and returns role=admin', () => {
    vi.stubEnv('XDDQ_LOCAL_ADMIN_USERNAME', 'test-admin')
    vi.stubEnv('XDDQ_LOCAL_ADMIN_PASSWORD', 'test-password')
    const res = createLocalAdminLoginResponse({
      username: 'test-admin',
      password: 'test-password',
    })

    expect(res).not.toBeNull()
    if (!res) throw new Error('expected local admin login')
    expect(res.ok).toBe(true)
    expect(res.token).toMatch(/^local-admin:/)
    expect(res.user).toMatchObject({
      username: 'test-admin',
      role: 'admin',
      role_name: '本地管理员',
    })
  })

  it('disables local admin login when no password is configured', () => {
    vi.stubEnv('XDDQ_LOCAL_ADMIN_USERNAME', 'admin')
    vi.stubEnv('XDDQ_LOCAL_ADMIN_PASSWORD', '')
    expect(createLocalAdminLoginResponse({ username: 'admin', password: '' })).toBeNull()
  })

  it('rejects non-admin credentials so upstream login can continue', () => {
    vi.stubEnv('XDDQ_LOCAL_ADMIN_USERNAME', 'test-admin')
    vi.stubEnv('XDDQ_LOCAL_ADMIN_PASSWORD', 'test-password')
    expect(
      createLocalAdminLoginResponse({
        username: 'aori_xddq',
        password: 'wrong',
      }),
    ).toBeNull()
  })

  it('recognizes local admin tokens for /user/me', () => {
    vi.stubEnv('XDDQ_LOCAL_ADMIN_USERNAME', 'test-admin')
    vi.stubEnv('XDDQ_LOCAL_ADMIN_PASSWORD', 'test-password')
    const login = createLocalAdminLoginResponse({
      username: 'test-admin',
      password: 'test-password',
    })

    expect(isLocalAdminToken(login?.token)).toBe(true)
    expect(localAdminMeResponse(login?.token)).toMatchObject({
      user: {
        username: 'test-admin',
        role: 'admin',
      },
    })
  })
})
