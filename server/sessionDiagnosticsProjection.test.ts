import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { createGuixuService } from './guixu.js'
import { sanitizeJiuyouAllGroupsJob } from './jiuyouAllGroups.js'
import { projectManualRatingBackfillJob } from './manualRatingBackfill.js'

const evidence = {
  version: 1, token: 'PRIVATE-FIXTURE',
  stages: {
    wss_connect: { status: 'passed', at: '2026-10-15T00:00:00Z', url: 'PRIVATE-FIXTURE' },
    wss_login: { status: 'rejected', at: '2026-10-15T00:00:01Z', code: 9999, password: 'PRIVATE-FIXTURE' },
  }, lastFailure: { phase: 'wss_login', token: 'PRIVATE-FIXTURE' },
}

describe('game session job diagnostic projections', () => {
  it('keeps per-account Jiuyou evidence but never arbitrary payload fields', () => {
    const safe = sanitizeJiuyouAllGroupsJob({ accounts: [{ index: 1, status: 'failed', loginDiagnostics: evidence }] })
    expect(safe).toMatchObject({ accounts: [{ loginDiagnostics: { lastFailure: { phase: 'wss_login', code: 9999 } } }] })
    expect(JSON.stringify(safe)).not.toContain('PRIVATE-FIXTURE')
  })

  it('keeps manual-rating diagnostics separate from rating success and cleans them', () => {
    const safe = projectManualRatingBackfillJob({ type: 'manual-rating-backfill', jobId: 'fixture',
      status: 'completed_with_failures', phase: 'summarizing', requestedMinSid: 1, requestedMaxSid: 2,
      targetUnionTotal: 1, loginDiagnosticsByAccount: [{ accountId: 'fixture', loginDiagnostics: evidence }],
    })
    expect(safe).toMatchObject({ loginDiagnosticsByAccount: [{ accountId: 'fixture', loginDiagnostics: {
      stages: { wss_login: { status: 'rejected', code: 9999 } },
    } }] })
    expect(JSON.stringify(safe)).not.toContain('PRIVATE-FIXTURE')
  })

  it('preserves Guixu stage and numeric code through manifest and public job projection', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'xddq-safe-login-evidence-'))
    const runtimeRoot = path.join(root, 'runtime')
    const outputsRoot = path.join(root, 'outputs')
    const id = '00000000-0000-4000-8000-000000000001'
    const directory = path.join(outputsRoot, 'guixu_jobs', id)
    await mkdir(runtimeRoot, { recursive: true })
    await mkdir(directory, { recursive: true })
    const service = createGuixuService({ runtimeRoot, outputsRoot })
    try {
      await writeFile(path.join(directory, 'job.json'), JSON.stringify({ id, type: 'guixu-collection',
        source: 'pool', accountId: 'PRIVATE-FIXTURE', status: 'error', stage: 'error',
        createdAt: '2026-10-15T00:00:00Z', updatedAt: '2026-10-15T00:00:01Z',
        loginDiagnostics: evidence, allianceSummaries: [],
      }))
      const safe = await service.getJob(id)
      expect(safe?.loginDiagnostics).toMatchObject({ lastFailure: { phase: 'wss_login', code: 9999 } })
      expect(JSON.stringify(safe)).not.toContain('PRIVATE-FIXTURE')
    } finally {
      await service.close()
      await rm(root, { recursive: true, force: true })
    }
  })
})
