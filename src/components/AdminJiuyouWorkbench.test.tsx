// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AdminJiuyouSchedulePanel } from './AdminJiuyouSchedulePanel'
import { fetchJiuyouSchedule, updateJiuyouSchedule, fetchJiuyouCaptureJob, fetchCollectionJob, refreshLoginMaterialCrossAccount } from '../localData/client'
import { startJiuyouScopeRun } from '../localData/jiuyouScheduleClient'
import type { JiuyouScheduleView } from '../localData/types'

vi.mock('../localData/client', () => ({ fetchJiuyouSchedule: vi.fn(), updateJiuyouSchedule: vi.fn(),
  fetchJiuyouCaptureJob: vi.fn(), fetchCollectionJob: vi.fn(), refreshLoginMaterialCrossAccount: vi.fn() }))
vi.mock('../localData/jiuyouScheduleClient', () => ({ startJiuyouScopeRun: vi.fn() }))
let root: Root
let host: HTMLDivElement
const view: JiuyouScheduleView = {
  config: { enabled: false, scheduleMode: 'manual', discoveryDay: 1, discoveryTime: '00:00', collectionWeekdays: [1],
    collectionTime: '00:00', collectionAt: '', disabledAccounts: [], primaryAccounts: { '1:upper': 'a' }, refreshLogin: false },
  eventMonth: '2026-10', scopes: ['1:upper'], accounts: [{ accountId: 'a', label: '测试山头', mountainName: '蓬莱山',
    maskedAccount: '13****89', scopeKey: null, status: 'ready', disabled: false, primaryScopes: ['1:upper'], hasLoginMaterial: true }],
}
beforeEach(async () => {
  vi.clearAllMocks()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  vi.mocked(fetchJiuyouSchedule).mockResolvedValue(structuredClone(view))
  vi.mocked(startJiuyouScopeRun).mockResolvedValue({ jobId: 'fixture' })
  vi.mocked(fetchJiuyouCaptureJob).mockResolvedValue({ id: 'fixture', type: 'jiuyou-all-group-capture', status: 'success',
    createdAt: '', finishedAt: '', message: '已完成', progress: 100, accounts: [{ index: 1, label: '测试山头', scopeKey: '1:upper', status: 'success', progress: 100 }] })
  vi.mocked(refreshLoginMaterialCrossAccount).mockResolvedValue({ jobId: 'refresh-fixture', status: 'running' })
  vi.mocked(fetchCollectionJob).mockResolvedValue({ id: 'refresh-fixture', status: 'success', message: '已刷新' } as Awaited<ReturnType<typeof fetchCollectionJob>>)
  host = document.createElement('div'); document.body.append(host); root = createRoot(host)
  await act(async () => { root.render(<AdminJiuyouSchedulePanel />) })
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })
const button = (text: string) => [...host.querySelectorAll('button')].find(node => node.textContent === text)

it('immediately starts configured groups without saving or enabling the schedule', async () => {
  expect(button('立即启动全部')).toBeDefined()
  await act(async () => button('立即启动全部')!.click())
  expect(startJiuyouScopeRun).toHaveBeenCalledWith({ '1:upper': 'a' }, false)
  expect(updateJiuyouSchedule).not.toHaveBeenCalled()
  expect(host.textContent).toContain('定时未启用')
})
it('refreshes one account and keeps unsaved added groups', async () => {
  expect(button('添加分组')).toBeDefined()
  await act(async () => button('添加分组')!.click())
  expect(host.querySelectorAll('.jiuyou-task-card')).toHaveLength(2)
  vi.mocked(fetchJiuyouSchedule).mockResolvedValue({ ...view, accounts: [{ ...view.accounts[0], mountainName: '刷新后山头' }] })
  await act(async () => button('刷新 JSON')!.click())
  expect(refreshLoginMaterialCrossAccount).toHaveBeenCalledWith('a', undefined)
  expect(host.querySelectorAll('.jiuyou-task-card')).toHaveLength(2)
  expect(host.textContent).toContain('刷新后山头')
})
it('keeps the refresh alive until delayed account metadata arrives', async () => {
  let resolveMetadata!: (value: JiuyouScheduleView) => void
  const metadata = new Promise<JiuyouScheduleView>(resolve => { resolveMetadata = resolve })
  vi.mocked(fetchJiuyouSchedule).mockReturnValue(metadata)
  await act(async () => button('添加分组')!.click())
  await act(async () => button('刷新 JSON')!.click())
  await act(async () => { resolveMetadata({ ...view, accounts: [{ ...view.accounts[0], mountainName: '延迟更新的山头' }] }) })
  expect(host.textContent).toContain('延迟更新的山头')
  expect(host.querySelectorAll('.jiuyou-task-card')).toHaveLength(2)
  expect(button('刷新 JSON')?.disabled).toBe(false)
})

it('keeps another account available and polls both independently running jobs', async () => {
  vi.useFakeTimers()
  try {
    const two = structuredClone(view)
    two.config.primaryAccounts['2:upper'] = 'b'
    two.scopes.push('2:upper')
    two.accounts.push({ ...two.accounts[0], accountId: 'b', label: '第二账号', primaryScopes: ['2:upper'] })
    vi.mocked(fetchJiuyouSchedule).mockResolvedValue(two)
    vi.mocked(startJiuyouScopeRun).mockImplementation(async assignments => ({ jobId: Object.values(assignments).includes('b') ? 'job-b' : 'job-a' }))
    vi.mocked(fetchJiuyouCaptureJob).mockImplementation(async id => ({ id, type: 'jiuyou-all-group-capture',
      status: 'running', createdAt: '', finishedAt: null, message: '运行中', progress: 30 }))
    await act(async () => { root.unmount(); root = createRoot(host); root.render(<AdminJiuyouSchedulePanel />) })
    const cards = () => [...host.querySelectorAll<HTMLElement>('.jiuyou-task-card')]
    const cardButton = (index: number, label: string) => [...cards()[index].querySelectorAll('button')].find(node => node.textContent === label)!
    expect(cards()).toHaveLength(2)
    await act(async () => cardButton(0, '启动本组').click())
    expect(cardButton(1, '启动本组').disabled).toBe(false)
    expect(cardButton(1, '刷新 JSON').disabled).toBe(false)
    expect(cardButton(0, '刷新 JSON').disabled).toBe(true)
    await act(async () => cardButton(1, '启动本组').click())
    vi.mocked(fetchJiuyouCaptureJob).mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
    expect(fetchJiuyouCaptureJob).toHaveBeenCalledWith('job-a')
    expect(fetchJiuyouCaptureJob).toHaveBeenCalledWith('job-b')
  } finally { vi.useRealTimers() }
})
