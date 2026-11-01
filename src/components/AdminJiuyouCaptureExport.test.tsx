// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JiuyouCapture } from '../localData/types'

const fixture = vi.hoisted(() => ({ captures: [] as JiuyouCapture[], download: vi.fn() }))
vi.mock('../localData/client', async original => ({ ...await original<Record<string, unknown>>(),
  fetchJiuyouCaptures: async () => ({ rows: fixture.captures, activeJobId: null, defaultPeriod: { eventMonth: '2026-10', weekIndex: 1 } }),
  fetchJiuyouAccounts: async () => ({ rows: [] }),
  downloadJiuyouCaptureJson: (...args: unknown[]) => fixture.download(...args),
}))
import { AdminJiuyouPanel } from './AdminJiuyouPanel'

let root: Root, element: HTMLDivElement
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('fetch', vi.fn(() => { throw new Error('Unexpected network in export UI fixture') }))
  vi.clearAllMocks(); fixture.download.mockResolvedValue('original')
  const capture: JiuyouCapture = { id: 'capture-entire-card', eventMonth: '2026-10', weekIndex: 1,
    resultWeekIndex: 0, createdAt: '2026-10-03T00:00:00Z', reviewedAt: null, publishedAt: null,
    status: 'pending_review', zone: 1, half: 'upper', detectedZone: 1, detectedHalf: 'upper',
    primaryGameType: 2, primaryGroupId: 100001, hasSettledScores: false,
    groups: [100001, 100002].map((groupId, index) => ({ gameType: 2, groupId,
      groupLabel: `测试小组${index}`, tier: 'divine', alliances: [{ seedRank: 1, unionId: String(100 + index),
        name: `妖盟${index}`, leaderName: '盟主', power: '1000', score: null, overallRank: null,
        finalRank: index === 0 ? 1 : null }] })),
  }
  fixture.captures = [capture]
  element = document.createElement('div'); document.body.append(element); root = createRoot(element)
})
afterEach(async () => { await act(async () => root.unmount()); element.remove(); vi.unstubAllGlobals() })
function exportButton() { return [...element.querySelectorAll('button')].find(button => button.textContent?.includes('导出 JSON')) }
async function render() { await act(async () => root.render(<AdminJiuyouPanel />)) }

it('exports a whole record while its review is collapsed and after filtering down to one small group', async () => {
  await render()
  const disclosure = element.querySelector<HTMLDetailsElement>('.jiuyou-review-details')!
  expect(disclosure.open).toBe(false)
  const statusFilter = [...element.querySelectorAll('select')].find(select => [...select.options].some(option => option.value === 'unsettled'))!
  await act(async () => { statusFilter.value = 'unsettled'; statusFilter.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(element.querySelector('.jiuyou-group-toolbar select')?.querySelectorAll('option')).toHaveLength(1)
  expect(exportButton()).toBeDefined()
  await act(async () => exportButton()!.click())
  expect(fixture.download).toHaveBeenCalledExactlyOnceWith('capture-entire-card')
  expect(fixture.captures[0].groups).toHaveLength(2)
  expect(element.textContent).toContain('已导出原始采集 JSON')
})

it('blocks duplicate clicks only for the exporting card and clearly labels the stored-data fallback', async () => {
  let finish!: (value: string) => void
  fixture.download.mockImplementation(() => new Promise<string>(resolve => { finish = resolve }))
  fixture.captures.push({ ...fixture.captures[0], id: 'another-card', zone: 2 })
  await render()
  await act(async () => exportButton()!.click())
  const buttons = [...element.querySelectorAll<HTMLButtonElement>('[data-jiuyou-export]')]
  expect(buttons.map(button => button.disabled)).toEqual([true, false])
  await act(async () => buttons[0].click())
  expect(fixture.download).toHaveBeenCalledOnce()
  await act(async () => finish('stored'))
  expect(element.textContent).toContain('原始采集文件未保留或不可用')
  expect(buttons[0].disabled).toBe(false)
})

it('shows a download failure and allows retry without starting a capture or settlement', async () => {
  fixture.download.mockRejectedValueOnce(new Error('原文件下载失败'))
  await render()
  await act(async () => exportButton()!.click())
  expect(element.textContent).toContain('原文件下载失败')
  expect(exportButton()?.disabled).toBe(false)
  await act(async () => exportButton()!.click())
  expect(fixture.download).toHaveBeenCalledTimes(2)
})
