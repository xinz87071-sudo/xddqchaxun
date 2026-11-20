// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AdminLatestPowerPanel, LatestPowerJobCard } from './AdminLatestPowerPanel'
import type { LatestPowerJob } from '../../shared/latestPower'

const job: LatestPowerJob = { id: 'fixture', status: 'partial', createdAt: '2026-11-06T00:00:00Z', updatedAt: '2026-11-06T00:00:00Z',
  minSid: 1, maxSid: 16, concurrency: 8, total: 10, completed: 10, succeeded: 8, failed: 2, csvReady: true }
const runningJob: LatestPowerJob = { ...job, status: 'running', total: 253, completed: 0, succeeded: 0, failed: 0, csvReady: false }
const activity = { stage: 'connecting', updatedAt: '2026-11-20T05:20:31Z', round: 2, roundTotal: 4,
  retryPending: 253, failures: { connect: 2, loginTimeout: 3, loginRejected: 4, other: 5 } } as const
function renderJobCard(fixture: LatestPowerJob) {
  const view = document.createElement('div')
  view.innerHTML = renderToStaticMarkup(<LatestPowerJobCard job={fixture} onDownload={() => {}} />)
  return view
}

afterEach(() => { vi.unstubAllGlobals() })
describe('latest power management UI', () => {
  it('removes the requested explanations and keeps a default concurrency control with start initially disabled', () => {
    const html = renderToStaticMarkup(<AdminLatestPowerPanel />)
    expect(html).toContain('最新战力下载')
    expect(html).not.toContain('现有 JSON')
    expect(html).not.toContain('按山头范围，查询当前网站')
    expect(html).not.toContain('与跨服页口径一致')
    expect(html).not.toContain('当前范围共')
    expect(html).not.toContain('查看目标预览')
    expect(html).toContain('并发数')
    expect(html).toContain('value="8"')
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
  it('shows an interrupted batch separately from completed failures and still permits CSV download', () => {
    const interrupted: LatestPowerJob = { ...job, status: 'error', error: 'interrupted', total: 2276,
      completed: 0, succeeded: 0, failed: 0, unfinished: 2276 }
    const html = renderToStaticMarkup(<LatestPowerJobCard job={interrupted} onDownload={() => {}} />)
    expect(html).toMatch(/已处理 .*?0.*?2276/)
    expect(html).toContain('未完成 2276')
    expect(html).not.toContain('未完成的妖盟已记录为失败')
    expect(html).not.toContain('disabled=""')
  })
  it('shows retry activity without counting pending targets or attempts as completed targets', () => {
    const view = renderJobCard({ ...runningJob, activity })
    expect(view.querySelector('[role="status"]')?.textContent).toContain('已处理 0/253 · 成功 0 · 失败 0')
    expect(view.querySelector('progress')?.value).toBe(0)
    expect(view.querySelector('progress')?.max).toBe(253)
    expect(view.querySelector('button')?.disabled).toBe(true)
    expect(view.textContent).toContain('当前阶段：连接与登录')
    expect(view.textContent).toContain('轮次：2/4')
    expect(view.textContent).toContain('待重试：253 个目标')
    expect(view.textContent).toContain('采集进程最近上报：')
    expect(view.querySelector('time')?.dateTime).toBe('2026-11-20T05:20:31Z')
    expect(view.querySelector('time')?.textContent).toContain(':31')
    expect(view.textContent).toContain('失败尝试（按次数）')
    expect(view.textContent).toContain('连接失败 2 次')
    expect(view.textContent).toContain('登录响应超时 3 次')
    expect(view.textContent).toContain('登录被拒绝 4 次')
    expect(view.textContent).toContain('其他失败 5 次')
  })
  it.each([
    ['loading_accounts', '读取采集账号'],
    ['querying', '查询战力'],
    ['finishing', '汇总结果'],
  ] as const)('shows the %s stage without inventing a round or failed attempt when not reported', (stage, title) => {
    const view = renderJobCard({ ...runningJob, activity: { ...activity, stage, round: 0, retryPending: 0,
      failures: { connect: 0, loginTimeout: 0, loginRejected: 0, other: 0 } } })
    expect(view.textContent).toContain(`当前阶段：${title}`)
    expect(view.textContent).not.toContain('轮次')
    expect(view.textContent).not.toContain('失败尝试')
  })
  it('reports missing running activity without guessing a current stage', () => {
    const view = renderJobCard(runningJob)
    expect(view.textContent).toContain('暂无阶段和重试进度信息')
    expect(view.textContent).not.toContain('当前阶段')
    expect(view.textContent).not.toContain('待重试')
  })
  it('retains observed failures for a terminal job without showing stale running activity', () => {
    const view = renderJobCard({ ...job, activity, loginFailedTargets: 2 })
    expect(view.textContent).toContain('登录响应超时 3 次')
    expect(view.textContent).toContain('归类为登录失败的目标：2 个')
    expect(view.textContent).not.toContain('当前阶段')
    expect(view.textContent).not.toContain('轮次')
    expect(view.textContent).not.toContain('待重试')
    expect(view.querySelector('progress')).toBeNull()
    expect(view.querySelector('button')?.disabled).toBe(false)
  })
  it('shows a legacy login-failed target count without implying an attempt count or specific reason', () => {
    const view = renderJobCard({ ...job, loginFailedTargets: 2 })
    expect(view.textContent).toContain('归类为登录失败的目标：2 个')
    expect(view.textContent).not.toContain('失败尝试')
    expect(view.textContent).not.toContain('登录被拒绝')
    expect(view.textContent).not.toContain('登录响应超时')
  })
  it('loads context and preview without POST; a double click starts only once', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const requests: Array<{ url: string; method: string; body?: unknown }> = []
    let resolvePost!: (value: Response) => void
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET'; requests.push({ url: String(url), method, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (method === 'POST') return new Promise<Response>(resolve => { resolvePost = resolve })
      return Response.json(String(url).includes('/preview') ? { total: 2, targets: [] } : { mountains: { minSid: 1, maxSid: 32, names: ['示例山'] }, jobs: [] })
    }))
    const container = document.createElement('div'); document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => { root.render(<AdminLatestPowerPanel />); await new Promise(resolve => setTimeout(resolve, 20)) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
      expect(container.textContent).not.toContain('2 个妖盟')
      expect(container.querySelector('details')).toBeNull()
      expect(container.querySelector('input[aria-label="并发数"]')).not.toBeNull()
      expect(requests.every(row => row.method === 'GET')).toBe(true)
      const start = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('获取最新战力'))!
      await act(async () => { start.click(); start.click() })
      expect(requests.filter(row => row.method === 'POST')).toHaveLength(1)
      expect(requests.find(row => row.method === 'POST')?.body).toEqual({ minSid: 1, maxSid: 32, concurrency: 8 })
      await act(async () => { resolvePost(Response.json({ job: { ...job, status: 'success' } })); await new Promise(resolve => setTimeout(resolve, 10)) })
    } finally { await act(async () => root.unmount()); container.remove() }
  })
  it('submits user-selected concurrency above eight and prevents starting with invalid values', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') { bodies.push(JSON.parse(String(init.body))); return Response.json({ job: { ...job, status: 'success', concurrency: 12 } }) }
      return Response.json(String(url).includes('/preview') ? { total: 2, targets: [{ unionId: '3110010001', unionName: '不显示的目标', serverId: 311001 }] }
        : { mountains: { minSid: 1, maxSid: 32, names: [] }, jobs: [] })
    }))
    const container = document.createElement('div'); document.body.append(container)
    const root = createRoot(container)
    try {
      await act(async () => { root.render(<AdminLatestPowerPanel />); await new Promise(resolve => setTimeout(resolve, 20)) })
      await act(async () => { await new Promise(resolve => setTimeout(resolve, 250)) })
      const input = container.querySelector<HTMLInputElement>('input[aria-label="并发数"]')!
      const start = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('获取最新战力'))!
      const change = async (value: string) => act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      expect(container.textContent).not.toContain('不显示的目标')
      for (const invalid of ['', '0', '-1', '1.5', '9007199254740992']) {
        await change(invalid)
        expect(start.disabled).toBe(true)
        await act(async () => start.click())
        expect(bodies).toEqual([])
      }
      await change('12')
      expect(start.disabled).toBe(false)
      await act(async () => { start.click(); await new Promise(resolve => setTimeout(resolve, 10)) })
      expect(bodies).toEqual([{ minSid: 1, maxSid: 32, concurrency: 12 }])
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
