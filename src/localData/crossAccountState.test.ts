import { describe, expect, it } from 'vitest'
import { classifyCrossAccountLoginState, crossAccountLoginStateLabel } from './crossAccountState'

describe('classifyCrossAccountLoginState', () => {
  it('treats a verified login JSON as available even when no collection data exists yet', () => {
    expect(classifyCrossAccountLoginState({
      tokenStatus: 'valid',
      hasLoginMaterial: true,
      lastError: null,
    })).toBe('available')
  })

  it('marks anti-abuse failures as risk controlled', () => {
    expect(classifyCrossAccountLoginState({
      tokenStatus: 'error',
      hasLoginMaterial: false,
      lastError: '渠道登录返回 110403，触发风控冷却',
    })).toBe('risk')
  })

  it('uses a neutral risk category label without changing CAPTCHA or channel classification', () => {
    expect(crossAccountLoginStateLabel('risk')).toBe('验证码或限制提示 · 查看发生阶段')
    const at = '2026-10-15T01:00:00Z'
    for (const phase of ['captcha', 'channel']) {
      expect(classifyCrossAccountLoginState({
        tokenStatus: 'error', hasLoginMaterial: false,
        loginDiagnostics: { version: 1, stages: {
          [phase]: { status: 'risk_control', at, ...(phase === 'captcha'
            ? { substage: 'auto_sdk_frequency', signalSource: 'page_text' } : { code: 110403 }) },
        }, lastFailure: { phase } },
      })).toBe('risk')
    }
  })

  it('keeps ordinary failed captures separate from risk control', () => {
    expect(classifyCrossAccountLoginState({
      tokenStatus: 'expired',
      hasLoginMaterial: false,
      lastError: '登录 JSON 文件不存在',
    })).toBe('failed')
  })

  it('does not promote material-ready or legacy timestamps into WSS proof', () => {
    expect(crossAccountLoginStateLabel('available')).toContain('WSS 待验证')
    expect(classifyCrossAccountLoginState({ tokenStatus: 'valid', hasLoginMaterial: true,
      lastError: '最近任务失败' })).toBe('failed')
    expect(classifyCrossAccountLoginState({ tokenStatus: 'valid', hasLoginMaterial: true,
      loginMaterialFileExists: false })).toBe('failed')
  })

  it('uses stage-specific evidence and does not call a timeout risk control', () => {
    const base = { tokenStatus: 'valid' as const, hasLoginMaterial: true }
    const at = '2026-10-15T01:00:00Z'
    const diagnostic = (status: string, code?: number) => ({ version: 1,
      stages: { wss_login: { status, at, code } }, lastFailure: { phase: 'wss_login' } })
    expect(classifyCrossAccountLoginState({ ...base, loginDiagnostics: diagnostic('no_response') })).toBe('unknown')
    expect(classifyCrossAccountLoginState({ ...base, loginDiagnostics: diagnostic('rejected', 9999) })).toBe('failed')
    expect(classifyCrossAccountLoginState({ ...base, loginDiagnostics: diagnostic('passed', 0) })).toBe('verified')
    expect(classifyCrossAccountLoginState({ ...base, loginDiagnostics: diagnostic('passed') })).not.toBe('verified')
  })
})
