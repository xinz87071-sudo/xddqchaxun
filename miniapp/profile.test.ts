import fs from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')
const visitor = { bound: false, identityId: 1 }
const bound = { bound: true, identityId: 1, siteUser: { role: 'user', username: '桃源', union_id: '12345' } }
const points = { remaining: 0, spent: 3, base: 3, adClaims: 0, adLimit: 5, adReward: 5, unlimited: false, adUnitId: '' }
const missingRoute = { response: { status: 404, data: { error: 'mini_endpoint_not_found' } } }

function profile(identity: object = visitor) {
  const api = { get: vi.fn().mockResolvedValue({ points }), post: vi.fn(), saveToken: vi.fn() }
  const auth = { ensureLogin: vi.fn().mockResolvedValue(identity), saveIdentity: vi.fn(), refreshIdentity: vi.fn().mockResolvedValue(identity) }
  const deps = { api, auth, theme: {}, share: {} }
  const wx = { showModal: vi.fn(({ success }) => success?.({ confirm: true })), stopPullDownRefresh: vi.fn() }
  let page: Record<string, any> = {}
  vm.runInNewContext(read('./pages/profile/index.js'), {
    Page: (spec: typeof page) => { page = spec }, wx,
    require: (name: string) => deps[name.split('/').at(-1) as keyof typeof deps],
  })
  page.setData = (patch: object) => Object.assign(page.data, patch)
  return { page, api, auth, wx }
}

it('starts on 首页 and keeps the redesigned 我的 actions on the last tab only', () => {
  const app = JSON.parse(read('./app.json'))
  expect(app.pages[0]).toBe('pages/index/index')
  expect(app.tabBar.list[0]).toMatchObject({ pagePath: 'pages/index/index', text: '首页' })
  expect(app.tabBar.list.at(-1)).toMatchObject({ pagePath: 'pages/profile/index', text: '我的' })
  const view = read('./pages/profile/index.wxml')
  for (const action of ['refreshPoints', 'showPointsRules', 'toggleAccountInfo', 'toggleBinding', 'openPassword', 'toggleMembershipHistory', 'openGuildTrends', 'watchRewardedVideo', 'unbindMini']) {
    expect(view).toContain(`bindtap="${action}"`)
  }
  expect(JSON.parse(read('./pages/profile/index.json')).enablePullDownRefresh).toBe(true)
})

it('opens the bundled group QR from 我的 for visitors and bound users without spending points', async () => {
  expect(JSON.parse(read('./pages/profile/index.json')).usingComponents['community-dialog']).toBe('/components/community-dialog/index')
  const view = read('./pages/profile/index.wxml')
  expect(view).toContain('bindtap="openCommunity"')
  expect(view).toContain('<community-dialog wx:if="{{communityOpen}}" bind:close="closeCommunity"')
  const dialog = read('./components/community-dialog/index.wxml')
  expect(dialog).toContain('src="/assets/profile/community-wechat.png"')
  expect(dialog).toContain('show-menu-by-longpress="{{true}}"')
  expect(fs.existsSync(new URL('./assets/profile/community-wechat.png', import.meta.url))).toBe(true)
  for (const identity of [visitor, bound]) {
    const { page, api } = profile(identity)
    await page.load()
    api.get.mockClear()
    page.openCommunity()
    expect(page.data.communityOpen).toBe(true)
    page.closeCommunity()
    expect(page.data.communityOpen).toBe(false)
    page.openCommunity()
    page.onHide()
    expect(page.data.communityOpen).toBe(false)
    expect(api.get).not.toHaveBeenCalled()
    expect(api.post).not.toHaveBeenCalled()
  }
})

function communityDialog() {
  let spec: Record<string, any> = {}
  vm.runInNewContext(read('./components/community-dialog/index.js'), {
    Component: (options: typeof spec) => { spec = options }, Date, setTimeout, clearTimeout,
  })
  const dialog = {
    ...spec.methods, data: spec.data, triggerEvent: vi.fn(),
    setData: (patch: object) => Object.assign(spec.data, patch),
    ...spec.lifetimes, ...spec.pageLifetimes,
  }
  dialog.attached()
  return dialog
}

it('hides even an enlarged group QR at midnight Beijing time and on a later visit', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-23T15:59:59Z'))
    const dialog = communityDialog()
    expect(dialog.data).toMatchObject({ expired: false, expiryLabel: '12月24日前有效' })
    dialog.toggleSize()
    expect(dialog.data.enlarged).toBe(true)
    vi.advanceTimersByTime(1000)
    expect(dialog.data).toMatchObject({ expired: true, enlarged: false })
    dialog.toggleSize()
    expect(dialog.data.enlarged).toBe(false)
    expect(communityDialog().data.expired).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('retries a failed QR, rechecks on resume and cancels expiry timers when dismissed', () => {
  vi.useFakeTimers()
  try {
    vi.setSystemTime(new Date('2026-12-18T00:00:00Z'))
    const dialog = communityDialog()
    dialog.imageFailed()
    expect(dialog.data.failed).toBe(true)
    dialog.retry()
    expect(dialog.data.failed).toBe(false)
    expect(vi.getTimerCount()).toBe(1)
    dialog.close()
    expect(dialog.data.visible).toBe(false)
    dialog.afterClose()
    expect(dialog.triggerEvent).toHaveBeenCalledWith('close')
    dialog.detached()
    expect(vi.getTimerCount()).toBe(0)
    const resumed = communityDialog()
    vi.setSystemTime(new Date('2026-12-24T00:00:00Z'))
    resumed.show()
    expect(resumed.data.expired).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  } finally { vi.useRealTimers() }
})

it('shows the account before points finish, handles an old server and retries only the balance', async () => {
  const { page, api, auth } = profile(bound)
  let fail!: (reason: unknown) => void
  api.get.mockReturnValueOnce(new Promise((_, reject) => { fail = reject }))
  const loading = page.load()
  await vi.waitFor(() => expect(api.get).toHaveBeenCalledWith('/api/mini/points'))
  expect(page.data).toMatchObject({ loading: false, pointsLoading: true, user: { username: '桃源' }, accountToolsAvailable: true })
  fail(missingRoute)
  await loading
  expect(page.data).toMatchObject({ pointsLoading: false, points: null, pointsError: '积分服务暂未上线', error: '' })
  page.openPassword()
  page.setData({ currentPassword: 'test-input' })
  await page.refreshPoints()
  expect(page.data).toMatchObject({ points, pointsError: '', passwordOpen: true, currentPassword: 'test-input' })
  expect(auth.ensureLogin).toHaveBeenCalledTimes(1)
  expect(auth.refreshIdentity).not.toHaveBeenCalled()
})

it('distinguishes a network failure, missing balance, zero balance and an expired session', async () => {
  const { page, api } = profile()
  api.get.mockRejectedValueOnce({ errMsg: 'request:fail timeout' }).mockResolvedValueOnce({})
  await page.load()
  expect(page.data.pointsError).toMatch(/网络|连接/)
  await page.refreshPoints()
  expect(page.data.points).toBeNull()
  expect(page.data.pointsError).toBeTruthy()
  await page.refreshPoints()
  expect(page.data).toMatchObject({ points: { remaining: 0 }, pointsError: '' })
  api.get.mockRejectedValueOnce({ response: { status: 401 } })
  await page.refreshPoints()
  expect(page.data).toMatchObject({ identity: null, points: null, accountToolsAvailable: false })
  expect(page.data.error).toMatch(/登录/)
  await page.load()
  expect(page.data).toMatchObject({ identity: visitor, error: '', points })
})

it('does not confuse a failed WeChat login with a real free visitor or fetch for a read-only identity', async () => {
  const { page, auth, api } = profile({ ...bound, reviewAccess: true })
  auth.ensureLogin.mockRejectedValueOnce(new Error('login unavailable'))
  await page.load()
  expect(page.data.error).toMatch(/微信登录/)
  await page.load()
  expect(page.data).toMatchObject({ identity: { bound: true }, points: null, accountToolsAvailable: false })
  expect(api.get).not.toHaveBeenCalled()
})

it('ignores the previous identity’s late result and avoids duplicate balance refreshes', async () => {
  const { page, api, auth } = profile()
  let resolve!: (result: unknown) => void
  api.get.mockReturnValueOnce(new Promise(done => { resolve = done }))
  const first = page.load()
  await vi.waitFor(() => expect(api.get).toHaveBeenCalledTimes(1))
  await page.refreshPoints()
  expect(api.get).toHaveBeenCalledTimes(1)
  page.onHide()
  auth.ensureLogin.mockResolvedValueOnce(bound)
  api.get.mockResolvedValueOnce({ points: { ...points, remaining: 5, base: 5 } })
  await page.load()
  resolve({ points })
  await first
  expect(page.data).toMatchObject({ identity: bound, points: { remaining: 5 } })
})

it('discards the revoked token and reloads the new visitor before reading points after unbinding', async () => {
  const { page, auth, api } = profile(bound)
  await page.load()
  const rebindAvailableAt = new Date(Date.now() + 3600000).toISOString()
  api.post.mockResolvedValueOnce({ rebindAvailableAt })
  auth.ensureLogin.mockResolvedValueOnce({ ...visitor, rebindAvailableAt })
  await page.unbindMini()
  expect(api.saveToken).toHaveBeenCalledWith('')
  expect(auth.ensureLogin).toHaveBeenCalledTimes(2)
  expect(page.data).toMatchObject({ identity: { bound: false, rebindAvailableAt }, user: null, points, accountToolsAvailable: false, unbinding: false })
  expect(api.get.mock.invocationCallOrder[1]).toBeGreaterThan(auth.ensureLogin.mock.invocationCallOrder[1])
  expect(page.data.message).toContain('已解除绑定')
})

it('pulls down without wiping the active password form and hides the form when leaving', async () => {
  const { page, auth, api, wx } = profile(bound)
  await page.load()
  page.openPassword()
  page.setData({ currentPassword: 'test-input' })
  await page.onPullDownRefresh()
  expect(wx.stopPullDownRefresh).toHaveBeenCalledOnce()
  expect(api.get).toHaveBeenCalledTimes(2)
  expect(auth.ensureLogin).toHaveBeenCalledOnce()
  expect(page.data).toMatchObject({ currentPassword: 'test-input', passwordOpen: true })
  page.openPassword()
  expect(page.data).toMatchObject({ currentPassword: '', passwordOpen: false })
  page.toggleAccountInfo()
  page.toggleBinding()
  expect(page.data).toMatchObject({ infoOpen: true, bindingOpen: true })
  page.onHide()
  expect(page.data).toMatchObject({ infoOpen: false, bindingOpen: false })
})

it('shows the rules without spending points and blocks ad requests for members and capped visitors', async () => {
  const { page, api, wx } = profile(bound)
  api.get.mockResolvedValueOnce({ points: { ...points, adUnitId: 'fixture', adClaims: 5 } })
    .mockResolvedValueOnce({ points: { ...points, adUnitId: 'fixture', unlimited: true } })
  await page.load()
  page.showPointsRules()
  expect(wx.showModal.mock.calls[0][0].content).toContain('每日最多 5 次')
  await page.watchRewardedVideo()
  await page.refreshPoints()
  await page.watchRewardedVideo()
  expect(api.post).not.toHaveBeenCalled()
  expect(api.get.mock.calls).toEqual([['/api/mini/points'], ['/api/mini/points']])
})
