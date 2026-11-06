// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AdminLatestPowerPanel, LatestPowerJobCard } from './AdminLatestPowerPanel'
import type { LatestPowerJob } from '../../shared/latestPower'

const job: LatestPowerJob = { id: 'fixture', status: 'partial', createdAt: '2026-11-06T00:00:00Z', updatedAt: '2026-11-06T00:00:00Z',
  minSid: 1, maxSid: 16, total: 10, completed: 10, succeeded: 8, failed: 2, csvReady: true }
afterEach(() => { vi.unstubAllGlobals() })
describe('latest power management UI', () => {
  it('describes the existing JSON-only read and disables start until a preview is ready', () => {
    const html = renderToStaticMarkup(<AdminLatestPowerPanel />)
    expect(html).toContain('最新战力下载')
    expect(html).toContain('现有 JSON')
    expect(html).toContain('不会自动刷新')
    expect(html).toContain('disabled=""')
  })
  it('allows partial CSV downloads with explicit failed counts, not a false full-success label', () => {
    const html = renderToStaticMarkup(<LatestPowerJobCard job={job} onDownload={() => {}} />)
    expect(html).toContain('部分成功')
    expect(html).toContain('成功 8')
    expect(html).toContain('失败 2')
    expect(html).not.toContain('disabled=""')
    expect(renderToStaticMarkup(<LatestPowerJobCard job={{ ...job, status: 'running', csvReady: false }} onDownload={() => {}} />)).toContain('disabled=""')
  })
  it('loads context and preview without POST; a double click starts only once', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const requests: Array<{ url: string; method: string }> = []
    let resolvePost!: (value: Response) => void
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'; requests.push({ url: String(url), method })
      if (method === 'POST') return new Promise<Response>(resolve => { resolvePost = resolve })
      return Response.json(String(url).includes('/preview') ? { total: 2, targets: [] } : { mountains: { minSid: 1, maxSid: 32, names: ['示例山'] }, jobs: [] })
    }))
    const container = document.createElement('div'); document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => { root.render(<AdminLatestPowerPanel />); await new Promise(resolve => setTimeout(resolve, 20)) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
      expect(container.textContent).toContain('2 个妖盟')
      expect(requests.every(row => row.method === 'GET')).toBe(true)
      const start = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('获取最新战力'))!
      await act(async () => { start.click(); start.click() })
      expect(requests.filter(row => row.method === 'POST')).toHaveLength(1)
      await act(async () => { resolvePost(Response.json({ job: { ...job, status: 'success' } })); await new Promise(resolve => setTimeout(resolve, 10)) })
    } finally { await act(async () => root.unmount()); container.remove() }
  })
  it('does not let a pre-start context refresh overwrite the newly created running task', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const context = { mountains: { minSid: 1, maxSid: 32, names: [] }, jobs: [] }
    const running = { ...job, status: 'running', completed: 0, csvReady: false }
    let contextCalls = 0, resolveContext!: (value: Response) => void
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return Response.json({ job: running })
      if (String(url).includes('/preview')) return Response.json({ total: 2, targets: [] })
      if (String(url).includes('/jobs/')) return Response.json({ job: running })
      if (++contextCalls === 2) return new Promise<Response>(resolve => { resolveContext = resolve })
      return Response.json(context)
    }))
    const container = document.createElement('div'); document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => { root.render(<AdminLatestPowerPanel />); await new Promise(resolve => setTimeout(resolve, 20)) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
      const button = (text: string) => [...container.querySelectorAll('button')].find(item => item.textContent?.includes(text))!
      await act(async () => { button('刷新任务').click() })
      await act(async () => { button('获取最新战力').click(); await new Promise(resolve => setTimeout(resolve, 20)) })
      await act(async () => { resolveContext(Response.json(context)); await new Promise(resolve => setTimeout(resolve, 20)) })
      expect(container.textContent).toContain('已有战力任务执行中')
    } finally { await act(async () => root.unmount()); container.remove() }
  })
})
