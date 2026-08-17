import { describe, expect, it } from 'vitest'
import { isLocalJiuyouMumuCaptureRequest, resolveMumuLoginMaterialPath } from './jiuyouMumuCapture.ts'

describe('Jiuyou MuMu capture boundary', () => {
  it('permits only local development hosts', () => {
    expect(isLocalJiuyouMumuCaptureRequest('127.0.0.1:5199', 'development')).toBe(true)
    expect(isLocalJiuyouMumuCaptureRequest('localhost:5199', 'test')).toBe(true)
    expect(isLocalJiuyouMumuCaptureRequest('xddqone.xyz', 'development')).toBe(false)
    expect(isLocalJiuyouMumuCaptureRequest('localhost:5199', 'production')).toBe(false)
  })

  it('accepts only a fresh login material inside the private login-material directory', () => {
    expect(resolveMumuLoginMaterialPath({
      ok: true,
      loginMaterialPath: 'D:/runtime/secrets/login_materials/0-123-20260817.secrets.json',
    }, 'D:/runtime/secrets')).toContain('login_materials')

    expect(() => resolveMumuLoginMaterialPath({ ok: true, loginMaterialPath: 'D:/outside.json' }, 'D:/runtime/secrets'))
      .toThrow('登录材料')
  })
})
