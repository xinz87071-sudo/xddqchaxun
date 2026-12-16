// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { cleanWeek1Capture } from '../features/jiuyouPrediction/fixtures.test-support'
import { createJiuyouPredictionPosterBlob } from '../features/jiuyouPrediction/poster'
import { AdminJiuyouPredictionPanel } from './AdminJiuyouPredictionPanel'
import type { JiuyouCapture } from '../localData/types'

vi.mock('../features/jiuyouPrediction/poster', () => ({ createJiuyouPredictionPosterBlob: vi.fn() }))

const poster = vi.mocked(createJiuyouPredictionPosterBlob)
const file = { blob: new Blob(['image']), filename: '九幽预测.png' }
const createUrl = vi.fn(() => 'blob:prediction')
const revokeUrl = vi.fn()
let el: HTMLDivElement
let root: Root

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = createUrl
    static revokeObjectURL = revokeUrl
  })
  poster.mockReset().mockResolvedValue(file)
  createUrl.mockClear()
  revokeUrl.mockClear()
  el = document.createElement('div')
  root = createRoot(el)
})

afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

async function render(captures: JiuyouCapture[], zone: number | null = 1) {
  await act(async () => root.render(createElement(AdminJiuyouPredictionPanel, {
    captures, eventMonth: '2026-12', zone, disabled: false,
  })))
}
async function generate() {
  await act(async () => el.querySelector('button')!.click())
}
async function switchHalf() {
  const select = el.querySelector('select')!
  select.value = 'upper'
  await act(async () => { select.dispatchEvent(new Event('change', { bubbles: true })) })
}

it('未选战区、待审核和赛季结束时说明原因，不生成图片', async () => {
  const data = cleanWeek1Capture()
  await render([data], null)
  expect(el.textContent).toContain('选择月份和战区')
  await render([{ ...data, status: 'pending_review' }])
  expect(el.textContent).toContain('暂无已确认')
  await render([data, { ...data, weekIndex: 4 }])
  expect(el.textContent).toContain('常规赛已结束')
  expect(el.querySelector('button')?.disabled).toBe(true)
  expect(poster).not.toHaveBeenCalled()
})

it('先预览再下载；同 ID 内容变更及切区时撤销旧链接', async () => {
  const data = cleanWeek1Capture()
  await render([data])
  expect(el.textContent).toContain('周榜推算')
  expect(el.textContent).toContain('上月结算')
  expect(el.querySelector('a')).toBeNull()
  await generate()
  expect(el.querySelector('img')?.src).toBe('blob:prediction')
  expect(el.querySelector('a')?.download).toBe(file.filename)
  await render([structuredClone(data)])
  expect(el.querySelector('a')).not.toBeNull()
  const revised = structuredClone(data)
  revised.groups[0].alliances[0].power = '124'
  await render([revised])
  expect(revokeUrl).toHaveBeenCalledWith('blob:prediction')
  expect(el.querySelector('img')).toBeNull()
  await generate()
  await render([{ ...data, zone: 2 }], 2)
  expect(el.querySelector('a')).toBeNull()
  expect(revokeUrl).toHaveBeenCalledTimes(2)
})

it('生成期间切换半区，旧请求结束后不再出现旧图', async () => {
  let finish!: (result: typeof file) => void
  poster.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  const data = cleanWeek1Capture()
  await render([data, { ...data, half: 'upper' }])
  await generate()
  expect(el.querySelector('button')?.disabled).toBe(true)
  await switchHalf()
  await act(async () => finish(file))
  expect(el.textContent).toContain('上半区')
  expect(createUrl).not.toHaveBeenCalled()
  expect(el.querySelector('img')).toBeNull()
  await generate()
  expect(el.querySelector('img')?.alt).toContain('上半区')
})

it('生成失败可重试，并清除旧错误', async () => {
  poster.mockRejectedValueOnce(new Error('浏览器未返回图片数据'))
  await render([cleanWeek1Capture()])
  await generate()
  expect(el.querySelector('[role=alert]')?.textContent).toContain('未返回图片')
  await generate()
  expect(el.querySelector('[role=alert]')).toBeNull()
  expect(el.querySelector('a')).not.toBeNull()
})
