// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminMembershipPanel } from './AdminMembershipPanel'

const api = vi.hoisted(() => ({
  alliances: vi.fn(),
  history: vi.fn(),
  preview: vi.fn(),
  apply: vi.fn(),
}))
vi.mock('../api/endpoints', async (load) => ({
  ...await load<Record<string, unknown>>(),
  fetchAllianceMemberships: api.alliances,
  fetchAllianceMembershipHistory: api.history,
  previewAllianceMembershipBulkRenewal: api.preview,
  renewAllianceMembershipsInBulk: api.apply,
}))

const alliance = {
  regionId: 18, unionId: '3118815687', allianceName: '测试妖盟', regionName: '测试山头',
  active: false, totalPower: '1000', memberCount: 1, expiresAt: null,
}
const allPreview = { scope: 'all', days: 3, total: 9, active: 2, expired: 3, unopened: 4, previewToken: 'test-token' }

let root: Root
let host: HTMLDivElement

function button(text: string, container: ParentNode = host) {
  return [...container.querySelectorAll<HTMLButtonElement>('button')].find(item => item.textContent?.trim() === text)
}

async function click(text: string, container: ParentNode = host) {
  const target = button(text, container)
  expect(target).toBeDefined()
  await act(async () => target!.click())
}

function setText(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

async function openBatch() {
  await click('批量增加会员时长')
  return host.querySelector<HTMLElement>('[aria-label="批量增加会员时长"]')!
}

async function chooseAll(pane: HTMLElement) {
  const scope = pane.querySelector<HTMLSelectElement>('select')!
  await act(async () => {
    scope.value = 'all'
    scope.dispatchEvent(new Event('change', { bubbles: true }))
  })
}

beforeEach(async () => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  api.alliances.mockResolvedValue([alliance])
  api.history.mockResolvedValue({ rows: [], nextBeforeId: null })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => root.render(<AdminMembershipPanel />))
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('妖盟批量增加会员时长', () => {
  it('previews all tracked guilds independently of search and refreshes selected membership and history after confirmation', async () => {
    api.preview.mockResolvedValueOnce(allPreview)
    const search = host.querySelector<HTMLInputElement>('.admin-membership-search input')!
    await act(async () => setText(search, '测试妖盟'))
    await click('查询')
    await act(async () => host.querySelector<HTMLButtonElement>('[role="option"]')!.click())
    const pane = await openBatch()
    expect(pane.querySelector('select')?.value).toBe('active')
    await chooseAll(pane)
    await act(async () => setText(pane.querySelector('input')!, '3'))
    await click('预览影响范围', pane)
    expect(api.preview).toHaveBeenCalledExactlyOnceWith({ scope: 'all', days: 3 })
    expect(pane.textContent).toContain('共 9 个妖盟')
    expect(pane.textContent).toContain('有效 2')
    expect(pane.textContent).toContain('已到期 3')
    expect(pane.textContent).toContain('未开通 4')
    expect(api.apply).not.toHaveBeenCalled()
    api.alliances.mockResolvedValueOnce([{ ...alliance, active: true, expiresAt: '2099-01-03T00:00:00.000Z' }])
    api.apply.mockResolvedValueOnce({ updated: 9 })
    await act(async () => {
      const apply = button('确认批量加时', pane)!
      apply.click()
      apply.click()
    })
    expect(api.apply).toHaveBeenCalledExactlyOnceWith({ scope: 'all', days: 3, previewToken: 'test-token' })
    expect(pane.querySelector('[role="status"]')?.textContent).toContain('已为 9 个妖盟增加 3 天')
    expect(api.alliances).toHaveBeenLastCalledWith('测试妖盟')
    expect(api.history).toHaveBeenCalledTimes(2)
    expect(host.querySelector('aside.admin-renew-card')?.textContent).toContain('2099-01-03')
    expect(button('确认批量加时', pane)).toBeUndefined()
  })

  it('invalidates previews on input changes and after a stale token; does not retry writes', async () => {
    api.preview.mockResolvedValue({ ...allPreview, scope: 'active', total: 2, expired: 0, unopened: 0 })
    const pane = await openBatch()
    await act(async () => setText(pane.querySelector('input')!, '3'))
    await click('预览影响范围', pane)
    expect(api.preview).toHaveBeenCalledExactlyOnceWith({ scope: 'active', days: 3 })
    await act(async () => setText(pane.querySelector('input')!, '1.5'))
    expect(button('确认批量加时', pane)).toBeUndefined()
    expect(button('预览影响范围', pane)?.disabled).toBe(true)
    await act(async () => setText(pane.querySelector('input')!, '3'))
    await click('预览影响范围', pane)
    api.apply.mockRejectedValueOnce({ response: { status: 409 } })
    await click('确认批量加时', pane)
    expect(pane.querySelector('[role="alert"]')?.textContent).toContain('重新预览')
    expect(button('确认批量加时', pane)).toBeUndefined()
    expect(api.preview).toHaveBeenCalledTimes(2)
    expect(api.apply).toHaveBeenCalledTimes(1)
  })

  it('does not send an apply request when the administrator cancels confirmation', async () => {
    api.preview.mockResolvedValueOnce({ ...allPreview, scope: 'active', total: 2, expired: 0, unopened: 0 })
    vi.mocked(window.confirm).mockReturnValueOnce(false)
    const pane = await openBatch()
    await act(async () => setText(pane.querySelector('input')!, '3'))
    await click('预览影响范围', pane)
    await click('确认批量加时', pane)
    expect(api.apply).not.toHaveBeenCalled()
    expect(button('确认批量加时', pane)?.disabled).toBe(false)
  })
})
