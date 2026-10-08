import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  canDownloadGuixu, downloadGuixuWorkbook, fetchGuixuJob, fetchGuixuSummary,
  filterGuixuAccounts, startGuixuCollection, type GuixuJob,
} from './guixu'
import type { JiuyouAccountOption } from './types'

afterEach(() => vi.unstubAllGlobals())

describe('guixu admin client', () => {
  it('sends only source and selected pool id, or only the mumu source', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ok: true, jobId: 'fixture', status: 'queued' })))
    vi.stubGlobal('fetch', fetcher)
    await startGuixuCollection({ source: 'pool', accountId: 'fixture-account' })
    await startGuixuCollection({ source: 'mumu' })
    expect(fetcher.mock.calls.map(call => JSON.parse((call as unknown as [string, RequestInit])[1].body as string))).toEqual([
      { source: 'pool', accountId: 'fixture-account' }, { source: 'mumu' },
    ])
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1]).toMatchObject({ method: 'POST', credentials: 'include' })
  })

  it('supports cancellation and reports server errors without guessing success', async () => {
    const signal = new AbortController().signal
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ message: '已有任务' }), { status: 409 }))
    vi.stubGlobal('fetch', fetcher)
    await expect(fetchGuixuSummary(signal)).rejects.toThrow('已有任务')
    expect((fetcher.mock.calls[0] as unknown as [string, RequestInit])[1].signal).toBe(signal)
    await expect(fetchGuixuJob('a/b')).rejects.toThrow('已有任务')
    expect((fetcher.mock.calls[1] as unknown as [string, RequestInit])[0]).toBe('/local-admin/guixu/jobs/a%2Fb')
  })

  it('allows a download only after complete 16-alliance success and a verified workbook', () => {
    const job = { status: 'success', workbookReady: true, allianceCount: 16, collectedAllianceCount: 16 } as GuixuJob
    expect(canDownloadGuixu(job)).toBe(true)
    for (const patch of [{ status: 'running' }, { status: 'partial' }, { status: 'error' }, { workbookReady: false }, { allianceCount: 15 }, { collectedAllianceCount: 15 }]) {
      expect(canDownloadGuixu({ ...job, ...patch } as GuixuJob)).toBe(false)
    }
    expect(canDownloadGuixu(null)).toBe(false)
  })

  it('filters public account labels and mountains without credentials', () => {
    const rows = [{ accountId: 'a', label: '第一账号', mountainName: '青云山' }, { accountId: 'b', label: '第二账号', maskedAccount: 'ab***cd' }] as JiuyouAccountOption[]
    expect(filterGuixuAccounts(rows, '青云')).toEqual([rows[0]])
    expect(filterGuixuAccounts(rows, 'AB***')).toEqual([rows[1]])
  })

  it('downloads xlsx using the returned filename and releases the temporary URL', async () => {
    const click = vi.fn()
    const anchor = { href: '', download: '', click }
    vi.stubGlobal('document', { createElement: () => anchor })
    const originalCreate = URL.createObjectURL
    const originalRevoke = URL.revokeObjectURL
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:fixture')
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    try {
      vi.stubGlobal('fetch', vi.fn(async () => new Response('PK fixture', { headers: { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('归墟16妖盟.xlsx')}` } })))
      await downloadGuixuWorkbook('fixture')
      expect(anchor.download).toBe('归墟16妖盟.xlsx')
      expect(click).toHaveBeenCalledOnce()
      expect(revoke).toHaveBeenCalledWith('blob:fixture')
    } finally { create.mockRestore(); revoke.mockRestore(); URL.createObjectURL = originalCreate; URL.revokeObjectURL = originalRevoke }
  })
})
