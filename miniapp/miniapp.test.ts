import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'

const root = path.dirname(fileURLToPath(import.meta.url))

function read(relative: string) {
  return fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n/g, '\n')
}

function miniFormatters() {
  const context: Record<string, unknown> = {
    module: { exports: {} },
    exports: {},
  }
  vm.runInNewContext(read('services/format.js'), context)
  return (context.module as { exports: Record<string, (value: unknown) => string> }).exports
}

function miniFormattersWithLegacyLocale() {
  const context: Record<string, unknown> = {
    module: { exports: {} },
    exports: {},
  }
  vm.runInNewContext(`Number.prototype.toLocaleString = function () { return String(this) }\n${read('services/format.js')}`, context)
  return (context.module as { exports: Record<string, (value: unknown) => string> }).exports
}

function miniShare() {
  const context: Record<string, unknown> = {
    module: { exports: {} },
    exports: {},
  }
  vm.runInNewContext(read('services/share.js'), context)
  return (context.module as { exports: { createShareMessage: () => Record<string, string> } }).exports
}

function miniAuth(dependencies: Record<string, unknown> = {}) {
  const context: Record<string, unknown> = {
    wx: dependencies.__wx || {},
    getApp: dependencies.getApp || (() => ({ globalData: {} })),
    module: { exports: {} },
    exports: {},
    require: (request: string) => dependencies[request] || {},
  }
  vm.runInNewContext(read('services/auth.js'), context)
  return (context.module as { exports: Record<string, (...args: never[]) => unknown> }).exports
}

function miniPage(relative: string, dependencies: Record<string, unknown> = {}) {
  let definition: Record<string, unknown> | null = null
  const context: Record<string, unknown> = {
    Page: (page: Record<string, unknown>) => { definition = page },
    wx: dependencies.__wx || {},
    module: { exports: {} },
    exports: {},
    require: (request: string) => {
      if (dependencies[request]) return dependencies[request]
      if (request === './model' && relative === 'pages/member-detail/index.js') {
        const scope = { ...context, module: { exports: {} } }
        vm.runInNewContext(read('pages/member-detail/model.js'), scope)
        return scope.module.exports
      }
      if (request === '../../services/extraAttributes') {
        const service = { module: { exports: {} } }
        vm.runInNewContext(read('services/extraAttributes.js'), service)
        return service.module.exports
      }
      if (request === '../../services/mobileExport') {
        const service = { module: { exports: {} }, require: () => ({}) }
        vm.runInNewContext(read('services/mobileExport.js'), service)
        return service.module.exports
      }
      if (request === '../../services/crossRegionCards') {
        const service = { module: { exports: {} }, require: () => miniFormatters() }
        vm.runInNewContext(read('services/crossRegionCards.js'), service)
        return service.module.exports
      }
      if (request === '../../services/memberAttributes') {
        const service = { module: { exports: {} }, exports: {} }
        const format = dependencies['../../services/format'] || miniFormatters()
        const extra = { module: { exports: {} } }
        vm.runInNewContext(read('services/extraAttributes.js'), extra)
        vm.runInNewContext(read('services/memberAttributes.js'), {
          module: service.module, exports: service.module.exports,
          require: (name: string) => name.endsWith('/format') ? format : extra.module.exports,
        })
        return service.module.exports
      }
      return {}
    },
  }
  vm.runInNewContext(read(relative), context)
  if (!definition) throw new Error(`Page was not registered for ${relative}`)
  return definition
}

describe('miniapp project', () => {
  it('declares the independent page entrypoints and native bottom tab navigation', () => {
    const app = JSON.parse(read('app.json')) as {
      pages: string[]
      tabBar?: { position?: string; list?: Array<{ pagePath: string; text: string }> }
      usingComponents?: Record<string, string>
    }
    expect(app.pages).toEqual(expect.arrayContaining([
      'pages/index/index',
      'pages/rankings/rankings',
      'pages/cross/index',
      'pages/jiuyou/index',
      'pages/search/index',
      'pages/profile/index',
      'pages/binding/binding',
      'pages/website/index',
    ]))
    expect(fs.existsSync(path.join(root, 'project.config.json'))).toBe(true)
    expect(app.tabBar).toMatchObject({ position: 'bottom' })
    expect(app.tabBar?.list).toEqual([
      { pagePath: 'pages/index/index', text: '首页' },
      { pagePath: 'pages/rankings/rankings', text: '排行榜' },
      { pagePath: 'pages/cross/index', text: '跨服' },
      { pagePath: 'pages/jiuyou/index', text: '九幽' },
      { pagePath: 'pages/profile/index', text: '我的' },
    ])
    expect(app.usingComponents?.['share-entry']).toBe('/components/share-entry/share-entry')
  })

  it('keeps an explicit page config beside every declared page entrypoint', () => {
    const app = JSON.parse(read('app.json')) as { pages: string[] }
    for (const page of app.pages) {
      const configPath = path.join(root, `${page}.json`)
      expect(fs.existsSync(configPath), `${page}.json should exist`).toBe(true)
      expect(JSON.parse(fs.readFileSync(configPath, 'utf8'))).toEqual(expect.any(Object))
    }
  })

  it('uses user-facing Chinese copy without internal snapshot or error wording', () => {
    const app = JSON.parse(read('app.json')) as { window?: { navigationBarTitleText?: string } }
    expect(app.window?.navigationBarTitleText).toBe('云数推演')

    const pageFiles = [
      'pages/index/index.wxml',
      'pages/rankings/rankings.wxml',
      'pages/cross/index.wxml',
      'pages/jiuyou/index.wxml',
      'pages/search/index.wxml',
      'pages/profile/index.wxml',
      'pages/binding/binding.wxml',
      'pages/guild-detail/index.wxml',
      'pages/member-detail/index.wxml',
    ]
    const source = pageFiles.map(read).join('\n')
    expect(source).not.toMatch(/PUBLIC SNAPSHOT|LOCAL SEARCH|CROSS SERVER|JIUYOU BATTLEFIELD|MY ACCOUNT|ACCOUNT LINK/)
    expect(source).not.toContain('数据来自问鼎台当前快照')
    expect(source).not.toContain('本机最新快照')
    expect(source).not.toContain('Lv{{item.roleLevel}}')
    expect(source).not.toContain('角色 ID')
    expect(source).not.toContain('已采集')
    expect(source).not.toContain('未记录')
    expect(source).not.toContain('正在读取')
    expect(source).not.toContain('重新读取')
    expect(read('README.md')).not.toContain('快照')
    expect(read('README.md')).toContain('/api/mini/data/*')
  })

  it('groups the name, rating and server without crowding the compare action', () => {
    const source = read('pages/member-detail/index.wxml')
    expect(source).toMatch(/class="member-hero__identity">\s*<view class="member-hero__name-row">\s*<text class="member-hero__name">\{\{member.role_name\}\}<\/text>\s*<text wx:if="\{\{member.hasRate\}\}" class="member-hero__rate player-rating--\{\{member.rate\}\}">\{\{member.rateText\}\}<\/text>\s*<\/view>\s*<view wx:if="\{\{member.server_label\}\}" class="member-server">/)
    expect(source).not.toContain('成员信息')
    expect(source).toContain('class="member-compare-button" bindtap="compareMember"')
    expect(read('components/member-dialog/index.wxml')).toContain('<include src="../../pages/member-detail/index.wxml" />')
  })

  it('exposes world and spinal levels in the member detail without showing the puzzle level', () => {
    const member = read('pages/member-detail/model.js')
    const view = read('pages/member-detail/index.wxml')
    expect(member).toContain('universe_level')
    expect(member).toContain('divine_spinal_level')
    expect(member).toContain('worldLevelText')
    expect(member).toContain('spinalLevelText')
    expect(member).toContain('!= null')
    const stats = view.match(/<scroll-view scroll-x class="member-hero__stats">([\s\S]*?)<\/scroll-view>/)?.[1] ?? ''
    expect(stats).toMatch(/\{\{member.powerText\}\}[\s\S]*\{\{member.levelText\}\}[\s\S]*\{\{member.worldLevelText\}\}[\s\S]*\{\{member.spinalLevelText\}\}/)
    expect(stats).toMatch(/wx:if="\{\{member.hasWorldLevel\}\}" class="member-hero__stat">\s*<text[^>]*>小世界<\/text>\s*<text>\{\{member.worldLevelText\}\}级<\/text>/)
    expect(stats).toMatch(/wx:if="\{\{member.hasSpinalLevel\}\}" class="member-hero__stat">\s*<text[^>]*>神脊<\/text>\s*<text>\{\{member.spinalLevelText\}\}阶<\/text>/)
    expect(view).not.toContain('universe_puzzle_level')
  })

  it('shows optional world and spinal levels in member search results', () => {
    const search = read('pages/search/index.js')
    const view = read('pages/search/index.wxml')
    expect(search).toContain('row.universeLevel != null')
    expect(search).toContain('row.divineSpinalLevel != null')
    expect(view).toContain('小世界 {{item.worldLevelText}}级')
    expect(view).toContain('神脊 {{item.spinalLevelText}}阶')
  })

  it('does not expose backend error details in miniapp page state', () => {
    const scripts = [
      'pages/index/index.js',
      'pages/rankings/rankings.js',
      'pages/cross/index.js',
      'pages/jiuyou/index.js',
      'pages/search/index.js',
      'pages/profile/index.js',
      'pages/binding/binding.js',
    ]
    const source = scripts.map(read).join('\n')
    expect(source).not.toMatch(/error\?\.response\?\.data\?\.message/)
    expect(source).not.toMatch(/error\?\.message\s*\|\|/)
    expect(source).toContain('暂无可展示内容')
  })

  it('switches between tab pages through the native mini program navigation', () => {
    const home = read('pages/index/index.js')
    expect(home).toContain("wx.switchTab({ url: '/pages/rankings/rankings' })")
    expect(home).toContain("wx.switchTab({ url: '/pages/cross/index' })")
    expect(home).toContain("wx.switchTab({ url: '/pages/jiuyou/index' })")
    expect(home).toContain("wx.navigateTo({ url: '/pages/search/index' })")
  })

  it('uses local action icons and the same touch area for sharing and Jiuyou refresh', () => {
    const share = read('components/share-entry/share-entry.wxml')
    const jiuyou = read('pages/jiuyou/index.wxml')
    const styles = read('components/header-action.wxss')
    for (const [markup, icon] of [[share, 'share-forward'], [jiuyou, 'refresh']]) {
      expect(markup).toContain('class="header-action__face"')
      expect(markup).toContain('hover-class="header-action--pressed"')
      expect(markup).toContain('src="/assets/' + icon + '.png"')
      expect(fs.existsSync(path.join(root, 'assets', icon + '.png'))).toBe(true)
    }
    expect(read('components/share-entry/share-entry.wxss')).toContain('@import "../header-action.wxss"')
    expect(read('pages/jiuyou/index.wxss')).toContain('@import "../../components/header-action.wxss"')
    expect(styles).toContain('min-height: 40px')
    expect(styles).not.toContain('flex-direction: column')
    expect(share).toContain('<text>分享</text>')
    expect(share).not.toContain('↗')
  })

  it('keeps a public homepage share payload for generic entry points', () => {
    const share = read('services/share.js')
    const shareApi = miniShare()
    const expectedPayload = {
      title: '一键查询·洞悉妖盟战力风云',
      path: '/pages/index/index',
      imageUrl: '/assets/share-card.jpg',
    }
    const component = read('components/share-entry/share-entry.wxml')
    const pageScripts = [
      'pages/index/index.js',
      'pages/rankings/rankings.js',
      'pages/cross/index.js',
      'pages/search/index.js',
      'pages/profile/index.js',
      'pages/binding/binding.js',
      'pages/website/index.js',
      'pages/guild-detail/index.js',
      'pages/member-detail/index.js',
    ].map(read)
    const pageViews = [
      'pages/rankings/rankings.wxml',
      'pages/cross/index.wxml',
      'pages/jiuyou/index.wxml',
      'pages/search/index.wxml',
      'pages/profile/index.wxml',
      'pages/binding/binding.wxml',
    ].map(read)

    expect(share).toContain("const SHARE_TITLE = '一键查询·洞悉妖盟战力风云'")
    expect(share).toContain("const SHARE_PATH = '/pages/index/index'")
    expect(share).toContain("const SHARE_IMAGE_URL = '/assets/share-card.jpg'")
    expect(share).toContain('title: SHARE_TITLE')
    expect(share).toContain('path: SHARE_PATH')
    expect(share).toContain('imageUrl: SHARE_IMAGE_URL')
    expect(shareApi.createShareMessage()).toEqual(expectedPayload)
    expect(component).toContain('open-type="share"')
    expect(component).toContain('分享')
    expect(pageScripts).toHaveLength(9)
    for (const script of pageScripts) {
      expect(script).toContain("require('../../services/share')")
      expect(script).toContain('onShareAppMessage()')
      expect(script).toContain('return share.createShareMessage()')
    }
    for (const relative of [
      'pages/index/index.js',
      'pages/rankings/rankings.js',
      'pages/cross/index.js',
      'pages/jiuyou/index.js',
      'pages/search/index.js',
      'pages/profile/index.js',
      'pages/binding/binding.js',
      'pages/website/index.js',
      'pages/guild-detail/index.js',
      'pages/member-detail/index.js',
    ]) {
      const page = miniPage(relative, { '../../services/share': shareApi })
      expect((page.onShareAppMessage as () => Record<string, string>)()).toEqual(expectedPayload)
    }
    for (const view of pageViews) expect(view).toContain('<share-entry />')
    for (const view of [
      read('pages/guild-detail/index.wxml'),
      read('pages/member-detail/index.wxml'),
    ]) expect(view).not.toContain('<share-entry />')
    expect(fs.existsSync(path.join(root, 'assets', 'share-card.jpg'))).toBe(true)
  })

  it('uses the current website homepage branding, search and ranking sections', () => {
    const home = read('pages/index/index.wxml')
    expect(home).toContain('class="hero-site-name">问鼎台')
    expect(home).toContain('bindtap="submitHomeSearch">探道</button>')
    expect(home).toContain('home-data-summary')
    expect(home).toContain('feature-grid')
    expect(home).toContain('妖盟战力 · 十强')
    expect(home).not.toContain('hero-poster')
    expect(read('pages/index/index.js')).toContain("api.get('/api/mini/data/status?home=1', { anonymous: true })")
  })

  it('formats home ranking power as trillion units with exactly two decimals', () => {
    const { formatPower, formatTrillionPower, formatAttrPercent, formatNumber } = miniFormatters()
    const home = read('pages/index/index.wxml')
    expect(formatPower('354350944229645')).toBe('354.35万亿')
    expect(formatTrillionPower('354350944229645')).toBe('354.35万亿')
    expect(formatTrillionPower('1000000000000')).toBe('1.00万亿')
    expect(formatTrillionPower('')).toBe('—')
    expect(formatAttrPercent('11265')).toBe('1,126.50%')
    expect(formatAttrPercent('12122.523076923076')).toBe('1,212.25%')
    expect(formatAttrPercent('11000')).toBe('1,100.00%')
    expect(formatNumber(123456)).toBe('123,456')
    expect(home).toContain('{{item.powerText}}')
    expect(home).not.toContain('{{item.totalPower}}')
  })

  it('keeps percentage formatting stable when a legacy runtime ignores locale options', () => {
    const { formatAttrPercent } = miniFormattersWithLegacyLocale()
    expect(formatAttrPercent('13467.4')).toBe('1,346.74%')
    expect(formatAttrPercent('6586.03076923076')).toBe('658.60%')
  })

  it('opens the bound account guild directly from the miniapp home entry', () => {
    let targetUrl = ''
    const page = miniPage('pages/index/index.js', {
      '../../services/api': {},
      '../../services/auth': {},
      '../../services/format': {},
      '../../services/theme': {},
      '../../services/share': {},
      __wx: {
        navigateTo: ({ url }: { url: string }) => { targetUrl = url },
      },
    }) as Record<string, unknown>
    const instance = Object.assign({}, page, {
      data: {
        ...(page.data as Record<string, unknown>),
        myGuild: { regionId: 408, unionId: '3112702255', allianceName: '云海盟' },
      },
    }) as Record<string, unknown> & { openMyGuild: () => void }

    instance.openMyGuild()

    expect(targetUrl).toBe('/pages/guild-detail/index?regionId=408&unionId=3112702255')
  })

  it('formats raw numeric API fields before rendering public miniapp data', () => {
    const home = read('pages/index/index.js')
    const cross = read('pages/cross/index.js')
    const search = read('pages/search/index.js')
    const jiuyou = read('pages/jiuyou/index.js')
    const rankings = read('pages/rankings/rankings.js')
    expect(home).toContain("require('../../services/format')")
    expect(cross).toContain('normalizeCrossRegion(row)')
    expect(read('services/crossRegionCards.js')).toContain('formatPower(alliance.totalPower)')
    expect(search).toContain('formatPower(row.totalPower)')
    expect(search).toContain('formatPower(row.power)')
    expect(jiuyou).toContain('formatPower(alliance.power)')
    expect(rankings).toContain("require('../../services/format')")
  })

  it('keeps secrets and browser credentials out of miniapp source', () => {
    const files = [] as string[]
    const visit = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === 'project.private.config.json') continue
        const absolute = path.join(directory, entry.name)
        if (entry.isDirectory()) visit(absolute)
        else if (/\.(js|json|wxml|wxss)$/.test(entry.name)) files.push(absolute)
      }
    }
    visit(root)
    const source = files.map((file) => fs.readFileSync(file, 'utf8')).join('\n')
    expect(source.toLowerCase()).not.toContain('appsecret')
    expect(source.toLowerCase()).not.toContain('session_key')
    expect(source).not.toContain('wendingtai_session=')
    expect(source).not.toMatch(/(?:^|[^a-z])token\s*[:=]\s*['"][^'"]+['"]/i)
  })

  it('uses the public alliance power board and clears only expired bearer credentials', () => {
    const api = read('services/api.js')
    const home = read('pages/index/index.js')
    const rankings = read('pages/rankings/rankings.js')
    expect(home).toContain('board=alliance_power')
    expect(rankings).toContain('alliance_power')
    expect(api).toContain('response.statusCode === 401')
    expect(api).not.toContain('response.statusCode === 401 || response.statusCode === 403')
    expect(api).toContain("wx.removeStorageSync('wendingtai_mini_identity')")
    expect(home).toContain("auth.ensureLogin().catch(() => null)")
    expect(home).toContain("api.get('/api/mini/data/status?home=1', { anonymous: true })")
    expect(home).toContain("api.get('/api/mini/data/rankings?board=alliance_power&preview=1', { anonymous: true })")
    expect(home).not.toContain('await auth.refreshIdentity()')
    expect(rankings).toContain("auth.ensureLogin().catch(() => null)")
  })

  it('re-authenticates once when a stored mini token has expired', async () => {
    const savedTokens: string[] = []
    let loginCalls = 0
    const identity = { bound: false, siteUser: null }
    const auth = miniAuth({
      './api': {
        token: () => 'expired-mini-token',
        get: async () => { throw { response: { status: 401 } } },
        post: async (path: string, body: unknown) => {
          expect(path).toBe('/api/mini/auth/login')
          expect(body).toEqual({ code: 'fresh-wechat-code' })
          return { token: 'fresh-mini-token', identity }
        },
        saveToken: (value: string) => { savedTokens.push(value) },
      },
      __wx: {
        getStorageSync: () => null,
        setStorageSync: () => undefined,
        removeStorageSync: () => undefined,
        login: (options: { success: (result: { code: string }) => void }) => {
          loginCalls += 1
          options.success({ code: 'fresh-wechat-code' })
        },
      },
    })

    await expect(auth.ensureLogin()).resolves.toEqual(identity)
    expect(loginCalls).toBe(1)
    expect(savedTokens).toEqual(['', 'fresh-mini-token'])
  })

  it('maps the website light theme into the miniapp home shell', () => {
    const styles = read('app.wxss')
    const home = read('pages/index/index.wxml')
    expect(styles).toContain('--bg: #f3f6f7')
    expect(styles).toContain('--bg-s1: #ffffff')
    expect(styles).toContain('--primary: #246b63')
    expect(styles).toContain('--accent: #a9680d')
    expect(styles).toContain('.surface')
    expect(styles).toContain('.button-primary')
    expect(styles).toContain('padding: 28rpx 28rpx 52rpx')
    expect(home).toContain('class="hero-search"')
  })

  it('connects member-only pages to the website local-data APIs and keeps profile read-only', () => {
    const cross = read('pages/cross/index.js')
    const crossView = read('pages/cross/index.wxml')
    const crossStyles = read('pages/cross/index.wxss')
    const crossCardView = read('components/cross-region-card/index.wxml')
    const jiuyou = read('pages/jiuyou/index.js')
    const search = read('pages/search/index.js')
    const profile = read('pages/profile/index.js')
    const profileView = read('pages/profile/index.wxml')
    const binding = read('pages/binding/binding.js')
    const bindingView = read('pages/binding/binding.wxml')
    expect(cross).toContain("/api/mini/data/cross/regions?${params.join('&')}")
    expect(cross).toContain("'limit=100'")
    expect(cross).not.toContain('/api/mini/data/cross/regions?all=1')
    expect(cross).toContain('prefetchRemaining')
    expect(cross).toContain('offset=${encodeURIComponent(offset)}')
    expect(cross).toContain('buildAllianceTagFilterOptions')
    expect(cross).toContain('filterCrossRegions')
    expect(cross).toContain('updateMountainRange')
    expect(cross).toContain('onRangeSliderTouch')
    expect(cross).toContain('onRangeSliderChanging')
    expect(cross).toContain('toggleAllianceFilter')
    expect(cross).toContain('selectAlliance')
    expect(crossView).toContain('class="search-button" bindtap="submitSearch">搜索</button>')
    expect(crossView).toContain('<view wx:if="{{!accessDenied}}" class="surface cross-controls">')
    expect(crossView).not.toContain('当前已收录山头')
    expect(crossView).toContain('按联盟筛选')
    expect(crossView).toContain('class="cross-filter-trigger__arrow"')
    expect(crossView).not.toContain('cross-filter-trigger__value')
    expect(crossView).toContain('山头范围')
    expect(crossView).toContain('bindtouchstart="onRangeSliderTouch"')
    expect(crossView).toContain('bindchanging="onRangeSliderChanging"')
    expect(crossView).toContain('data-range-handle="min"')
    expect(crossView).toContain('data-range-handle="max"')
    expect(crossView).toContain('<cross-region-card')
    expect(crossCardView).toContain('class="cross-alliance-metrics"')
    expect(crossCardView).toContain('class="cross-alliance-members">{{alliance.memberCountText}} 人</view>')
    expect(crossView).not.toContain('#{{alliance.unionId}} · {{alliance.memberCountText}} 人')
    expect(crossView).toContain('cross-page--guest')
    expect(crossView).toContain('cross-access-gate__badge')
    expect(crossView).toContain('跨服数据属于会员功能')
    expect(crossView).toContain('查看我的账号')
    expect(crossStyles).toContain('.cross-alliance-metrics { display: flex; flex: 0 0 200rpx;')
    expect(crossStyles).toContain('.cross-alliance-members')
    expect(crossStyles).toContain('display: flex')
    expect(crossStyles).toContain('align-items: center')
    expect(crossStyles).toContain('justify-content: center')
    expect(crossStyles).toContain('padding: 0')
    expect(crossStyles).toContain('box-sizing: border-box')
    expect(crossStyles).toContain('white-space: nowrap')
    expect(crossStyles).toContain('.cross-filter-trigger')
    expect(crossStyles).toContain('.cross-range-track')
    expect(crossStyles).toContain('.cross-range-thumb')
    expect(crossStyles).toContain('.cross-range-inputs { display: flex;')
    expect(crossStyles).toContain('.cross-range-input-group { display: flex; flex: 0 1 auto;')
    expect(crossStyles).not.toContain('grid-template-columns: minmax(0, 1fr) 28rpx minmax(0, 1fr)')
    expect(crossStyles).toContain('.cross-filter-trigger__arrow')
    expect(crossView).toContain('<view class="cross-filter-trigger__arrow">⌄</view>')
    expect(crossStyles).toContain('align-self: stretch')
    expect(crossStyles).toContain('height: 100%')
    expect(crossStyles).toContain('transform: translateY(8rpx)')
    expect(crossStyles).toContain('.cross-filter-block { display: block; width: 100%; min-width: 100%;')
    expect(crossStyles).toContain('width: 100% !important')
    expect(crossStyles).toContain('.cross-range__heading { position: relative; display: flex; align-items: center; justify-content: space-between; width: 100% !important;')
    expect(crossStyles).toContain('.cross-range__reset { position: absolute; right: 0; top: 50%; display: flex;')
    expect(crossStyles).toContain('justify-content: flex-end;')
    expect(crossStyles).toContain('width: 72rpx !important')
    expect(crossStyles).toContain('.cross-access-gate__badge-ring')
    expect(crossStyles).toContain('.cross-access-gate__button')
    expect(crossStyles).toContain('.cross-page--guest .page-header { margin-top: 42rpx;')
    expect(crossStyles).toContain('flex: 0 0 100%')
    expect(jiuyou).toContain('api.get(buildJiuyouRequestPath(request))')
    expect(jiuyou).toContain('/api/mini/data/jiuyou')
    expect(jiuyou).toContain('buildJiuyouRequestPath')
    expect(jiuyou).toContain('buildNavigationOptions')
    expect(jiuyou).toContain('compareGroups')
    expect(jiuyou).toContain('zone: 1')
    expect(jiuyou).toContain("half: 'upper'")
    expect(jiuyou).toContain('selectMonth')
    expect(jiuyou).toContain('selectWeek')
    expect(jiuyou).toContain('selectZone')
    expect(jiuyou).toContain('selectHalf')
    expect(jiuyou).toContain('selectGroup')
    expect(jiuyou).toContain('selectMonthlyTier')
    expect(jiuyou).toContain('selectResult')
    expect(jiuyou).toContain("if (reload) return this.load()")
    const jiuyouView = read('pages/jiuyou/index.wxml')
    const jiuyouStyles = read('pages/jiuyou/index.wxss')
    expect(jiuyouView).toContain('class="jiuyou-page-actions"')
    expect(jiuyouView).toContain('>初始状态</button>')
    expect(jiuyouView).toContain('>结算状态</button>')
    expect(jiuyouView.indexOf('class="jiuyou-page-actions"')).toBeLessThan(jiuyouView.indexOf('class="surface jiuyou-filters"'))
    expect(jiuyouView).toContain('>月份</text>')
    expect(jiuyouView).toContain('>周次</text>')
    expect(jiuyouView).toContain('>战区</text>')
    expect(jiuyouView).toContain('>半区</text>')
    expect(jiuyouView).toContain('wx:if="{{!finalPhase}}"')
    expect(jiuyou).toContain("half === 'final'")
    expect(jiuyou).toContain('finalWeeks')
    expect(jiuyou).toContain("selected.value === 'final'")
    expect(jiuyouView).toContain('>分组</text>')
    expect(jiuyouView).toContain('>榜单</text>')
    expect(jiuyouView).toContain('jiuyou-access-gate__badge')
    expect(jiuyouView).toContain('九幽分组属于会员功能')
    expect(jiuyouView).toContain('查看我的账号')
    expect(jiuyouView).toContain('class="jiuyou-filter-select"')
    expect(jiuyouView).toContain('<view class="jiuyou-filter-select__arrow">⌄</view>')
    expect(jiuyouStyles).toContain('.jiuyou-filters')
    expect(jiuyouStyles).toContain('.jiuyou-filter-select')
    expect(jiuyouStyles).toContain('align-self: stretch')
    expect(jiuyouStyles).toContain('height: 100%')
    expect(jiuyouStyles).toContain('transform: translateY(8rpx)')
    expect(jiuyouStyles).toContain('.jiuyou-page-actions')
    expect(jiuyouStyles).toContain('.jiuyou-result-tab')
    expect(jiuyouStyles).toContain('.jiuyou-access-gate__badge-ring')
    expect(jiuyouStyles).toContain('.jiuyou-access-gate__button')
    expect(jiuyouStyles).toContain('.jiuyou-page--guest .page-header { margin-top: 42rpx;')
    expect(jiuyouStyles).toContain('flex: 0 0 100%')
    expect(jiuyouStyles).toContain('width: 100% !important')
    expect(search).toContain('/api/mini/data/search?q=')
    expect(cross).toContain('status === 403')
    expect(jiuyou).toContain('status === 403')
    expect(search).toContain('status === 403')
    expect(profile).toContain('identity?.siteUser')
    expect(profile).toContain("auth.ensureLogin().catch(() => null)")
    expect(profile).toContain("wx.navigateTo({ url: '/pages/binding/binding' })")
    expect(profile).toContain("/api/mini/binding/unbind-self")
    expect(profileView).toContain('bindtap="unbindMini"')
    expect(profileView).toContain('class="visitor-panel__identity"')
    expect(profileView).toContain('visitor-panel__button--bind')
    expect(profileView).toContain('visitor-panel__button--membership')
    expect(profileView).not.toContain('<view class="profile-panel__title">功能</view>')
    expect(profileView).toContain('class="profile-membership-button" bindtap="openMembership"')
    expect(read('pages/profile/index.wxss')).toContain('flex: 0 0 100%; align-self: stretch;')
    expect(read('pages/profile/index.wxss')).toContain('width: 100% !important')
    expect(read('pages/profile/index.wxss')).toContain('.profile-mini-binding__unbind { position: relative; display: flex !important; flex: 0 0 100%;')
    expect(read('pages/profile/index.wxss')).toContain('.profile-membership-button { position: relative; display: flex !important; flex: 0 0 100%;')
    expect(binding).toContain("/api/mini/binding/unbind-self")
    expect(bindingView).toContain('解除小程序绑定')
    expect(binding).toContain('codeSlots')
    expect(bindingView).toContain('class="binding-code-slots"')
    expect(bindingView).toContain('没有网站账号也可绑定')
    expect(bindingView).toContain('复制网站地址')
    expect(bindingView).toContain('{{websiteUrl}}')
    expect(binding).toContain('copyWebsiteUrl')
    expect(binding).not.toContain("wx.navigateTo({ url: '/pages/website/index' })")
    expect(read('pages/website/index.wxml')).toContain('<web-view src="https://xddqhub.xyz/login"></web-view>')
    expect(bindingView).toContain('class="binding-tip-bar"')
    expect(binding).toContain('goTab')
    expect(bindingView).toContain('class="binding-tabbar"')
    expect(profile).not.toContain('changePassword')
  })

  it('copies the website login URL instead of opening an unsupported miniapp web-view', () => {
    let copied = ''
    const page = miniPage('pages/binding/binding.js', {
      '../../services/api': {},
      '../../services/auth': {},
      '../../services/theme': {},
      '../../services/share': { createShareMessage: () => ({}) },
      __wx: {
        setClipboardData: ({ data, success }: { data: string; success: () => void }) => {
          copied = data
          success()
        },
      },
    }) as Record<string, unknown>
    const instance = Object.assign({
      setData(update: Record<string, unknown>) {
        Object.assign(this.data, update)
      },
    }, page, {
      data: {
        ...(page.data as Record<string, unknown>),
      },
    }) as Record<string, unknown> & {
      data: Record<string, unknown>
      copyWebsiteUrl: () => void
    }

    instance.copyWebsiteUrl()

    expect(copied).toBe('https://xddqhub.xyz/login')
    expect(instance.data.message).toBe('网站地址已复制，请在浏览器中打开')
    expect(instance.data.error).toBe('')
  })

  it('lays out all Jiuyou groups in one scrollable scope with independent results and a group jump', async () => {
    const requests: string[] = []
    const jumps: Array<{ scrollTop: number; duration: number }> = []
    const tops = [120, 420, 670]
    const page = miniPage('pages/jiuyou/index.js', {
      __wx: {
        getWindowInfo: () => ({ windowHeight: 400 }),
        pageScrollTo: (options: typeof jumps[number]) => jumps.push(options),
        createSelectorQuery() {
          const query = {
            selectAll: () => ({ boundingClientRect: () => query }),
            select: () => ({ boundingClientRect: () => query }),
            selectViewport: () => ({ scrollOffset: () => query }),
            exec: (callback: (results: unknown[]) => void) => callback([
              tops.map(top => ({ top })), { scrollTop: 0 }, { bottom: 1000 },
            ]),
          }
          return query
        },
      },
      '../../services/api': {
        get: async (url: string) => {
          requests.push(url)
          const thirdZone = url.includes('zone=3&half=lower')
          return {
            navigation: {
              eventMonth: '2026-08',
              weekIndex: 3,
              periods: [{ eventMonth: '2026-08', weeks: [1, 2, 3] }],
              rows: [
                { zone: 2, half: 'upper' },
                { zone: 2, half: 'lower' },
                { zone: 3, half: 'lower' },
              ],
            },
            capture: {
              eventMonth: '2026-08',
              weekIndex: 3,
              zone: thirdZone ? 3 : 2,
              half: 'lower',
              groups: [
                { label: '精锐A', tier: 'elite', resultAvailable: true, alliances: [
                  { name: '未知结果', seedRank: 1 },
                  { name: '已知结果', seedRank: 2, finalRank: 1, weeklyPoints: 12 },
                ] },
                { label: '神威B', tier: 'divine', alliances: [] },
                {
                  label: '神威A',
                  tier: 'divine',
                  settled: true,
                  alliances: [
                    {
                      seedRank: 1,
                      name: '初始第一',
                      leaderName: '盟主甲',
                      power: '1000000000000',
                      finalRank: 2,
                      weeklyPoints: 11,
                      monthlyPoints: 32,
                      monthlyRank: 2,
                      qualified: true,
                    },
                    {
                      seedRank: 2,
                      name: '初始第二',
                      leaderName: '盟主乙',
                      power: '900000000000',
                      finalRank: 1,
                      weeklyPoints: 12,
                      monthlyPoints: 34,
                      monthlyRank: 1,
                      qualificationZone: true,
                    },
                  ],
                },
              ],
            },
            monthly: {
              rows: [
                { zone: 2, half: 'upper', tier: 'divine', alliances: [] },
                { zone: 2, half: 'lower', tier: 'elite', alliances: [] },
              ],
            },
          }
        },
      },
      '../../services/auth': { ensureLogin: async () => undefined },
      '../../services/format': { formatNumber: (value: unknown) => String(value), formatPower: (value: unknown) => String(value) },
      '../../services/theme': { syncPage: () => undefined },
    }) as Record<string, unknown>
    const instance = Object.assign({
      _loadId: 0,
      setData(update: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, update)
        callback?.()
      },
    }, page, {
      data: {
        ...(page.data as Record<string, unknown>),
        eventMonth: '2026-08',
        weekIndex: 3,
        zone: 2,
        half: 'lower',
      },
    }) as Record<string, unknown> & {
      data: Record<string, unknown>
      _loadId: number
      load: () => Promise<void>
      selectZone: (event: { detail: { value: number } }) => void
      selectGroup: (event: { detail: { value: number } }) => void
      changeView: (event: { currentTarget: { dataset: { view: string } } }) => void
      selectMonthlyTier: (event: { detail: { value: number } }) => void
      selectResult: (event: { currentTarget: { dataset: { view: string; groupIndex: number } } }) => void
      onPageScroll: (event: { scrollTop: number }) => void
    }

    await instance.load()

    expect(requests).toEqual(['/api/mini/data/jiuyou?eventMonth=2026-08&weekIndex=3&zone=2&half=lower'])
    expect(instance.data.selectedHalfLabel).toBe('下半区')
    expect(instance.data.visibleGroups).toMatchObject([
      { label: '神威A', resultView: 'seed' },
      { label: '神威B', resultView: 'seed' },
      { label: '精锐A', resultView: 'seed' },
    ])
    expect((instance.data.groupOptions as Array<{ label: string }>).map((option) => option.label)).toEqual(['神威A', '神威B', '精锐A'])
    expect(jumps).toHaveLength(0)

    instance.selectZone({ detail: { value: 1 } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests.at(-1)).toBe('/api/mini/data/jiuyou?eventMonth=2026-08&weekIndex=3&zone=3&half=lower')
    expect(instance.data.capture).toMatchObject({ zone: 3, half: 'lower' })
    expect(instance.data.selectedHalfLabel).toBe('下半区')
    expect((instance.data.visibleGroups as Array<{ label: string }>)[0]?.label).toBe('神威A')
    expect(jumps).toEqual([{ scrollTop: 108, duration: 0 }])

    instance.selectResult({ currentTarget: { dataset: { view: 'settled', groupIndex: 0 } } })
    expect(instance.data.resultView).toBe('settled')
    expect((instance.data.visibleGroups as Array<{ alliances: Array<{ finalRank: number; settlementStatusText: string }> }>)[0]?.alliances[0]).toMatchObject({
      finalRank: 1,
      settlementStatusText: '已读取结果',
    })

    instance.onPageScroll({ scrollTop: 415 })
    expect(instance.data.selectedGroupLabel).toBe('神威B')
    expect(instance.data.resultView).toBe('seed')

    instance.selectGroup({ detail: { value: 2 } })
    expect(jumps.at(-1)).toMatchObject({ scrollTop: 600, duration: 0 })
    instance.onPageScroll({ scrollTop: 600 })
    instance.selectResult({ currentTarget: { dataset: { view: 'settled', groupIndex: 2 } } })
    expect(instance.data.resultView).toBe('settled')
    expect((instance.data.visibleGroups as Array<{ alliances: Array<{ name: string; finalRank?: number }> }>)[2].alliances)
      .toMatchObject([
        { name: '已知结果', finalRank: 1, settlementStatusText: '已读取结果' },
        { name: '未知结果', settlementStatusText: '结果待补采' },
      ])
    instance.onPageScroll({ scrollTop: 0 })
    expect(instance.data).toMatchObject({ selectedGroupLabel: '神威A', resultView: 'settled' })
    expect(instance.data.visibleGroups).toMatchObject([
      { resultView: 'settled' }, { resultView: 'seed' }, { resultView: 'settled' },
    ])
    instance.onPageScroll({ scrollTop: 600 })
    expect(instance.data.selectedGroupLabel).toBe('精锐A')
    expect(requests).toHaveLength(2)

    instance.changeView({ currentTarget: { dataset: { view: 'monthly' } } })
    expect(instance.data.monthlyRows).toHaveLength(1)
    expect((instance.data.monthlyRows as Array<{ tier: string }>)[0]?.tier).toBe('divine')

    instance.selectMonthlyTier({ detail: { value: 1 } })
    expect((instance.data.monthlyRows as Array<{ tier: string }>)[0]?.tier).toBe('elite')
  })

  it('keeps the fourth Jiuyou week separate from its no-half final', async () => {
    const requests: string[] = []
    const page = miniPage('pages/jiuyou/index.js', {
      '../../services/api': {
        get: async (url: string) => {
          requests.push(url)
          const finalPhase = url.includes('half=final')
          return {
            navigation: {
              eventMonth: '2026-08',
              weekIndex: 4,
              periods: [{ eventMonth: '2026-08', weeks: [1, 2, 4], finalWeeks: [4] }],
              rows: [{ zone: 2, half: 'upper' }, { zone: 2, half: 'lower' }, { zone: 2, half: 'final' }],
            },
            capture: {
              eventMonth: '2026-08', weekIndex: 4, zone: 2, half: finalPhase ? 'final' : 'upper',
              groups: [{ label: finalPhase ? '巅峰对决' : '神威A', tier: 'divine', alliances: [] }],
            },
            monthly: { rows: [] },
          }
        },
      },
      '../../services/auth': { ensureLogin: async () => undefined },
      '../../services/format': { formatNumber: (value: unknown) => String(value), formatPower: (value: unknown) => String(value) },
      '../../services/theme': { syncPage: () => undefined },
    }) as Record<string, unknown>
    const instance = Object.assign({
      _loadId: 0,
      setData(update: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, update)
        callback?.()
      },
    }, page, {
      data: {
        ...(page.data as Record<string, unknown>),
        eventMonth: '2026-08',
        weekIndex: 4,
        zone: 2,
        half: 'upper',
      },
    }) as Record<string, unknown> & {
      data: Record<string, unknown>
      _loadId: number
      load: () => Promise<void>
      selectWeek: (event: { detail: { value: number } }) => void
    }

    await instance.load()
    expect(instance.data.weekOptions).toMatchObject([
      { label: '第 1 周' }, { label: '第 2 周' }, { label: '第 4 周' }, { label: '九幽决赛' },
    ])
    expect(instance.data).toMatchObject({ half: 'upper', finalPhase: false, selectedHalfLabel: '上半区' })

    instance.selectWeek({ detail: { value: 3 } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(requests.at(-1)).toBe('/api/mini/data/jiuyou?eventMonth=2026-08&weekIndex=4&half=final')
    expect(instance.data).toMatchObject({
      half: 'final',
      finalPhase: true,
      selectedWeekLabel: '九幽决赛',
      selectedHalfLabel: '九幽决赛',
    })
  })

  it('opens a settled Jiuyou final as a ranked result board with a champion', async () => {
    const page = miniPage('pages/jiuyou/index.js', {
      '../../services/api': {
        get: async () => ({
          navigation: {
            eventMonth: '2026-08',
            weekIndex: 4,
            periods: [{ eventMonth: '2026-08', weeks: [1, 2, 3, 4], finalWeeks: [4] }],
            rows: [{ zone: 2, half: 'final' }],
          },
          capture: {
            eventMonth: '2026-08',
            weekIndex: 4,
            zone: 2,
            half: 'final',
            groups: [{
              label: '巅峰对决',
              tier: 'divine',
              settled: true,
              alliances: [
                { name: '亚军妖盟', power: '900000000000', finalRank: 2, weeklyPoints: 40, monthlyPoints: 100 },
                { name: '冠军妖盟', power: '1000000000000', finalRank: 1, weeklyPoints: 50, monthlyPoints: 120 },
              ],
            }],
          },
          monthly: { rows: [] },
        }),
      },
      '../../services/auth': { ensureLogin: async () => undefined },
      '../../services/format': { formatNumber: (value: unknown) => String(value), formatPower: (value: unknown) => String(value) },
      '../../services/theme': { syncPage: () => undefined },
    }) as Record<string, unknown>
    const instance = Object.assign({
      _loadId: 0,
      setData(update: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, update)
        callback?.()
      },
    }, page, {
      data: {
        ...(page.data as Record<string, unknown>),
        eventMonth: '2026-08',
        weekIndex: 4,
        zone: 2,
        half: 'final',
        finalPhase: true,
      },
    }) as Record<string, unknown> & {
      data: Record<string, unknown>
      _loadId: number
      load: () => Promise<void>
    }

    await instance.load()

    const finalAlliances = (instance.data.visibleGroups as Array<{ alliances: Array<{ name: string; finalRank: number; isJiuyouChampion: boolean }> }>)[0]?.alliances
    expect(instance.data.resultView).toBe('settled')
    expect(finalAlliances).toMatchObject([
      { name: '冠军妖盟', finalRank: 1, isJiuyouChampion: true },
      { name: '亚军妖盟', finalRank: 2, isJiuyouChampion: false },
    ])

    instance.selectResult({ currentTarget: { dataset: { view: 'seed', groupIndex: 0 } } })
    expect(instance.data.resultView).toBe('seed')

    const view = read('pages/jiuyou/index.wxml')
    const styles = read('pages/jiuyou/index.wxss')
    expect(view).toContain('<text>妖力</text>')
    expect(view).toContain('{{alliance.powerText}}</view>')
    expect(view).not.toContain('<text>荣誉</text>')
    expect(view).toContain('{{alliance.name}}<text wx:if="{{alliance.isJiuyouChampion}}"')
    expect(styles).not.toContain('.jiuyou-alliance-head--final, .jiuyou-alliance-row--final')
  })

  it('keeps every Jiuyou selector as a full-width native picker hit target', () => {
    const view = read('pages/jiuyou/index.wxml')
    const styles = read('pages/jiuyou/index.wxss')
    expect(view.match(/class="jiuyou-filter-picker"/g)).toHaveLength(7)
    expect(styles).toContain('.jiuyou-filter-picker { display: block; width: 100%; min-height: 78rpx; }')
  })

  it('keeps the Jiuyou refresh action outside the four full-width tab cells', () => {
    const view = read('pages/jiuyou/index.wxml')
    const css = read('pages/jiuyou/index.wxss')
    const header = view.slice(0, view.indexOf('class="jiuyou-page-actions"'))
    const tabs = view.slice(header.length, view.indexOf('class="surface jiuyou-filters"'))
    expect(header).toContain('class="header-action jiuyou-refresh" bindtap="load"')
    expect(header).toContain('<share-entry />')
    expect(tabs).not.toContain('jiuyou-refresh')
    expect(tabs.match(/bindtap="changeView"/g)).toHaveLength(4)
    expect(css).toMatch(/\.jiuyou-tabs\s*\{[^}]*repeat\(2, minmax\(0, 1fr\)\)/)
    expect(css).toMatch(/\.jiuyou-tabs \.jiuyou-tab\s*\{[^}]*width: 100% !important;[^}]*min-width: 0;/)
  })

  it('keeps the half-god realm filter after the member ranking reloads', async () => {
    const requests: string[] = []
    const page = miniPage('pages/rankings/rankings.js', {
      '../../services/auth': { ensureLogin: async () => undefined },
      '../../services/api': {
        get: async (url: string) => {
          requests.push(url)
          const realm = new URL(url, 'https://mini.fixture').searchParams.get('realm')
          return {
            rows: [],
            limited: false,
            sort: 'sum',
            attributeMode: 'damage',
            selectedRealm: realm === 'half-god' ? 'half-god' : 'all',
            allianceTags: [],
            selectedAllianceTags: ['all'],
          }
        },
      },
    }) as Record<string, any>
    const instance: Record<string, any> = {
      ...page,
      data: { ...(page.data as Record<string, unknown>), memberAccess: true, board: 'leader_bonus' },
      setData(patch: Record<string, unknown>, callback?: () => unknown) {
        this.data = { ...this.data, ...patch }
        this.pendingUpdate = callback?.()
      },
    }

    const halfGod = instance.data.realms.find((realm: { label: string }) => realm.label === '半神')
    instance.selectRealm({ currentTarget: { dataset: { realm: halfGod.key } } })
    await instance.pendingUpdate

    expect(new URL(requests[0], 'https://mini.fixture').searchParams.get('realm')).toBe('half-god')
    expect(instance.data.selectedRealm).toBe('half-god')
    expect(instance.data.selectedRealmLabel).toBe('半神')
  })

  it('does not let a stale all-realm response clear the divine-venerable selection', async () => {
    const requests: string[] = []
    const page = miniPage('pages/rankings/rankings.js', {
      '../../services/auth': { ensureLogin: async () => undefined },
      '../../services/api': {
        get: async (url: string) => {
          requests.push(url)
          return {
            rows: [],
            limited: false,
            sort: 'sum',
            attributeMode: 'damage',
            // Reproduce the observed regression: an older API/client path
            // reports the default filter while the request carries 神尊.
            selectedRealm: 'all',
            allianceTags: [],
            selectedAllianceTags: ['all'],
          }
        },
      },
    }) as Record<string, any>
    const instance: Record<string, any> = {
      ...page,
      data: { ...(page.data as Record<string, unknown>), memberAccess: true, board: 'leader_bonus' },
      setData(patch: Record<string, unknown>, callback?: () => unknown) {
        this.data = { ...this.data, ...patch }
        this.pendingUpdate = callback?.()
      },
    }

    const divineVenerable = instance.data.realms.find((realm: { label: string }) => realm.label === '神尊')
    instance.selectRealm({ currentTarget: { dataset: { realm: divineVenerable.key } } })
    await instance.pendingUpdate

    expect(new URL(requests[0], 'https://mini.fixture').searchParams.get('realm')).toBe('divine-venerable')
    expect(instance.data.selectedRealm).toBe('divine-venerable')
    expect(instance.data.selectedRealmLabel).toBe('神尊')
  })

  it('replicates the website ranking boards, metadata and filters', () => {
    const rankings = read('pages/rankings/rankings.js')
    const view = read('pages/rankings/rankings.wxml')
    const styles = read('pages/rankings/rankings.wxss')
    expect(rankings).toContain('alliance_avg_bonus')
    expect(rankings).toContain('alliance_avg_level')
    expect(rankings).toContain('leader_power')
    expect(rankings).toContain('leader_bonus')
    expect(rankings).toContain('alliance=')
    expect(rankings).toContain('realm=')
    expect(rankings).toContain('sort=')
    expect(rankings).toContain('trim=')
    expect(rankings).toContain('tagStyle')
    expect(view).toContain('按联盟筛选')
    expect(view).toContain('按境界筛选')
    expect(view).toContain('<view class="ranking-filter-trigger__arrow">⌄</view>')
    expect(view).toContain('ranking-access-note')
    expect(view).toContain('非会员可查看妖盟战力榜前 10 名。')
    expect(view).toContain('class="ranking-access-note__login" bindtap="openLogin">登录</button>')
    expect(view).toContain('ranking-row__value')
    expect(view).toContain('ranking-control-hint')
    expect(view).not.toContain('联盟标签</view>')
    expect(view).not.toContain('更新时间')
    expect(rankings).toContain('妖盟平均属性榜')
    expect(rankings).toContain('成员属性榜')
    expect(rankings).toContain('成员战力榜')
    expect(rankings).toContain('visibleBoards')
    expect(rankings).toContain('ranking-tab--wide')
    expect(rankings).toContain('ranking-option--wide')
    expect(rankings).toContain('仙尊')
    expect(rankings).toContain('神君')
    expect(rankings).toContain("{ key: 'divine-venerable', label: '神尊', min: 3501, max: Infinity }")
    expect(rankings).toContain('rangeText')
    expect(view).toContain('{{item.rangeText}}')
    expect(rankings).toContain("wx.switchTab({ url: '/pages/profile/index' })")
    expect(styles).toContain('.ranking-row__tag')
    expect(styles).toContain('.ranking-filter-panel')
    expect(styles).toContain('.ranking-filter-trigger__arrow')
    expect(styles).toContain('align-self: stretch')
    expect(styles).toContain('height: 100%')
    expect(styles).toContain('transform: translateY(8rpx)')
    expect(styles).toContain('.ranking-filter-options, .ranking-option-group { display: flex;')
    expect(styles).toContain('.ranking-primary-filters { display: flex; flex-direction: column; width: 100%; gap: 14rpx; }')
    expect(styles).toContain('min-width: 100%')
    expect(styles).toContain('width: 100% !important')
    expect(styles).toContain('.ranking-tab--wide')
    expect(styles).toContain('.ranking-option--wide')
    expect(styles).toContain('flex-basis: 100%')
    expect(styles).toContain('.ranking-access-note')
    expect(styles).toContain('text-overflow: clip')
    expect(styles).not.toContain('.ranking-access-note > text { min-width: 0; overflow: hidden; text-overflow: ellipsis; }')
    expect(styles).toContain('width: 56rpx !important')
    expect(styles).toContain('justify-content: flex-end')
    expect(styles).toContain('white-space: nowrap')
    expect(styles).toContain('.ranking-row__value')
    expect(styles).toContain('width: 100%')
    expect(styles).toContain('justify-content: center')
    expect(styles).toContain('.ranking-filter-option { min-height: 70rpx; padding: 8rpx 10rpx; background: var(--bg-s2); font-size: 26rpx;')
    expect(styles).toMatch(/\.ranking-filter-option\s*\{[^}]*color: var\(--fg\);/)
    expect(rankings).toContain('`--tag-color:${color};')
  })

  it('replicates profile membership controls with a fixed light theme', () => {
    const profile = read('pages/profile/index.wxml')
    const script = read('pages/profile/index.js')
    const theme = read('services/theme.js')
    const component = read('components/membership-dialog/membership-dialog.wxml')
    const componentConfig = JSON.parse(read('components/membership-dialog/membership-dialog.json')) as { component?: boolean }
    expect(profile).toContain('账号信息')
    expect(profile).toContain('绑定妖盟')
    expect(profile).toContain('会员状态')
    expect(profile).toContain('到期时间')
    expect(profile).toContain('查看会员权益')
    expect(profile).not.toContain('theme-switch')
    expect(script).toContain('flagship_active')
    expect(script).not.toContain('toggleTheme')
    expect(theme).toContain("return 'light'")
    expect(theme).not.toContain("['light', 'dark']")
    expect(theme).not.toContain('toggleTheme')
    expect(theme).toContain('wx.setTabBarStyle')
    expect(componentConfig.component).toBe(true)
    expect(component).toContain('妖盟会员')
    expect(component).toContain('解锁全盟完整功能')
    expect(component).toContain('7 日会员')
    expect(component).toContain('复制微信号')
    expect(component).toContain('a19308005193')
    expect(read('components/membership-dialog/membership-dialog.wxss')).toContain('white-space: nowrap')
    expect(read('components/membership-dialog/membership-dialog.wxss')).toContain('width: 56rpx !important')
    expect(read('components/membership-dialog/membership-dialog.wxss')).toContain('justify-content: center')
    expect(read('components/membership-dialog/membership-dialog.wxss')).toContain('width: 220rpx !important')
    expect(profile).not.toContain('账号解绑、密码修改及会员管理请在账号中心完成。')
  })

  it('registers database-backed guild and member detail entrypoints', () => {
    const app = JSON.parse(read('app.json')) as { pages: string[] }
    expect(app.pages).toEqual(expect.arrayContaining([
      'pages/guild-detail/index',
      'pages/member-detail/index',
    ]))
    for (const relative of [
      'pages/guild-detail/index.js',
      'pages/guild-detail/index.wxml',
      'pages/guild-detail/index.wxss',
      'pages/guild-detail/index.json',
      'pages/member-detail/index.js',
      'pages/member-detail/index.wxml',
      'pages/member-detail/index.wxss',
      'pages/member-detail/index.json',
    ]) {
      expect(fs.existsSync(path.join(root, relative)), `${relative} should exist`).toBe(true)
    }
  })

  it('draws compact member distribution points without changing touch targets', () => {
    const guild = read('pages/guild-detail/index.js')

    expect(guild).toContain('context.arc(x, y, 3, 0, Math.PI * 2)')
    expect(guild).not.toContain('context.arc(x, y, 3.8, 0, Math.PI * 2)')
    expect(guild).toContain('hitTargets.push({')
  })

  it('sizes the member export like a tab and spans the space after the member title', () => {
    const view = read('pages/guild-detail/index.wxml')
    const styles = read('pages/guild-detail/index.wxss')

    expect(view).toMatch(/class="member-heading">\s*<view class="detail-section__title">成员<\/view>\s*<button[^>]*class="member-tab member-export-button"[^>]*bindtap="exportMembers"/)
    expect(styles).toMatch(/\.member-heading\s*\{[^}]*flex:\s*0 0 100%/)
    expect(styles).toMatch(/\.member-heading > \.detail-section__title\s*\{[^}]*flex:\s*0 0 auto;[^}]*margin-right:\s*0;/)
    expect(styles).toMatch(/\.member-tab\s*\{[^}]*flex:\s*1 1 0;/)
    expect(styles).toMatch(/\.member-export-button\s*\{[^}]*width:\s*0 !important;[^}]*max-width:\s*none;/)
  })

  it('puts both supreme lines in the last row of the guild overview before ratings', () => {
    const view = read('pages/guild-detail/index.wxml')
    const styles = read('pages/guild-detail/index.wxss')
    const stats = view.slice(view.indexOf('class="guild-stat-grid"'), view.indexOf('class="guild-rating-grid"'))
    expect(view).not.toMatch(/车头|guild\.leaders|leader-card|surface supreme-lines/)
    expect(stats).toMatch(/changes\.left[\s\S]*<block wx:if="{{premiumAccess && supremeLines}}">/)
    expect(stats.match(/class="guild-stat-cell"/g)).toHaveLength(6)
    for (const field of ['todayLabel', 'todayPower', 'nextLabel', 'nextPower', 'fallbackDay']) {
      expect(stats).toContain('{{supremeLines.' + field + '}}')
    }
    expect(stats).toContain('wx:if="{{supremeLines.fallbackDay}}"')
    expect(styles).toMatch(/\.guild-stat-grid\s*\{[^}]*repeat\(2, minmax\(0, 1fr\)\)/)
    expect(styles).toMatch(/\.guild-stat-value--supreme\s*\{[^}]*color:\s*var\(--gold\)/)
    expect(styles).toMatch(/\.guild-stat-note\s*\{[^}]*grid-column:\s*1 \/ -1/)
  })

  it('uses safe cross-detail aliases and public member identifiers in the mini detail pages', () => {
    const guild = read('pages/guild-detail/index.js')
    const guildView = read('pages/guild-detail/index.wxml')
    const guildStyles = read('pages/guild-detail/index.wxss')
    const member = read('pages/member-detail/model.js')
    const memberView = read('pages/member-detail/index.wxml')
    const memberStyles = read('pages/member-detail/index.wxss')

    expect(guild).toContain('/api/mini/data/cross/${regionId}/union/${unionId}')
    expect(guild).toContain('/api/mini/data/cross/${regionId}/${unionId}/power-history?days=${days}')
    expect(guild).toContain('memberTarget:')
    expect(guild).toContain('visit: this._pointsVisit')
    expect(guildView).toContain('<member-dialog ')
    expect(guild).toContain('[7, 15, 30, 60, 90]')
    expect(guild).toContain('openComparison')
    expect(guild).not.toContain('downloadMembers')
    expect(guild).not.toContain('api.download')
    expect(guild).toContain('openRatingAccount')
    expect(guild).toContain('/rating-account')
    expect(guild).not.toContain('/export?scope=${encodeURIComponent(scope)}')
    expect(guild).toContain('memberQuery')
    expect(guild).toContain('memberSortField')
    expect(guild).toContain('memberSortDirection')
    expect(guild).toContain('visibleMembers')
    expect(guild).toContain('onMemberQuery')
    expect(guild).toContain('toggleMemberSort')
    expect(guild).toContain('ratingConfigured')
    expect(guild).toContain("'我的妖盟'")
    expect(guild).toContain("'跨区妖盟'")
    expect(guildView).toContain('战力历史')
    expect(guildView).toContain('history-comparison-legend')
    expect(guildView).toContain('成员分布')
    expect(guildView).toContain('在盟成员')
    expect(guildView).toContain('退盟成员')
    expect(guildView).toContain('与其他妖盟对比')
    expect(guildView).toContain('wx:if="{{exportOptions.length}}"')
    expect(guildView).not.toContain('成员数据')
    expect(guildView).toContain('配置评级账号')
    expect(guildView).toContain('直接加入跨服采集账号池')
    expect(guildView).toContain('获得有效登录材料后')
    expect(guildView).not.toContain('提交后将进入审核')
    expect(guildView).not.toContain('审核通过')
    expect(guildView).toContain('账号不会在网页或小程序公开显示')
    expect(guildView).toContain('账号池')
    expect(guildView).toContain('wx:if="{{premiumAccess}}"')
    expect(guildView).toContain('检索成员')
    expect(guildView).toContain('data-sort-key="latest_power"')
    expect(guildView).toContain('bindtap="toggleMemberSort"')
    expect(guildView).not.toContain('<picker class="member-sort"')
    expect(guildView).toContain('visibleMembers')
    expect(guildView).toContain('更换评级账号')
    expect(guildView).not.toContain('detail-topbar')
    expect(guildView).not.toContain('detail-back')
    expect(guild).not.toContain('goBack()')
    expect(guild).toContain('drawGuildPowerHistory')
    expect(guild).toContain('comparisonHistory')
    expect(guild).toContain('loadComparisonHistory')
    expect(guild).toContain('drawGuildPowerHistory(this.data.history, this.data.comparisonHistory')
    expect(guild).toContain('drawMemberPowerDistribution')
    expect(guild).toContain('drawMemberBonusDistribution')
    expect(guild).toContain('buildComparisonAllianceOptions')
    expect(guild).toContain('applyComparisonFilters')
    expect(guild).toContain('comparePowerValues')
    expect(guild).toContain('toggleComparisonAllianceFilter')
    expect(guild).toContain('comparisonAllianceFilterOpen')
    expect(guild).toContain('comparisonAllianceLabel')
    expect(guild).toContain('onChartTouch')
    expect(guild).toContain('chartDetail')
    expect(guild).toContain('_chartHitTargets')
    expect(guildStyles).toContain('.history-range-tabs { display: flex;')
    expect(guildStyles).toContain('.history-range-tab { display: flex !important; flex: 1 1 0;')
    expect(guildStyles).toContain('.history-range-tab::after { border: 0; }')
    expect(guildView).toContain('class="member-table-scroll"')
    expect(guildView).toContain('class="member-table__header"')
    expect(guildView).not.toContain('member-row__attributes')
    expect(guildView).toContain('成员战力分布')
    expect(guildView).toContain('成员增减伤分布')
    expect(guildView).toContain('memberPowerDistributionCanvas')
    expect(guildView).toContain('memberBonusDistributionCanvas')
    expect(guildView).toContain('bindtouchstart="onChartTouch"')
    expect(guildView).toContain('bindtouchmove="onChartTouch"')
    expect(guildView).toContain('data-chart="history"')
    expect(guildView).toContain('data-chart="power"')
    expect(guildView).toContain('data-chart="bonus"')
    expect(guildView).toContain('chart-tooltip')
    expect(guildView).toContain('按联盟筛选')
    expect(guildView).toContain('comparisonAllianceOptions')
    expect(guildView).toContain('comparison-filter-trigger')
    expect(guildView).toContain('comparison-filter-panel')
    expect(guildView).toContain('comparison-row__content')
    expect(guildView).toContain('comparison-row__name-line')
    expect(guildView).toContain('comparison-row__subline')
    expect(guildView).toContain('comparison-row__tag-cell')
    expect(guildView).toContain('class="surface comparison-list"')
    expect(guildView).not.toContain('<button wx:for="{{comparisonVisible}}"')
    expect(guildView).toContain('wx:if="{{!comparisonOpen && !ratingDialogOpen && !memberTarget}}"')
    expect(guildStyles).toContain('.member-table { min-width: 100%; }')
    expect(guildView).toContain('style="width:{{memberTableWidth}}rpx"')
    expect(guildStyles).toContain('.member-table__header, .member-table__row { display: flex !important; flex-wrap: nowrap;')
    expect(guildStyles).toContain('.member-table__cell--attribute { flex: 0 0 140rpx; }')
    expect(guildStyles).toContain('.member-attribute-panel {')
    expect(guildStyles).toContain('.member-sort-menu {')
    expect(guildView).toContain('bindtap="toggleMemberAttributePicker"')
    expect(guildView).toContain('bindtap="toggleMemberAttribute"')
    expect(guildStyles).toContain('.comparison-mask--center')
    expect(guildStyles).toContain('.comparison-filter-panel, .comparison-result-scroll { flex: 1;')
    expect(guildStyles).toContain('.guild-rating-action, .chart-actions .detail-outline-action, .comparison-confirm button')
    expect(guildStyles).toContain('.rating-sheet { position: relative; z-index: 31;')
    expect(guildStyles).toContain('.comparison-list { overflow: hidden;')
    expect(guildStyles).toContain('.comparison-row { display: grid; grid-template-columns: 42rpx minmax(0, 1fr)')
    expect(guildStyles).toContain('.comparison-sheet__close { position: absolute; top: 0; right: 0;')

    expect(member).toContain('/api/mini/data/cross/${regionId}/${unionId}/member/${memberId}/history?days=${days}')
    expect(member).toContain('[7, 15, 30, 45, 60, 90, 180, 365]')
    expect(memberView).toContain('>属性</view>')
    expect(memberView).not.toContain('六维属性')
    expect(memberView).toContain('战力与等级变化')
    expect(memberView).toContain('增伤 & 减伤变化')
    expect(memberView).not.toContain('&amp;')
    expect(memberView).toContain('bindtouchstart="onHistoryChartTouch"')
    expect(memberView).toContain('data-chart="member-history"')
    expect(memberView).toContain('id="memberBonusHistoryCanvas"')
    expect(memberView).not.toContain('member-history-summary')
    expect(memberView).not.toContain('detail-topbar')
    expect(memberView).not.toContain('detail-back')
    expect(member).not.toContain('goBack()')
    expect(member).toContain("{ key: 'damage_buff', label: '增伤'")
    expect(member).toContain("{ key: 'weak_heal', label: '弱疗'")
    expect(member).toContain("[3501, Infinity, '神尊']")
    expect(member).toContain('buildPowerAxisDomain')
    expect(member).toContain('drawMemberBonusHistory')
    expect(member).toContain('damageBuffText')
    expect(member).toContain('onHistoryChartTouch')
    expect(member).toContain('if (index % labelStep !== 0) return')
    expect(memberStyles).toContain('.detail-section > .detail-section__title { display: block; margin-bottom: 14rpx;')
    expect(memberStyles).toContain('.member-attribute-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr))')
    expect(memberStyles).toContain('.member-attribute { display: flex; flex-direction: column;')
    expect(memberStyles).toContain('.member-history-tabs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr));')
    expect(memberStyles).toContain('.member-history-tab { display: flex !important; align-items: center; justify-content: center;')
    expect(memberStyles).toContain('.member-history-tab::after { border: 0; }')
  })

  it('selects the touched database-backed day in the member power and level chart', () => {
    const page = miniPage('pages/member-detail/index.js', {
      '../../services/api': {},
      '../../services/auth': {},
      '../../services/format': miniFormatters(),
      '../../services/theme': {},
      '../../services/share': {},
    }) as Record<string, unknown>
    const instance = Object.assign({
      setData(update: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, update)
        callback?.()
      },
    }, page, {
      data: {
        ...(page.data as Record<string, unknown>),
        history: [
          { recorded_at: '2026-08-17T02:34:00.000Z', power: '60000000000000', role_level: 3410, damage_buff: '1001', damage_reduction: '1101' },
          { recorded_at: '2026-08-18T02:34:00.000Z', power: '61090000000000', role_level: 3441, damage_buff: '1003', damage_reduction: '1104' },
          { recorded_at: '2026-08-19T02:34:00.000Z', power: '62000000000000', role_level: 3470, damage_buff: '1004', damage_reduction: '1106' },
        ],
      },
      _memberHistoryChartGeometry: { left: 36, width: 240, count: 3 },
    }) as Record<string, unknown> & {
      data: Record<string, unknown>
      onHistoryChartTouch: (event: Record<string, unknown>) => void
    }

    instance.onHistoryChartTouch({
      currentTarget: { dataset: { chart: 'member-history' } },
      touches: [{ x: 156, y: 120 }],
    })

    expect(instance.data.historyDetail).toMatchObject({
      index: 1,
      recordedAtText: '2026-08-18',
      levelText: '3,441',
      powerText: '61.09万亿',
      damageBuffText: '100.30%',
      damageReductionText: '110.40%',
    })
  })

  it('loads joined members and switches the new arrivals tab without another request', async () => {
    const requests: string[] = []
    let payload: Record<string, unknown> = {
      guild: { name: 'fixture对面妖盟', total_power: '5000000000000' }, members: [],
      access: { premium: true, ownGuild: false },
      joined: [true, false, null].map((current_member, index) => ({
        id: `public-${index}`, role_name: `fixture新人${index}`, role_level: 1024,
        joined_power: '1250000000000', joined_at: '2026-10-13 10:00:00', current_member,
      })),
    }
    const page = miniPage('pages/guild-detail/index.js', {
      '../../services/api': { get: async (requestPath: string) => { requests.push(requestPath); return payload } },
      '../../services/auth': { ensureLogin: async () => undefined },
      '../../services/format': miniFormatters(),
    }) as Record<string, unknown>
    const instance = Object.assign({}, page, {
      data: { ...(page.data as Record<string, unknown>) }, _regionId: 371, _unionId: '3100040043',
      setData(update: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, update)
        callback?.()
      },
      drawCharts() {}, loadHistory() {},
    }) as {
      data: Record<string, unknown>; load: () => Promise<void>
      selectMemberTab: (event: { currentTarget: { dataset: { tab: string } } }) => void
    }
    await instance.load()
    expect(instance.data.joined).toMatchObject([
      { id: 'public-0', role_name: 'fixture新人0', powerText: '1.25万亿', levelText: '1,024', joinedAtText: '2026-10-13 10:00', statusText: '在盟' },
      { id: 'public-1', statusText: '已退盟' },
      { id: 'public-2', statusText: '待确认' },
    ])
    instance.selectMemberTab({ currentTarget: { dataset: { tab: 'joined' } } })
    expect(instance.data.activeTab).toBe('joined')
    expect(requests).toEqual([
      '/api/mini/data/cross/371/union/3100040043',
      '/api/mini/data/guild/supreme-lines?regionId=371&unionId=3100040043',
    ])
    instance.selectMemberTab({ currentTarget: { dataset: { tab: 'departed' } } })
    expect(instance.data.activeTab).toBe('departed')
    instance.selectMemberTab({ currentTarget: { dataset: { tab: 'invalid' } } })
    expect(instance.data.activeTab).toBe('active')
    const view = read('pages/guild-detail/index.wxml')
    expect(view).toContain('新入盟 {{joined.length}}')
    expect(view).toContain('wx:elif="{{activeTab === \'joined\'}}"')
    expect(view).toContain('近 30 日暂无已确认的新入盟记录')
    expect(view).not.toContain('member-joined-note')
    // A permission downgrade must not keep the previous premium arrivals.
    payload = { ...payload, access: { premium: false } }
    await instance.load()
    expect(instance.data.joined).toEqual([])
    expect(instance.data.premiumAccess).toBe(false)
    // Compatibility with an older backend lacking the new field.
    delete payload.joined
    payload.access = { premium: true }
    await instance.load()
    expect(instance.data.joined).toEqual([])
  })

  it('loads the selected comparison guild history for the current range', async () => {
    const requests: string[] = []
    const page = miniPage('pages/guild-detail/index.js', {
      '../../services/api': {
        get: async (requestPath: string) => {
          requests.push(requestPath)
          if (requestPath.includes('/regions?all=1')) {
            return { rows: [{ id: 408, label: '跨区 408', alliances: [{ unionId: 'c-2', name: '对比盟' }] }] }
          }
          if (requestPath.includes('/union/c-2')) {
            return {
              guild: { name: '对比盟', total_power: '45000000000000' },
              members: [],
              access: { premium: true },
            }
          }
          return {
            rows: [
              { recorded_at: '2026-08-20T00:00:00.000Z', total_power: '44000000000000', member_count: 60 },
              { recorded_at: '2026-08-21T00:00:00.000Z', total_power: '45000000000000', member_count: 61 },
            ],
          }
        },
      },
      '../../services/auth': {},
      '../../services/format': miniFormatters(),
      '../../services/theme': {},
      '../../services/share': {},
    }) as Record<string, unknown>
    const instance = Object.assign({
      setData(update: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, update)
        callback?.()
      },
    }, page, {
      data: {
        ...(page.data as Record<string, unknown>),
        premiumAccess: true,
        historyDays: 30,
      },
    }) as Record<string, unknown> & {
      data: Record<string, unknown>
      openComparison: () => Promise<void>
      selectComparison: (event: { currentTarget: { dataset: { key: string } } }) => Promise<void>
    }

    await instance.openComparison()
    const [candidate] = instance.data.comparisonVisible as { key: string }[]
    expect(candidate.key).toBe('408:c-2')
    await instance.selectComparison({ currentTarget: { dataset: { key: candidate.key } } })

    expect(requests).toEqual([
      '/api/mini/data/cross/regions?all=1',
      '/api/mini/data/cross/408/union/c-2',
      '/api/mini/data/cross/408/c-2/power-history?days=30',
    ])
    expect(instance.data.comparisonHistory).toMatchObject([
      { chartLabel: '2026-08-20', chartPower: 44 },
      { chartLabel: '2026-08-21', chartPower: 45 },
    ])
  })

  it('filters and orders the database-backed member list on the guild detail page', () => {
    const page = miniPage('pages/guild-detail/index.js', {
      '../../services/api': {},
      '../../services/auth': {},
      '../../services/format': {
        formatAttrPercent: (value: unknown) => String(value),
        formatNumber: (value: unknown) => String(value),
        formatPower: (value: unknown) => String(value),
      },
      '../../services/theme': {},
      '../../services/share': {},
    }) as Record<string, unknown>
    const instance = Object.assign({
      setData(update: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, update)
        callback?.()
      },
    }, page, {
      data: {
        ...(page.data as Record<string, unknown>),
        memberQuery: '云',
        memberSortField: 'latest_power',
        memberSortDirection: 'desc',
        members: [
          { id: 'm-1', role_name: '云甲', latest_power: '120', role_level: 10, rate: 2 },
          { id: 'm-2', role_name: '山乙', latest_power: '260', role_level: 20, rate: 3 },
          { id: 'm-3', role_name: '云丙', latest_power: '80', role_level: 30, rate: 1 },
        ],
      },
    }) as Record<string, unknown> & {
      data: Record<string, unknown>
      applyMemberFilters: () => void
      toggleMemberSort: (event: { currentTarget: { dataset: { sortKey: string } } }) => void
    }

    instance.applyMemberFilters()
    expect((instance.data.visibleMembers as Array<{ id: string }>).map((member) => member.id)).toEqual(['m-1', 'm-3'])

    instance.data.memberQuery = ''
    instance.toggleMemberSort({ currentTarget: { dataset: { sortKey: 'role_level' } } })
    expect((instance.data.visibleMembers as Array<{ id: string }>).map((member) => member.id)).toEqual(['m-3', 'm-2', 'm-1'])

    instance.toggleMemberSort({ currentTarget: { dataset: { sortKey: 'role_level' } } })
    expect((instance.data.visibleMembers as Array<{ id: string }>).map((member) => member.id)).toEqual(['m-1', 'm-2', 'm-3'])
  })

  it('filters comparison guilds by alliance while preserving total-power order', () => {
    const page = miniPage('pages/guild-detail/index.js', {
      '../../services/api': {},
      '../../services/auth': {},
      '../../services/format': {
        formatAttrPercent: (value: unknown) => String(value),
        formatNumber: (value: unknown) => String(value),
        formatPower: (value: unknown) => String(value),
        formatTrillionPower: (value: unknown) => String(value),
      },
      '../../services/theme': {},
      '../../services/share': {},
    }) as Record<string, unknown>
    const instance = Object.assign({
      setData(update: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, update)
        callback?.()
      },
    }, page, {
      data: {
        ...(page.data as Record<string, unknown>),
        comparisonQuery: '',
      },
      _comparisonCandidates: [
        { unionId: 'c-2', name: '无盟最高', totalPower: '2000', searchText: '无盟最高', allianceKey: 'none' },
        { unionId: 'c-3', name: '青盟高', totalPower: '1500', searchText: '青盟高', allianceKey: '青\u001f#43b992' },
        { unionId: 'c-1', name: '青盟低', totalPower: '900', searchText: '青盟低', allianceKey: '青\u001f#43b992' },
      ],
    }) as Record<string, unknown> & {
      data: Record<string, unknown>
      applyComparisonFilters: () => void
      toggleComparisonAllianceFilter: () => void
      confirmComparisonAlliances: () => void
      selectComparisonAlliance: (event: { currentTarget: { dataset: { alliance: string } } }) => void
    }

    instance.applyComparisonFilters()
    expect((instance.data.comparisonVisible as Array<{ unionId: string }>).map((row) => row.unionId)).toEqual(['c-2', 'c-3', 'c-1'])
    expect((instance.data.comparisonVisible as Array<{ rankLabel: number; subline: string }>)[0]).toMatchObject({
      rankLabel: 1,
      subline: '— · 0 人',
    })

    instance.toggleComparisonAllianceFilter()
    instance.selectComparisonAlliance({ currentTarget: { dataset: { alliance: '青\u001f#43b992' } } })
    expect(instance.data.comparisonVisible).toHaveLength(3)
    instance.confirmComparisonAlliances()
    expect((instance.data.comparisonVisible as Array<{ unionId: string }>).map((row) => row.unionId)).toEqual(['c-3', 'c-1'])
    expect(instance.data.comparisonAllianceFilterOpen).toBe(false)
  })

  it('selects the nearest guild chart point and exposes its database-backed details', () => {
    const formatters = miniFormatters()
    const page = miniPage('pages/guild-detail/index.js', {
      '../../services/api': {},
      '../../services/auth': {},
      '../../services/format': formatters,
      '../../services/theme': {},
      '../../services/share': {},
    }) as Record<string, unknown>
    const instance = Object.assign({
      setData(update: Record<string, unknown>, callback?: () => void) {
        Object.assign(this.data, update)
        callback?.()
      },
    }, page, {
      data: {
        ...(page.data as Record<string, unknown>),
        guild: { name: '云海盟' },
      },
      _chartHitTargets: {
        history: [
          { x: 18, y: 122, row: { recorded_at: '2026-08-20T00:00:00.000Z', chartLabel: '2026-08-20', total_power: '352110000000000', member_count: 63 } },
          { x: 168, y: 70, row: { recorded_at: '2026-08-21T00:00:00.000Z', chartLabel: '2026-08-21', total_power: '355440000000000', member_count: 65 } },
        ],
        power: [{
          x: 104,
          y: 92,
          guildName: '云海盟',
          rank: 2,
          member: { role_name: '云天', latest_power: '80880000000000', powerText: '80.88万亿', levelText: '1019', rateText: '巅峰' },
        }],
        bonus: [],
      },
    }) as Record<string, unknown> & {
      data: Record<string, unknown>
      onChartTouch: (event: Record<string, unknown>) => void
    }

    instance.onChartTouch({
      currentTarget: { dataset: { chart: 'history' } },
      touches: [{ x: 163, y: 74 }],
    })
    expect(instance.data.chartDetail).toMatchObject({
      chart: 'history',
      title: '2026-08-21',
      primaryLabel: '总战力',
      primaryValue: '355.44万亿',
      secondaryLabel: '在盟人数',
      secondaryValue: '65 人',
    })

    instance.onChartTouch({
      currentTarget: { dataset: { chart: 'power' } },
      touches: [{ x: 106, y: 94 }],
    })
    expect(instance.data.chartDetail).toMatchObject({
      chart: 'power',
      name: '云天',
      guildName: '云海盟',
      rank: 2,
      powerText: '80.88万亿',
      levelText: '1019',
      rateText: '巅峰',
    })
  })

  it('opens guild and member details from every existing miniapp discovery list', () => {
    const home = read('pages/index/index.js')
    const homeView = read('pages/index/index.wxml')
    const rankings = read('pages/rankings/rankings.js')
    const rankingView = read('pages/rankings/rankings.wxml')
    const cross = read('pages/cross/index.js')
    const crossView = read('pages/cross/index.wxml')
    const search = read('pages/search/index.js')
    const searchView = read('pages/search/index.wxml')
    const jiuyou = read('pages/jiuyou/index.js')
    const jiuyouView = read('pages/jiuyou/index.wxml')

    expect(home).toContain('openGuild')
    expect(homeView).toContain('bindtap="openGuild"')
    expect(home).toContain('openMyGuild')
    expect(homeView).toContain('bindtap="openMyGuild"')
    expect(homeView).toContain('本盟数据')
    expect(rankings).toContain('openDetail')
    expect(rankingView).toContain('bindtap="openDetail"')
    expect(cross).toContain('openGuild')
    expect(crossView).toContain('bind:openguild="openGuild"')
    expect(read('components/cross-region-card/index.wxml')).toContain('bindtap="openGuild"')
    expect(search).toContain('openGuild')
    expect(search).toContain('openMember')
    expect(searchView).toContain('bindtap="openGuild"')
    expect(searchView).toContain('bindtap="openMember"')
    expect(read('services/api.js')).toContain('function download(path)')
    expect(jiuyou).toContain('openGuild')
    expect(jiuyouView).toContain('bindtap="openGuild"')
  })
})

function detailHost(relative: string, dependencies: Record<string, unknown> = {}) {
  const page: any = miniPage('pages/' + relative + '.js', {
    '../../services/format': miniFormatters(),
    ...dependencies,
  })
  return {
    ...page, data: { ...page.data },
    setData(patch: Record<string, unknown>, callback?: () => void) {
      Object.assign(this.data, patch)
      callback?.()
    },
  }
}

const tap = (dataset: Record<string, unknown>) => ({ currentTarget: { dataset } })

describe('guild member layouts', () => {
  it('defaults to the plain list and remembers only the selected layout between guilds', () => {
    const saved = new Map<string, string>()
    const open = (unionId: string) => {
      const host = detailHost('guild-detail/index', {
        __wx: {
          getStorageSync: (key: string) => saved.get(key),
          setStorageSync: (key: string, value: string) => saved.set(key, value),
        },
        '../../services/theme': { syncPage() {} },
      })
      host.load = () => {}
      host.onLoad({ regionId: '8', unionId })
      return host
    }
    const first = open('one')
    expect(first.data.memberView).toBe('list')
    first.selectMemberView(tap({ view: 'table' }))
    first.selectMemberView(tap({ view: 'invalid' }))
    expect([...saved.values()]).toEqual(['table'])
    const second = open('two')
    expect(second.data.memberView).toBe('table')
    second.selectMemberView(tap({ view: 'list' }))
    expect(open('three').data.memberView).toBe('list')
    const view = read('pages/guild-detail/index.wxml')
    expect(view).toContain("memberView === 'list' ? 'member-plain' : 'surface member-list'")
    expect(view).toContain('aria-label="成员排序字段"')
    expect(view).toContain('bindtap="toggleMemberSortMenu"')
    expect(view).toContain('bindtap="selectMemberSortOption"')
    expect(view).toContain('bindtap="toggleMemberAttributePicker"')
    expect(view).toContain('bindtap="toggleMemberAttribute"')
    expect(view).not.toContain('<picker mode="selector"')
    expect(view).toMatch(/class="member-compact"[^>]*bindtap="openMember"/)
    expect(view).toContain('is="member-history" data="{{rows: joined, isJoined: true, memberView}}"')
    expect(view).toContain('is="member-history" data="{{rows: departed, isJoined: false, memberView}}"')
  })

  it('shares search, exact power order, attribute sorting, membership tabs and dialog visit without another read', async () => {
    const requests: string[] = []
    const host = detailHost('guild-detail/index', {
      '../../services/auth': { ensureLogin: async () => undefined },
      '../../services/api': { get: async (url: string) => {
        requests.push(url)
        return {
          access: { pointsRead: true }, guild: { has_rating: true },
          members: [
            { id: 'a', role_name: '青竹', latest_power: '9007199254740992', rate: 0, damage_buff: 21410, damage_reduction: 21131, strong_heal: 120 },
            { id: 'b', role_name: '青云', latest_power: '9007199254740993', rate: 4, damage_buff: 11003, strong_heal: 250 },
            { id: 'c', role_name: '听风', latest_power: '75430000000000', rate: null },
          ],
        }
      } },
    })
    Object.assign(host, { _regionId: 8, _unionId: 'one', _pointsVisit: 'sample-visit', drawCharts() {}, loadHistory() {} })
    await host.load()
    const ids = () => host.data.visibleMembers.map((item: { id: string }) => item.id)
    expect(ids()).toEqual(['b', 'a', 'c'])
    expect(host.data.members[0].attributes.slice(0, 2)).toMatchObject([{ compact: '2,141%' }, { compact: '2,113.1%' }])
    expect(host.data.members[0].rateText).toBe('云游')
    expect(host.data.members[2]).toMatchObject({ powerValue: '75.43', powerUnit: '万亿', hasRate: false })
    host.onMemberQuery({ detail: { value: '青' } })
    expect(host.data.memberAttributeCount).toBe(2)
    expect(host.data.memberVisibleAttributes.map((item: { label: string }) => item.label)).toEqual(['增伤', '减伤'])
    host.selectMemberView(tap({ view: 'table' }))
    host.toggleMemberSort(tap({ sortKey: 'damage_buff' }))
    host.selectMemberView(tap({ view: 'list' }))
    expect(host.data).toMatchObject({ memberQuery: '青', memberSortField: 'damage_buff', memberSortDirection: 'desc', memberSortLabel: '增伤' })
    expect(ids()).toEqual(['a', 'b'])
    host.toggleMemberSort(tap({ sortKey: 'damage_buff' }))
    expect(ids()).toEqual(['b', 'a'])
    host.toggleMemberAttributePicker()
    expect(host.data.memberAttributesOpen).toBe(true)
    host.toggleMemberAttribute(tap({ key: 'strong_heal' }))
    expect(host.data.memberAttributeCount).toBe(3)
    host.toggleMemberAttributePicker()
    host.toggleMemberSortMenu()
    expect(host.data.memberSortOpen).toBe(true)
    host.selectMemberSortOption(tap({ key: 'strong_heal' }))
    expect(host.data.memberSortOpen).toBe(false)
    expect(host.data.memberSortField).toBe('strong_heal')
    expect(host.data.visibleMembers[0].visibleAttributes.find((item: { key: string }) => item.key === 'strong_heal')).toMatchObject({ label: '强疗', compact: '25%' })
    host.openMember(tap({ member: host.data.visibleMembers[0] }))
    expect(host.data.memberTarget).toMatchObject({ memberId: 'b', visit: 'sample-visit' })
    host.closeMember()
    for (const tab of ['joined', 'departed', 'active']) {
      host.selectMemberTab(tap({ tab }))
      expect(host.data).toMatchObject({ activeTab: tab, memberView: 'list', memberQuery: '青', memberSortField: 'strong_heal' })
    }
    expect(requests).toEqual(['/api/mini/data/cross/8/union/one'])
  })

  it('offers the same display-attribute picker in both member views with independent defaults and saved selections', async () => {
    const saved = new Map<string, unknown>()
    const host = detailHost('guild-detail/index', {
      __wx: {
        getStorageSync: (key: string) => saved.get(key),
        setStorageSync: (key: string, value: unknown) => saved.set(key, value),
      },
      '../../services/auth': { ensureLogin: async () => undefined },
      '../../services/api': { get: async () => ({
        access: { pointsRead: true }, guild: { has_rating: true },
        members: [
          { id: 'a', role_name: '甲', latest_power: '100', rate: 4, damage_buff: 21410, damage_reduction: 21131,
            parry: '1200', extra_attributes: { attack: '9999', crit: '1234' } },
          { id: 'b', role_name: '乙', latest_power: '200', rate: 0, damage_buff: 11003, damage_reduction: 0, extra_attributes: { attack: '8888' } },
        ],
      }) },
    })
    Object.assign(host, { _regionId: 8, _unionId: 'one', _pointsVisit: '', drawCharts() {}, loadHistory() {} })
    await host.load()
    expect(host.data.memberAttributeCount).toBe(2)
    expect(host.data.memberAttributeGroups).toHaveLength(9)
    expect(host.data.memberAttributeGroups.reduce((sum: number, group: { options: unknown[] }) => sum + group.options.length, 0)).toBe(59)
    expect(host.data.memberVisibleAttributes.map((item: { label: string }) => item.label)).toEqual(['增伤', '减伤'])
    expect(host.data.visibleMembers[0].visibleAttributes).toHaveLength(2)
    expect(host.data.memberTableWidth).toBe(944)
    expect(host.data.memberSortOptions.map((item: { key: string }) => item.key)).toEqual([
      'role_name', 'rate', 'role_level', 'latest_power', 'damage_buff', 'damage_reduction',
    ])
    host.toggleMemberAttributePicker()
    host.toggleMemberAttribute(tap({ key: 'parry' }))
    host.toggleMemberAttribute(tap({ key: 'extra.attack' }))
    host.toggleMemberAttribute(tap({ key: 'extra.crit' }))
    expect(host.data.memberAttributeCount).toBe(5)
    expect(saved.get('guild.memberAttributes.list')).toEqual(
      expect.arrayContaining(['damage_buff', 'damage_reduction', 'parry', 'extra.attack', 'extra.crit']),
    )
    const first = host.data.visibleMembers.find((member: { id: string }) => member.id === 'a')
    expect(first.visibleAttributes.find((item: { key: string }) => item.key === 'parry')).toMatchObject({ label: '格挡', value: '1200', compact: '1200' })
    expect(first.visibleAttributes.find((item: { key: string }) => item.key === 'extra.attack')).toMatchObject({ label: '攻击', value: '9999' })
    expect(first.visibleAttributes.find((item: { key: string }) => item.key === 'extra.crit')).toMatchObject({ label: '暴击', value: '123.4%' })

    host.selectMemberView(tap({ view: 'table' }))
    expect(host.data.memberAttributeCount).toBe(7)
    expect(host.data.memberVisibleAttributes.map((item: { label: string }) => item.label)).toEqual([
      '增伤', '减伤', '增减和', '强灵', '弱灵', '强疗', '弱疗',
    ])
    expect(host.data.memberTableWidth).toBe(1644)
    expect(host.data.visibleMembers[0].visibleAttributes).toHaveLength(7)
    expect(host.data.memberSortOptions.some((item: { key: string }) => item.key === 'parry')).toBe(false)
    host.toggleMemberAttribute(tap({ key: 'parry' }))
    expect(host.data.memberAttributeCount).toBe(8)
    expect(saved.get('guild.memberAttributes.table')).toEqual(expect.arrayContaining(['parry']))
    expect(host.data.memberSortOptions.some((item: { key: string }) => item.key === 'parry')).toBe(true)
    host.toggleMemberSort(tap({ sortKey: 'parry' }))
    expect(host.data.memberSortField).toBe('parry')
    expect(host.data.visibleMembers[0]).toMatchObject({ id: 'a' })
    host.toggleMemberAttribute(tap({ key: 'parry' }))
    expect(host.data.memberSortField).toBe('latest_power')
    expect(host.data.memberSortDirection).toBe('desc')

    host.selectMemberView(tap({ view: 'list' }))
    expect(host.data.memberAttributeCount).toBe(5)
    expect(host.data.memberSortField).toBe('latest_power')
    const second = host.data.visibleMembers.find((member: { id: string }) => member.id === 'b')
    expect(second.visibleAttributes.find((item: { key: string }) => item.key === 'parry')).toMatchObject({ value: '—' })
    host.toggleMemberAttributePicker()
    host.closeMemberPopovers()
    expect(host.data.memberAttributesOpen).toBe(false)
  })
})

describe('inline role details and guild chart interactions', () => {
  it('keeps the host list, filters and visit when closing a member, and still opens guild rankings as guilds', () => {
    const routes: string[] = []
    const row = { regionId: 407, unionId: 'u', playerId: '9007199254740993123', isMemberBoard: true }
    for (const name of ['guild-detail/index', 'rankings/rankings', 'search/index']) {
      const host = detailHost(name, { __wx: { navigateTo: ({ url }: { url: string }) => routes.push(url) } })
      const members = [{ id: row.playerId, role_name: '天行' }]
      Object.assign(host, { _regionId: 407, _unionId: 'u', _pointsVisit: 'a'.repeat(24) })
      Object.assign(host.data, { members, rows: [row], visibleMembers: members, memberQuery: '天', memberSortDirection: 'asc' })
      if (name.startsWith('guild')) {
        host.openMember(tap({ member: members[0] }))
        expect(host.data.memberTarget).toBeNull()
        host.data.premiumAccess = true
        host.openMember(tap({ member: members[0] }))
        expect(host.data.memberTarget).toMatchObject({ visit: host._pointsVisit, member: members[0] })
      } else if (name.startsWith('rankings')) host.openDetail(tap({ row }))
      else host.openMember(tap({ row }))
      expect(host.data.memberTarget).toMatchObject({ regionId: 407, unionId: 'u', memberId: row.playerId })
      host.closeMember()
      expect(host.data.memberTarget).toBeNull()
      expect(host.data.visibleMembers).toBe(members)
      expect(host.data).toMatchObject({ memberQuery: '天', memberSortDirection: 'asc', rows: [row] })
    }
    expect(routes).toEqual([])
    const rankings = detailHost('rankings/rankings', { __wx: { navigateTo: ({ url }: { url: string }) => routes.push(url) } })
    rankings.openDetail(tap({ row: { ...row, isMemberBoard: false } }))
    expect(routes).toEqual(['/pages/guild-detail/index?regionId=407&unionId=u'])
  })

  it('ranks each guild by exact power first, leaving incomplete bonus pairs in place without refetching', () => {
    const host = detailHost('guild-detail/index', { '../../services/api': { get: () => { throw Error('unexpected reload') } } })
    const player = (role_name: string, latest_power: string, damage_buff = 1200) => ({
      role_name, latest_power, damage_buff, damage_reduction: 1100,
    })
    Object.assign(host.data, {
      premiumAccess: true, guild: { name: '青' },
      members: [player('第二', '9007199254740992'), player('第一', '9007199254740993', 0),
        player('三', '33'), player('四', '22'), player('五', '11'), player('六', '10'), player('无战力', '0')],
      comparison: { guild: { name: '白' }, members: [player('乙', '12'), player('甲', '19')] },
    })
    host.switchChart(tap({ mode: 'power' }))
    host.selectRankLimit(tap({ limit: 5 }))
    expect(host.data.rankChart.rows).toHaveLength(5)
    expect(host.data.rankChart.rows[0].details.map((entry: any) => entry.role)).toEqual(['第一', '甲'])
    host.switchChart(tap({ mode: 'bonus' }))
    const rows = host.data.rankChart.rows
    expect(rows[0].bars.map((entry: any) => entry.value)).toEqual([0, 0, 1200, 1100])
    expect(rows[1].details[0].role).toBe('第二')
    expect(rows[4].details[0].role).toBe('五')
    expect(rows[4].bars.map((entry: any) => entry.value)).toEqual([1200, 1100, 0, 0])
    host.selectRank(tap({ index: 4 }))
    expect(host.data.rankIndex).toBe(4)
    host.clearComparison()
    expect(host.data.rankChart.legend).toHaveLength(2)
    for (const limit of [10, 20, 30]) {
      host.selectRankLimit(tap({ limit }))
      expect(host.data.rankChart.rows).toHaveLength(6)
    }
    host.selectRankLimit(tap({ limit: 0 }))
    expect(host.data.rankChart).toBeNull()
  })

  it('keeps selection drafts separate, searches ranges and disambiguates the same guild ID in two regions', async () => {
    const api = { get: async () => ({ rows: [1, 2, 3].map(id => ({
      id, minSid: id * 100, maxSid: id * 100 + 99,
      alliances: [{ unionId: '9', name: '妖盟' + id, totalPower: String(id * 1000), allianceTag: id < 3 ? { name: '联盟' + id } : null }],
    })) }) }
    const host = detailHost('guild-detail/index', { '../../services/api': api })
    host.data.premiumAccess = true
    await host.openComparison()
    host.toggleComparisonAllianceFilter()
    host.onComparisonInput({ detail: { value: '150' } })
    expect(host.data.comparisonAllianceOptions.map((o: any) => o.name)).toEqual(['联盟1'])
    const key = host.data.comparisonAllianceOptions[0].key
    host.selectComparisonAlliance(tap({ alliance: key }))
    host.toggleComparisonAllianceFilter()
    expect(host.data.comparisonAlliances).toEqual([])
    host.toggleComparisonAllianceFilter()
    host.selectComparisonAlliance(tap({ alliance: key }))
    host.selectComparisonAlliance(tap({ alliance: 'none' }))
    host.confirmComparisonAlliances()
    expect(host.data.comparisonVisible.map((row: any) => row.key)).toEqual(['3:9', '1:9'])
    host.onComparisonInput({ detail: { value: '妖盟1' } })
    expect(host.data.comparisonVisible.map((row: any) => row.key)).toEqual(['1:9'])
  })
})
