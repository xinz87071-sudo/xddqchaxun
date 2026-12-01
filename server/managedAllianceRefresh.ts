import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

interface AllianceIdentity {
  unionId: string
  regionId: number
  regionName: string
  allianceName: string
}

type Target = AllianceIdentity & { serverId: number; sourceKind?: 'physical-server' }

interface Job {
  id: string
  unionId: string
  status: 'queued' | 'running' | 'success' | 'failed'
  phase: 'queued' | 'alliance' | 'members' | 'complete' | 'failed'
  message: string
  createdAt: string
  finishedAt: string | null
  result: AllianceIdentity
  refresh: {
    unionPowerUpdated: boolean
    membersUpdated: number
    monthlyRatingsUpdated: boolean
    ratedMembers: number
    ratingQuotasUpdated: boolean
  }
}

interface Options {
  root: string
  unionScript: string
  memberScript: string
  managementDb: string
  historyDb: string
  run(args: string[], allowedExitCodes?: number[]): Promise<void>
  isExcluded(unionId: string): boolean
  isBusy(): Promise<boolean>
}

async function readJson<T>(file: string): Promise<T | null> {
  try { return JSON.parse(await readFile(file, 'utf8')) as T } catch { return null }
}

function positiveCount(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
}

export function createManagedAllianceRefresh(options: Options) {
  let active: { target: string; id: string; ready: Promise<string> } | null = null
  const directory = (id: string) => path.join(options.root, id)
  const file = (id: string) => path.join(directory(id), 'job.json')
  async function save(job: Job) {
    const temporary = `${file(job.id)}.tmp`
    await writeFile(temporary, JSON.stringify(job), { encoding: 'utf8', mode: 0o600 })
    await rename(temporary, file(job.id))
  }

  async function execute(job: Job, target: Target) {
    const root = directory(job.id)
    const index = path.join(root, 'target_index.json')
    const union = path.join(root, 'union')
    const members = path.join(root, 'members')
    const source = {
      union_id: target.unionId, server_id: target.serverId, region_id: target.regionId,
      region_label: target.regionName, region_kind: target.sourceKind,
      alliance_name: target.allianceName, total_power: '0',
      captured_at: job.createdAt,
    }
    const writeIndex = () => writeFile(index, JSON.stringify({ unions: [source] }), { encoding: 'utf8', mode: 0o600 })
    const common = ['--index-json', index, '--exact-union-id', target.unionId,
      '--management-db', options.managementDb, '--pool-size', '1', '--validation-concurrency', '1']
    const update = async (patch: Partial<Job>) => {
      Object.assign(job, patch)
      await save(job)
    }
    try {
      if (options.isExcluded(target.unionId)) throw new Error('alliance_refresh_excluded')
      await writeIndex()
      await update({ status: 'running', phase: 'alliance', message: '正在更新妖盟今日总战力…' })
      await options.run([options.unionScript, ...common, '--output-dir', union, '--history-db', options.historyDb,
        '--report-every', '1'])
      const history = await readJson<{ unionRows?: number }>(path.join(union, 'full_union_history.json'))
      const artifact = await readJson<{ results?: Array<Record<string, unknown>> }>(path.join(union, 'full_union_data_latest.json'))
      const match = artifact?.results?.find(row => row.status === 'success' && row.stale !== true
        && String(row.union_id) === target.unionId && Number(row.server_id) === target.serverId
        && Number(row.source_region_id) === target.regionId)
      const power = String(match?.total_power_raw ?? match?.total_power ?? '')
      job.refresh.unionPowerUpdated = history?.unionRows === 1 && /^[1-9]\d*$/.test(power)
      if (job.refresh.unionPowerUpdated) {
        source.total_power = power
        await writeIndex()
      }

      if (options.isExcluded(target.unionId)) throw new Error('alliance_refresh_excluded')
      await update({ phase: 'members', message: '正在更新成员名单、今日战力及本月评级…' })
      await options.run([options.memberScript, ...common, '--output-dir', members, '--db-path', options.historyDb,
        '--attribute-window', '2', '--report-every-unions', '1', '--report-every-members', '25'], [0, 2])
      const summary = await readJson<{
        unionSuccess?: number; persistedUnionCount?: number; persistedMemberCount?: number; memberTotal?: number
        persistedTodayPowerCount?: number; persistedRatingCount?: number; ratingQuotasUpdated?: boolean
      }>(path.join(members, 'full_member_summary_latest.json'))
      const total = positiveCount(summary?.memberTotal)
      const persisted = positiveCount(summary?.persistedMemberCount)
      const rosterComplete = total > 0 && summary?.unionSuccess === 1
        && summary.persistedUnionCount === 1 && persisted === total
      if (summary?.persistedUnionCount === 1 && persisted > 0) {
        const powered = positiveCount(summary.persistedTodayPowerCount)
        const rated = positiveCount(summary.persistedRatingCount)
        job.refresh.membersUpdated = powered <= persisted ? powered : 0
        job.refresh.ratedMembers = rated <= persisted ? rated : 0
      }
      job.refresh.monthlyRatingsUpdated = rosterComplete && job.refresh.ratedMembers === total
      job.refresh.ratingQuotasUpdated = summary?.ratingQuotasUpdated === true
      const complete = job.refresh.unionPowerUpdated && rosterComplete && job.refresh.membersUpdated === total
        && job.refresh.monthlyRatingsUpdated && job.refresh.ratingQuotasUpdated
      await update({
        status: complete ? 'success' : 'failed', phase: complete ? 'complete' : 'failed',
        message: complete ? '妖盟今日总战力、成员名单及战力、本月评级和四档名额已入库'
          : '未能完整入库，请查看已更新的项目',
        finishedAt: new Date().toISOString(),
      })
    } catch (error) {
      await update({
        status: 'failed', phase: 'failed',
        message: error instanceof Error && error.message === 'alliance_refresh_excluded'
          ? '该妖盟已停用，不能继续更新' : '采集或写入失败，未完成的项目保留原数据',
        finishedAt: new Date().toISOString(),
      }).catch(() => undefined)
    }
  }

  return {
    isActive: () => active !== null,
    async start(target: Target) {
      if (options.isExcluded(target.unionId)) throw new Error('alliance_refresh_excluded')
      if (active && active.target !== target.unionId) throw new Error('alliance_refresh_busy')
      if (active) return active.ready
      const id = randomUUID()
      const ready = Promise.resolve().then(async () => {
        if (await options.isBusy()) throw new Error('alliance_refresh_busy')
        await mkdir(directory(id), { recursive: true, mode: 0o700 })
        const job: Job = {
          id, unionId: target.unionId, status: 'queued', phase: 'queued', message: '等待采集',
          createdAt: new Date().toISOString(), finishedAt: null,
          result: { unionId: target.unionId, regionId: target.regionId, regionName: target.regionName, allianceName: target.allianceName },
          refresh: { unionPowerUpdated: false, membersUpdated: 0,
            monthlyRatingsUpdated: false, ratedMembers: 0, ratingQuotasUpdated: false },
        }
        await save(job)
        void execute(job, target).finally(() => { active = null })
        return id
      }).catch((error: unknown) => {
        active = null
        throw error
      })
      active = { target: target.unionId, id, ready }
      return ready
    },
    async read(id: string) {
      if (!/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id)) return null
      const job = await readJson<Job>(file(id))
      if (!job || job.id !== id) return null
      if (job.finishedAt === null && active?.id !== id) {
        return { ...job, status: 'failed' as const, phase: 'failed' as const, message: '任务已中断，请重新发起更新' }
      }
      return job
    },
  }
}
