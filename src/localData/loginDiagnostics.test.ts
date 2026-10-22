import { describe, expect, it } from 'vitest'
import { loginDiagnosticLines, sanitizeLoginDiagnostics, wssVerificationText } from './loginDiagnostics'
import { sanitizeCrossAccount } from './normalizers'

const at = '2026-10-15T01:00:00Z'
describe('credential-free login evidence', () => {
  it.each([
    ['image_locate_bad_input', '图片/尺寸/遮罩异常'],
    ['image_locate_low_score', '定位分数不足'],
    ['image_locate_ambiguous', '定位歧义'],
    ['image_locate_dual_mismatch', '双指标不一致'],
    ['image_locate_dependency', '定位依赖缺失'],
    ['image_locate', '图片定位'],
  ])('preserves captcha reason %s through account projection and display', (substage, label) => {
    const diagnostics = sanitizeLoginDiagnostics({ version: 1, stages: {
      captcha: { status: 'failed', at, substage, message: 'PRIVATE', token: 'PRIVATE' },
    }, lastFailure: { phase: 'captcha' } })
    const safe = sanitizeCrossAccount({ id: 'fixture', label: 'fixture', createdAt: at, loginDiagnostics: diagnostics })
    expect(safe.loginDiagnostics?.stages.captcha?.substage).toBe(substage)
    expect(safe.loginDiagnostics?.lastFailure?.substage).toBe(substage)
    expect(loginDiagnosticLines(safe.loginDiagnostics)).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'captcha', substage, text: expect.stringContaining(label) }),
    ]))
    expect(JSON.stringify(safe)).not.toContain('PRIVATE')
    expect(wssVerificationText(safe.loginDiagnostics)).toContain('尚未验证')
  })
  it('shows server-list selection failures without exposing identities or pretending WSS passed', () => {
    const safe = sanitizeLoginDiagnostics({ version: 1, stages: {
      server_list: { status: 'rejected', at, openId: 'PRIVATE', response: 'PRIVATE' },
    }, lastFailure: { phase: 'server_list' } })
    expect(safe?.lastFailure?.phase).toBe('server_list')
    expect(loginDiagnosticLines(safe)).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'server_list', label: '角色区服判断', status: 'rejected' }),
    ]))
    expect(JSON.stringify(safe)).not.toContain('PRIVATE')
    expect(wssVerificationText(safe)).toContain('尚未验证')
  })
  it('preserves only allowlisted captcha substages through account projection and display', () => {
    const value = { version: 1, stages: {
      captcha: { status: 'invalid_response', at, substage: 'asset_fetch', message: 'PRIVATE' },
    }, lastFailure: { phase: 'captcha' } }
    const safe = sanitizeCrossAccount({
      id: 'fixture', label: 'fixture', createdAt: at, loginDiagnostics: sanitizeLoginDiagnostics(value),
    })
    expect(safe.loginDiagnostics?.stages.captcha?.substage).toBe('asset_fetch')
    expect(safe.loginDiagnostics?.lastFailure?.substage).toBe('asset_fetch')
    expect(loginDiagnosticLines(safe.loginDiagnostics)).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'captcha', substage: 'asset_fetch', text: expect.stringContaining('资源获取') }),
    ]))
    expect(JSON.stringify(safe)).not.toContain('PRIVATE')
    for (const substage of ['PRIVATE', ['asset_fetch'], { token: 'PRIVATE' }, null]) {
      const diagnostics = sanitizeLoginDiagnostics({ version: 1, stages: { captcha: { status: 'failed', at, substage } } })
      expect(diagnostics?.stages.captcha).not.toHaveProperty('substage')
      expect(JSON.stringify(diagnostics)).not.toContain('PRIVATE')
    }
  })
  it('does not expose arbitrary payloads, tokens, URLs or error text', () => {
    const diagnostics = {
      version: 1, token: 'PRIVATE', stages: {
        wss_login: { status: 'passed', at, code: 0, password: 'PRIVATE', wsAddress: 'PRIVATE' },
        unknown: { status: 'passed', at, code: 1 },
      },
    } as const
    const safe = sanitizeCrossAccount({
      id: 'fixture', label: 'fixture', createdAt: at, token: 'PRIVATE', loginMaterialPath: 'PRIVATE',
      loginDiagnostics: diagnostics,
    })
    expect(JSON.stringify(safe)).not.toContain('PRIVATE')
    expect(safe.loginDiagnostics?.stages.wss_login?.code).toBe(0)
    expect(wssVerificationText(safe.loginDiagnostics)).toContain('不代表此刻仍在线')
  })
  it('requires an explicit numeric ret0 before describing WSS as passed', () => {
    const value = { version: 1, stages: { wss_login: { status: 'passed', at } } }
    expect(sanitizeLoginDiagnostics(value)?.stages.wss_login?.status).toBe('invalid_response')
    expect(wssVerificationText(undefined)).toContain('尚未验证')
  })
  it('keeps captcha verification separate from channel and game authentication', () => {
    const value = { version: 1, stages: {
      captcha: { status: 'passed', at, code: 0, ticket: 'PRIVATE', randstr: 'PRIVATE' },
      channel: { status: 'rejected', at, code: 301 },
    } }
    const safe = sanitizeLoginDiagnostics(value)
    expect(JSON.stringify(safe)).not.toContain('PRIVATE')
    expect(loginDiagnosticLines(value)).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'captcha', label: '腾讯验证码验证', code: 0 }),
    ]))
    expect(wssVerificationText(value)).toContain('尚未验证')
  })
  it('separates a channel captcha from HTTP, storage and connection stages', () => {
    const value = { version: 1, stages: {
      channel: { status: 'captcha_required', at, code: 110403, httpStatus: 403 },
      account_storage: { status: 'storage_error', at },
    } }
    expect(loginDiagnosticLines(value)).toEqual(expect.arrayContaining([
      expect.objectContaining({ phase: 'channel', code: 110403, text: '需要验证码', httpStatus: 403 }),
      expect.objectContaining({ phase: 'account_storage', text: '本地保存/同步失败' }),
    ]))
  })
})
