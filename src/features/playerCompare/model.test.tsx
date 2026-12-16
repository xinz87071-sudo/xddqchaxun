import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  ATTRIBUTES, addPlayer, boundSnapshots, calculateStats, captureTime, comparePath, compareValues, createView, decimalText,
  dateLabel, formatDelta, formatValue, fromGuildMember, fromMemberHistory, fromSearchMember, historyDelta, historyRecords, makeSnapshot, mergeSnapshots,
  normalizeValues, playerKey, ratio, readCompareSeed, visibleAttributes,
} from './model'
import { ComparisonPanel } from './ComparisonPanel'
import { buildComparisonSvg, exportCsv } from './export'
import { guildData, player, searchMember } from './testSupport'

describe('player comparison data boundary', () => {
  it('keeps the official ten attributes first and adds only suitable extended attributes', () => {
    expect(ATTRIBUTES.slice(0, 10).map((attr) => attr.name)).toEqual(['增伤', '减伤', '强灵', '弱灵', '强疗', '弱疗', '格挡', '抗格挡', '破甲', '抗破甲'])
    expect(ATTRIBUTES).toHaveLength(54)
    // 攻击/生命/防御/敏捷是超大整数基础值，不进入相对条与雷达对比。
    for (const key of ['attack', 'hp', 'defense', 'speed']) expect(ATTRIBUTES.some((attr) => attr.key === key)).toBe(false)
    const p = player()
    expect(p.values.damage_buff).toBe(1265.1)
    expect(p.values.strong_heal).toBe(1105.1)
    expect(normalizeValues(p.values)).toEqual(p.values)
    expect(formatValue(p.values.damage_buff, ATTRIBUTES[0])).toBe('1265.1%')
  })
  it('reads extended attributes from API maps, converts percent once and keeps integers exact', () => {
    const fromSearch = fromSearchMember(searchMember({ extraAttributes: { dodge: '1234', beast_suppress: '80', attack: '999999999999999999999' } }))
    expect(fromSearch.values.dodge).toBe(123.4)
    expect(fromSearch.values.beast_suppress).toBe('80')
    expect('attack' in fromSearch.values).toBe(false)
    const guild = guildData()
    const fromGuild = fromGuildMember({ ...guild.members[0], extra_attributes: { dodge: '1234', beast_suppress: '80' } }, guild)
    expect(fromGuild.values.dodge).toBe(123.4)
    expect(fromGuild.values.beast_suppress).toBe('80')
    expect(normalizeValues(fromGuild.values)).toEqual(fromGuild.values)
    const history = fromMemberHistory(fromGuild, {
      recorded_at: '2026-10-22 10:00:00', power: '100000000', role_level: 101,
      extra_attributes: { dodge: '1254', beast_suppress: '100' },
    }, 0)
    expect(history?.values.dodge).toBe(125.4)
    expect(history?.values.beast_suppress).toBe('100')
    const compared = normalizeValues({ damage_buff: '12651', extra_attributes: { dodge: '1234', beast_suppress: '80' } }, true)
    expect(compared).toMatchObject({ damage_buff: 1265.1, dodge: 123.4, beast_suppress: '80', crit: null })
  })
  it('does not turn empty, invalid or missing source values into zero', () => {
    const values = normalizeValues({ damage_buff: '', damage_reduction: '0', strong_spirit: null, weak_spirit: Infinity,
      strong_heal: -1, weak_heal: 'not a number', parry: '', breaking_armor: '0' }, true)
    expect(values).toMatchObject({ damage_buff: null, damage_reduction: 0, strong_spirit: null, weak_spirit: null,
      strong_heal: null, weak_heal: null, parry: null, breaking_armor: '0' })
  })
  it('preserves raw precision beyond Number.MAX_SAFE_INTEGER in values, sorting and deltas', () => {
    const a = player(), b = player({ parry: '900719925474099312346.678902' })
    expect(a.values.parry).toBe('900719925474099312345.678901')
    expect(compareValues(a.values.parry, b.values.parry)).toBe(-1)
    const pair = { base: makeSnapshot(a), target: makeSnapshot(b) }
    expect(historyDelta(pair, ATTRIBUTES[6])).toBe('1.000001')
    expect(historyDelta({ base: pair.target, target: pair.base }, ATTRIBUTES[6])).toBe('-1.000001')
    expect(compareValues('00012.3400', '12.34')).toBe(0)
  })
  it('bounds decimal parsing and expands scientific notation without rounding', () => {
    expect(decimalText('1.234e+3')).toBe('1234')
    expect(decimalText('1.234e-3')).toBe('0.001234')
    expect(decimalText('1e999')).toBeNull()
    expect(decimalText('9'.repeat(101))).toBeNull()
    expect(decimalText(NaN)).toBeNull()
  })
  it('does not use roster date as the attribute capture time', () => {
    expect(fromSearchMember(searchMember({ attributesUpdatedAt: '' })).capturedAt).toBeNull()
    const guild = guildData(); delete guild.meta.attrsCreatedAt
    expect(fromGuildMember(guild.members[0], guild).capturedAt).toBeNull()
  })

  it('formats history selection labels to the China calendar date only', () => {
    expect(dateLabel('2026-10-22T03:41:00.000Z')).toBe('2026-10-22')
    expect(dateLabel(null)).toBe('采集日期未知')
  })
  it('produces the same identity and units through search and guild entrypoints', () => {
    const a = player(), data = guildData(), b = fromGuildMember(data.members[0], data)
    expect(b.id).toBe(a.id)
    expect(b.values.damage_buff).toBe(a.values.damage_buff)
    expect(b.values.parry).toBe(a.values.parry)
    expect(b.unionId).toBe('union-a')
  })
  it('maps database history rows to the same formatted player shape as current records', () => {
    const current = player()
    const record = fromMemberHistory(current, {
      recorded_at: '2026-10-22 10:00:00', power: '100000000', role_level: 101,
      damage_buff: '12651', damage_reduction: '12252', strong_spirit: '9105', weak_spirit: '10185',
      strong_heal: '11051', weak_heal: '7543', parry: '1', reduce_parry: '2',
      breaking_armor: '3', reduce_breaking_armor: '4',
    }, 0)
    expect(record).toMatchObject({ power: '1亿', level: 101, capturedAt: '2026-10-22T02:00:00.000Z' })
    expect(record?.savedAt).toBe(record?.capturedAt)
    expect(record?.values).toMatchObject({ damage_buff: 1265.1, strong_heal: 1105.1, parry: '1' })
  })
  it('uses opaque member identity plus server, never nickname, and distinguishes unknown scope', () => {
    const a = player()
    expect(playerKey({ ...a, name: '改名' } as typeof a)).toBe(a.id)
    expect(playerKey({ ...a, serverId: 999 })).not.toBe(a.id)
    expect(playerKey({ ...a, playerId: 'public-b' })).not.toBe(a.id)
    expect(playerKey({ ...a, serverId: null, unionId: 'x' })).not.toBe(playerKey({ ...a, serverId: null }))
  })
  it('rejects impossible dates and timestamps with unspecified timezone', () => {
    expect(captureTime('2026-02-31T01:00:00Z')).toBeNull()
    expect(captureTime('2026-10-22 11:00:00')).toBeNull()
    expect(captureTime('2026-10-22T11:00:00+08:00')).toBe('2026-10-22T03:00:00.000Z')
  })
})

describe('comparison selection, snapshots and statistics', () => {
  it('limits the lineup to four unique players and does not recolor retained players', () => {
    let selected = Array.from({ length: 4 }, (_, i) => player({ playerId: `p-${i}` })).reduce(addPlayer, [] as ReturnType<typeof player>[])
    expect(addPlayer(selected, player({ playerId: 'p-4' }))).toBe(selected)
    expect(addPlayer(selected, selected[0])).toBe(selected)
    const retainedColor = selected[1].colorIndex
    selected = addPlayer(selected.slice(1), player({ playerId: 'p-4' }))
    expect(selected[0].colorIndex).toBe(retainedColor)
    expect(new Set(selected.map((p) => p.colorIndex)).size).toBe(4)
  })
  it('does not award a win against unknown data and handles exact raw ties', () => {
    const a = player(), b = player({ playerId: 'b', parry: null })
    expect(calculateStats([a, b], [ATTRIBUTES[6]]).ranks[0].winnerIds).toEqual([])
    b.values.parry = a.values.parry
    expect(calculateStats([a, b], [ATTRIBUTES[6]]).ranks[0].winnerIds).toHaveLength(2)
    expect(ratio(null, 0)).toBe(0)
    expect(ratio('0', '0')).toBe(0)
  })
  it('deduplicates unchanged source data without using local save time as a new observation', () => {
    const a = makeSnapshot(player(), '2026-10-22T01:00:00Z')
    const b = makeSnapshot(player(), '2026-10-22T02:00:00Z')
    expect(mergeSnapshots([a], [b]).added).toBe(0)
    expect(a.capturedAt).toBe('2026-10-20T03:41:00.000Z')
    const next = makeSnapshot(player({ attributesUpdatedAt: '2026-10-22T01:00:00Z' }))
    expect(mergeSnapshots([a], [next]).added).toBe(1)
  })
  it('stores every official attribute in each history snapshot, not only damage values', () => {
    const source = player({ strongSpirit: '2222', weakSpirit: '3333', strongHeal: '4444', weakHeal: '5555',
      parry: '6666', reduceParry: '7777', breakingArmor: '8888', reduceBreakingArmor: '9999' })
    const snapshot = makeSnapshot(source)
    expect(Object.keys(snapshot.values)).toEqual(ATTRIBUTES.map((attr) => attr.key))
    expect(snapshot.values).toMatchObject({ damage_buff: 1265.1, damage_reduction: 1225.2, strong_spirit: 222.2,
      weak_spirit: 333.3, strong_heal: 444.4, weak_heal: 555.5, parry: '6666', reduce_parry: '7777',
      breaking_armor: '8888', reduce_breaking_armor: '9999' })
  })
  it('bounds saved history to 60 per player and 200 total and filters by exact identity', () => {
    const records = Array.from({ length: 280 }, (_, i) => makeSnapshot(player({ playerId: `p-${i % 4}`, damageBuff: String(i) }), new Date(Date.UTC(2026, 0, 1) + i * 60000).toISOString()))
    const saved = boundSnapshots(records)
    expect(saved).toHaveLength(200)
    for (const i of [0, 1, 2, 3]) expect(historyRecords(saved, player({ playerId: `p-${i}` }).id).length).toBeLessThanOrEqual(60)
    expect(historyRecords(saved, 'unrelated')).toEqual([])
  })
  it('computes history B minus A, missing as unknown, with percentage-point units', () => {
    const a = makeSnapshot(player()), b = makeSnapshot(player({ damageBuff: '12751' }))
    expect(formatDelta(historyDelta({ base: a, target: b }, ATTRIBUTES[0]), ATTRIBUTES[0])).toBe('+10 个百分点')
    expect(historyDelta({ base: a, target: b }, ATTRIBUTES[7])).toBeNull()
  })
  it('computes exact history B minus A for extended percent and integer attributes', () => {
    const a = makeSnapshot(player({ extraAttributes: { dodge: '1234', beast_suppress: '80' } }))
    const b = makeSnapshot(player({ extraAttributes: { dodge: '1254', beast_suppress: '100' } }))
    const dodge = ATTRIBUTES.find((attr) => attr.key === 'dodge')!
    const beast = ATTRIBUTES.find((attr) => attr.key === 'beast_suppress')!
    expect(formatDelta(historyDelta({ base: a, target: b }, dodge), dodge)).toBe('+2 个百分点')
    expect(formatDelta(historyDelta({ base: a, target: b }, beast), beast)).toBe('+20')
    expect(formatValue(b.values.beast_suppress, beast)).toBe('100')
    expect(compareValues(a.values.beast_suppress, b.values.beast_suppress)).toBe(-1)
  })
  it('groups and focus retain official ordering and permit a genuinely empty focus', () => {
    expect(visibleAttributes('focus', [])).toEqual([])
    expect(visibleAttributes('focus', ['reduce_breaking_armor', 'damage_buff']).map((attr) => attr.key)).toEqual(['damage_buff', 'reduce_breaking_armor'])
    expect(visibleAttributes('spirit', []).map((attr) => attr.key)).toEqual(['strong_spirit', 'weak_spirit'])
    expect(visibleAttributes('combat', []).map((attr) => attr.key)).toEqual(['crit_damage_buff', 'crit_damage_debuff'])
    expect(visibleAttributes('battle', []).map((attr) => attr.key)).toEqual(['stun', 'crit', 'combo', 'counter', 'dodge', 'lifesteal'])
    expect(visibleAttributes('gameplay', [])).toHaveLength(18)
  })
  it('safe URL entrypoints roundtrip encoded identifiers and reject incomplete input', () => {
    const url = comparePath(19, 'a/b&c', 'public-1')
    expect(readCompareSeed(new URL(url, 'https://example.test').searchParams)).toEqual({ regionId: 19, unionId: 'a/b&c', memberId: 'public-1' })
    expect(readCompareSeed(new URLSearchParams())).toBeNull()
    expect(() => readCompareSeed(new URLSearchParams({ region: 'NaN', union: 'u', member: 'p' }))).toThrow()
  })
})

describe('real-data comparison rendering and D export', () => {
  function view() { return createView([player(), { ...player({ playerId: 'b', damageBuff: '18793' }), colorIndex: 1 }], [...ATTRIBUTES], '全部属性') }
  it('shares converted values between the semantic table, SVG and CSV without demo content', () => {
    const data = view(), html = renderToStaticMarkup(<ComparisonPanel view={data} focusId={data.stats.players[0].id} onFocus={() => {}} />)
    expect(html).toContain('1265.1%')
    expect(html).toContain('900719925474099312345.678901')
    expect(buildComparisonSvg(data).svg).toContain('1265.1%')
    expect(exportCsv(data)).toContain('900719925474099312345.678901')
    expect(buildComparisonSvg(data).svg).not.toMatch(/示例|一较高下|<image|foreignObject|Georgia/)
  })
  it('draws only known adjacent radar points, no invented closed polygon for partial data', () => {
    const data = createView(view().stats.players, ATTRIBUTES.slice(0, 10), '前 10 项属性')
    const html = renderToStaticMarkup(<ComparisonPanel view={data} focusId={data.stats.players[0].id} onFocus={() => {}} />)
    expect((html.match(/class="pc-radar-series"/g) || [])).toHaveLength(2)
    // Only the four background rings are polygons; partial player series use paths.
    expect((html.match(/<polygon/g) || [])).toHaveLength(4)
    expect((html.match(/<circle/g) || [])).toHaveLength(14)
  })
  it('switches large attribute groups from radar to readable relative bars', () => {
    const data = view()
    expect(data.attrs).toHaveLength(54)
    const html = renderToStaticMarkup(<ComparisonPanel view={data} focusId={data.stats.players[0].id} onFocus={() => {}} />)
    expect(html).toContain('pc-small-chart')
    expect(html).not.toContain('pc-radar-series')
    expect(html).toContain('闪避')
  })
  it('uses bars instead of degenerate radar for fewer than three attributes', () => {
    const data = createView(view().stats.players, [ATTRIBUTES[0]], '关注项')
    const html = renderToStaticMarkup(<ComparisonPanel view={data} focusId="" onFocus={() => {}} />)
    expect(html).toContain('pc-small-chart'); expect(html).not.toContain('pc-radar-series')
  })
  it('retains the compact header and sans-serif exact numbers without visible source/time rows', () => {
    const svg = buildComparisonSvg(view(), '2026-10-22T06:00:00Z').svg
    expect(svg).toContain('Arial, Segoe UI, Microsoft YaHei, sans-serif')
    expect(svg).toContain('font-variant-numeric:tabular-nums')
    for (const [header] of svg.matchAll(/<g data-export-player=[\s\S]*?<\/g>/g)) expect(header).not.toMatch(/2026-|静态示例|采集时间/)
    expect(svg).toContain('900719925474099312345.678901')
    expect(svg).not.toContain('★')
  })
  it('escapes player text in XML and protects CSV formulas', () => {
    const data = view(); data.stats.players[0].name = '=HYPERLINK("<script>&")'
    expect(buildComparisonSvg(data).svg).toContain('&lt;script&gt;&amp;')
    expect(buildComparisonSvg(data).svg).not.toContain('<script>')
    expect(exportCsv(data)).toContain("'=" )
  })
  it('exports history without fabricated missing data, and includes exact raw deltas', () => {
    const a = makeSnapshot(player()), b = makeSnapshot(player({ parry: '900719925474099312346.678902' }))
    const data = createView([], [...ATTRIBUTES], '全部属性', { base: a, target: b })
    const svg = buildComparisonSvg(data).svg
    expect(svg).toContain('+1.000001')
    expect(svg).toContain('问鼎台 · 数据库历史')
    // 3 个缺失的基础属性 + 44 个未采集的扩展属性，在 A、B 与变化列都显示 —。
    expect((svg.match(/>—<\/text>/g) || [])).toHaveLength(47 * 3)
  })
})
