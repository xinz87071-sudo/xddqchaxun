import { afterEach, describe, expect, it, vi } from 'vitest'
import { downloadJiuyouCaptureJson } from './client'

afterEach(() => vi.unstubAllGlobals())
function fixture(response: Response) {
  const anchor = { href: '', download: '', click: vi.fn() }
  const create = vi.fn(() => 'blob:capture-json'), revoke = vi.fn()
  vi.stubGlobal('document', { createElement: () => anchor })
  vi.stubGlobal('URL', { createObjectURL: create, revokeObjectURL: revoke })
  const fetch = vi.fn(async () => response); vi.stubGlobal('fetch', fetch)
  return { anchor, create, revoke, fetch }
}
describe('download whole Jiuyou capture JSON', () => {
  it.each(['original', 'stored'] as const)('downloads %s bytes using the record ID and server filename', async source => {
    const filename = `问鼎台-九幽分组-2026-10-第1周-第8战区下半区-${source}.json`
    const dom = fixture(new Response('{"capture":{"groups":[{},{}]}}', { headers: {
      'Content-Type': 'application/json', 'X-Jiuyou-Export-Source': source,
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
    } }))
    expect(await downloadJiuyouCaptureJson('capture/id')).toBe(source)
    expect(dom.fetch).toHaveBeenCalledExactlyOnceWith('/local-admin/jiuyou/captures/capture%2Fid/export', {
      credentials: 'include', headers: { Accept: 'application/json' },
    })
    expect(dom.anchor.download).toBe(filename)
    expect(dom.anchor.click).toHaveBeenCalledOnce()
    expect(dom.revoke).toHaveBeenCalledWith('blob:capture-json')
  })

  it('reports HTTP errors without downloading an error JSON as a capture', async () => {
    const dom = fixture(new Response('{"message":"需要管理员权限"}', { status: 403 }))
    await expect(downloadJiuyouCaptureJson('id')).rejects.toThrow('需要管理员权限')
    expect(dom.create).not.toHaveBeenCalled()
  })

  it('rejects a successful HTML fallback instead of saving a fake JSON file', async () => {
    const dom = fixture(new Response('<html>not export</html>', { headers: { 'Content-Type': 'text/html' } }))
    await expect(downloadJiuyouCaptureJson('id')).rejects.toThrow()
    expect(dom.create).not.toHaveBeenCalled()
  })
})
