import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createManagedAllianceRefresh } from './managedAllianceRefresh.ts'

const target = { unionId: '3118815687', regionId: 355, regionName: '测试跨服', allianceName: '测试妖盟', serverId: 311881 }

async function fixture(test: (root: string) => Promise<void>) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'xddq-alliance-refresh-'))
  try { await test(root) } finally { await rm(root, { recursive: true, force: true }) }
}

describe('managed alliance refresh', () => {
  it('scopes both existing collectors to one guild and deduplicates clicks', () => fixture(async (root) => {
    let unblock!: () => void
    const gate = new Promise<void>(resolve => { unblock = resolve })
    const run = vi.fn(async (args: string[]) => {
      const option = (name: string) => args[args.indexOf(name) + 1]
      const index = JSON.parse(await readFile(option('--index-json'), 'utf8'))
      expect(index.unions).toHaveLength(1)
      expect(index.unions[0]).toMatchObject({ union_id: target.unionId, server_id: target.serverId, region_id: target.regionId })
      expect(option('--exact-union-id')).toBe(target.unionId)
      expect(option('--management-db')).toBe('auth.sqlite')
      const out = option('--output-dir')
      await mkdir(out, { recursive: true })
      if (args[0] === 'unions.py') {
        await gate
        await writeFile(path.join(out, 'full_union_history.json'), JSON.stringify({ unionRows: 1 }))
        await writeFile(path.join(out, 'full_union_data_latest.json'), JSON.stringify({
          results: [{ status: 'success', union_id: target.unionId, server_id: target.serverId,
            source_region_id: target.regionId, total_power_raw: '991234567890', member_count: 21 }],
        }))
      } else {
        expect(index.unions[0].total_power).toBe('991234567890')
        await writeFile(path.join(out, 'full_member_summary_latest.json'), JSON.stringify({
          persistedUnionCount: 1, persistedMemberCount: 21, unionSuccess: 1, memberTotal: 21,
          persistedTodayPowerCount: 21, persistedRatingCount: 21, ratingQuotasUpdated: true,
        }))
      }
    })
    const service = createManagedAllianceRefresh({ root, run, unionScript: 'unions.py', memberScript: 'members.py',
      historyDb: 'history.sqlite', managementDb: 'auth.sqlite', isExcluded: () => false, isBusy: async () => false })
    expect(await service.read('../not-a-job')).toBeNull()
    const id = await service.start(target)
    expect(await service.start(target)).toBe(id)
    await expect(service.start({ ...target, unionId: '3118815688' })).rejects.toThrow('alliance_refresh_busy')
    unblock()
    await vi.waitFor(async () => expect(await service.read(id)).toMatchObject({
      status: 'success', result: { unionId: target.unionId }, refresh: {
        unionPowerUpdated: true, membersUpdated: 21, monthlyRatingsUpdated: true,
        ratedMembers: 21, ratingQuotasUpdated: true,
      },
    }))
    expect(run).toHaveBeenCalledTimes(2)
  }))

  it('still refreshes members and reports partial success when guild power does not land', () => fixture(async (root) => {
    const run = vi.fn(async (args: string[]) => {
      if (args[0] === 'unions.py') return
      const out = args[args.indexOf('--output-dir') + 1]
      await mkdir(out, { recursive: true })
      await writeFile(path.join(out, 'full_member_summary_latest.json'), JSON.stringify({
        persistedUnionCount: 1, persistedMemberCount: 4, unionSuccess: 1, memberTotal: 4,
        persistedTodayPowerCount: 4, persistedRatingCount: 3, ratingQuotasUpdated: false,
      }))
    })
    const service = createManagedAllianceRefresh({ root, run, unionScript: 'unions.py', memberScript: 'members.py',
      historyDb: 'history.sqlite', managementDb: 'auth.sqlite', isExcluded: () => false, isBusy: async () => false })
    const id = await service.start(target)
    await vi.waitFor(async () => expect(await service.read(id)).toMatchObject({
      status: 'failed', refresh: { unionPowerUpdated: false, membersUpdated: 4,
        monthlyRatingsUpdated: false, ratedMembers: 3, ratingQuotasUpdated: false },
    }))
  }))

  it('does not count missing member power or mark the job complete based on a roster count', () => fixture(async (root) => {
    const run = vi.fn(async (args: string[]) => {
      const out = args[args.indexOf('--output-dir') + 1]
      await mkdir(out, { recursive: true })
      if (args[0] === 'unions.py') {
        await writeFile(path.join(out, 'full_union_history.json'), JSON.stringify({ unionRows: 1 }))
        await writeFile(path.join(out, 'full_union_data_latest.json'), JSON.stringify({
          results: [{ status: 'success', union_id: target.unionId, server_id: target.serverId,
            source_region_id: target.regionId, total_power_raw: '991234567890' }],
        }))
      } else {
        await writeFile(path.join(out, 'full_member_summary_latest.json'), JSON.stringify({
          persistedUnionCount: 1, persistedMemberCount: 4, unionSuccess: 1, memberTotal: 4,
          persistedTodayPowerCount: 3, persistedRatingCount: 4, ratingQuotasUpdated: true,
        }))
      }
    })
    const service = createManagedAllianceRefresh({ root, run, unionScript: 'unions.py', memberScript: 'members.py',
      historyDb: 'history.sqlite', managementDb: 'auth.sqlite', isExcluded: () => false, isBusy: async () => false })
    const id = await service.start(target)
    await vi.waitFor(async () => expect(await service.read(id)).toMatchObject({
      status: 'failed', refresh: { unionPowerUpdated: true, membersUpdated: 3,
        monthlyRatingsUpdated: true, ratedMembers: 4, ratingQuotasUpdated: true },
    }))
  }))

  it('does not continue on a collector execution failure or expose its logs', () => fixture(async (root) => {
    const run = vi.fn(async () => { throw new Error('private collector log') })
    const service = createManagedAllianceRefresh({ root, run, unionScript: 'unions.py', memberScript: 'members.py',
      historyDb: 'history.sqlite', managementDb: 'auth.sqlite', isExcluded: () => false, isBusy: async () => false })
    const id = await service.start(target)
    await vi.waitFor(async () => expect(await service.read(id)).toMatchObject({
      status: 'failed', refresh: { unionPowerUpdated: false, membersUpdated: 0 },
    }))
    expect(run).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(await service.read(id))).not.toContain('private collector log')
  }))

  it('rejects disabled targets and active daily collections before starting a worker', () => fixture(async (root) => {
    const run = vi.fn()
    let excluded = true
    const service = createManagedAllianceRefresh({ root, run, unionScript: 'unions.py', memberScript: 'members.py',
      historyDb: 'history.sqlite', managementDb: 'auth.sqlite', isExcluded: () => excluded, isBusy: async () => true })
    await expect(service.start(target)).rejects.toThrow('alliance_refresh_excluded')
    excluded = false
    await expect(service.start(target)).rejects.toThrow('alliance_refresh_busy')
    expect(run).not.toHaveBeenCalled()
  }))
})
