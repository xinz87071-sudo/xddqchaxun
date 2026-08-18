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
      'pages/binding/binding',
    ]))
    expect(fs.existsSync(path.join(root, 'project.config.json'))).toBe(true)
    expect(app.tabBar).toMatchObject({ position: 'bottom' })
    expect(app.tabBar?.list).toEqual([
      { pagePath: 'pages/index/index', text: '首页' },
      { pagePath: 'pages/rankings/rankings', text: '排行榜' },
      { pagePath: 'pages/binding/binding', text: '绑定' },
    ])
  })

  it('switches between tab pages through the native mini program navigation', () => {
    const home = read('pages/index/index.js')
    expect(home).toContain("wx.switchTab({ url: '/pages/rankings/rankings' })")
    expect(home).toContain("wx.switchTab({ url: '/pages/binding/binding' })")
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

  it('uses the public alliance power board and clears expired bearer credentials', () => {
    const api = read('services/api.js')
    const home = read('pages/index/index.js')
    const rankings = read('pages/rankings/rankings.js')
    expect(home).toContain('board=alliance_power')
    expect(rankings).toContain('board=alliance_power')
    expect(api).toContain("response.statusCode === 401 || response.statusCode === 403")
    expect(api).toContain("wx.removeStorageSync('wendingtai_mini_identity')")
  })

  it('maps website colors into the unified miniapp theme', () => {
    const styles = read('app.wxss')
    expect(styles).toContain('--bg: #0c0e14')
    expect(styles).toContain('--bg-s1: #131722')
    expect(styles).toContain('--primary: #6c8cff')
    expect(styles).toContain('--accent: #f0b429')
    expect(styles).toContain('.surface')
    expect(styles).toContain('.button-primary')
    expect(styles).toContain('padding: 28rpx 28rpx 48rpx')
  })
})
