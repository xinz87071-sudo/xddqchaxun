// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AdminJiuyouSchedulePanel } from './AdminJiuyouSchedulePanel'
import { fetchJiuyouSchedule, updateJiuyouSchedule, fetchJiuyouCaptureJob, fetchCollectionJob, refreshLoginMaterialCrossAccount, startJiuyouAllBlocksCapture } from '../localData/client'
import { startJiuyouScopeRun } from '../localData/jiuyouScheduleClient'
import type { JiuyouScheduleView } from '../localData/types'

vi.mock('../localData/client', () => ({ fetchJiuyouSchedule: vi.fn(), updateJiuyouSchedule: vi.fn(),
  fetchJiuyouCaptureJob: vi.fn(), fetchCollectionJob: vi.fn(), refreshLoginMaterialCrossAccount: vi.fn(),
  startJiuyouAllBlocksCapture: vi.fn() }))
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

function viewWithBlocks(blockStarts: number[]): JiuyouScheduleView {
  const next = structuredClone(view)
  next.config.primaryAccounts = {}
  next.scopes = []
  next.accounts = []
  for (const startZone of blockStarts) {
    for (const zone of [startZone, startZone + 1]) {
      for (const half of ['upper', 'lower'] as const) {
        const accountId = `role-${zone}-${half}`
        const scopeKey = `${zone}:${half}`
        next.config.primaryAccounts[scopeKey] = accountId
        next.scopes.push(scopeKey)
        next.accounts.push({ accountId, label: `角色 ${accountId}`, mountainName: `山头${zone}`,
          maskedAccount: `**${zone}`, scopeKey: null, status: 'ready', disabled: false,
          primaryScopes: [scopeKey], hasLoginMaterial: true, serverId: 310000 + zone * 10 + (half === 'upper' ? 1 : 2) })
      }
    }
  }
  return next
}

async function loadBlockSchedule(blockStarts: number[] = [1]) {
  vi.mocked(fetchJiuyouSchedule).mockResolvedValue(viewWithBlocks(blockStarts))
  await act(async () => { root.unmount(); root = createRoot(host); root.render(<AdminJiuyouSchedulePanel />) })
}

it('immediately starts configured groups without saving or enabling the schedule', async () => {
  expect(button('立即启动全部')).toBeDefined()
  await act(async () => button('立即启动全部')!.click())
  expect(startJiuyouScopeRun).toHaveBeenCalledWith({ '1:upper': 'a' }, false, 'scopes')
  expect(updateJiuyouSchedule).not.toHaveBeenCalled()
  expect(host.textContent).toContain('定时未启用')
})
it('starts a whole two-war-zone block from a single configured role', async () => {
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.jiuyou-task-card button')].find(node => node.textContent === '采集区块')!.click())
  expect(startJiuyouScopeRun).toHaveBeenCalledWith({ '1:upper': 'a' }, false, 'block')
  expect(host.textContent).toContain('第 1–2 战区区块已启动')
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
    await loadBlockSchedule([1, 3])
    vi.mocked(startJiuyouScopeRun).mockImplementation(async assignments => ({ jobId: Object.keys(assignments).some(key => key.startsWith('3:')) ? 'job-b' : 'job-a' }))
    vi.mocked(fetchJiuyouCaptureJob).mockImplementation(async id => ({ id, type: 'jiuyou-all-group-capture',
      status: 'running', createdAt: '', finishedAt: null, message: '运行中', progress: 30 }))
    const cards = () => [...host.querySelectorAll<HTMLElement>('.jiuyou-task-card')]
    const cardButton = (index: number, label: string) => [...cards()[index].querySelectorAll('button')].find(node => node.textContent === label)!
    expect(cards()).toHaveLength(8)
    await act(async () => cardButton(0, '采集区块').click())
    expect(startJiuyouScopeRun).toHaveBeenLastCalledWith({ '1:upper': 'role-1-upper' }, false, 'block')
    expect(cardButton(4, '采集区块').disabled).toBe(false)
    expect(cardButton(1, '刷新 JSON').disabled).toBe(false)
    expect(cardButton(4, '刷新 JSON').disabled).toBe(false)
    expect(cardButton(0, '刷新 JSON').disabled).toBe(true)
    await act(async () => cardButton(4, '采集区块').click())
    vi.mocked(fetchJiuyouCaptureJob).mockClear()
    await act(async () => { await vi.advanceTimersByTimeAsync(2100) })
    expect(fetchJiuyouCaptureJob).toHaveBeenCalledWith('job-a')
    expect(fetchJiuyouCaptureJob).toHaveBeenCalledWith('job-b')
  } finally { vi.useRealTimers() }
})

const taskRow = (i: number) => host.querySelectorAll<HTMLElement>('.jiuyou-task-card')[i]
const receipt = (i: number) => taskRow(i).querySelector('.admin-login-task')?.textContent
async function twoRoles() {
  const two = structuredClone(view)
  two.accounts[0].serverId = 310001
  two.config.primaryAccounts['2:upper'] = 'b'
  two.scopes.push('2:upper')
  two.accounts.push({ ...two.accounts[0], accountId: 'b', serverId: 310002, primaryScopes: ['2:upper'] })
  vi.mocked(fetchJiuyouSchedule).mockResolvedValue(two)
  await act(async () => { root.unmount(); root = createRoot(host); root.render(<AdminJiuyouSchedulePanel />) })
}

it('keeps simultaneous role selections on their own task cards, not one global prompt', async () => {
  await twoRoles()
  vi.mocked(refreshLoginMaterialCrossAccount).mockImplementation(async id => ({ jobId: `refresh-${id}`, status: 'running' }))
  vi.mocked(fetchCollectionJob).mockImplementation(async id => ({ id, accountId: id.slice(8), status: 'failed',
    errorCode: 'server_selection_required', serverCandidates: [id.endsWith('a') ? 310001 : 310002],
    loginProvider: id.endsWith('a') ? 'legacy' : 'authorized_resume',
  } as Awaited<ReturnType<typeof fetchCollectionJob>>))
  for (const index of [0, 1]) await act(async () => [...taskRow(index).querySelectorAll('button')].find(x => x.textContent === '刷新 JSON')!.click())
  expect(receipt(0)).toContain('常规登录')
  expect(receipt(1)).toContain('授权续登')
  expect(receipt(1)).toContain('待选区服')
  expect(taskRow(0).querySelector('.jiuyou-workbench__selection')?.textContent).toContain('310001')
  expect(taskRow(0).querySelector('.jiuyou-workbench__selection')?.textContent).not.toContain('310002')
  expect(taskRow(1).querySelector('.jiuyou-workbench__selection')?.textContent).toContain('310002')
  expect(refreshLoginMaterialCrossAccount).toHaveBeenCalledTimes(2)
})

it.each([{ id: 'other' }, { accountId: 'b' }, { server: { serverId: 310002 } }])('discards a mismatched job without replacing status: %j', async wrong => {
  await twoRoles()
  vi.mocked(fetchCollectionJob).mockResolvedValueOnce({ id: 'refresh-fixture', accountId: 'a', status: 'success',
    loginProvider: 'authorized_resume', ...wrong } as Awaited<ReturnType<typeof fetchCollectionJob>>)
  await act(async () => button('刷新 JSON')!.click())
  expect(receipt(0)).toContain('待核对')
  expect(host.textContent).not.toMatch(/授权续登|材料就绪|已刷新/)
  expect(refreshLoginMaterialCrossAccount).toHaveBeenCalledTimes(1)
})

it('does not move a completed group result to another role when editing the same scope', async () => {
  await loadBlockSchedule()
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.jiuyou-task-card button')].find(node => node.textContent === '采集区块')!.click())
  expect(taskRow(0).querySelector('.jiuyou-task-card__status')?.textContent).toBe('已完成')
  const select = taskRow(0).querySelector<HTMLSelectElement>('.jiuyou-schedule-row__account select')!
  await act(async () => { select.value = 'b'; select.dispatchEvent(new Event('change', { bubbles: true })) })
  expect(taskRow(0).querySelector('.jiuyou-task-card__status')?.textContent).toBe('未运行')
})

it('does not attach an earlier role’s task, summary or download after a same-server role change', async () => {
  const result = { id: 'fixture', type: 'jiuyou-all-group-capture', status: 'success', createdAt: '', finishedAt: '',
    message: '任务结束', progress: 100, accounts: [{ index: 1, label: '山头', scopeKey: '1:upper', status: 'success',
      progress: 100, exportRelativePath: '2026-10/week1/fixture.json' }] } as const
  vi.mocked(fetchJiuyouCaptureJob).mockResolvedValue({ ...result, accounts: [...result.accounts] })
  const initial = viewWithBlocks([1])
  initial.accounts[0].roleRevision = 'role-1'
  vi.mocked(fetchJiuyouSchedule).mockResolvedValue(initial)
  await act(async () => { root.unmount(); root = createRoot(host); root.render(<AdminJiuyouSchedulePanel />) })
  await act(async () => [...host.querySelectorAll<HTMLButtonElement>('.jiuyou-task-card button')].find(node => node.textContent === '采集区块')!.click())
  expect(taskRow(0).querySelector('a')).not.toBeNull()
  vi.mocked(fetchJiuyouSchedule).mockResolvedValue({ ...initial, accounts: [{ ...initial.accounts[0], roleRevision: 'role-2' }] })
  vi.mocked(fetchCollectionJob).mockResolvedValueOnce({ id: 'refresh-fixture', status: 'success', accountId: initial.accounts[0].accountId,
    loginProvider: 'legacy' } as Awaited<ReturnType<typeof fetchCollectionJob>>)
  await act(async () => button('刷新 JSON')!.click())
  expect(taskRow(0).querySelector('a')).toBeNull()
  expect(taskRow(0).textContent).not.toMatch(/常规登录|材料就绪|已完成/)
  expect(host.querySelector('.jiuyou-workbench__summary')?.textContent).toContain('0本批已处理')
})

it('keeps unassigned history separate and available, not attributed to the currently configured account', async () => {
  const lastRun = await fetchJiuyouCaptureJob('fixture')
  lastRun.accounts![0].exportRelativePath = '2026-10/week1/fixture.json'
  vi.mocked(fetchJiuyouSchedule).mockResolvedValue({ ...view, lastRun })
  await act(async () => { root.unmount(); root = createRoot(host); root.render(<AdminJiuyouSchedulePanel />) })
  expect(taskRow(0).querySelector('.jiuyou-task-card__status')?.textContent).toBe('未运行')
  expect(taskRow(0).querySelector('a')).toBeNull()
  expect(host.querySelector('.jiuyou-workbench__history a')?.getAttribute('href')).toBe('/local-admin/jiuyou/jobs/fixture/exports/1')
})

it('does not assign a different capture response or expose its download link', async () => {
  vi.mocked(fetchJiuyouCaptureJob).mockResolvedValueOnce({ id: 'wrong', type: 'jiuyou-all-group-capture',
    status: 'success', createdAt: '', finishedAt: '', message: '其他任务的消息', progress: 100,
    accounts: [{ index: 1, label: '不应出现', scopeKey: '1:upper', status: 'success', exportRelativePath: '2026-10/week1/fixture.json' }] })
  await act(async () => button('立即启动全部')!.click())
  expect(host.textContent).toContain('采集任务编号不匹配')
  expect(host.textContent).not.toMatch(/其他任务的消息|不应出现|已完成任务/)
  expect(taskRow(0).querySelector('a')).toBeNull()
  expect(startJiuyouScopeRun).toHaveBeenCalledTimes(1)
})

it('starts all sixteen zones from one button without configuring schedule rows', async () => {
  vi.mocked(startJiuyouAllBlocksCapture).mockResolvedValue({ ok: true, jobId: 'blocks-job', status: 'queued', blockCount: 8 })
  vi.mocked(fetchJiuyouCaptureJob).mockResolvedValue({ id: 'blocks-job', type: 'jiuyou-all-group-capture', status: 'queued',
    createdAt: '', finishedAt: null, message: '等待启动', progress: 0 })
  await act(async () => button('一键采集当前全部战区')!.click())
  expect(startJiuyouAllBlocksCapture).toHaveBeenCalledTimes(1)
  expect(host.textContent).toContain('16 战区 8 区块并发采集已启动')
})
