// @vitest-environment jsdom
import { Blob as NodeBlob } from 'node:buffer'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ATTRIBUTES, createView, makeSnapshot } from './model'
import { downloadBlob, downloadComparisonPng } from './export'
import { player } from './testSupport'

class ControlledImage {
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  src = ''
  constructor() { images.push(this) }
}
const images: ControlledImage[] = []
let blobs: Blob[], downloads: { href: string; name: string }[]
let createUrl: ReturnType<typeof vi.fn>, revokeUrl: ReturnType<typeof vi.fn>
let scale: ReturnType<typeof vi.fn>, draw: ReturnType<typeof vi.fn>
const view = () => createView([player(), { ...player({ playerId: 'b', name: '道友乙' }), colorIndex: 1 }], [...ATTRIBUTES], '全部属性')

beforeEach(() => {
  vi.useFakeTimers(); images.length = 0; blobs = []; downloads = []
  createUrl = vi.fn((blob: Blob) => { blobs.push(blob); return `blob:comparison-${blobs.length}` })
  revokeUrl = vi.fn(); scale = vi.fn(); draw = vi.fn()
  vi.stubGlobal('URL', { createObjectURL: createUrl, revokeObjectURL: revokeUrl })
  vi.stubGlobal('Blob', NodeBlob); vi.stubGlobal('Image', ControlledImage)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ scale, drawImage: draw } as unknown as CanvasRenderingContext2D)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback, type) => callback(new Blob(['test-encoding'], { type })))
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push({ href: this.href, name: this.download }) })
})
afterEach(() => {
  vi.runOnlyPendingTimers(); vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals()
})

describe('native PNG export orchestration (browser image/canvas mocked)', () => {
  it('keeps the common-attribute report at 2x resolution', async () => {
    const data = view()
    const short = createView(data.stats.players, ATTRIBUTES.slice(0, 10), '常用属性')
    const card = downloadComparisonPng(short)
    images[0].onload!()
    await card
    expect(scale).toHaveBeenCalledWith(2, 2)
  })

  it('freezes the full report, stays within mobile canvas limits and cleans both object URLs and the anchor', async () => {
    const data = view(), card = downloadComparisonPng(data)
    data.stats.players[0].name = '修改后的名字'
    expect(await blobs[0].text()).toContain('道友甲')
    expect(await blobs[0].text()).not.toContain('修改后的名字')
    expect(blobs[0].type).toBe('image/svg+xml;charset=utf-8')
    images[0].onload!(); await card
    expect(scale).toHaveBeenCalledWith(1, 1)
    // 54 项属性：192 + 110 + 54 × 62 + 112 = 3762
    expect(draw).toHaveBeenCalledWith(images[0], 0, 0, 1280, 3762)
    expect(HTMLCanvasElement.prototype.toBlob).toHaveBeenCalledWith(expect.any(Function), 'image/png')
    const canvas = vi.mocked(HTMLCanvasElement.prototype.toBlob).mock.instances[0] as HTMLCanvasElement
    expect(canvas.width).toBe(1280); expect(canvas.height).toBe(3762)
    expect(downloads).toEqual([{ href: 'blob:comparison-2', name: '玩家属性对比.png' }])
    expect(document.querySelector('a[download]')).toBeNull()
    expect(revokeUrl).toHaveBeenCalledWith('blob:comparison-1')
    expect(images[0].onload).toBeNull(); expect(images[0].onerror).toBeNull()
    await vi.advanceTimersByTimeAsync(1500)
    expect(revokeUrl).toHaveBeenCalledWith('blob:comparison-2')
    expect(createUrl).toHaveBeenCalledTimes(2)
  })
  it('uses a history-specific filename and the same explicit A/B report', async () => {
    const history = createView([], [...ATTRIBUTES], '全部属性', { base: makeSnapshot(player()), target: makeSnapshot(player({ damageBuff: '12751' })) })
    const result = downloadComparisonPng(history); images[0].onload!(); await result
    expect(downloads[0].name).toBe('玩家属性对比_历史.png')
    expect(await blobs[0].text()).toContain('+10 个百分点')
  })
  it('does not attempt a file when the report is incomplete', async () => {
    await expect(downloadComparisonPng(createView([player()], [...ATTRIBUTES], '全部属性'))).rejects.toThrow('请先选择')
    await expect(downloadComparisonPng(createView(view().stats.players, [], '关注项'))).rejects.toThrow('请先选择')
    expect(createUrl).not.toHaveBeenCalled()
  })
  it('fails once on image decode failure, without retries or a bogus PNG', async () => {
    const result = downloadComparisonPng(view()), assertion = expect(result).rejects.toThrow('无法解码')
    images[0].onerror!(); await assertion
    expect(images).toHaveLength(1); expect(downloads).toEqual([])
    expect(revokeUrl).toHaveBeenCalledWith('blob:comparison-1')
    expect(HTMLCanvasElement.prototype.toBlob).not.toHaveBeenCalled()
  })
  it('times out a stalled image and releases its handlers and URL', async () => {
    const result = downloadComparisonPng(view()), assertion = expect(result).rejects.toThrow('图片加载超时')
    await vi.advanceTimersByTimeAsync(15_000); await assertion
    expect(downloads).toEqual([]); expect(images[0].onload).toBeNull()
    expect(revokeUrl).toHaveBeenCalledWith('blob:comparison-1')
  })
  it('fails honestly when Canvas is unavailable', async () => {
    vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValue(null)
    const result = downloadComparisonPng(view()), assertion = expect(result).rejects.toThrow('不支持 Canvas')
    images[0].onload!(); await assertion; expect(downloads).toEqual([])
  })
  it.each([null, 'image/jpeg'])('rejects a null or wrong-format encoder result (%s)', async (type) => {
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation((callback) => callback(type ? new Blob(['not-png'], { type }) : null))
    const result = downloadComparisonPng(view()), assertion = expect(result).rejects.toThrow('未能生成 PNG')
    images[0].onload!(); await assertion
    expect(downloads).toEqual([]); expect(revokeUrl).toHaveBeenCalledTimes(1)
  })
  it('handles an encoder exception and a stalled encoder without downloading', async () => {
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(() => { throw new Error('unsupported') })
    let result = downloadComparisonPng(view()), assertion = expect(result).rejects.toThrow('图片编码失败')
    images[0].onload!(); await assertion
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation(() => {})
    result = downloadComparisonPng(view()); assertion = expect(result).rejects.toThrow('图片编码超时')
    images[1].onload!(); await vi.advanceTimersByTimeAsync(15_000); await assertion
    expect(downloads).toEqual([])
  })
  it('cancels before decoding or on account switch without downloading a late result', async () => {
    const controller = new AbortController(); controller.abort()
    await expect(downloadComparisonPng(view(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
    expect(images[0].src).toBe('')
    const live = new AbortController(), result = downloadComparisonPng(view(), live.signal)
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    live.abort(); await assertion
    expect(images[1].onload).toBeNull(); expect(downloads).toEqual([])
  })
  it('ignores a delayed PNG callback after cancellation during encoding', async () => {
    let encode: BlobCallback | undefined
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation((callback) => { encode = callback })
    const controller = new AbortController(), result = downloadComparisonPng(view(), controller.signal)
    const assertion = expect(result).rejects.toMatchObject({ name: 'AbortError' })
    images[0].onload!(); await Promise.resolve()
    expect(encode).toBeTypeOf('function')
    controller.abort(); await assertion; encode!(new Blob(['late'], { type: 'image/png' }))
    await Promise.resolve(); expect(downloads).toEqual([])
    expect(revokeUrl).toHaveBeenCalledTimes(1)
  })
  it('removes the anchor and schedules URL cleanup even if the native download click fails', () => {
    vi.mocked(HTMLAnchorElement.prototype.click).mockImplementation(() => { throw new Error('download blocked') })
    expect(() => downloadBlob(new Blob(['csv']), '玩家属性对比.csv')).toThrow('download blocked')
    expect(document.querySelector('a[download]')).toBeNull()
    vi.advanceTimersByTime(1500); expect(revokeUrl).toHaveBeenCalledWith('blob:comparison-1')
  })
})
