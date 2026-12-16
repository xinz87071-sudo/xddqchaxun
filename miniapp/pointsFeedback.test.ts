import fs from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')
const component = './components/points-notice/points-notice'
const charged = { 'X-Wendingtai-Points': 'charged', 'x-wendingtai-points-remaining': '1' }
const exhausted = { 'x-wendingtai-points': 'exhausted', 'X-Wendingtai-Points-Ads': '4' }

function fixture() {
  let request: any, headers: any, chunk: any
  const show = vi.fn()
  const page = { selectComponent: vi.fn(() => ({ show })) }
  const storage = new Map<string, unknown>([['wendingtai_mini_token', 'test-token'], ['wendingtai_mini_identity', { identityId: 9 }]])
  const wx = {
    getStorageSync: (key: string) => storage.get(key), setStorageSync: (key: string, value: unknown) => storage.set(key, value),
    createRewardedVideoAd: vi.fn(), switchTab: vi.fn(),
    request: vi.fn((options: any) => {
      request = options
      return { abort() {}, onHeadersReceived(fn: any) { headers = fn }, onChunkReceived(fn: any) { chunk = fn } }
    }),
  }
  const context = { wx, module: { exports: {} as any }, require: () => ({ API_BASE_URL: 'https://fixture.invalid' }), getCurrentPages: () => [page] }
  vm.runInNewContext(read('./services/api.js'), context)
  return { api: context.module.exports, wx, storage, show, request: () => request, header: (h: any) => headers(h), chunk: (data: string) => chunk({ data }) }
}

it('renders receipts only for a paid response and keeps ordinary failures and stale responses silent', async () => {
  const f = fixture()
  for (const header of [charged, {}, { 'x-wendingtai-points': 'charged' }]) {
    const result = f.api.get('/api/mini/data/rankings', { visit: 'a' })
    f.request().success({ statusCode: 200, header, data: { rows: [] } })
    await result
  }
  expect(f.show).toHaveBeenCalledWith({ kind: 'charged', remaining: 1 })
  const limited = f.api.get('/api/mini/data/rankings', { visit: 'b' })
  f.request().success({ statusCode: 429, data: { error: 'rate_limited' } })
  await expect(limited).rejects.toBeDefined()
  const late = f.api.get('/api/mini/data/rankings', { visit: 'c' })
  f.storage.set('wendingtai_mini_token', 'changed')
  f.request().success({ statusCode: 200, header: charged, data: {} })
  await late
  expect(f.show).toHaveBeenCalledTimes(1)
})

it('reads progressive response headers once and tells exhaustion apart from rate limits', async () => {
  const f = fixture()
  const active = f.api.getProgressiveSearch('/api/mini/data/search?q=a&stream=1', { visit: 'a' })
  f.header({ statusCode: 200, header: { ...charged, 'Content-Type': 'application/x-ndjson' } })
  f.chunk('{"type":"meta","q":"a","scope":"all","offset":0,"limit":50}\n{"type":"done"}\n')
  f.request().success({ statusCode: 200, data: '' })
  await active.promise
  expect(f.show).toHaveBeenCalledTimes(1)
  const blocked = f.api.getProgressiveSearch('/api/mini/data/search?q=b&stream=1', { visit: 'b' })
  f.header({ statusCode: 429, header: exhausted })
  await expect(blocked.promise).rejects.toMatchObject({ response: { data: { error: 'personal_points_exhausted' } } })
  expect(f.show).toHaveBeenLastCalledWith({ kind: 'exhausted', ads: 4 })
  const unavailable = f.api.get('/api/mini/data/rankings', { visit: 'c' })
  f.request().success({ statusCode: 429, data: { error: 'personal_points_exhausted' } })
  await expect(unavailable).rejects.toBeDefined()
  expect(f.show).toHaveBeenLastCalledWith({ kind: 'exhausted', ads: 0 })
  expect(f.api.pointsError({ response: { data: { error: 'personal_points_exhausted' } } })).not.toContain('视频')
})

it('registers the notice everywhere points can be spent and shows rules just once per account', () => {
  expect(JSON.parse(read('./app.json')).usingComponents['points-notice']).toBe(component.slice(1))
  for (const name of ['rankings/rankings', 'cross/index', 'search/index', 'jiuyou/index', 'guild-detail/index', 'guild-trends/index', 'member-detail/index', 'player-compare/index']) {
    expect(read(`./pages/${name}.wxml`)).toContain('<points-notice id="points-notice"')
  }
  const { wx, storage } = fixture()
  let def: any
  vm.runInNewContext(read(component + '.js'), { wx, Component: (value: any) => { def = value }, setTimeout, clearTimeout })
  const ui = { ...def.methods, data: def.data, setData: (patch: object) => Object.assign(ui.data, patch) }
  ui.show({ kind: 'charged', remaining: 2 })
  expect(ui.data.mode).toBe('rules')
  ui.close()
  ui.show({ kind: 'charged', remaining: 1 })
  expect(ui.data).toMatchObject({ mode: 'toast', remaining: 1 })
  ui.show({ kind: 'exhausted', ads: 0 })
  expect(ui.data).toMatchObject({ mode: 'exhausted', ads: 0 })
  ui.show({ kind: 'exhausted', ads: 3 })
  expect(ui.data.ads).toBe(3)
  ui.openRewards()
  expect(wx.switchTab).toHaveBeenCalledWith({ url: '/pages/profile/index' })
  storage.set('wendingtai_mini_identity', { identityId: 10 })
  ui.show({ kind: 'charged', remaining: 0 })
  expect(ui.data.mode).toBe('rules')
  expect(read(component + '.wxml')).toContain('5 分钟')
  expect(read('./pages/profile/index.wxml')).toContain('每天 3 分提升至 5 分')
})
