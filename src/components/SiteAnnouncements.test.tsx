// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SiteAnnouncements } from './SiteAnnouncements'

const old = { id: 'old', title: '较早的公告', body: '<b>纯文本</b>\n第二行', publishedAt: '2026-12-01T02:00:00Z' }
const newer = { id: 'new', title: '较新的公告', body: '新内容', publishedAt: '2026-12-04T02:00:00Z' }
let host: HTMLDivElement
let root: Root | null
const request = vi.fn()

async function visit() {
  root = createRoot(host)
  await act(async () => root?.render(<SiteAnnouncements />))
}
async function leave() {
  await act(async () => root?.unmount())
  root = null
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', request)
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') },
  })
  localStorage.clear()
  request.mockReset()
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(async () => {
  await leave()
  host.remove()
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('site announcements', () => {
  it('opens without any auth provider, shows all notices in order, and only reopens for a new ID', async () => {
    request.mockResolvedValue({ ok: true, json: async () => ({ announcements: [old] }) })
    await visit()
    expect(request).toHaveBeenCalledWith('/api/announcements', expect.objectContaining({ credentials: 'omit' }))
    expect(host.querySelector('dialog[open]')?.textContent).toContain(old.title)
    expect(host.querySelector('article p')?.textContent).toBe(old.body)
    expect(host.querySelector('article b')).toBeNull()
    await act(async () => host.querySelector<HTMLButtonElement>('button')?.click())
    await leave()
    await visit()
    expect(host.querySelector('dialog')).toBeNull()
    await leave()
    request.mockResolvedValue({ ok: true, json: async () => ({ announcements: [old, newer] }) })
    await visit()
    expect([...host.querySelectorAll('dialog[open] article h3')].map(el => el.textContent)).toEqual([old.title, newer.title])
    expect(host.querySelector('dialog[open] header')?.textContent).toBe('网站公告')
    await act(async () => host.querySelector<HTMLButtonElement>('button')?.click())
    await leave()
    await visit()
    expect(host.querySelector('dialog')).toBeNull()
  })

  it('does not interrupt browsing when the server is unavailable', async () => {
    request.mockRejectedValue(new Error('offline'))
    await visit()
    expect(host.querySelector('dialog')).toBeNull()
  })
})
