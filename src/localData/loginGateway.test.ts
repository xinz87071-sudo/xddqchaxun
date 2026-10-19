import { describe, expect, it } from 'vitest'
import { sanitizeLoginGatewayJob, validateLoginServerSelection } from './loginGateway'

const at = '2026-10-19T10:00:00Z'
const fixture = { schemaVersion: 2, type: 'login-gateway', id: 'fixture', accountId: 'cross-fixture',
  status: 'failed', createdAt: at, errorCode: 'server_selection_required',
  server: { candidates: [311183, 3105596] } }
describe('login gateway public boundary', () => {
  it('projects versioned jobs without secret values, paths or raw error text', () => {
    const safe = sanitizeLoginGatewayJob({ ...fixture, token: 'PRIVATE', loginMaterialPath: 'PRIVATE', message: 'PRIVATE',
      material: { materialPathPresent: true, token: 'PRIVATE' }, login: { password: 'PRIVATE' } })
    expect(safe?.state).toBe('needs_selection')
    expect(safe?.serverCandidates).toEqual([311183, 3105596])
    expect(JSON.stringify(safe)).not.toContain('PRIVATE')
    expect(sanitizeLoginGatewayJob({ ...fixture, schemaVersion: true })).toBeUndefined()
  })
  it('binds selection to account, task, allowed numeric candidate and freshness', () => {
    const now = Date.parse(at) + 60_000
    expect(validateLoginServerSelection({ serverId: 3105596, selectionJobId: 'fixture' }, fixture, 'cross-fixture', now)).toBe(3105596)
    for (const [input, account, time] of [
      [{ serverId: 311999, selectionJobId: 'fixture' }, 'cross-fixture', now],
      [{ serverId: '311183', selectionJobId: 'fixture' }, 'cross-fixture', now],
      [{ serverId: 311183, selectionJobId: 'other' }, 'cross-fixture', now],
      [{ serverId: 311183, selectionJobId: 'fixture' }, 'other-account', now],
      [{ serverId: 311183, selectionJobId: 'fixture' }, 'cross-fixture', now + 31 * 60_000],
    ] as const) expect(() => validateLoginServerSelection(input, fixture, account, time)).toThrow('login_server_selection_invalid')
    expect(() => validateLoginServerSelection({ serverId: 311183, selectionJobId: 'fixture' }, { ...fixture, status: 'running' }, 'cross-fixture', now)).toThrow('login_server_selection_invalid')
  })
  it('does not convert material readiness into WSS proof or accept unsafe candidates', () => {
    const safe = sanitizeLoginGatewayJob({ ...fixture, server: { candidates: [true, 'PRIVATE'] },
      loginDiagnostics: { version: 1, stages: { material: { status: 'ready', at } } } })
    expect(safe?.serverCandidates).toEqual([])
    expect(safe?.loginDiagnostics?.stages.wss_login).toBeUndefined()
    expect(JSON.stringify(safe)).not.toContain('PRIVATE')
  })
})
