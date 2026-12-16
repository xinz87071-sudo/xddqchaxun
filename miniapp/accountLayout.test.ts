import fs from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')

function rule(css: string, selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1] || ''
}

it('overrides native button sizing on both registration lists and their full-row actions', () => {
  const wxml = read('./pages/register/index.wxml')
  const css = read('./pages/register/index.wxss')
  expect(wxml.match(/class="registration-option(?: registration-option--alliance)?"/g)).toHaveLength(2)
  expect(wxml.match(/class="registration-missing"/g)).toHaveLength(2)
  for (const selector of ['.registration-option', '.registration-missing', '.registration-submit']) {
    expect(rule(css, selector)).toContain('width: 100% !important')
    expect(rule(css, selector)).toContain('box-sizing: border-box')
  }
  expect(rule(css, '.registration-link')).toContain('width: auto !important')
  expect(rule(css, '.registration-link')).toContain('margin: 0 !important')
})

it('fills the login card content width with the native submit button', () => {
  const wxml = read('./pages/login/index.wxml')
  const css = read('./pages/login/index.wxss')
  expect(wxml).toMatch(/<button\b[^>]*class="button-primary account-login__submit"[^>]*bindtap="submit"/)
  const submit = rule(css, '.account-login__submit')
  expect(submit).toMatch(/width:\s*100%\s*!important/)
  expect(submit).toMatch(/max-width:\s*100%\s*!important/)
  expect(submit).toMatch(/box-sizing:\s*border-box/)
  expect(submit).toMatch(/margin:\s*10rpx\s+0\s+0\s*!important/)
})

it('keeps the discovery close button at the end of the modal heading', () => {
  const wxml = read('./pages/register/index.wxml')
  const css = read('./pages/register/index.wxss')
  expect(wxml).toContain('class="registration-modal__close" bindtap="closeDiscovery"')
  expect(rule(css, '.registration-modal__heading')).toContain('justify-content: space-between')
  const close = rule(css, '.registration-modal__close')
  expect(close).toContain('width: 64rpx !important')
  expect(close).toContain('margin: 0 !important')
})

it('centers all four visitor action labels independently of their edge icons', () => {
  const wxml = read('./pages/profile/index.wxml')
  const css = read('./pages/profile/index.wxss')
  for (const action of ['openRegister', 'openLogin', 'openBinding', 'openMembership']) {
    expect(wxml).toMatch(new RegExp(`class="[^"]*\\bvisitor-panel__button\\b[^"]*" bindtap="${action}"`))
  }
  const button = rule(css, '.visitor-panel__button')
  expect(button).toContain('position: relative')
  expect(button).toContain('justify-content: center')
  expect(button).toContain('text-align: center')
  expect(css).not.toMatch(/\.visitor-panel__button--[^{}]*\{[^{}]*justify-content:\s*flex-start/)
  expect(rule(css, '.visitor-panel__button-icon')).toMatch(/position: absolute;.*left:/)
  expect(rule(css, '.visitor-panel__button-arrow')).toMatch(/position: absolute;.*right:/)
})

it('loads a WeChat guest balance and claims a reward once after the video finishes', async () => {
  const points = { remaining: 3, base: 3, spent: 0, adClaims: 0, adReward: 5, adLimit: 5, adUnitId: 'adunit-fixture' }
  const granted = { ...points, remaining: 8, adClaims: 1 }
  const identity = { bound: false }
  const api = {
    get: vi.fn().mockResolvedValue({ points }),
    post: vi.fn(async (path: string) => path.endsWith('/start') ? { attempt: 'fixture-attempt' } : { points: granted }),
  }
  let close: (result: { isEnded: boolean }) => void = () => {}
  const ad = {
    onClose: vi.fn((callback) => { close = callback }),
    offClose: vi.fn(), onError: vi.fn(), offError: vi.fn(), show: vi.fn().mockResolvedValue(undefined),
  }
  let definition!: {
    data: { points: typeof points | null; user: unknown; pointsAdBusy: boolean }
    setData(update: object): void
    load(): Promise<void>
    watchRewardedVideo(): Promise<void>
  }
  const deps = {
    api,
    auth: { ensureLogin: async () => identity, refreshIdentity: async () => identity },
    theme: {}, share: {},
  }
  const wx = { createRewardedVideoAd: vi.fn(() => ad), showToast: vi.fn() }
  vm.runInNewContext(read('./pages/profile/index.js'), {
    Page: (value: typeof definition) => { definition = value },
    require: (name: string) => deps[name.split('/').at(-1) as keyof typeof deps],
    wx,
  })
  definition.setData = (update) => Object.assign(definition.data, update)
  await definition.load()
  expect(definition.data).toMatchObject({ user: null, points })
  await definition.watchRewardedVideo()
  expect(wx.createRewardedVideoAd).toHaveBeenCalledWith({ adUnitId: points.adUnitId })
  close({ isEnded: false })
  expect(wx.showToast).toHaveBeenCalledWith(expect.objectContaining({ title: '未完整观看，本次未加分' }))
  expect(api.post).toHaveBeenCalledTimes(1)
  expect(definition.data.points).toEqual(points)
  await definition.watchRewardedVideo()
  close({ isEnded: true })
  close({ isEnded: true })
  await vi.waitFor(() => expect(definition.data.points).toEqual(granted))
  expect(api.post.mock.calls.filter(([path]) => path.endsWith('/complete'))).toHaveLength(1)
  expect(definition.data.pointsAdBusy).toBe(false)
  expect(wx.showToast).toHaveBeenLastCalledWith(expect.objectContaining({ title: '已获得 5 积分' }))
})
