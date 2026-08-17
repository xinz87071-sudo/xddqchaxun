import { describe, expect, it } from 'vitest'
import { classifyCrossAccountLoginState } from './crossAccountState'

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

  it('keeps ordinary failed captures separate from risk control', () => {
    expect(classifyCrossAccountLoginState({
      tokenStatus: 'expired',
      hasLoginMaterial: false,
      lastError: '登录 JSON 文件不存在',
    })).toBe('failed')
  })
})
