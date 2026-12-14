// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { fetchOwnedCrossRegions, fetchLocalSearchProgressive } from '../localData/client'
import { PointsFeedback } from './PointsFeedback'

vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: { role: 'user', id: 17, personalPointsAvailable: true } }) }))

afterEach(() => {
  Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('only shows paid receipts; normal lists stay free and a search uses one explicit metered request', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true, value(this: HTMLDialogElement) { this.setAttribute('open', '') },
  })
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const request = vi.fn()
  vi.stubGlobal('fetch', request)
  const search = () => fetchOwnedCrossRegions({ query: '桃源' }, { visit: 'test-points-visit' })
  const charged = { 'X-Wendingtai-Points': 'charged', 'X-Wendingtai-Points-Remaining': '1' }
  try {
    await act(async () => root.render(<PointsFeedback />))
    request.mockResolvedValueOnce(new Response('{"rows":[]}'))
    await act(async () => { await fetchOwnedCrossRegions({ query: '桃源' }) })
    expect(request.mock.calls[0][0]).not.toContain('search=1')
    expect(host.textContent).toBe('')
    request.mockResolvedValueOnce(new Response('{"rows":[{}]}', { headers: charged }))
    await act(async () => { await search() })
    expect(request.mock.calls[1][0]).toContain('search=1')
    expect(request.mock.calls[1][1].headers['x-wendingtai-visit']).toBe('test-points-visit')
    expect(host.querySelector('dialog[open]')?.textContent).toContain('5 分钟')
    await act(async () => host.querySelector('button')!.click())
    request.mockResolvedValueOnce(new Response('{"rows":[{}]}'))
    await act(async () => { await search() })
    expect(host.textContent).toBe('')
    const stream = '{"type":"meta","q":"a","scope":"all","offset":0,"limit":50}\n{"type":"done"}\n'
    request.mockResolvedValueOnce(new Response(stream, { headers: { ...charged, 'content-type': 'application/x-ndjson' } }))
    await act(async () => { await fetchLocalSearchProgressive('a', 'all', 50, {}, 0, () => {}, new AbortController().signal, 'test-points-visit') })
    expect(host.querySelector('[role="status"]')?.textContent).toContain('仅剩 1 分')
    for (const ads of ['0', '3']) {
      request.mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'X-Wendingtai-Points': 'exhausted', 'X-Wendingtai-Points-Ads': ads } }))
      await act(async () => { await expect(search()).rejects.toMatchObject({ status: 429 }) })
      expect(host.querySelector('dialog[open]')?.textContent).toContain('积分已用完')
      expect(host.textContent?.includes('视频')).toBe(ads === '3')
      await act(async () => host.querySelector('button')!.click())
    }
    request.mockResolvedValueOnce(new Response('{}', { status: 429 }))
    await act(async () => { await expect(search()).rejects.toMatchObject({ status: 429 }) })
    expect(host.textContent).toBe('')
  } finally {
    await act(async () => root.unmount())
    host.remove()
  }
})
