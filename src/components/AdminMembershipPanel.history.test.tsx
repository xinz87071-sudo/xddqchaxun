// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminMembershipPanel } from './AdminMembershipPanel'

const api = vi.hoisted(() => ({
  alliances: vi.fn(),
  history: vi.fn(),
  renew: vi.fn(),
}))
vi.mock('../api/endpoints', async (load) => ({
  ...await load<Record<string, unknown>>(),
  fetchAllianceMemberships: api.alliances,
  fetchAllianceMembershipHistory: api.history,
  renewAllianceMembership: api.renew,
}))

const first = {
  regionId: 18, unionId: '3118815687', allianceName: '历史妖盟甲', regionName: '山头甲',
  active: false, totalPower: '1000', memberCount: 1, expiresAt: null,
}
const second = { ...first, unionId: '3122973682', allianceName: '历史妖盟乙' }
const entry = {
  id: 2, operation: 'open', unit: 'week', duration: 1, operator: '初始管理员',
  occurredAt: '2026-12-01T04:00:00.000Z', previousExpiresAt: null, expiresAt: '2026-12-08T04:00:00.000Z',
}

let root: Root
let host: HTMLDivElement
function button(search: string) {
  return [...host.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.includes(search))
}
function pane() {
  return host.querySelector<HTMLElement>('[aria-label="续费记录"]')
}

beforeEach(async () => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  api.alliances.mockResolvedValue([first, second])
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<AdminMembershipPanel />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
})

describe('妖盟续费记录', () => {
  it('loads only on selection, can page backward, and refreshes after a successful renewal', async () => {
    api.history.mockResolvedValueOnce({ rows: [entry], nextBeforeId: 2 })
      .mockResolvedValueOnce({ rows: [{ ...entry, id: 1, operator: '较早管理员' }], nextBeforeId: null })
      .mockResolvedValueOnce({ rows: [{ ...entry, id: 3, duration: 1, unit: 'month', operation: 'renew', operator: '本次管理员' }], nextBeforeId: null })
    api.renew.mockResolvedValueOnce({ expiresAt: '2027-01-08T04:00:00.000Z' })

    expect(api.history).not.toHaveBeenCalled()
    await act(async () => button(first.allianceName)!.click())
    expect(pane()?.textContent).toContain('初始管理员')
    expect(pane()?.textContent).toContain('1 周')
    await act(async () => button('更早记录')!.click())
    expect(api.history).toHaveBeenLastCalledWith(first.regionId, first.unionId, 2)
    expect(pane()?.textContent).toContain('较早管理员')

    await act(async () => button('续一个月')!.click())
    expect(api.history).toHaveBeenLastCalledWith(first.regionId, first.unionId, null)
    expect(pane()?.textContent).toContain('本次管理员')
    expect(pane()?.textContent).not.toContain('较早管理员')
  })

  it('never displays a delayed response for a previously selected guild', async () => {
    let finishFirst!: (value: unknown) => void
    api.history.mockReturnValueOnce(new Promise(resolve => { finishFirst = resolve }))
      .mockResolvedValueOnce({ rows: [], nextBeforeId: null })
    await act(async () => button(first.allianceName)!.click())
    await act(async () => button(second.allianceName)!.click())
    await act(async () => finishFirst({ rows: [entry], nextBeforeId: null }))
    expect(api.history).toHaveBeenLastCalledWith(second.regionId, second.unionId, null)
    expect(pane()?.textContent).toContain('暂无续费记录')
    expect(pane()?.textContent).not.toContain('初始管理员')
  })
})
