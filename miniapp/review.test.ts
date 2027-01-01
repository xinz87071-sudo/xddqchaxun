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
  if (!definition) throw new Error('Page was not registered for ' + relative)
  return {
    ...definition,
    data: { ...definition.data },
    setData(values: Record<string, unknown>, callback?: () => void) {
      Object.assign(this.data, values)
      callback?.call(this)
    },
  } as Record<string, any>
}

function reviewMemberAttributes() {
  const format = { module: { exports: {} } }
  vm.runInNewContext(read('services/format.js'), format)
  const extra = { module: { exports: {} } }
  vm.runInNewContext(read('services/extraAttributes.js'), extra)
  const service = { module: { exports: {} }, exports: {} }
  vm.runInNewContext(read('services/memberAttributes.js'), {
    module: service.module, exports: service.module.exports,
    require: (name: string) => name.endsWith('/format') ? format.module.exports : extra.module.exports,
  })
  return service.module.exports
}

function pageDependencies(overrides: Record<string, unknown> = {}) {
  const memberAttributes = reviewMemberAttributes()
  return {
    '../../services/memberAttributes': memberAttributes,
    '../../services/api': { get: vi.fn(async () => ({})), post: vi.fn(async () => ({})) },
    '../../services/auth': {
      ensureLogin: vi.fn(async () => null),
      refreshIdentity: vi.fn(async () => null),
      saveIdentity: vi.fn(),
    },
    '../../services/mobileExport': { guildExportOptions: () => [] },
    '../../services/theme': { syncPage: vi.fn() },
    '../../services/share': { createShareMessage: vi.fn(() => ({})) },
    '../../services/format': {
      formatNumber: (value: unknown) => String(value),
      formatTrillionPower: (value: unknown) => 'power:' + String(value),
      formatAttrPercent: (value: unknown) => String(value),
      formatPower: (value: unknown) => String(value),
    },
    ...overrides,
  }
}

function virtualSiteUser() {
  return {
    username: '绑定账号',
    role_name: '绑定账号',
    role: 'member',
    region_id: 31,
    region_name: '三十一山',
    union_id: 'guild-snapshot-31',
    alliance_name: '绑定账号所属妖盟',
    flagship_active: true,
    flagship_expires_at: '2099-01-01T00:00:00.000Z',
  }
}

function boundIdentity() {
  return {
    bound: true,
    reviewAccess: true,
    siteUsername: '绑定账号',
    miniBoundAt: '2026-10-01T00:00:00.000Z',
    siteUser: virtualSiteUser(),
  }
}

describe('miniapp shared binding projection', () => {
  it('claims a binding code and receives the standard bound identity', async () => {
    const identity = boundIdentity()
    const api = { post: vi.fn(async () => ({})) }
    const auth = { refreshIdentity: vi.fn(async () => identity) }
    const page = miniPage('pages/binding/binding.js', pageDependencies({
      '../../services/api': api,
      '../../services/auth': auth,
    }))
    page.data.code = 'ABCD2345'

    await page.claim()

    expect(api.post).toHaveBeenCalledWith('/api/mini/binding/claim', { code: 'ABCD2345' })
    expect(page.data.identity).toMatchObject({
      bound: true,
      reviewAccess: true,
      siteUsername: '绑定账号',
      siteUser: { username: '绑定账号', role_name: '绑定账号', role: 'member' },
    })
    const view = read('pages/binding/binding.wxml')
    expect(view).toContain('wx:elif="{{identity && identity.bound}}"')
    expect(view).not.toContain('reviewAccess')
  })

  it('shows the returned guild in the normal home card and navigates with its identifiers', async () => {
    const identity = boundIdentity()
    const rankings = {
      rows: [{ regionId: 1, unionId: 'rank-one', allianceName: '榜一妖盟', totalPower: '9000000000000' }],
    }
    const api = {
      get: vi.fn(async (url: string) => url.includes('rankings') ? rankings : { catalog: null }),
      post: vi.fn(),
    }
    const auth = {
      ensureLogin: vi.fn(async () => identity),
      refreshIdentity: vi.fn(async () => identity),
    }
    const navigations: Array<{ url: string }> = []
    const page = miniPage('pages/index/index.js', pageDependencies({
      '../../services/api': api,
      '../../services/auth': auth,
      __wx: { navigateTo: (value: { url: string }) => navigations.push(value) },
    }))

    await page.load()
    page.openMyGuild()

    expect(page.data.myGuild).toMatchObject({
      regionId: 31,
      unionId: 'guild-snapshot-31',
      allianceName: '绑定账号所属妖盟',
      regionName: '三十一山',
    })
    expect(page.data.myGuild.allianceName).not.toBe(page.data.ranking[0].allianceName)
    expect(navigations).toEqual([{
      url: '/pages/guild-detail/index?regionId=31&unionId=guild-snapshot-31',
    }])
    const view = read('pages/index/index.wxml')
    expect(view).toContain('<text class="feature-title">本盟数据</text>')
    expect(view).toContain('<text class="feature-desc">成员战力与属性</text>')
    expect(view).toContain('bindtap="openMyGuild"')
    expect(view).not.toContain('reviewAccess')
  })

  it('loads the bound virtual site user in the existing profile fields', async () => {
    const identity = boundIdentity()
    const auth = {
      ensureLogin: vi.fn(async () => identity),
      refreshIdentity: vi.fn(async () => identity),
    }
    const page = miniPage('pages/profile/index.js', pageDependencies({ '../../services/auth': auth }))

    await page.load()

    expect(page.data.user).toMatchObject({
      username: '绑定账号',
      role_name: '绑定账号',
      role: 'member',
      region_id: 31,
      region_name: '三十一山',
      union_id: 'guild-snapshot-31',
      alliance_name: '绑定账号所属妖盟',
    })
    expect(page.data.roleLabel).toBe('会员')
    const view = read('pages/profile/index.wxml')
    expect(view).toContain('{{user.username}}')
    expect(view).toContain('{{user.role_name || \'—\'}}')
    expect(view).toContain('{{user.alliance_name || \'—\'}}')
    expect(view).not.toContain('reviewAccess')
  })

  it('keeps the rating-account entry gated by the API capability', async () => {
    const api = {
      get: vi.fn(async () => ({
        guild: {
          name: '绑定账号所属妖盟',
          region_name: '三十一山',
          total_power: '9000000000000',
          last_update_at: '2026-10-01T00:00:00.000Z',
        },
        access: { premium: false, ownGuild: true, canConfigureRatingAccount: false },
      })),
      post: vi.fn(),
    }
    const page = miniPage('pages/guild-detail/index.js', pageDependencies({
      '../../services/api': api,
      '../../services/auth': { ensureLogin: vi.fn(async () => boundIdentity()) },
    }))
    page._regionId = 31
    page._unionId = 'guild-snapshot-31'
    page.applyMemberFilters = vi.fn()
    page.drawCharts = vi.fn()

    await page.load()
    page.openRatingAccount()

    expect(page.data.guild.name).toBe('绑定账号所属妖盟')
    expect(page.data.canConfigureRatingAccount).toBe(false)
    expect(page.data.ratingDialogOpen).toBe(false)
    expect(api.post).not.toHaveBeenCalled()
    const view = read('pages/guild-detail/index.wxml')
    expect(view).toContain('wx:if="{{canConfigureRatingAccount}}"')
  })
})