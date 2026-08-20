import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./AccountPage.tsx', import.meta.url)), 'utf8')
const endpoints = fs.readFileSync(fileURLToPath(new URL('../api/endpoints.ts', import.meta.url)), 'utf8')
const styles = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')

describe('AccountPage mini binding panel', () => {
  it('loads and renders the binding status and one-time code states', () => {
    expect(source).toContain('fetchMiniBindingStatus')
    expect(source).toContain('createMiniBindingCode')
    expect(source).toContain('微信小程序')
    expect(source).toContain('生成绑定码')
    expect(source).toContain('绑定码有效期')
    expect(source).toContain('绑定码只显示一次')
    expect(source).toContain('网站或小程序均可解除绑定')
  })

  it('requires explicit confirmation before unbinding and explains the cooldown', () => {
    expect(source).toContain('unbindMiniIdentity')
    expect(source).toContain('解绑后 7 天内不能换绑')
    expect(source).toContain('window.confirm')
  })

  it('uses the website API namespace and account panel styling', () => {
    expect(endpoints).toContain("'/mini/binding/status'")
    expect(endpoints).toContain("'/mini/binding/code'")
    expect(endpoints).toContain("'/mini/binding/unbind'")
    expect(styles).toContain('.account-mini-binding')
    expect(styles).toContain('.account-mini-binding__code')
  })
})
