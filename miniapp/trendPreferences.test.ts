import fs from 'node:fs'
import vm from 'node:vm'
import { expect, it, vi } from 'vitest'

const endpoint = '/api/mini/preferences/attribute-trend'
const event = (dataset: object) => ({ currentTarget: { dataset } })
const pairs = ['healDelta', 'spiritDelta', 'resistanceDelta', 'offenseDelta']
const extraModule = { exports: {} }
vm.runInNewContext(fs.readFileSync(new URL('./services/extraAttributes.js', import.meta.url), 'utf8'), { module: extraModule })
const source = fs.readFileSync(new URL('./pages/guild-trends/index.js', import.meta.url), 'utf8')
const trend = {
  startDate: '2026-12-01', endDate: '2026-12-08', memberCount: 2, power: { rows: [] },
  bonus: { rows: [
    { name: '甲', attributes: {
      strong_heal: { delta: '12.5' }, weak_heal: { delta: '4' },
      strong_spirit: { delta: '-4' }, weak_spirit: { delta: '30' },
      reduce_breaking_armor: { delta: '9007199254740993.25' }, reduce_parry: { delta: '1.75' },
      breaking_armor: { delta: '0' }, parry: { delta: '0' },
      dodge: { current: '19330', delta: '200' },
      attack: { current: '58416263292600', delta: '500' },
      beast_suppress: { current: '4843', delta: '0' },
    } },
    { name: '乙', attributes: { strong_heal: { delta: '1' }, weak_heal: { delta: null } } },
  ] },
}
type Owner = { identityId: number; accountId: number | null }
type Saved = Owner & { columns: string[] | null }
function fixture(initial: string[] | null = null) {
  let owner: Owner = { identityId: 11, accountId: 27 }
  const identity = () => ({ identityId: owner.identityId, bound: owner.accountId !== null,
    siteUser: owner.accountId ? { id: owner.accountId } : null })
  const store = new Map<string, string[] | null>([[JSON.stringify(owner), initial]])
  const read = vi.fn(async (): Promise<Saved> => ({ ...owner, columns: store.get(JSON.stringify(owner)) ?? null }))
  const get = vi.fn(async (path: string) => path === endpoint ? read() : trend)
  const post = vi.fn(async (path: string, data: Saved) => {
    expect(path).toBe(endpoint)
    expect(data).toMatchObject(owner)
    store.set(JSON.stringify(owner), data.columns)
    return data
  })
  const services: Record<string, object> = {
    extraAttributes: extraModule.exports,
    api: { get, post, newVisit: () => 'fixture-trend' }, auth: { ensureLogin: async () => identity(), readStoredIdentity: identity },
    theme: { syncPage() {} }, format: { formatNumber: String, formatPower: String },
  }
  let definition: any
  vm.runInNewContext(source, { Page: (page: object) => { definition = page },
    require: (name: string) => services[name.split('/').at(-1)!] })
  async function open() {
    const page = { ...definition, data: structuredClone(definition.data),
      setData(update: object, next?: () => void) { Object.assign(this.data, update); next?.() } }
    await page.onLoad()
    await page.changeView(event({ view: 'bonus' }))
    return page
  }
  return { get, post, open, read, setOwner(next: Owner) { owner = next },
    webUpdate(columns: string[]) { store.set(JSON.stringify(owner), columns) } }
}
const selected = (p: any) => p.data.attributeOptions.filter((option: any) => option.checked).map((o: any) => o.key)

it('shows all website columns, preserves exact pair sums and missing samples, and orders by pair totals', async () => {
  const f = fixture(pairs)
  const p = await f.open()
  expect(p.data.attributeOptions).toHaveLength(121)
  expect(p.data.attributeOptions.slice(21, 25).map((o: any) => o.label))
    .toEqual(['强弱疗和提升', '强弱灵和提升', '抗破甲＋抗格挡提升', '破甲＋格挡提升'])
  expect(p.data.attributeGroups.map((group: any) => group.id))
    .toEqual(['base', 'basic', 'battle', 'resist', 'ignore', 'dao', 'shield', 'beast', 'gameplay'])
  expect(p.data.attributeGroups[1].options.map((option: any) => option.key)).toEqual(
    ['attack', 'hp', 'defense', 'speed', 'crit_damage_buff', 'crit_damage_debuff'].flatMap(key => [`${key}.current`, `${key}.delta`]),
  )
  expect(new Set(p.data.attributeGroups.flatMap((group: any) => group.options.map((option: any) => option.key))).size).toBe(121)
  expect(p.data.attributeGroups[0].options).toHaveLength(25)
  expect(p.data.attributeGroups.reduce((count: number, group: any) => count + group.options.length, 0)).toBe(121)
  expect(selected(p)).toEqual(pairs)
  expect(p.data.rows[0].cells.map((c: any) => c.text)).toEqual(['甲', '+1.65%', '+3%', '+9007199254740995', '0'])
  expect(p.data.rows[1].cells.map((c: any) => c.text)).toEqual(['乙', '—', '—', '—', '—'])
  p.changeSort(event({ key: 'healDelta' }))
  expect(p.data.columns[1].sorted).toBe(true)
  await p.toggleAttribute(event({ key: 'healDelta' }))
  expect(p.data.columns.some((c: any) => c.sorted)).toBe(false)
})

it('renders newly added extra attributes with exact percent and raw big-integer deltas', async () => {
  const f = fixture([])
  const p = await f.open()
  const battle = p.data.attributeGroups.find((group: any) => group.id === 'battle')
  expect(battle.options.map((option: any) => option.key)).toEqual([
    'stun.current', 'stun.delta', 'crit.current', 'crit.delta',
    'combo.current', 'combo.delta', 'counter.current', 'counter.delta',
    'dodge.current', 'dodge.delta', 'lifesteal.current', 'lifesteal.delta',
  ])
  await p.toggleAttribute(event({ key: 'dodge.delta' }))
  await p.toggleAttribute(event({ key: 'attack.current' }))
  await p.toggleAttribute(event({ key: 'beast_suppress.delta' }))
  expect(p.data.columns.map((column: any) => column.key)).toEqual(['name', 'attack.current', 'dodge.delta', 'beast_suppress.delta'])
  expect(p.data.rows[0].cells.map((cell: any) => cell.text)).toEqual(['甲', '58416263292600', '+20%', '0'])
  expect(p.data.rows[1].cells.map((cell: any) => cell.text)).toEqual(['乙', '—', '—', '—'])
  expect(f.post).toHaveBeenLastCalledWith(endpoint, {
    identityId: 11, accountId: 27, columns: ['attack.current', 'dodge.delta', 'beast_suppress.delta'],
  })
})

it('saves automatically, restores guest and account settings independently, including zero checked', async () => {
  const f = fixture()
  const p = await f.open()
  expect(selected(p)).toHaveLength(9)
  await p.toggleAttribute(event({ key: 'parry.current' }))
  expect(selected(p)).toHaveLength(10)
  expect(f.post).toHaveBeenCalledWith(endpoint, { identityId: 11, accountId: 27, columns: selected(p) })
  expect(f.get).toHaveBeenCalledWith(endpoint)
  p.onUnload()
  const q = await f.open()
  expect(selected(q)).toEqual(selected(p))
  f.webUpdate(['healDelta'])
  await q.onShow()
  expect(selected(q)).toEqual(['healDelta'])
  await q.toggleAttribute(event({ key: 'healDelta' }))
  expect(selected(await f.open())).toEqual([])
  f.setOwner({ identityId: 11, accountId: null })
  await q.onShow()
  expect(selected(q)).toHaveLength(9)
  await q.toggleAttribute(event({ key: 'spiritDelta' }))
  expect(f.post).toHaveBeenLastCalledWith(endpoint, { identityId: 11, accountId: null, columns: selected(q) })
  f.setOwner({ identityId: 12, accountId: null })
  expect(selected(await f.open())).toHaveLength(9)
  f.setOwner({ identityId: 11, accountId: null })
  expect(selected(await f.open())).toContain('spiritDelta')
})

it('serializes rapid toggles and waits for pending saves when reopening the page', async () => {
  const f = fixture([])
  const p = await f.open()
  let finish!: () => void
  f.post.mockImplementationOnce(async (_path, data) => {
    await new Promise<void>(resolve => { finish = resolve })
    f.webUpdate(data.columns!)
    return data
  })
  const first = p.toggleAttribute(event({ key: 'healDelta' }))
  await vi.waitFor(() => expect(f.post).toHaveBeenCalledTimes(1))
  const last = p.toggleAttribute(event({ key: 'spiritDelta' }))
  expect(selected(p)).toEqual(['healDelta', 'spiritDelta'])
  p.onUnload()
  const next = f.open()
  await new Promise(resolve => setTimeout(resolve, 0))
  expect(f.read).toHaveBeenCalledTimes(1)
  expect(f.post).toHaveBeenCalledTimes(1)
  finish()
  await Promise.all([first, last])
  expect(selected(await next)).toEqual(['healDelta', 'spiritDelta'])
})

it('retries failed reads and writes without requesting more paid trend data or replacing an unread selection', async () => {
  const f = fixture(['offenseDelta'])
  f.read.mockRejectedValueOnce(new Error('offline'))
  const p = await f.open()
  expect(p.data.preferenceStatus).toBe('load-error')
  await p.toggleAttribute(event({ key: 'healDelta' }))
  expect(f.post).not.toHaveBeenCalled()
  await p.retryPreferences()
  expect(selected(p)).toEqual(['offenseDelta'])
  p.toggleAttributePicker()
  expect(p.data.attributesOpen).toBe(true)
  f.post.mockRejectedValueOnce(new Error('offline'))
  await p.toggleAttribute(event({ key: 'offenseDelta' }))
  expect(p.data.preferenceStatus).toBe('save-error')
  expect(p.data.attributesOpen).toBe(false)
  expect(selected(p)).toEqual([])
  await p.retryPreferences()
  expect(p.data.preferenceStatus).toBe('ready')
  expect((await f.read()).columns).toEqual([])
  expect(f.get.mock.calls.filter(([path]) => path !== endpoint)).toHaveLength(2)
})

it('discards a late read for an earlier account and a stale draft after changing the binding', async () => {
  const f = fixture(['offenseDelta'])
  const p = await f.open()
  let finish!: (response: Saved) => void
  f.read.mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const old = p.onShow()
  await vi.waitFor(() => expect(f.read).toHaveBeenCalledTimes(2))
  f.setOwner({ identityId: 11, accountId: 28 })
  f.webUpdate(['spiritDelta'])
  await p.onShow()
  finish({ identityId: 11, accountId: 27, columns: ['healDelta'] })
  await old
  expect(selected(p)).toEqual(['spiritDelta'])
  f.post.mockRejectedValueOnce({ response: { status: 409 } })
  await p.toggleAttribute(event({ key: 'healDelta' }))
  expect(p.data.preferenceStatus).toBe('load-error')
  await p.retryPreferences()
  expect(selected(p)).toEqual(['spiritDelta'])
  expect(f.post).toHaveBeenCalledTimes(1)
})
