import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createGuildOverviewRecordsStore, GuildOverviewRecordStorageError } from './guildOverviewRecords.ts'
import type { OverviewRecordInput } from '../shared/guildOverviewRecords.ts'

const roots: string[] = []

async function createOutputsRoot() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'guild-overview-records-test-'))
  roots.push(root)
  const outputsRoot = path.join(root, 'outputs')
  await fs.mkdir(outputsRoot, { recursive: true })
  return outputsRoot
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})
const input: OverviewRecordInput = {
  activity: 'wanmeng',
  label: '第 1 轮',
  startDate: '2026-10-17',
  endDate: '2026-10-19',
  seasonName: '2026 秋季赛',
  seasonStartDate: '2026-10-01',
  seasonEndDate: '2026-10-31',
}

const snapshot = {
  activity: 'wanmeng',
  regionId: 411,
  unionId: 'union-records-a',
  queriedAt: '2026-10-18T00:00:00.000Z',
  roundId: 'round-1',
  roundLabel: '第 1 轮',
  tables: [{ id: 'rank', title: '妖盟榜', columns: ['妖盟', '积分'], rows: [['测试盟', 10]] }],
  warnings: [],
}

describe('guild overview records sqlite store', () => {
  it('keeps each guild partition durable while summary listing omits snapshots', async () => {
    const outputsRoot = await createOutputsRoot()
    const first = createGuildOverviewRecordsStore(outputsRoot)
    const second = createGuildOverviewRecordsStore(outputsRoot)
    const target = { regionId: 411, unionId: 'union-records-a' }
    const other = { regionId: 411, unionId: 'union-records-b' }
    const createdAt = '2026-10-18T00:00:00.000Z'
    const summary = first.saveMetadata(target, input, null, createdAt)
    first.saveSnapshot(target, summary.id, snapshot, snapshot.queriedAt)

    expect(await fs.stat(path.join(outputsRoot, 'guild_overview_records.sqlite3'))).toBeTruthy()
    expect(second.list(target.regionId, target.unionId)).toEqual([expect.objectContaining({
      id: summary.id,
      activity: 'wanmeng',
      label: '第 1 轮',
      queriedAt: snapshot.queriedAt,
      legacy: false,
    })])
    expect(JSON.stringify(second.list(target.regionId, target.unionId))).not.toContain('tables')
    expect(second.get(target, summary.id)).toMatchObject({ ...summary, queriedAt: snapshot.queriedAt, snapshot })
    expect(second.list(other.regionId, other.unionId)).toEqual([])
  })

  it('rejects duplicate activity/season/label metadata and prevents changing an existing activity type', async () => {
    const store = createGuildOverviewRecordsStore(await createOutputsRoot())
    const target = { regionId: 411, unionId: 'union-records-a' }
    const record = store.saveMetadata(target, input, null, '2026-10-18T00:00:00.000Z')

    expect(() => store.saveMetadata(target, input, null, '2026-10-18T00:00:01.000Z'))
      .toThrowError(GuildOverviewRecordStorageError)
    const wrongActivity = { ...input, activity: 'weiyang' as const, seasonName: null, seasonStartDate: null, seasonEndDate: null }
    expect(() => store.saveMetadata(target, wrongActivity, record.id, '2026-10-18T00:00:02.000Z'))
      .toThrowError(GuildOverviewRecordStorageError)
    expect(store.get(target, record.id)).toMatchObject({ activity: 'wanmeng' })
  })

  it('deduplicates identical legacy snapshots against both legacy and named records', async () => {
    const store = createGuildOverviewRecordsStore(await createOutputsRoot())
    const target = { regionId: 411, unionId: 'union-records-a' }
    const now = '2026-10-18T00:00:00.000Z'
    const named = store.saveMetadata(target, input, null, now)
    store.saveSnapshot(target, named.id, snapshot, snapshot.queriedAt)

    expect(store.saveLegacySnapshot(target, snapshot, now).id).toBe(named.id)
    expect(store.list(target.regionId, target.unionId)).toHaveLength(1)

    const oldSnapshot = { ...snapshot, roundId: 'old-round' }
    const legacy = store.saveLegacySnapshot(target, oldSnapshot, now)
    const duplicate = store.saveLegacySnapshot(target, oldSnapshot, '2026-10-18T00:01:00.000Z')
    expect(legacy.legacy).toBe(true)
    expect(duplicate.id).toBe(legacy.id)
    expect(store.list(target.regionId, target.unionId)).toHaveLength(2)
  })
})
