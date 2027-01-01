import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const miniappRoot = path.dirname(fileURLToPath(import.meta.url))
const guildPagePath = path.join(miniappRoot, 'pages/guild-detail/index.js')
const guildView = fs.readFileSync(path.join(miniappRoot, 'pages/guild-detail/index.wxml'), 'utf8')
const memberPagePath = path.join(miniappRoot, 'pages/member-detail/model.js')
const memberView = fs.readFileSync(path.join(miniappRoot, 'pages/member-detail/index.wxml'), 'utf8')

function loadPage(sourcePath: string, apiGet: (requestPath: string) => Promise<unknown>, dateConstructor: typeof Date = Date) {
  let definition: Record<string, any> | null = null
  const source = fs.readFileSync(sourcePath, 'utf8')
  const context: Record<string, any> = {
    Date: dateConstructor,
    module: { exports: {} },
    Page: (page: Record<string, any>) => { definition = page },
    wx: {},
    require: (request: string) => {
      if (request.endsWith('/mobileExport')) return { guildExportOptions: () => [] }
      if (request.endsWith('/api')) return { get: apiGet }
      if (request.endsWith('/auth')) return { ensureLogin: async () => undefined }
      if (request.endsWith('/format')) {
        return {
          formatAttrPercent: (value: unknown) => value == null ? '—' : `${Number(value) / 10}%`,
          formatNumber: (value: unknown) => value == null ? '' : String(value),
          formatPower: (value: unknown) => value == null ? '—' : String(value),
          formatTrillionPower: (value: unknown) => String(value),
          formatRawAttributeValue: (value: unknown) => String(value),
        }
      }
      if (request.endsWith('/memberAttributes')) {
        const extra = { module: { exports: {} } }
        vm.runInNewContext(fs.readFileSync(path.join(miniappRoot, 'services/extraAttributes.js'), 'utf8'), extra)
        const service = { module: { exports: {} }, exports: {} }
        const formatMock = {
          formatAttrPercent: (value: unknown) => value == null ? '—' : `${Number(value) / 10}%`,
          formatRawAttributeValue: (value: unknown) => String(value),
        }
        vm.runInNewContext(fs.readFileSync(path.join(miniappRoot, 'services/memberAttributes.js'), 'utf8'), {
          module: service.module, exports: service.module.exports,
          require: (name: string) => name.endsWith('/format') ? formatMock : extra.module.exports,
        })
        return service.module.exports
      }
      if (request.endsWith('/theme')) return { syncPage: () => undefined }
      if (request.endsWith('/share')) return { createShareMessage: () => ({}) }
      return {}
    },
  }
  vm.runInNewContext(source, context, { filename: sourcePath })
  if (sourcePath === memberPagePath) return context.module.exports
  if (!definition) throw new Error(`Page did not register: ${sourcePath}`)
  return definition
}

function instantiate(page: Record<string, any>, extra: Record<string, unknown> = {}) {
  const instance: Record<string, any> = {
    ...page,
    ...extra,
    data: { ...page.data },
    setData(patch: Record<string, unknown>, callback?: () => void) {
      this.data = { ...this.data, ...patch }
      callback?.()
    },
  }
  return instance
}

function guildPayload(rates: unknown[]) {
  return {
    access: { premium: true, ownGuild: false },
    guild: {
      id: 8800,
      name: 'fixture guild',
      region_name: 'fixture region',
      total_power: '6000',
      last_update_at: '2026-10-09T00:00:00Z',
      grades: { S: { current: 1, max: 1 } },
      grade_s_num: 1,
      grade_s_max: 1,
      leaders: [],
      has_rating: true,
    },
    members: rates.map((rate, index) => ({
      id: `p${index + 1}`,
      role_name: `member-${index + 1}`,
      latest_power: String(6000 - index * 1000),
      role_level: 100,
      rate,
      damage_buff: 100,
      damage_reduction: 100,
      strong_spirit: 10,
      weak_spirit: 20,
      strong_heal: 30,
      weak_heal: 40,
    })),
    departed: [],
    changes: { days: 30, joined: 0, left: 0 },
    history: [],
  }
}

function detailAndHistoryApi(details: unknown[]) {
  let detailIndex = 0
  return async (requestPath: string) => {
    if (requestPath.includes('/power-history') || requestPath.includes('/history?')) return { rows: [] }
    const response = details[Math.min(detailIndex, details.length - 1)]
    detailIndex += 1
    return response
  }
}

it('formats guild dates and chart labels without passing SQLite timestamps to the native parser', async () => {
  const unsupportedInputs: string[] = []
  class StrictDate extends Date {
    constructor(value: string | number) {
      const unsupported = typeof value === 'string' && /^\d{4}-\d{2}-\d{2} /.test(value)
      super(unsupported ? NaN : value)
      if (unsupported) unsupportedInputs.push(value)
    }
  }
  const recordedAt = '2026-11-22 04:15:15'
  const rows = [
    { recorded_at: '2026-11-22 02:00:00', total_power: '1000' },
    { recorded_at: recordedAt, total_power: '2000' },
  ]
  const detail = guildPayload([])
  const page = loadPage(guildPagePath, async (requestPath) => {
    if (requestPath.includes('/power-history')) return { rows }
    return {
      ...detail,
      guild: { ...detail.guild, last_update_at: recordedAt },
      joined: [{ joined_at: '2026-11-22T05:20:08' }],
      departed: [{ departed_at: null }],
    }
  }, StrictDate as DateConstructor)
  const instance = instantiate(page, { _regionId: 1, _unionId: '8800', drawCharts() {} })

  await instance.load()
  await instance.loadHistory(30)

  expect(instance.data.guild.updatedAtText).toBe('2026-11-22 04:15')
  expect(instance.data.joined[0].joinedAtText).toBe('2026-11-22 05:20')
  expect(instance.data.departed[0].departedAtText).toBe('—')
  expect(instance.data.history).toMatchObject([{ label: '11-22', chartLabel: '2026-11-22', total_power: '2000' }])
  expect(unsupportedInputs).toEqual([])
})

describe('miniapp rating null/zero display', () => {
  it('loads the same five rating tones in the guild view and the member popup content', () => {
    const sheet = 'components/player-rating-tones.wxss'
    const read = (name: string) => fs.readFileSync(path.join(miniappRoot, name), 'utf8')
    const tones = [...read(sheet).matchAll(/\.player-rating--([0-4])\s*\{\s*color:\s*(#[0-9a-f]{6});\s*background:\s*(#[0-9a-f]{6});/g)]
    expect(tones.map(match => match[1]).sort()).toEqual(['0', '1', '2', '3', '4'])
    expect(new Set(tones.map(match => match[2])).size).toBe(5)
    for (const page of ['guild-detail', 'member-detail']) {
      expect(read(`pages/${page}/index.wxss`)).toContain(`@import "../../${sheet}";`)
    }
    expect(read('components/member-dialog/index.wxss')).toContain('@import "../../pages/member-detail/index.wxss";')
  })

  it('keeps only explicit integer rates 0..4 and uses missing display for absent or invalid values', async () => {
    const values = [0, '0', 1, '2', '3', 4, null, undefined, '', false, 1.5, '1.5', 5, -1]
    const page = loadPage(guildPagePath, detailAndHistoryApi([guildPayload(values)]))
    const instance = instantiate(page, { _regionId: 1, _unionId: '8800' })

    await instance.load()

    expect(instance.data.members.map((member: any) => member.rate)).toEqual([
      0, 0, 1, 2, 3, 4, null, null, null, null, null, null, null, null,
    ])
    expect(instance.data.members.map((member: any) => member.hasRate)).toEqual([
      true, true, true, true, true, true, false, false, false, false, false, false, false, false,
    ])
    expect(instance.data.members.slice(0, 6).map((member: any) => member.rateText)).toEqual([
      '云游', '云游', '逍遥', '精锐', '巅峰', '至尊',
    ])
    expect(instance.data.members.slice(0, 6).map((member: any) => member.rateClass)).toEqual(
      [0, 0, 1, 2, 3, 4].map(rate => `member-rate player-rating--${rate}`),
    )
    expect(instance.data.guild.gradeRows.map(({ label, rate }: { label: string; rate: number }) => [label, rate]))
      .toEqual([['至尊', 4], ['巅峰', 3], ['精锐', 2], ['逍遥', 1]])
    expect(instance.data.members.slice(6).every((member: any) => !member.rateClass.includes('player-rating--'))).toBe(true)
    expect(instance.data.members.slice(6).every((member: any) => member.rateText === '—')).toBe(true)
    expect(guildView).toContain('<text wx:else>—</text>')
    expect(guildView).not.toContain('<text wx:else>云游</text>')
  })

  it('does not revive an expired rate in member or chart detail on a later request', async () => {
    const page = loadPage(guildPagePath, detailAndHistoryApi([
      guildPayload([0]),
      guildPayload([null]),
    ]))
    const instance = instantiate(page, { _regionId: 1, _unionId: '8800' })

    await instance.load()
    expect(instance.data.members[0]).toMatchObject({ rate: 0, rateText: '云游', hasRate: true })

    const currentMember = instance.data.members[0]
    instance._chartHitTargets = { history: [], power: [{ x: 10, y: 10, member: currentMember, guildName: 'fixture guild' }], bonus: [] }
    instance._chartRects = { history: null, power: { left: 0, top: 0 }, bonus: null }
    instance.onChartTouch({
      currentTarget: { dataset: { chart: 'power' } },
      touches: [{ x: 10, y: 10 }],
    })
    expect(instance.data.chartDetail).toMatchObject({ rate: 0, rateText: '云游' })

    await instance.load()
    expect(instance.data.members[0]).toMatchObject({ rate: null, rateText: '—', hasRate: false })

    const expiredMember = instance.data.members[0]
    instance._chartHitTargets = { history: [], power: [{ x: 10, y: 10, member: expiredMember, guildName: 'fixture guild' }], bonus: [] }
    instance.onChartTouch({
      currentTarget: { dataset: { chart: 'power' } },
      touches: [{ x: 10, y: 10 }],
    })
    expect(instance.data.chartDetail).toMatchObject({ rate: null, rateText: '—' })
    expect(guildView).toContain('{{chartDetail.rateText}}')
  })

  it('shows an explicit fresh zero on member detail but keeps refreshed null un-rated', async () => {
    const detail = (rate: unknown) => ({
      access: { premium: true },
      members: [{
        id: 'p-1', role_name: 'fixture member', latest_power: '1000', role_level: 100,
        rate, damage_buff: 10, damage_reduction: 20,
      }],
    })
    const page = loadPage(memberPagePath, detailAndHistoryApi([detail(0), detail(null)]))
    const instance = instantiate(page, { _regionId: 1, _unionId: '8800', _memberId: 'p-1' })

    await instance.load()
    expect(instance.data.member).toMatchObject({ rate: 0, rateText: '云游', hasRate: true })
    await instance.load()
    expect(instance.data.member).toMatchObject({ rate: null, rateText: '—', hasRate: false })
    expect(memberView).toContain('wx:if="{{member.hasRate}}" class="member-hero__rate player-rating--{{member.rate}}"')
    expect(memberView).not.toContain('wx:else>云游')
  })

  it('sorts unrated members separately instead of coercing them to rating zero', async () => {
    const page = loadPage(guildPagePath, detailAndHistoryApi([guildPayload([null, 0, 4])]))
    const instance = instantiate(page, { _regionId: 1, _unionId: '8800' })
    await instance.load()

    instance.data.memberSortField = 'rate'
    instance.data.memberSortDirection = 'desc'
    instance.applyMemberFilters()
    expect(instance.data.visibleMembers.map((member: any) => member.rate)).toEqual([4, 0, null])

    instance.data.memberSortDirection = 'asc'
    instance.applyMemberFilters()
    expect(instance.data.visibleMembers.map((member: any) => member.rate)).toEqual([0, 4, null])
  })
})
