// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminMembershipPanel } from './AdminMembershipPanel'

const api = vi.hoisted(() => ({
  alliances: vi.fn(),
  users: vi.fn(),
  details: vi.fn(),
  renew: vi.fn(),
}))
vi.mock('../api/endpoints', async (load) => ({
  ...await load<Record<string, unknown>>(),
  fetchAllianceMemberships: api.alliances,
  fetchAdminUsers: api.users,
  fetchAdminPersonalMembership: api.details,
  renewAdminPersonalMembership: api.renew,
}))

const historical = {
  regionId: 18, unionId: '3118815687', allianceName: '旧日盟', regionName: '旧山头',
  current: false, lastSeenAt: '2026-11-29 12:00:00', departedAt: '2026-11-30 12:00:00',
}
const current = {
  regionId: 20, unionId: '3122973682', allianceName: '今日盟', regionName: '新山头',
  current: true, lastSeenAt: '2026-12-01 12:00:00', departedAt: null,
}
const user = { id: 51, username: '会员甲', gameRoleId: '90001234', gameRoleName: '道友甲', disabled: false, baseRole: 'user' }
const secondUser = { ...user, id: 52, username: '会员乙', gameRoleId: '90001235' }
const membership = { ...historical, active: true, expiresAt: '2027-01-01T12:00:00+08:00' }
const scoped = (guild: typeof historical | typeof current) => ({ regionId: guild.regionId, unionId: guild.unionId })

let root: Root
let host: HTMLDivElement
function button(text: string, context = host as HTMLElement) {
  return [...context.querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.trim() === text)
}
function pane() {
  return host.querySelector<HTMLElement>('[data-membership-panel="personal"]')!
}
function guildSelect() {
  return pane().querySelector<HTMLSelectElement>('select')!
}
function accountButton(id: string) {
  return [...pane().querySelectorAll<HTMLButtonElement>('button')].find((item) => item.textContent?.includes(id))!
}
function setText(input: HTMLInputElement, value: string) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}
async function openPersonal() {
  const tab = button('个人会员')
  expect(tab).toBeDefined()
  await act(async () => tab!.click())
}

beforeEach(async () => {
  vi.resetAllMocks()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  api.alliances.mockResolvedValue([])
  api.users.mockResolvedValue({
    rows: [user, secondUser, { ...user, id: 53, username: '禁用账号', disabled: true },
      { ...user, id: 54, username: '管理员账号', baseRole: 'admin' }],
    total: 4, page: 1, pageSize: 20,
  })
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

describe('AdminMembershipPanel personal membership', () => {
  it('keeps the existing alliance tab and searches activated, non-admin website accounts by game role ID', async () => {
    expect(host.textContent).toContain('妖盟会员管理')
    expect(api.users).not.toHaveBeenCalled()
    await openPersonal()
    expect(pane().textContent).toContain('会员甲')
    expect(pane().textContent).not.toContain('禁用账号')
    expect(pane().textContent).not.toContain('管理员账号')
    const form = pane().querySelector('form')!
    await act(async () => setText(form.querySelector('input')!, user.gameRoleId))
    await act(async () => form.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true })))
    expect(api.users).toHaveBeenLastCalledWith(expect.objectContaining({ search: user.gameRoleId, status: 'active' }))
    expect(api.details).not.toHaveBeenCalled()
  })

  it('preselects current guild from the server and renews only the selected account', async () => {
    const details = { userId: user.id, candidates: [historical, current], defaultGuild: scoped(current), membership: null }
    api.details.mockResolvedValue(details)
    api.renew.mockResolvedValue({ ...details, membership: { ...membership, ...current } })
    await openPersonal()
    await act(async () => accountButton(user.gameRoleId).click())
    expect(api.details).toHaveBeenCalledExactlyOnceWith(user.id)
    expect(guildSelect().selectedOptions[0].text).toContain('今日盟')
    expect(guildSelect().selectedOptions[0].text).toContain('当前在盟')
    const renew = button('续一个月', pane())!
    await act(async () => { renew.click(); renew.click() })
    expect(api.renew).toHaveBeenCalledExactlyOnceWith(user.id, { kind: 'month', guild: scoped(current) })
    expect(pane().querySelector('[role="status"]')?.textContent).toContain('已续费至')
  })

  it('preselects the server’s historical fallback and does not auto-select an ambiguous target', async () => {
    const contested = { ...historical, current: true, departedAt: null }
    const ambiguous = { userId: secondUser.id, candidates: [contested, current], defaultGuild: null, membership: null }
    api.details.mockResolvedValueOnce({ userId: user.id, candidates: [historical], defaultGuild: scoped(historical), membership })
      .mockResolvedValueOnce(ambiguous)
    api.renew.mockResolvedValue({ ...ambiguous, membership: { ...membership, ...current } })
    await openPersonal()
    await act(async () => accountButton(user.gameRoleId).click())
    expect(guildSelect().selectedOptions[0].text).toContain('曾经在盟')
    expect(button('续一周', pane())?.disabled).toBe(false)
    await act(async () => accountButton(secondUser.gameRoleId).click())
    expect(guildSelect().value).toBe('')
    expect(button('续一周', pane())?.disabled).toBe(true)
    expect(api.renew).not.toHaveBeenCalled()
    const currentOption = [...guildSelect().options].find((option) => option.text.includes('今日盟'))!
    await act(async () => {
      guildSelect().value = currentOption.value
      guildSelect().dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(button('续一周', pane())?.disabled).toBe(false)
    await act(async () => button('续一周', pane())!.click())
    expect(api.renew).toHaveBeenCalledExactlyOnceWith(secondUser.id, { kind: 'week', guild: scoped(current) })
  })

  it('never restores a stale guild lookup after the selected account changes', async () => {
    let firstResult!: (result: unknown) => void
    api.details.mockReturnValueOnce(new Promise((resolve) => { firstResult = resolve }))
      .mockResolvedValueOnce({ userId: secondUser.id, candidates: [], defaultGuild: null, membership: null })
    await openPersonal()
    await act(async () => accountButton(user.gameRoleId).click())
    await act(async () => accountButton(secondUser.gameRoleId).click())
    await act(async () => firstResult({ userId: user.id, candidates: [historical], defaultGuild: scoped(historical), membership }))
    expect(pane().querySelector('aside h3')?.textContent).toBe(secondUser.username)
    expect(pane().querySelector('aside')?.textContent).toContain('暂无可核对的在盟或退盟记录')
    expect(guildSelect().disabled).toBe(true)
    expect(button('续一周', pane())?.disabled).toBe(true)
  })
})
