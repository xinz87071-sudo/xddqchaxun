// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanWeek1Capture } from './fixtures.test-support'
import { predictJiuyouNextWeek } from './predict'
import { createJiuyouPredictionPosterBlob, createJiuyouPredictionPosterCanvas } from './poster'

afterEach(() => { vi.restoreAllMocks() })

it('图片标注来源、两条注意事项和全部晋升盟，导出固定分辨率 PNG', async () => {
  const fillText = vi.fn()
  const ctx = {
    fillText, measureText: () => ({ width: 12 }),
    createLinearGradient: () => ({ addColorStop: vi.fn() }),
    beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(), quadraticCurveTo: vi.fn(),
    closePath: vi.fn(), fill: vi.fn(), stroke: vi.fn(), save: vi.fn(),
    clip: vi.fn(), fillRect: vi.fn(), restore: vi.fn(),
  }
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D)
  const data = cleanWeek1Capture()
  data.groups[2].alliances.forEach((a, i) => { a.score = 0; a.overallRank = 25 + i })
  const prediction = predictJiuyouNextWeek(data)
  const canvas = createJiuyouPredictionPosterCanvas(prediction)
  expect(canvas.width).toBe(1600)
  const lines = fillText.mock.calls.map(args => args[0])
  expect(lines.join(' ')).toMatch(/按占位名次估算.*周榜积分缺失.*上月结算/)
  expect(lines.filter(label => label === '↑')).toHaveLength(12)
  expect(fillText.mock.calls.every(([, , y]) => y > 0 && y < canvas.height)).toBe(true)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done, type) => done(new Blob(['png'], { type })))
  const result = await createJiuyouPredictionPosterBlob(prediction)
  expect(result.blob.type).toBe('image/png')
  expect(result.filename).toBe('九幽预测_2026-12_第2周_区1_下半区.png')
})
