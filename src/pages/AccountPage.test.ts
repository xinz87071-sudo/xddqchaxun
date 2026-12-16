import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { Router } from 'wouter'
import { AccountPage } from './AccountPage'

const auth = vi.hoisted(() => ({ useAuth: vi.fn() }))
vi.mock('../auth/AuthContext', () => auth)

const source = fs.readFileSync(fileURLToPath(new URL('./AccountPage.tsx', import.meta.url)), 'utf8')
const endpoints = fs.readFileSync(fileURLToPath(new URL('../api/endpoints.ts', import.meta.url)), 'utf8')
const styles = fs.readFileSync(fileURLToPath(new URL('../styles/accountPage.css', import.meta.url)), 'utf8')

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
    expect(source).toContain('解绑后 1 小时内不能换绑')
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

describe('AccountPage personal membership', () => {
  it('displays personal expiry separately from the bound guild and legacy membership status', () => {
    auth.useAuth.mockReturnValue({
      user: {
        username: '会员甲', role: 'member', role_id: '90001234', role_name: '道友甲',
        region_id: 20, union_id: '3122973682', alliance_name: '今日盟',
        flagship_active: true, flagship_expires_at: '2027-01-16 12:00:00',
        personal_membership: {
          active: false, expires_at: '2026-11-30 12:00:00',
          region_id: 18, union_id: '3118815687', alliance_name: '旧日盟',
        },
      },
    })
    const html = renderToStaticMarkup(createElement(Router, { ssrPath: '/account', children: createElement(AccountPage) }))
    expect(html).toContain('<dt>个人会员状态</dt><dd>已到期</dd>')
    expect(html).toContain('<dt>个人会员到期</dt><dd>2026-11-30 12:00</dd>')
    expect(html).toContain('<dt>个人会员绑定妖盟</dt><dd>旧日盟</dd>')
    expect(html).toContain('href="/guild/cross/20/3122973682"')
    expect(html).toContain('<dt>会员状态</dt><dd>有效</dd>')
  })
})
