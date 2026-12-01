import type { IncomingMessage, ServerResponse } from 'node:http'
import { describe, expect, it, vi } from 'vitest'
import { createAdminPersonalMembershipRouteHandler } from './adminPersonalMembershipRoutes.ts'
import type { SiteUser } from './siteAuth.ts'

const admin = { id: 1, role: 'admin' } as SiteUser
const guild = { regionId: 14, unionId: '3140782919' }
const details = {
  userId: 42, candidates: [], defaultGuild: guild,
  membership: { ...guild, active: true, expiresAt: '2027-01-01T00:00:00.000Z', allianceName: '妖盟', regionName: '跨服' },
}

function fixture() {
  const siteAuth = {
    personalMembershipDetails: vi.fn(() => details),
    renewPersonalMembership: vi.fn(() => details),
  }
  const sendJson = vi.fn()
  const sendAuthError = vi.fn()
  const audit = vi.fn()
  const res = { setHeader: vi.fn() } as unknown as ServerResponse
  const handler = createAdminPersonalMembershipRouteHandler({ siteAuth, sendJson, sendAuthError, audit })
  const req = (method: string) => ({ method } as IncomingMessage)
  const route = (method: string, localUser: SiteUser | null = admin, body: unknown = {}, userId = '42') =>
    handler({ req: req(method), res, localUser, pathname: `/api/admin/users/${userId}/personal-membership`, body })
  return { siteAuth, sendJson, sendAuthError, audit, res, route }
}

describe('admin personal membership route', () => {
  it('does not read or grant anything for ordinary members', () => {
    const f = fixture()
    expect(f.route('GET', null)).toBe(true)
    expect(f.route('POST', { ...admin, role: 'member' }, { kind: 'month' })).toBe(true)
    expect(f.sendJson.mock.calls.map(call => call[1])).toEqual([403, 403])
    expect(f.siteAuth.personalMembershipDetails).not.toHaveBeenCalled()
    expect(f.siteAuth.renewPersonalMembership).not.toHaveBeenCalled()
  })

  it('reads selected account details without caching', () => {
    const f = fixture()
    expect(f.route('GET')).toBe(true)
    expect(f.siteAuth.personalMembershipDetails).toHaveBeenCalledWith(admin, 42)
    expect(f.res.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store')
    expect(f.sendJson).toHaveBeenCalledWith(f.res, 200, details)
  })

  it('validates duration, guild shape, and account ID without mutating', () => {
    const f = fixture()
    for (const body of [null, { kind: 'custom-days', days: '7' }, { kind: 'custom-days', days: 0 },
      { kind: 'month', guild: { ...guild, regionId: '14' } }, { kind: 'month', guild: null }]) {
      expect(f.route('POST', admin, body)).toBe(true)
    }
    expect(f.route('POST', admin, { kind: 'month' }, '9007199254740992')).toBe(true)
    expect(f.sendJson.mock.calls.map(call => call[1])).toEqual([400, 400, 400, 400, 400, 400])
    expect(f.siteAuth.renewPersonalMembership).not.toHaveBeenCalled()
    expect(f.audit).not.toHaveBeenCalled()
  })

  it('passes only the requested guild and supported duration and audits the actual renewal', () => {
    const f = fixture()
    expect(f.route('POST', admin, { kind: 'custom-days', days: 12, guild, gameRoleId: '999999' })).toBe(true)
    expect(f.siteAuth.renewPersonalMembership).toHaveBeenCalledExactlyOnceWith(admin, 42, { kind: 'custom-days', days: 12 }, guild)
    expect(f.audit).toHaveBeenCalledWith(expect.anything(), admin, {
      targetUserId: 42, regionId: 14, unionId: guild.unionId, expiresAt: details.membership.expiresAt,
    })
    expect(f.sendJson).toHaveBeenCalledWith(f.res, 200, details)
  })
})
