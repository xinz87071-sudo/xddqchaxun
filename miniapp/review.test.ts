import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

const root = path.dirname(fileURLToPath(import.meta.url))

function read(relative: string) {
  return fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n')
}

function miniPage(relative: string, dependencies: Record<string, unknown> = {}) {
  let definition: Record<string, any> | null = null
  const context: Record<string, unknown> = {
    Page: (page: Record<string, any>) => { definition = page },
    wx: dependencies.__wx || {},
    module: { exports: {} },
    exports: {},
    require: (request: string) => dependencies[request] || {},
  }
  vm.runInNewContext(read(relative), context)
  if (!definition) throw new Error(`Page was not registered for ${relative}`)
  const page: Record<string, any> = {
    ...definition,
    data: { ...definition.data },
    setData(values: Record<string, unknown>, callback?: () => void) {
      Object.assign(this.data, values)
      callback?.call(this)
    },
  }
  return page
}

function pageDependencies(overrides: Record<string, unknown> = {}) {
  return {
    '../../services/api': { get: vi.fn(async () => ({})), post: vi.fn(async () => ({})) },
    '../../services/auth': {
      ensureLogin: vi.fn(async () => null),
      refreshIdentity: vi.fn(async () => null),
      saveIdentity: vi.fn(),
    },
    '../../services/theme': { syncPage: vi.fn() },
    '../../services/share': { createShareMessage: vi.fn(() => ({})) },
    '../../services/format': {
      formatNumber: (value: unknown) => String(value),
      formatTrillionPower: (value: unknown) => `power:${String(value)}`,
      formatAttrPercent: (value: unknown) => String(value),
      formatPower: (value: unknown) => String(value),
    },
    ...overrides,
  }
}

const siteUser = (overrides: Record<string, unknown> = {}) => ({
  username: 'website-member',
  role_name: '普通道友',
  role: 'member',
  region_id: 31,
  region_name: '三十一山',
  union_id: 'guild-member',
  alliance_name: '绑定账号所属妖盟',
  flagship_active: true,
  flagship_expires_at: '2099-01-01T00:00:00.000Z',
  ...overrides,
})

const identities = {
  review: {
    bound: true,
    reviewAccess: true,
    siteUsername: '平台审核体验账号',
    miniBoundAt: '2026-10-01T00:00:00.000Z',
    siteUser: siteUser({
      username: '平台审核体验账号',
      role_name: '平台审核体验账号',
      alliance_name: '创建时榜一妖盟',
      region_name: '审核展示山头',
      union_id: 'snapshot-top-guild',
      region_id: 99,
      flagship_active: false,
    }),
  },
  ordinary: {
    bound: true,
    reviewAccess: false,
    siteUsername: 'ordinary-user',
    miniBoundAt: '2026-10-01T00:00:00.000Z',
    siteUser: siteUser(),
  },
}

describe('miniapp review experience projection', () => {
  it.each([
    ['review', identities.review, '审核展示妖盟'],
    ['ordinary', identities.ordinary, '我的妖盟'],
  ] as const)('renders the %s homepage identity independently from the ranking API', async (_name, identity, expectedLabel) => {
    const rankings = { rows: [{ regionId: 1, unionId: 'authoritative-rank-one', allianceName: '当前榜一', totalPower: '9000000000000' }] }
    const api = {
      get: vi.fn(async (url: string) => url.includes('rankings') ? rankings : { catalog: null }),
      post: vi.fn(),
    }
    const auth = {
      ensureLogin: vi.fn(async () => identity),
      refreshIdentity: vi.fn(async () => identity),
    }
    const page = miniPage('pages/index/index.js', pageDependencies({
      '../../services/api': api,
      '../../services/auth': auth,
    }))

    await page.load()

    expect(page.data.identity.reviewAccess).toBe(identity.reviewAccess)
    expect(page.data.myGuild).toMatchObject({ regionId: identity.siteUser.region_id, unionId: identity.siteUser.union_id })
    expect(page.data.myGuildLabel).toBe(expectedLabel)
    expect(page.data.ranking[0].allianceName).toBe('当前榜一')
    expect(page.data.myGuild.unionId).not.toBe(page.data.ranking[0].unionId)
  })

  it.each([
    ['review', identities.review],
    ['ordinary', identities.ordinary],
  ] as const)('loads %s profile identity from the mini identity projection', async (_name, identity) => {
    const auth = {
      ensureLogin: vi.fn(async () => identity),
      refreshIdentity: vi.fn(async () => identity),
    }
    const page = miniPage('pages/profile/index.js', pageDependencies({ '../../services/auth': auth }))

    await page.load()

    expect(page.data.identity.reviewAccess).toBe(identity.reviewAccess)
    expect(page.data.user.username).toBe(identity.siteUser.username)
    const view = read('pages/profile/index.wxml')
    const reviewBranch = view.indexOf('wx:elif="{{identity && identity.reviewAccess}}"')
    const realAccountBranch = view.indexOf('wx:elif="{{user}}"')
    expect(reviewBranch).toBeGreaterThan(-1)
    expect(reviewBranch).toBeLessThan(realAccountBranch)
    expect(view).toContain('平台审核体验账号')
    expect(view).toContain('不关联真实网站账号或会员资格')
    expect(view).toContain('会员状态') // ordinary-account panel remains available after the review branch
  })

  it.each([
    ['review', identities.review, { reviewAccess: true }, '审核体验已开启，可查看审核展示妖盟'],
    ['ordinary', identities.ordinary, {}, '绑定成功，已建立网站账号关联'],
  ] as const)('keeps %s binding success copy distinct', async (_name, identity, claimResult, expectedMessage) => {
    const api = { post: vi.fn(async () => claimResult) }
    const auth = { refreshIdentity: vi.fn(async () => identity) }
    const page = miniPage('pages/binding/binding.js', pageDependencies({
      '../../services/api': api,
      '../../services/auth': auth,
    }))
    page.data.code = 'ABCD2345'

    await page.claim()

    expect(api.post).toHaveBeenCalledWith('/api/mini/binding/claim', { code: 'ABCD2345' })
    expect(page.data.identity.reviewAccess).toBe(identity.reviewAccess)
    expect(page.data.message).toBe(expectedMessage)
    if (identity.reviewAccess) expect(page.data.message).not.toContain('网站账号关联')
    const view = read('pages/binding/binding.wxml')
    const reviewBranch = view.indexOf('wx:elif="{{identity && identity.reviewAccess}}"')
    const ordinaryBranch = view.indexOf('wx:elif="{{identity && identity.bound}}"')
    expect(reviewBranch).toBeGreaterThan(-1)
    expect(reviewBranch).toBeLessThan(ordinaryBranch)
    expect(view).toContain('审核体验码可重复使用')
  })

  it.each([
    ['review', identities.review, { reviewAccess: true, rebindAvailableAt: null }, '退出审核体验', '已退出审核体验'],
    ['ordinary', identities.ordinary, { rebindAvailableAt: new Date(Date.now() + 86400000).toISOString() }, '解除小程序绑定', '已解除绑定，7 天后可以重新绑定网站账号'],
  ] as const)('exits the %s binding through the existing self-unbind route', async (_name, identity, response, expectedModal, expectedMessage) => {
    const modalOptions: Record<string, any>[] = []
    const saved: Record<string, unknown>[] = []
    const api = { post: vi.fn(async () => response) }
    const auth = {
      refreshIdentity: vi.fn(async () => null),
      saveIdentity: vi.fn((value: Record<string, unknown>) => saved.push(value)),
    }
    const wx = { showModal: (options: Record<string, any>) => { modalOptions.push(options); options.success({ confirm: true }) } }
    const page = miniPage('pages/binding/binding.js', pageDependencies({
      '../../services/api': api,
      '../../services/auth': auth,
      __wx: wx,
    }))
    page.data.identity = identity

    await page.unbindMini()

    expect(modalOptions[0].title).toBe(expectedModal)
    expect(api.post).toHaveBeenCalledWith('/api/mini/binding/unbind-self')
    expect(page.data.identity).toMatchObject({ bound: false, reviewAccess: false, siteUser: null })
    expect(page.data.identity.rebindAvailableAt).toBe(identity.reviewAccess ? null : response.rebindAvailableAt)
    expect(page.data.message).toBe(expectedMessage)
    expect(saved).toHaveLength(1)
    if (identity.reviewAccess) expect(modalOptions[0].content).not.toContain('7 天')
    else expect(modalOptions[0].content).toContain('7 天')
  })

  it.each([
    ['review', identities.review, { reviewAccess: true, rebindAvailableAt: null }, '退出审核体验', '已退出审核体验'],
    ['ordinary', identities.ordinary, { rebindAvailableAt: new Date(Date.now() + 86400000).toISOString() }, '解除小程序绑定', '已解除绑定，7 天后可以重新绑定网站账号'],
  ] as const)('keeps the %s profile exit flow aligned with the binding page', async (_name, identity, response, expectedModal, expectedMessage) => {
    const modalOptions: Record<string, any>[] = []
    const api = { post: vi.fn(async () => response) }
    const auth = {
      refreshIdentity: vi.fn(async () => null),
      saveIdentity: vi.fn(),
    }
    const wx = { showModal: (options: Record<string, any>) => { modalOptions.push(options); options.success({ confirm: true }) } }
    const page = miniPage('pages/profile/index.js', pageDependencies({
      '../../services/api': api,
      '../../services/auth': auth,
      __wx: wx,
    }))
    page.data.identity = identity

    await page.unbindMini()

    expect(modalOptions[0].title).toBe(expectedModal)
    expect(api.post).toHaveBeenCalledWith('/api/mini/binding/unbind-self')
    expect(page.data.identity).toMatchObject({ bound: false, reviewAccess: false, siteUser: null })
    if (identity.reviewAccess) expect(page.data.rebindAtText).toBe('')
    else expect(page.data.rebindAtText).not.toBe('')
    expect(page.data.message).toBe(expectedMessage)
    if (identity.reviewAccess) expect(modalOptions[0].content).not.toContain('7 天')
    else expect(modalOptions[0].content).toContain('7 天')
  })

  it.each([
    ['review', identities.review],
    ['ordinary', identities.ordinary],
  ] as const)('keeps %s profile display separate from real account claims', async (_name, identity) => {
    const page = miniPage('pages/profile/index.js', pageDependencies({
      '../../services/auth': {
        ensureLogin: vi.fn(async () => identity),
        refreshIdentity: vi.fn(async () => identity),
      },
    }))
    await page.load()
    const view = read('pages/profile/index.wxml')
    if (identity.reviewAccess) {
      expect(view).toContain('只读浏览')
      expect(view).toContain('审核展示妖盟')
      expect(view).toContain('退出审核体验')
      const reviewBranch = view.slice(view.indexOf('wx:elif="{{identity && identity.reviewAccess}}"'), view.indexOf('wx:elif="{{user}}"'))
      expect(reviewBranch).not.toContain('查看会员权益')
    } else {
      expect(view).toContain('已绑定网站账号')
      expect(view).toContain('查看会员权益')
    }
  })

  it('does not expose or invoke the rating-account write entry for review access', async () => {
    const api = {
      get: vi.fn(async () => ({
        guild: { name: '审核展示妖盟', region_name: '审核展示山头', total_power: '999' },
        access: { premium: false, ownGuild: true, canConfigureRatingAccount: true },
      })),
      post: vi.fn(),
    }
    const auth = { ensureLogin: vi.fn(async () => identities.review) }
    const page = miniPage('pages/guild-detail/index.js', pageDependencies({
      '../../services/api': api,
      '../../services/auth': auth,
    }))
    page._regionId = 99
    page._unionId = 'snapshot-top-guild'
    page.applyMemberFilters = vi.fn()
    page.drawCharts = vi.fn()

    await page.load()
    page.openRatingAccount()
    page.data.ratingAccount = 'account'
    page.data.ratingPassword = 'password'
    await page.submitRatingAccount()

    expect(page.data.reviewAccess).toBe(true)
    expect(page.data.canConfigureRatingAccount).toBe(false)
    expect(page.data.ratingDialogOpen).toBe(false)
    expect(api.post).not.toHaveBeenCalled()
    const view = read('pages/guild-detail/index.wxml')
    expect(view).toContain('canConfigureRatingAccount && !reviewAccess')
    expect(view).toContain('ratingDialogOpen && !reviewAccess')
    expect(view).toContain("reviewAccess ? '当前为只读审核浏览'")
    expect(view).toContain('虚拟审核身份不代表真实会员资格')
  })

  it('preserves an ordinary account rating capability when the API allows it', async () => {
    const api = {
      get: vi.fn(async () => ({
        guild: { name: '普通账号妖盟', region_name: '普通山头', total_power: '999' },
        access: { premium: false, ownGuild: true, canConfigureRatingAccount: true },
      })),
      post: vi.fn(),
    }
    const page = miniPage('pages/guild-detail/index.js', pageDependencies({
      '../../services/api': api,
      '../../services/auth': { ensureLogin: vi.fn(async () => identities.ordinary) },
    }))
    page._regionId = 31
    page._unionId = 'guild-member'
    page.applyMemberFilters = vi.fn()
    page.drawCharts = vi.fn()

    await page.load()
    page.openRatingAccount()

    expect(page.data.reviewAccess).toBe(false)
    expect(page.data.canConfigureRatingAccount).toBe(true)
    expect(page.data.ratingDialogOpen).toBe(true)
  })
})
