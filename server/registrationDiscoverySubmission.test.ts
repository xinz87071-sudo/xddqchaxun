import { describe, expect, it, vi } from 'vitest'
import { submitRegistrationDiscovery, type RegistrationDiscoverySubmissionDependencies } from './registrationDiscoverySubmission.ts'

function dependencies(overrides: Partial<RegistrationDiscoverySubmissionDependencies> = {}) {
  return {
    isExcluded: vi.fn(() => false), activeJobId: vi.fn(() => undefined), isBusy: vi.fn(() => false),
    consumeRate: vi.fn(() => true), start: vi.fn(async () => 'job-1'), read: vi.fn(async () => ({ status: 'queued' })),
    ...overrides,
  }
}

describe('shared registration discovery admission', () => {
  it('validates and preserves string IDs before doing any work', async () => {
    const deps = dependencies()
    expect((await submitRegistrationDiscovery('bad', 'client', deps)).status).toBe(400)
    expect(deps.isExcluded).not.toHaveBeenCalled()
    expect(deps.start).not.toHaveBeenCalled()
    expect(await submitRegistrationDiscovery(' #12345678901234567890 ', 'client', deps)).toEqual({ status: 202, body: { jobId: 'job-1', status: 'queued' } })
    expect(deps.start).toHaveBeenCalledWith('12345678901234567890')
  })

  it('rejects excluded IDs before active-job, busy or rate lookup', async () => {
    const deps = dependencies({ isExcluded: vi.fn(() => true) })
    expect((await submitRegistrationDiscovery('3114326072', 'client', deps)).status).toBe(403)
    expect(deps.activeJobId).not.toHaveBeenCalled()
    expect(deps.isBusy).not.toHaveBeenCalled()
    expect(deps.consumeRate).not.toHaveBeenCalled()
    expect(deps.start).not.toHaveBeenCalled()
  })

  it('reuses active jobs without new rate consumption or another collection', async () => {
    const deps = dependencies({ activeJobId: vi.fn(() => 'existing'), isBusy: vi.fn(() => true), consumeRate: vi.fn(() => false) })
    expect(await submitRegistrationDiscovery('3114326072', 'client', deps)).toEqual({ status: 202, body: { jobId: 'existing', status: 'queued' } })
    expect(deps.isBusy).not.toHaveBeenCalled()
    expect(deps.consumeRate).not.toHaveBeenCalled()
    expect(deps.start).not.toHaveBeenCalled()
  })

  it('deduplicates concurrent submissions when the shared queue reserves before awaiting disk I/O', async () => {
    const activeJobs = new Map<string, string>()
    let starts = 0
    let consumed = 0
    let finishStart!: () => void
    const startGate = new Promise<void>((resolve) => { finishStart = resolve })
    const deps = dependencies({
      activeJobId: vi.fn((unionId: string) => activeJobs.get(unionId)),
      consumeRate: vi.fn(() => { consumed += 1; return true }),
      start: vi.fn(async (unionId: string) => {
        starts += 1
        const jobId = 'reserved-job'
        // Mirrors startRegistrationDiscoveryJob: publish its reservation synchronously,
        // before its first filesystem await.
        activeJobs.set(unionId, jobId)
        await startGate
        return jobId
      }),
    })

    const first = submitRegistrationDiscovery('3114326072', 'client', deps)
    const duplicate = submitRegistrationDiscovery('3114326072', 'client', deps)
    finishStart()
    const [firstResult, duplicateResult] = await Promise.all([first, duplicate])

    expect(firstResult).toEqual({ status: 202, body: { jobId: 'reserved-job', status: 'queued' } })
    expect(duplicateResult).toEqual(firstResult)
    expect(starts).toBe(1)
    expect(consumed).toBe(1)
  })

  it('does not consume quota or start while Guixu owns the collector', async () => {
    const deps = dependencies({ isBusy: vi.fn(() => true) })
    expect((await submitRegistrationDiscovery('3114326072', 'client', deps)).status).toBe(409)
    expect(deps.consumeRate).not.toHaveBeenCalled()
    expect(deps.start).not.toHaveBeenCalled()
  })

  it('enforces the same submission quota for both clients', async () => {
    const deps = dependencies({ consumeRate: vi.fn(() => false) })
    expect((await submitRegistrationDiscovery('3114326072', 'client', deps)).status).toBe(429)
    expect(deps.consumeRate).toHaveBeenCalledWith('client')
    expect(deps.start).not.toHaveBeenCalled()
  })

  it('returns the real accepted job status, or queued while its file is pending', async () => {
    const deps = dependencies({ read: vi.fn(async () => ({ status: 'running' })) })
    expect((await submitRegistrationDiscovery('3114326072', 'client', deps)).body).toEqual({ jobId: 'job-1', status: 'running' })
    deps.read = vi.fn(async () => null)
    expect((await submitRegistrationDiscovery('3114326072', 'client', deps)).body).toEqual({ jobId: 'job-1', status: 'queued' })
  })
})
