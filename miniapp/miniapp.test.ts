import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.dirname(fileURLToPath(import.meta.url))

function read(relative: string) {
  return fs.readFileSync(path.join(root, relative), 'utf8')
}

describe('miniapp project', () => {
  it('declares the independent page entrypoints and native bottom tab navigation', () => {
    const app = JSON.parse(read('app.json')) as {
      pages: string[]
      tabBar?: { position?: string; list?: Array<{ pagePath: string; text: string }> }
    }
    expect(app.pages).toEqual(expect.arrayContaining([
      'pages/index/index',
      'pages/rankings/rankings',
      'pages/cross/index',
      'pages/jiuyou/index',
      'pages/search/index',
      'pages/profile/index',
      'pages/binding/binding',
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
  })

  it('switches between tab pages through the native mini program navigation', () => {
    const home = read('pages/index/index.js')
    expect(home).toContain("wx.switchTab({ url: '/pages/rankings/rankings' })")
    expect(home).toContain("wx.switchTab({ url: '/pages/cross/index' })")
    expect(home).toContain("wx.switchTab({ url: '/pages/jiuyou/index' })")
    expect(home).toContain("wx.navigateTo({ url: '/pages/search/index' })")
  })

  it('adapts the website home structure instead of using a separate visitor-card layout', () => {
    const home = read('pages/index/index.wxml')
    const script = read('pages/index/index.js')
    expect(home).toContain('仙途漫漫 · 战力问鼎')
    expect(home).toContain('三千山河入眼底，一缕金光问谁雄')
    expect(home).toContain('home-data-summary')
    expect(home).toContain('feature-grid')
    expect(home).toContain('妖盟战力 · 十强')
    expect(script).toContain("api.get('/local-data/status')")
    expect(home).toContain('src="/assets/hero-poster-mobile.webp"')
    expect(fs.existsSync(path.join(root, 'assets', 'hero-poster-mobile.webp'))).toBe(true)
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
    expect(rankings).toContain('board=alliance_power')
    expect(api).toContain('response.statusCode === 401')
    expect(api).not.toContain('response.statusCode === 401 || response.statusCode === 403')
    expect(api).toContain("wx.removeStorageSync('wendingtai_mini_identity')")
  })

  it('maps the website light theme into the miniapp home shell', () => {
    const styles = read('app.wxss')
    expect(styles).toContain('--bg: #f3f6f7')
    expect(styles).toContain('--bg-s1: #ffffff')
    expect(styles).toContain('--primary: #246b63')
    expect(styles).toContain('--accent: #a9680d')
    expect(styles).toContain('.surface')
    expect(styles).toContain('.button-primary')
    expect(styles).toContain('padding: 28rpx 28rpx 52rpx')
  })

  it('connects member-only pages to the website local-data APIs and keeps profile read-only', () => {
    const cross = read('pages/cross/index.js')
    const jiuyou = read('pages/jiuyou/index.js')
    const search = read('pages/search/index.js')
    const profile = read('pages/profile/index.js')
    expect(cross).toContain("/local-data/cross/regions?limit=100")
    expect(jiuyou).toContain("api.get('/local-data/jiuyou')")
    expect(search).toContain('/local-data/search?q=')
    expect(cross).toContain('status === 403')
    expect(jiuyou).toContain('status === 403')
    expect(search).toContain('status === 403')
    expect(profile).toContain('identity?.siteUser')
    expect(profile).toContain("wx.navigateTo({ url: '/pages/binding/binding' })")
    expect(profile).not.toContain('changePassword')
  })
})
