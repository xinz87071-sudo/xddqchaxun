// @vitest-environment jsdom
import { AxiosError, type AxiosAdapter } from 'axios'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import type { MeUser } from '../api/types'
import { AccountPage } from './AccountPage'

const { useAuth } = vi.hoisted(() => ({ useAuth: vi.fn() }))
vi.mock('../auth/AuthContext', () => ({ useAuth }))

const regularUser: MeUser = {
  id: 42, username: '普通用户', role: 'user', role_name: '角色名', role_id: '1024', alliance_id: 0,
  alliance_name: '注册时的妖盟', region_id: 0, union_id: '', total_power: '', region_name: '',
  parent_alliance: '', flagship_active: false, flagship_expires_at: null,
}
const opened = {
  id: 12, operation: 'open', unit: 'week', duration: 1, occurredAt: '2026-12-03 12:00',
  previousExpiresAt: null, expiresAt: '2026-12-10 12:00',
}
const renewed = {
  id: 13, operation: 'renew', unit: 'month', duration: 1, occurredAt: '2026-12-09 10:00',
  previousExpiresAt: '2026-12-10 12:00', expiresAt: '2027-01-10 12:00',
  operator: '不得显示的管理员姓名',
}
const reduced = {
  id: 14, operation: 'reduce', unit: 'day', duration: 3, occurredAt: '2026-12-10 09:30',
  previousExpiresAt: '2027-01-10 12:00', expiresAt: '2027-01-07 12:00',
}
const originalAdapter = api.defaults.adapter
const historyRequests = vi.fn<(cursor?: number) => Promise<unknown>>()
let host: HTMLElement
let root: Root

const adapter: AxiosAdapter = async (config) => {
  const response = (data: unknown, status = 200) => ({ data, status, statusText: String(status), headers: {}, config })
  if (config.method === 'get' && config.url === '/mini/binding/status') {
    return response({ bound: false })
  }
  if (config.method === 'get' && config.url === '/user/membership-history') {
    if (config.params && Object.keys(config.params).some((key) => key !== 'beforeId')) {
      throw new Error('请求不应携带任何妖盟选择参数')
    }
    const body = await historyRequests(config.params?.beforeId)
    if (body && typeof body === 'object' && 'error' in body) {
      const status = body.error === 'invalid_history_cursor' ? 400 : 404
      throw new AxiosError(`HTTP ${status}`, undefined, config, undefined, response(body, status))
    }
    return response(body)
  }
  throw new Error(`Unexpected request: ${config.method} ${config.url}`)
}

async function mount() {
  await act(async () => root.render(<AccountPage />))
}

function button(label: string) {
  return [...host.querySelectorAll('button')].find(element => element.textContent?.trim() === label)
}

function history() {
  return host.querySelector('[aria-label="妖盟会员续费记录"]')
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  useAuth.mockReturnValue({ user: regularUser, logout: vi.fn() })
  historyRequests.mockReset()
  api.defaults.adapter = adapter
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  api.defaults.adapter = originalAdapter
  host.remove()
  vi.unstubAllGlobals()
})

describe('个人中心妖盟会员续费记录', () => {
  it('lazily loads the current guild without restricting the entry to members or a bound guild', async () => {
    let finish!: (result: unknown) => void
    historyRequests.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await mount()
    expect(historyRequests).not.toHaveBeenCalled()
    const entry = button('查看妖盟续费记录')
    expect(entry?.closest('article')?.textContent).toContain('绑定妖盟')
    await act(async () => entry!.click())
    expect(history()?.textContent).toContain('正在加载续费记录')
    expect(historyRequests).toHaveBeenCalledExactlyOnceWith(undefined)
    await act(async () => finish({ allianceName: '当前真实妖盟', rows: [reduced, renewed, opened], nextBeforeId: null }))
    const text = history()?.textContent
    for (const item of ['当前真实妖盟', '开通 +1 周', '续费 +1 个月', '扣减 −3 天', '2026-12-09 10:00', '2026-12-10 12:00', '2027-01-10 12:00', '原到期：', '变更后到期：']) {
      expect(text).toContain(item)
    }
    expect(text).not.toContain('注册时的妖盟')
    expect(text).not.toContain('不得显示的管理员姓名')
  })

  it('pages to older records and returns to the newest records', async () => {
    historyRequests
      .mockResolvedValueOnce({ allianceName: '当前真实妖盟', rows: [renewed], nextBeforeId: 13 })
      .mockResolvedValueOnce({ allianceName: '当前真实妖盟', rows: [opened], nextBeforeId: null })
      .mockResolvedValueOnce({ allianceName: '当前真实妖盟', rows: [renewed], nextBeforeId: 13 })
    await mount()
    await act(async () => button('查看妖盟续费记录')!.click())
    expect(history()?.textContent).toContain('续费 +1 个月')
    await act(async () => button('更早记录')!.click())
    expect(historyRequests).toHaveBeenLastCalledWith(13)
    expect(history()?.textContent).toContain('开通 +1 周')
    expect(history()?.textContent).not.toContain('续费 +1 个月')
    await act(async () => button('较新记录')!.click())
    expect(historyRequests).toHaveBeenLastCalledWith(undefined)
    expect(history()?.textContent).toContain('续费 +1 个月')
  })

  it('returns to the first page when a previous guild cursor is rejected', async () => {
    historyRequests
      .mockResolvedValueOnce({ allianceName: '旧妖盟', rows: [renewed], nextBeforeId: 13 })
      .mockResolvedValueOnce({ error: 'invalid_history_cursor', message: '当前妖盟已变动' })
      .mockResolvedValueOnce({ allianceName: '新妖盟', rows: [opened], nextBeforeId: 12 })
    await mount()
    await act(async () => button('查看妖盟续费记录')!.click())
    await act(async () => button('更早记录')!.click())
    expect(historyRequests.mock.calls).toEqual([[undefined], [13], [undefined]])
    expect(history()?.textContent).toContain('当前妖盟：新妖盟')
    expect(history()?.textContent).toContain('开通 +1 周')
    expect(history()?.textContent).not.toContain('旧妖盟')
    expect(history()?.querySelector('[role="alert"]')).toBeNull()
    expect(button('较新记录')?.disabled).toBe(true)
  })

  it('does not automatically retry an invalid cursor error on the first page', async () => {
    historyRequests.mockResolvedValue({ error: 'invalid_history_cursor', message: '续费记录分页位置无效' })
    await mount()
    await act(async () => button('查看妖盟续费记录')!.click())
    expect(history()?.querySelector('[role="alert"]')?.textContent).toContain('续费记录分页位置无效')
    expect(historyRequests).toHaveBeenCalledExactlyOnceWith(undefined)
  })

  it('shows a temporary error with retry, separately from having no renewal records', async () => {
    historyRequests.mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValueOnce({ allianceName: '已识别的空妖盟', rows: [], nextBeforeId: null })
    await mount()
    await act(async () => button('查看妖盟续费记录')!.click())
    expect(history()?.querySelector('[role="alert"]')?.textContent).toContain('续费记录加载失败')
    await act(async () => button('重试')!.click())
    expect(history()?.textContent).toContain('已识别的空妖盟')
    expect(history()?.textContent).toContain('暂无续费记录')
    expect(history()?.querySelector('[role="alert"]')).toBeNull()
  })

  it('does not fall back to a registered guild when the server cannot confirm a current guild', async () => {
    historyRequests.mockResolvedValueOnce({ error: 'current_alliance_not_found', message: '当前妖盟不可确认' })
    await mount()
    await act(async () => button('查看妖盟续费记录')!.click())
    expect(history()?.textContent).toContain('当前妖盟不可确认')
    expect(history()?.textContent).not.toContain('注册时的妖盟')
    expect(history()?.textContent).not.toContain('暂无续费记录')
  })
})
