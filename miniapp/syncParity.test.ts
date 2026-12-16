import fs from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')

function load(route: string, deps: Record<string, unknown>, wx = {}) {
  let p: any
  vm.runInNewContext(read(`./pages/${route}/index.js`), {
    wx, require: (name: string) => deps[name.split('/').at(-1)!] || {},
    Page: (value: any) => { p = value },
  })
  p.setData = (update: object, done?: () => void) => { Object.assign(p.data, update); done?.() }
  return p
}

it('only marks announcements read after acknowledgement and defers behind other dialogs', async () => {
  const get = vi.fn().mockResolvedValue({ announcements: [{ id: 'notice-1', title: '更新', body: '正文', publishedAt: '2026-12-10T00:00:00Z' }] })
  const storage = new Map()
  const p = load('index', { api: { get } }, {
    getStorageSync: (key: string) => storage.get(key),
    setStorageSync: (key: string, value: unknown) => storage.set(key, value),
  })
  p.data.discoveryOpen = true
  await p.loadAnnouncements()
  expect(get).toHaveBeenCalledWith('/api/announcements', { anonymous: true })
  expect(p.data.announcements).toHaveLength(1)
  expect(read('./pages/index/index.wxml')).toContain('announcements.length && !discoveryOpen && !membershipOpen')
  expect(storage.size).toBe(0)
  p.data.discoveryOpen = false
  p.acknowledgeAnnouncements()
  expect(p.data.announcements).toEqual([])
  await p.loadAnnouncements()
  expect(p.data.announcements).toEqual([])
})

it('keeps the homepage announcement entry available after reading the notice', async () => {
  const item = { id: 'notice-1', title: '更新', body: '需要保留完整的公告正文' }
  const get = vi.fn().mockResolvedValue({ announcements: [item] })
  const storage = new Map()
  const p = load('index', { api: { get } }, {
    getStorageSync: (key: string) => storage.get(key),
    setStorageSync: (key: string, value: unknown) => storage.set(key, value),
  })
  await p.loadAnnouncements()
  p.acknowledgeAnnouncements()
  await p.loadAnnouncements()
  expect(p.data.announcements).toEqual([])
  expect(p.data.hasAnnouncements).toBe(true)
  p.openAnnouncements()
  expect(p.data.announcements).toEqual([{ ...item, day: '' }])
  expect(get).toHaveBeenCalledTimes(2)
  const view = read('./pages/index/index.wxml')
  expect(view).toMatch(/<button[^>]*class="home-announcement-entry"[^>]*bindtap="openAnnouncements"/)
  expect(view).toMatch(/<button[^>]*class="home-announcement__acknowledge"[^>]*bindtap="acknowledgeAnnouncements"/)
})

it.each([[58, 58], [1000, 204]])('sizes announcement content of %ipx to a scroll area of %ipx', (content, expected) => {
  const p = load('index', {}, {
    getWindowInfo: () => ({ windowHeight: 600 }),
    createSelectorQuery: () => ({
      select: () => ({ boundingClientRect: (done: (rect: { height: number }) => void) => done({ height: content }) }),
      exec() {},
    }),
  })
  p.data.announcements = [{ id: 'notice-1' }]
  p.measureAnnouncements()
  expect(p.data.announcementScrollHeight).toBe(expected)
})

it('formats both supreme lines with the actual snapshot date and skips incomplete estimates', async () => {
  const source = { asOfDay: '2026-12-09', dailyFallback: { requestedDay: '2026-12-10' },
    today: { status: 'estimated', power: '10000' },
    nextMonth: { status: 'estimated', power: '20000', targetDate: '2027-01-01' } }
  const get = vi.fn().mockResolvedValue(source)
  const p = load('guild-detail', { api: { get }, format: { formatPower: (v: string) => v } })
  p._regionId = 1
  p._unionId = '3100019999'
  p.data.premiumAccess = true
  await p.loadSupremeLines()
  expect(get).toHaveBeenCalledWith('/api/mini/data/guild/supreme-lines?regionId=1&unionId=3100019999')
  expect(p.data.supremeLines).toMatchObject({ todayLabel: '昨日至尊线', nextLabel: '1月1日预测', fallbackDay: '2026-12-09' })
  get.mockResolvedValueOnce({ ...source, nextMonth: null })
  await p.loadSupremeLines()
  expect(p.data.supremeLines).toBeNull()
})

it('pages through only the current account history and clears password inputs after success', async () => {
  const get = vi.fn().mockResolvedValueOnce({ allianceName: '本盟', rows: [{ id: 2, operation: 'renew', unit: 'day', duration: 7 }], nextBeforeId: 2 })
    .mockResolvedValueOnce({ allianceName: '本盟', rows: [{ id: 1, operation: 'open', unit: 'month', duration: 1 }], nextBeforeId: null })
  const post = vi.fn().mockResolvedValue({ ok: true })
  const p = load('profile', { api: { get, post } })
  p.data.identity = { bound: true }
  p.data.user = { id: 1 }
  await p.toggleMembershipHistory()
  await p.loadMoreMembershipHistory()
  expect(get.mock.calls).toEqual([['/api/mini/account/membership-history'], ['/api/mini/account/membership-history?beforeId=2']])
  expect(p.data.historyRows.map((row: any) => row.id)).toEqual([2, 1])
  p.openPassword()
  p.setData({ currentPassword: 'oldPassword123', newPassword: 'newPassword123', confirmPassword: 'newPassword123' })
  await p.submitPassword()
  expect(post).toHaveBeenCalledWith('/api/mini/account/password', { currentPassword: 'oldPassword123', newPassword: 'newPassword123' })
  expect(p.data).toMatchObject({ currentPassword: '', newPassword: '', confirmPassword: '', passwordOpen: false })
})
