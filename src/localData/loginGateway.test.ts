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

describe('reported provider is public metadata, not a guessed mode', () => {
  it.each(['legacy', 'authorized_resume', 'ni'] as const)('retains %s across projection, including interrupted tasks', (loginProvider) => {
    const job = sanitizeLoginGatewayJob({ ...fixture, loginProvider, detail: 'PRIVATE' })
    expect(job?.loginProvider).toBe(loginProvider)
    expect(sanitizeLoginGatewayJob(job)?.loginProvider).toBe(loginProvider)
    expect(JSON.stringify(job)).not.toContain('PRIVATE')
  })

  it.each([null, undefined, 'unknown', 'legacy PRIVATE', 'ni PRIVATE', ['legacy'], { name: 'PRIVATE' }])('drops absent or invalid metadata (%j)', (loginProvider) => {
    const job = sanitizeLoginGatewayJob({ ...fixture, loginProvider, source: 'pool' })
    expect(job).not.toHaveProperty('loginProvider')
    expect(job).not.toHaveProperty('sessionResumed')
    expect(JSON.stringify(job)).not.toContain('PRIVATE')
  })

  it.each([true, false])('retains NI sessionResumed=%s only for NI tasks', (sessionResumed) => {
    const job = sanitizeLoginGatewayJob({ ...fixture, loginProvider: 'ni', sessionResumed })
    expect(job?.loginProvider).toBe('ni')
    expect(job?.sessionResumed).toBe(sessionResumed)
    expect(sanitizeLoginGatewayJob(job)?.sessionResumed).toBe(sessionResumed)
  })

  it.each([
    { loginProvider: 'legacy', sessionResumed: true },
    { loginProvider: 'authorized_resume', sessionResumed: true },
    { loginProvider: 'ni', sessionResumed: 'true' },
    { loginProvider: 'ni', sessionResumed: 1 },
    { loginProvider: 'ni', sessionResumed: null },
  ])('drops sessionResumed when it is not a boolean NI report (%j)', ({ loginProvider, sessionResumed }) => {
    const job = sanitizeLoginGatewayJob({ ...fixture, loginProvider, sessionResumed })
    expect(job).not.toHaveProperty('sessionResumed')
  })
})

describe('safe gateway failure details', () => {
  it('preserves a diagnostic category and never echoes exception text or invents a phase', () => {
    const raw = { ...fixture, errorCode: 'gateway_contract_error', message: 'NEVER_ECHO', loginDiagnostics: undefined }
    const receipt = sanitizeLoginGatewayJob(raw)
    expect(receipt?.errorCode).toBe('gateway_contract_error')
    expect(receipt?.message).toContain('数据类型或调用参数')
    expect(receipt?.login?.phase).toBeUndefined()
    expect(sanitizeLoginGatewayJob(receipt)?.message).toBe(receipt?.message)
    expect(JSON.stringify(receipt)).not.toContain('NEVER_ECHO')
  })
  it('does not interpret a legacy fallback receipt as a confirmed material failure', () => {
    const old = { ...fixture, errorCode: undefined, createdAt: at, finishedAt: at,
      loginDiagnostics: { version: 1, stages: { material: { status: 'failed', at } } } }
    const result = sanitizeLoginGatewayJob(old)
    expect(result?.message).toContain('未记录具体原因')
    expect(sanitizeLoginGatewayJob({ ...old, errorCode: 'toString', message: 'NEVER_ECHO' })?.errorCode).toBeUndefined()
  })
})
