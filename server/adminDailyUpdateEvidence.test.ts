import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadAdminDailyUpdateEvidence } from './adminDailyUpdateEvidence.ts'

const roots: string[] = []

async function writeJson(root: string, relativePath: string, value: unknown) {
  const target = path.join(root, relativePath)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, JSON.stringify(value), 'utf8')
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe('admin daily update evidence', () => {
  it('uses only current-day artifacts and the newest member failure summary', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'wendingtai-daily-evidence-'))
    roots.push(root)
    await writeJson(root, 'full_union_pool/full_union_data_latest.json', {
      completedAt: '2026-08-02T10:00:00+08:00',
      results: [{ status: 'failed', union_id: '200', source_region_id: 2, error: '请求超时' }],
    })
    await writeJson(root, 'full_member_pool/full_member_summary_20260801_235959.json', {
      completedAt: '2026-08-01T23:59:59+08:00',
      unionFailures: [{ union_id: '100', region_id: 1, error: '旧失败' }],
    })
    await writeJson(root, 'full_member_pool/full_member_summary_20260802_130000.json', {
      completedAt: '2026-08-02T13:00:00+08:00',
      unionFailures: [{ union_id: '200', region_id: 2, error: '成员详情返回错误' }],
    })
    await writeJson(root, 'collection_jobs/union.json', {
      type: 'full-union-update',
      status: 'failed',
      createdAt: '2026-08-02T10:00:00+08:00',
      finishedAt: '2026-08-02T10:01:00+08:00',
      message: '全盟采集任务失败',
    })
    await writeJson(root, 'collection_jobs/member.json', {
      type: 'full-member-update',
      status: 'failed',
      createdAt: '2026-08-02T13:00:00+08:00',
      finishedAt: '2026-08-02T13:01:00+08:00',
      message: '成员采集任务失败',
    })

    const evidence = await loadAdminDailyUpdateEvidence(root, '2026-08-02')

    expect(evidence).toEqual({
      allianceResults: [{ status: 'failed', union_id: '200', source_region_id: 2, error: '请求超时' }],
      memberFailures: [{ union_id: '200', region_id: 2, error: '成员详情返回错误' }],
      allianceJobMessage: '全盟采集任务失败',
      memberJobMessage: '成员采集任务失败',
    })
  })
})
