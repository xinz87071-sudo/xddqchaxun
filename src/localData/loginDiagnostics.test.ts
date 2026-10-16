import { describe, expect, it } from 'vitest'
import { loginDiagnosticLines, sanitizeLoginDiagnostics, wssVerificationText } from './loginDiagnostics'
import { sanitizeCrossAccount } from './normalizers'

const at = '2026-10-15T01:00:00Z'
describe('credential-free login evidence', () => {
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
