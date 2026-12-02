// @vitest-environment jsdom
import type { AxiosAdapter } from 'axios'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../api/client'
import type { AdminUserListItem } from '../api/types'
import { AdminUserPanel } from './AdminUserPanel'

const user: AdminUserListItem = {
  id: 17, username: '旧号主', baseRole: 'user', effectiveRole: 'member',
  gameRoleId: '3118815687', gameRoleName: '测试角色',
  allianceId: 0, allianceName: '测试妖盟', regionId: 1, regionName: '测试山头', unionId: '101',
  disabled: true, createdAt: '2026-10-09T00:00:00.000Z', updatedAt: '2026-10-09T00:00:00.000Z',
  membershipActive: true, membershipExpiresAt: '2027-10-09T00:00:00.000Z',
  activeSessionCount: 0, lastSessionAt: null, miniBound: true, miniBoundAt: null,
  miniUnboundAt: null, miniRebindAvailableAt: null,
}
const admin: AdminUserListItem = {
  ...user, id: 1, username: '受保护管理员', baseRole: 'admin', effectiveRole: 'admin',
}
const originalAdapter = api.defaults.adapter
let root: Root
let host: HTMLDivElement
let rows: AdminUserListItem[]
let deleteResult: (id: number) => Promise<unknown>
const confirm = vi.fn()

const adapter = vi.fn<AxiosAdapter>(async (config) => {
  let data: unknown
  if (config.method === 'get' && config.url === '/admin/users') {
    const { page, pageSize } = config.params as { page: number; pageSize: number }
    data = { rows: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize }
  } else if (config.method === 'delete' && config.url?.startsWith('/admin/users/')) {
    data = await deleteResult(Number(config.url.split('/').pop()))
  } else {
    throw new Error(`Unexpected request: ${config.method} ${config.url}`)
  }
  return { data, status: 200, statusText: 'OK', headers: {}, config }
})

async function render() {
  await act(async () => root.render(<AdminUserPanel />))
}

function button(text: string) {
  return [...host.querySelectorAll('button')].find((element) => element.textContent?.includes(text))
}

function detail() {
  return host.querySelector('[aria-label="账号详情"]')?.textContent
}

function deleteRequests() {
  return adapter.mock.calls.filter(([config]) => config.method === 'delete')
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('confirm', confirm)
  confirm.mockReset().mockReturnValue(true)
  adapter.mockClear()
  api.defaults.adapter = adapter
  rows = [user, admin]
  deleteResult = async (id) => {
    rows = rows.filter((row) => row.id !== id)
    return { userId: id, revokedSessions: 0 }
  }
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  api.defaults.adapter = originalAdapter
  vi.unstubAllGlobals()
})

describe('账号管理删除账号', () => {
  it('asks before deleting a disabled account and never displays deletion for admins', async () => {
    confirm.mockReturnValue(false)
    await render()
    expect(button('删除账号')).toBeDefined()
    await act(async () => button('删除账号')!.click())
    const prompt = confirm.mock.calls[0]?.[0] as string
    for (const text of ['旧号主', '3118815687', '重新注册', '小程序', '个人会员']) {
      expect(prompt).toContain(text)
    }
    expect(deleteRequests()).toHaveLength(0)
    await act(async () => button('受保护管理员')!.click())
    expect(button('删除账号')).toBeUndefined()
  })

  it('deletes the original website account once and refreshes without losing a different selection', async () => {
    let finishDelete!: () => void
    deleteResult = (id) => new Promise((resolve) => {
      finishDelete = () => {
        rows = rows.filter((row) => row.id !== id)
        resolve({ userId: id, revokedSessions: 0 })
      }
    })
    await render()
    await act(async () => {
      const control = button('删除账号')!
      control.click()
      control.click()
    })
    expect(deleteRequests()).toHaveLength(1)
    expect(deleteRequests()[0]![0]).toMatchObject({ url: '/admin/users/17', data: undefined })
    expect(button('删除账号')?.disabled).toBe(true)
    await act(async () => button('受保护管理员')!.click())
    await act(async () => finishDelete())
    expect(detail()).toContain('受保护管理员')
    expect(button('旧号主')).toBeUndefined()
    expect(host.querySelector('[role="status"]')?.textContent).toContain('可重新注册')
    expect(adapter.mock.calls.filter(([config]) => config.method === 'get')).toHaveLength(2)
  })

  it('returns to an existing page after deleting the only account on the last page', async () => {
    rows = [
      ...Array.from({ length: 20 }, (_, index) => ({ ...admin, id: index + 100, username: `admin-${index}` })),
      user,
    ]
    await render()
    await act(async () => button('下一页')!.click())
    expect(detail()).toContain('旧号主')
    await act(async () => button('删除账号')!.click())
    expect(host.querySelector('.admin-user-pagination')?.textContent).toContain('第 1 / 1 页')
    expect(detail()).toContain('admin-0')
  })

  it('keeps the account selected and shows the error when deletion fails', async () => {
    deleteResult = async () => { throw { response: { data: { message: '服务端拒绝删除' } } } }
    await render()
    await act(async () => button('删除账号')!.click())
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('服务端拒绝删除')
    expect(host.querySelector('[role="status"]')).toBeNull()
    expect(detail()).toContain('旧号主')
    expect(button('删除账号')?.disabled).toBe(false)
  })
})
