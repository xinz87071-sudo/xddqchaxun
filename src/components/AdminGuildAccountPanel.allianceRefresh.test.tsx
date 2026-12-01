// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ManagedAllianceRefreshJob } from '../api/endpoints'
import type { ManagedAllianceAdminRow } from '../api/types'

const fixture = vi.hoisted(() => ({ list: vi.fn(), start: vi.fn(), status: vi.fn(), changeStatus: vi.fn() }))
vi.mock('../api/endpoints', async original => ({
  ...await original<Record<string, unknown>>(),
  fetchManagedAlliances: (...args: unknown[]) => fixture.list(...args),
  startManagedAllianceRefresh: (...args: unknown[]) => fixture.start(...args),
  fetchManagedAllianceRefresh: (...args: unknown[]) => fixture.status(...args),
  setManagedAllianceStatus: (...args: unknown[]) => fixture.changeStatus(...args),
}))
import { AdminGuildAccountPanel } from './AdminGuildAccountPanel'

const activeUnionId = '3118815687'
const asOf = '2026-12-01T04:00:00Z'
const rows: ManagedAllianceAdminRow[] = [
  { allianceId: 1, allianceName: '繁星', regionId: 355, regionName: '大荒山', unionId: activeUnionId, status: 'active', managed: true, updatedAt: asOf },
  { allianceId: 2, allianceName: '停用妖盟', regionId: 356, regionName: '玉虚山', unionId: '3118815688', status: 'excluded', managed: true, updatedAt: asOf },
]

let root: Root
let element: HTMLDivElement
function row(name: string) {
  return [...element.querySelectorAll<HTMLElement>('.admin-managed-row')]
    .find(item => item.querySelector('strong')?.textContent === name)!
}
function action(name: string) {
  return [...row(name).querySelectorAll('button')].find(item => item.textContent?.includes('更新成员与战力'))
}
function state(status: ManagedAllianceRefreshJob['status'], message: string, refresh?: ManagedAllianceRefreshJob['refresh']) {
  return { id: 'target-refresh', unionId: activeUnionId, status, phase: status, message, refresh,
    createdAt: asOf, finishedAt: status === 'success' || status === 'failed' ? asOf : null }
}

beforeEach(async () => {
  vi.useFakeTimers()
  vi.clearAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  fixture.list.mockResolvedValue({ rows, active: 1, excluded: 1, total: 2 })
  fixture.start.mockResolvedValue({ ok: true, status: 'refreshing', jobId: 'target-refresh' })
  element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
  await act(async () => root.render(<AdminGuildAccountPanel view="alliances" />))
})
afterEach(async () => {
  await act(async () => root.unmount())
  element.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('managed alliance single refresh', () => {
  it('starts only the selected enabled alliance, blocks duplicate clicks, then renders all four results', async () => {
    fixture.status.mockResolvedValueOnce(state('queued', '任务已排队'))
      .mockResolvedValueOnce(state('running', '正在更新成员'))
      .mockResolvedValueOnce(state('success', '任务完成', {
        unionPowerUpdated: true, membersUpdated: 65,
        monthlyRatingsUpdated: true, ratedMembers: 65, ratingQuotasUpdated: true,
      }))
    const button = action('繁星')!
    expect(button).toBeDefined()
    expect(action('停用妖盟')).toBeUndefined()
    expect(row('停用妖盟').textContent).toContain('恢复')
    await act(async () => { button.click(); button.click() })
    expect(fixture.start).toHaveBeenCalledExactlyOnceWith(activeUnionId, 355)
    expect(fixture.changeStatus).not.toHaveBeenCalled()
    expect(button.disabled).toBe(true)
    expect(row('繁星').querySelector('[role="status"]')?.textContent).toContain('任务已排队')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(row('繁星').querySelector('[role="status"]')?.textContent).toContain('正在更新成员')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(button.disabled).toBe(false)
    expect(row('繁星').querySelector('[role="status"]')?.textContent)
      .toContain('已更新 65 人的今日战力；妖盟今日总战力已更新；本月成员评级已更新 65 人；四档人数及名额上限已更新')
    expect(fixture.status).toHaveBeenNthCalledWith(1, 'target-refresh')
    expect(fixture.status).toHaveBeenCalledTimes(3)
  })

  it('keeps polling after a read error without restarting the task, and reports a partial outcome', async () => {
    fixture.status.mockRejectedValueOnce(new Error('网络中断'))
      .mockResolvedValueOnce(state('failed', '战力快照写入失败', {
        unionPowerUpdated: false, membersUpdated: 65,
        monthlyRatingsUpdated: false, ratedMembers: 0, ratingQuotasUpdated: false,
      }))
    const button = action('繁星')!
    expect(button).toBeDefined()
    await act(async () => button.click())
    expect(button.disabled).toBe(true)
    expect(row('繁星').textContent).toContain('进度暂时无法读取')
    await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
    expect(fixture.start).toHaveBeenCalledTimes(1)
    expect(button.disabled).toBe(false)
    expect(row('繁星').querySelector('[role="alert"]')?.textContent)
      .toContain('部分完成：已更新 65 人的今日战力；妖盟今日总战力未更新；本月成员评级未更新；四档人数及名额上限未更新。战力快照写入失败')
  })

  it('reports the monthly member rating and quota outcomes independently', async () => {
    const button = action('繁星')!
    fixture.status.mockResolvedValueOnce(state('failed', '成员评级未齐', {
      unionPowerUpdated: true, membersUpdated: 65,
      monthlyRatingsUpdated: false, ratedMembers: 20, ratingQuotasUpdated: true,
    })).mockResolvedValueOnce(state('failed', '未采到完整四档名额', {
      unionPowerUpdated: true, membersUpdated: 65,
      monthlyRatingsUpdated: true, ratedMembers: 65, ratingQuotasUpdated: false,
    }))
    await act(async () => button.click())
    expect(row('繁星').querySelector('[role="alert"]')?.textContent)
      .toContain('本月成员评级仅更新 20 人；四档人数及名额上限已更新')
    await act(async () => button.click())
    expect(row('繁星').querySelector('[role="alert"]')?.textContent)
      .toContain('本月成员评级已更新 65 人；四档人数及名额上限未更新')
  })

  it('shows a rejected start on that row without affecting collection status', async () => {
    fixture.start.mockRejectedValueOnce(new Error('该跨服没有可用账号'))
    const button = action('繁星')!
    expect(button).toBeDefined()
    await act(async () => button.click())
    expect(button.disabled).toBe(false)
    expect(row('繁星').querySelector('[role="alert"]')?.textContent).toContain('该跨服没有可用账号')
    expect(row('繁星').textContent).toContain('采集中')
    expect(fixture.status).not.toHaveBeenCalled()
  })
})
