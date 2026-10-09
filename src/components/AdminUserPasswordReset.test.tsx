import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AdminUserListItem } from '../api/types'

const apiMocks = vi.hoisted(() => ({ resetAdminUserPassword: vi.fn() }))

const hookHarness = vi.hoisted(() => {
  let stateValues: unknown[] = []
  let refValues: Array<{ current: unknown }> = []
  let stateCursor = 0
  let refCursor = 0

  return {
    reset(values: unknown[]) {
      stateValues = values
      refValues = []
      stateCursor = 0
      refCursor = 0
    },
    beginRender() {
      stateCursor = 0
      refCursor = 0
    },
    stateAt(index: number) {
      return stateValues[index]
    },
    useState<T>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void] {
      const index = stateCursor++
      if (!(index in stateValues)) {
        stateValues[index] = typeof initial === 'function' ? (initial as () => T)() : initial
      }
      return [
        stateValues[index] as T,
        (next) => {
          stateValues[index] = typeof next === 'function'
            ? (next as (previous: T) => T)(stateValues[index] as T)
            : next
        },
      ]
    },
    useEffect() {},
    useMemo<T>(factory: () => T) {
      return factory()
    },
    useCallback<T extends (...args: any[]) => any>(callback: T) {
      return callback
    },
    useRef<T>(initial: T) {
      const index = refCursor++
      if (!refValues[index]) refValues[index] = { current: initial }
      return refValues[index] as { current: T }
    },
  }
})

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    useState: hookHarness.useState,
    useEffect: hookHarness.useEffect,
    useMemo: hookHarness.useMemo,
    useCallback: hookHarness.useCallback,
    useRef: hookHarness.useRef,
  }
})

vi.mock('../api/endpoints', () => ({
  clearAdminMiniBindingCooldown: vi.fn(),
  fetchAdminUsers: vi.fn(),
  forceLogoutAdminUser: vi.fn(),
  resetAdminUserPassword: apiMocks.resetAdminUserPassword,
  setAdminUserDisabled: vi.fn(),
}))

import { resetAdminUserPassword } from '../api/endpoints'
import { AdminUserPanel } from './AdminUserPanel'

type TestElement = {
  type?: unknown
  props?: {
    children?: unknown
    className?: string
    disabled?: boolean
    onClick?: (...args: unknown[]) => unknown
  }
}

function createUser(id: number, username: string, role: 'user' | 'admin' = 'user'): AdminUserListItem {
  return {
    id,
    username,
    baseRole: role,
    effectiveRole: role,
    gameRoleId: `game-${id}`,
    gameRoleName: `角色 ${id}`,
    allianceId: 0,
    allianceName: '',
    regionId: 1,
    regionName: '测试山头',
    unionId: '',
    disabled: false,
    createdAt: '2026-10-09T00:00:00.000Z',
    updatedAt: '2026-10-09T00:00:00.000Z',
    membershipActive: false,
    membershipExpiresAt: null,
    activeSessionCount: 2,
    lastSessionAt: null,
    miniBound: false,
    miniBoundAt: null,
    miniUnboundAt: null,
    miniRebindAvailableAt: null,
  }
}

function seedPanel(rows: AdminUserListItem[], selectedId: number) {
  hookHarness.reset([
    '',
    '',
    'all',
    'all',
    1,
    { rows, total: rows.length, page: 1, pageSize: 20 },
    selectedId,
    false,
    false,
    '',
    '',
  ])
}

function renderTree() {
  hookHarness.beginRender()
  return AdminUserPanel() as unknown as TestElement
}

function textOf(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (!node || typeof node !== 'object') return ''
  return textOf((node as TestElement).props?.children)
}

function findButtons(node: unknown): TestElement[] {
  if (Array.isArray(node)) return node.flatMap(findButtons)
  if (!node || typeof node !== 'object') return []
  const element = node as TestElement
  if (!element.props) return []
  return [
    ...(element.type === 'button' ? [element] : []),
    ...findButtons(element.props.children),
  ]
}

function findButton(tree: TestElement, label: string) {
  return findButtons(tree).find((button) => textOf(button).includes(label))
}

function installConfirmation(answer: boolean) {
  const confirm = vi.fn(() => answer)
  vi.stubGlobal('window', { confirm })
  return confirm
}

beforeEach(() => {
  apiMocks.resetAdminUserPassword.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('AdminUserPanel password reset', () => {
  it('asks for confirmation and sends no request when cancelled', () => {
    const user = createUser(17, 'alice')
    seedPanel([user], user.id)
    const confirm = installConfirmation(false)
    const button = findButton(renderTree(), '重置密码')

    expect(button).toBeDefined()
    button?.props?.onClick?.()

    expect(confirm).toHaveBeenCalledWith('账号“alice”的密码将重置为用户名“alice”，该账号将退出登录。确认继续吗？')
    expect(resetAdminUserPassword).not.toHaveBeenCalled()
  })

  it('prevents duplicate submits, updates the original target after selection changes, and reports success', async () => {
    const target = createUser(17, 'alice')
    const other = createUser(24, 'bob')
    const updatedTarget = { ...target, activeSessionCount: 0, lastSessionAt: null }
    const confirm = installConfirmation(true)
    let resolveRequest!: (response: {
      ok: true
      user: AdminUserListItem
      revokedSessions: number
      revokedMiniSessions: number
    }) => void
    apiMocks.resetAdminUserPassword.mockReturnValue(new Promise((resolve) => {
      resolveRequest = resolve
    }))
    seedPanel([target, other], target.id)

    const initialTree = renderTree()
    const resetButton = findButton(initialTree, '重置密码')
    resetButton?.props?.onClick?.()
    resetButton?.props?.onClick?.()

    expect(confirm).toHaveBeenCalledTimes(1)
    expect(resetAdminUserPassword).toHaveBeenCalledTimes(1)
    expect(resetAdminUserPassword).toHaveBeenCalledWith(target.id)

    const pendingTree = renderTree()
    expect(findButton(pendingTree, '重置密码')?.props?.disabled).toBe(true)
    const otherAccountButton = findButtons(pendingTree).find((button) => (
      button.props?.className === 'admin-user-select' && textOf(button).includes('bob')
    ))
    otherAccountButton?.props?.onClick?.()
    renderTree()
    expect(hookHarness.stateAt(6)).toBe(other.id)

    resolveRequest({
      ok: true,
      user: updatedTarget,
      revokedSessions: 2,
      revokedMiniSessions: 1,
    })

    await vi.waitFor(() => expect(hookHarness.stateAt(9)).toBe('账号 alice 的密码已重置为用户名。'))

    expect((hookHarness.stateAt(5) as { rows: AdminUserListItem[] }).rows).toEqual([updatedTarget, other])
    expect(hookHarness.stateAt(6)).toBe(other.id)
    expect(hookHarness.stateAt(8)).toBe(false)
    expect(hookHarness.stateAt(10)).toBe('')
  })

  it('surfaces the server error, does not report success, and re-enables the control', async () => {
    const user = createUser(31, 'charlie')
    seedPanel([user], user.id)
    installConfirmation(true)
    apiMocks.resetAdminUserPassword.mockRejectedValue({ response: { data: { message: '服务端拒绝重置' } } })

    findButton(renderTree(), '重置密码')?.props?.onClick?.()

    await vi.waitFor(() => expect(hookHarness.stateAt(10)).toBe('服务端拒绝重置'))

    expect(hookHarness.stateAt(9)).toBe('')
    expect(hookHarness.stateAt(8)).toBe(false)
    expect(findButton(renderTree(), '重置密码')?.props?.disabled).toBe(false)
  })

  it('does not expose the reset control for protected admin accounts', () => {
    const admin = createUser(1, 'root-admin', 'admin')
    seedPanel([admin], admin.id)

    const tree = renderTree()

    expect(findButton(tree, '重置密码')).toBeUndefined()
    expect(textOf(tree)).toContain('管理员账号受保护')
    expect(resetAdminUserPassword).not.toHaveBeenCalled()
  })
})
