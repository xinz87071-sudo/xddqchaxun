// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountPage } from './AccountPage'
import type { MeUser } from '../api/types'

const actions = vi.hoisted(() => ({
  fetchPersonalPoints: vi.fn(), fetchMiniBindingStatus: vi.fn(), changePassword: vi.fn(),
  createMiniBindingCode: vi.fn(), unbindMiniIdentity: vi.fn(), fetchUserAllianceMembershipHistory: vi.fn(),
}))
const auth = vi.hoisted(() => ({ useAuth: vi.fn(), refresh: vi.fn(), logout: vi.fn() }))
vi.mock('../api/endpoints', () => actions)
vi.mock('../auth/AuthContext', () => auth)

const user: MeUser = {
  id: 12, username: 'qinglan', role: 'user', role_name: '青岚', role_id: '106815792',
  region_id: 2, union_id: '2002', alliance_id: 2, region_name: '清风山', alliance_name: '云海听风',
  total_power: '', parent_alliance: '', flagship_active: false, flagship_expires_at: null, personalPointsAvailable: true,
}
const points = { base: 5, remaining: 8, spent: 2, adClaims: 1, adLimit: 5, adReward: 5, adEnabled: true }
let host: HTMLElement
let root: Root
async function mount(changes: Partial<MeUser> = {}) {
  auth.useAuth.mockReturnValue({ ...auth, user: { ...user, ...changes } })
  await act(async () => root.render(<AccountPage />))
}
function button(name: string) {
  const el = [...host.querySelectorAll('button')].find(b => b.getAttribute('aria-label') === name || b.textContent?.includes(name))
  if (!el) throw new Error('Missing button: ' + name)
  return el
}
async function click(label: string) { await act(async () => button(label).click()) }
async function type(input: HTMLInputElement, text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.resetAllMocks()
  actions.fetchMiniBindingStatus.mockResolvedValue({ bound: true, miniBoundAt: '2026-12-03 15:30:00' })
  actions.fetchPersonalPoints.mockResolvedValue(points)
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})
afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('presents identity, points and guild actions without opening sensitive controls', async () => {
  await mount()
  expect(host.querySelector('h1')?.textContent).toContain('青岚')
  expect(host.querySelector('.account-balance')?.textContent).toContain('8')
  expect(host.querySelector('.account-points')?.textContent).toContain('奖励 +5')
  expect(host.querySelectorAll('.account-points button')).toHaveLength(1)
  expect(host.querySelector('.account-points button')?.getAttribute('aria-label')).toBe('查看个人积分规则')
  expect(host.querySelector('#points-rules')?.hasAttribute('hidden')).toBe(true)
  expect(host.querySelector('a[href="/guild/trends"]')?.textContent).toContain('本盟趋势')
  expect(host.querySelector('a[href="/guild/cross/2/2002"]')?.textContent).toContain('云海听风')
  expect(host.querySelector('input[type="password"]')).toBeNull()
  expect(actions.fetchUserAllianceMembershipHistory).not.toHaveBeenCalled()
  await click('查看个人积分规则')
  expect(host.textContent).toContain('5 分钟内')
  expect(host.querySelector('#points-rules')?.hasAttribute('hidden')).toBe(false)
  expect(host.textContent).toContain('仅限在小程序「我的」')
  expect(host.textContent).toContain('今日已领 1 / 5 次')
  await click('查看会员权益')
  expect(host.querySelector('[role="dialog"]')).not.toBeNull()
  await click('关闭会员说明')
  await click('账号信息')
  expect(button('账号信息').getAttribute('aria-expanded')).toBe('true')
  await click('退出登录')
  expect(auth.logout).toHaveBeenCalledOnce()
})

it('shares only the public homepage, with no private account link or query', async () => {
  const share = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal('navigator', { share })
  await mount()
  await click('分享问鼎台首页')
  expect(share).toHaveBeenCalledExactlyOnceWith({ title: expect.any(String), url: window.location.origin + '/' })
})

it('retries only points, and distinguishes zero, unavailable and premium access', async () => {
  actions.fetchPersonalPoints.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ ...points, remaining: 0, adClaims: 5 })
  await mount()
  await click('重新加载')
  expect(host.querySelector('.account-balance')?.textContent).toBe('0')
  expect(host.querySelector('.account-breakdown')?.textContent).toContain('奖励 +25')
  await click('查看个人积分规则')
  expect(host.textContent).toContain('今日已领完')
  expect(actions.fetchMiniBindingStatus).toHaveBeenCalledOnce()
  await mount({ id: 14, role: 'member', personalPointsAvailable: false })
  expect(host.textContent).toContain('免扣积分')
  expect(host.textContent).not.toContain('视频奖励')
  await mount({ id: 15, role: 'admin', region_id: 0, union_id: '', personalPointsAvailable: false })
  expect(host.textContent).toContain('管理员')
  expect(host.querySelector('a[href="/guild/trends"]')).toBeNull()
})

it('does not show a video action or an empty reward when the mini program has no claims', async () => {
  actions.fetchPersonalPoints.mockResolvedValueOnce({ ...points, adClaims: 0, adEnabled: false })
  await mount()
  expect(host.querySelector('.account-breakdown')?.textContent).not.toContain('奖励')
  await click('查看个人积分规则')
  expect(host.querySelector('.account-points')?.textContent).not.toContain('视频')
})

it('handles unlinked accounts, copying failure and changing accounts without showing the old code', async () => {
  actions.fetchMiniBindingStatus.mockResolvedValue({ bound: false })
  actions.createMiniBindingCode.mockResolvedValue({ code: 'FIXTURE1', expiresAt: '2026-12-20 16:00' })
  await mount({ personalPointsAvailable: false })
  expect(actions.fetchPersonalPoints).not.toHaveBeenCalled()
  expect(host.querySelector('a[href="/guild/trends"]')).toBeNull()
  await click('去绑定微信')
  await click('生成绑定码')
  expect(host.textContent).toContain('FIXTURE1')
  await click('复制绑定码')
  expect(host.textContent).toContain('手动复制')
  await mount({ id: 13, personalPointsAvailable: false })
  expect(host.textContent).not.toContain('FIXTURE1')
  expect(button('微信绑定').getAttribute('aria-expanded')).toBe('false')
})

it('requires confirmation to unlink, then respects cooldown without generating a new code', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true)
  actions.unbindMiniIdentity.mockResolvedValue({ rebindAvailableAt: new Date(Date.now() + 3600000).toISOString() })
  await mount()
  await click('微信绑定')
  await click('解绑小程序')
  expect(actions.unbindMiniIdentity).not.toHaveBeenCalled()
  await click('解绑小程序')
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining('1 小时'))
  expect(auth.refresh).toHaveBeenCalledOnce()
  expect(host.textContent).toContain('冷却')
  expect(host.textContent).not.toContain('去绑定微信')
  expect(host.textContent).not.toContain('生成绑定码')
})

it('refreshes binding after using a code in WeChat, hiding a consumed code', async () => {
  actions.fetchMiniBindingStatus.mockResolvedValueOnce({ bound: false })
  actions.createMiniBindingCode.mockResolvedValue({ code: 'FIXTURE2', expiresAt: '2026-12-20 16:00' })
  await mount({ personalPointsAvailable: false })
  await click('去绑定微信')
  await click('生成绑定码')
  expect(host.textContent).toContain('FIXTURE2')
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(host.textContent).not.toContain('FIXTURE2')
  expect(host.textContent).toContain('解绑小程序')
  expect(auth.refresh).toHaveBeenCalledOnce()
})

it('does not mistake a failed binding request for permission to generate a code', async () => {
  actions.fetchMiniBindingStatus.mockRejectedValueOnce(new Error('offline'))
  await mount()
  await click('微信绑定')
  expect(host.textContent).toContain('小程序绑定状态暂不可用')
  expect(host.textContent).not.toContain('生成绑定码')
  await click('刷新绑定状态')
  expect(host.textContent).toContain('解绑小程序')
  expect(actions.createMiniBindingCode).not.toHaveBeenCalled()
})

it('clears password drafts on cancel and validates confirmation before submitting', async () => {
  await mount()
  await click('修改密码')
  const fields = () => [...host.querySelectorAll<HTMLInputElement>('input[type="password"]')]
  expect(fields()).toHaveLength(3)
  await type(fields()[0], 'old-example')
  await click('取消')
  await click('修改密码')
  expect(fields().map(input => input.value)).toEqual(['', '', ''])
  await type(fields()[0], 'old-example')
  await type(fields()[1], 'new-example9')
  await type(fields()[2], 'different9')
  await click('保存密码')
  expect(actions.changePassword).not.toHaveBeenCalled()
  expect(host.textContent).toContain('两次输入的新密码不一致')
  await type(fields()[2], 'new-example9')
  await click('保存密码')
  expect(actions.changePassword).toHaveBeenCalledExactlyOnceWith('old-example', 'new-example9')
  expect(host.textContent).toContain('密码已更新')
  expect(fields()).toHaveLength(0)
})
