import { beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from './client'
import { resetAdminUserPassword } from './endpoints'
import type { AdminUserListResponse } from './types'

vi.mock('./client', () => ({ api: { post: vi.fn() } }))

const user: AdminUserListResponse['rows'][number] = {
  id: 42,
  username: 'reset-target',
  baseRole: 'user',
  effectiveRole: 'user',
  gameRoleId: 'game-role-42',
  gameRoleName: '测试角色',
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
  activeSessionCount: 0,
  lastSessionAt: null,
  miniBound: false,
  miniBoundAt: null,
  miniUnboundAt: null,
  miniRebindAvailableAt: null,
}

describe('resetAdminUserPassword', () => {
  beforeEach(() => vi.clearAllMocks())

  it('POSTs only the user-specific endpoint without a password or username body', async () => {
    const response = {
      ok: true as const,
      user,
      revokedSessions: 2,
      revokedMiniSessions: 1,
    }
    vi.mocked(api.post).mockResolvedValue({ data: response } as never)

    await expect(resetAdminUserPassword(user.id)).resolves.toEqual(response)

    expect(api.post).toHaveBeenCalledOnce()
    expect(vi.mocked(api.post).mock.calls[0]).toEqual(['/admin/users/42/reset-password'])
  })
})
