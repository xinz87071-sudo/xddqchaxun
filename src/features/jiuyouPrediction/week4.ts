import type { JiuyouAllianceRow, JiuyouCapture } from '../../localData/types.ts'

type Input = Omit<JiuyouCapture, 'publishedAt'> & { publishedAt?: string | null }
type Entry = JiuyouAllianceRow & { label: string; divine: boolean }
type Week = Map<string, Entry>
export type Week4Method = 'cohorts' | 'seed' | 'balanced'

export function week4History(source: Input, captures: Input[]): Input[] {
  if (source.weekIndex !== 3) return []
  // 历史快照有时缺结算标志，但已发布的组别、战力仍可用；实际积分逐项校验。
  // 作为本次预测依据的第 3 周仍须已确认并结算。
  const rows = captures.filter(c => c.eventMonth === source.eventMonth && c.zone === source.zone
    && c.half === source.half && c.status === 'confirmed' && c.publishedAt)
  return [1, 2].flatMap(n => rows.filter(c => c.weekIndex === n)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).slice(0, 1))
}

function index(c: Input): Week {
  const rows: Week = new Map()
  for (const g of c.groups) {
    for (const r of g.alliances) {
      if (!r.unionId || rows.has(r.unionId) || !Number.isFinite(Number(r.power)) || Number(r.power) <= 0) return new Map()
      rows.set(r.unionId, { ...r, divine: g.tier === 'divine', label: g.groupLabel.slice(-1) })
    }
  }
  return rows
}

function order(ids: string[], week: Week, points?: Map<string, number>) {
  return [...ids].sort((a, b) => (points ? points.get(b)! - points.get(a)! : 0)
    || Number(week.get(b)!.power) - Number(week.get(a)!.power) || (a < b ? -1 : a > b ? 1 : 0))
}

function hits(ids: string[], week: Week, count: number) {
  return ids.filter((id, i) => week.get(id)!.label === 'ABCD'[i % count]).length
}

function byGroup(ids: string[], w: Week) {
  const groups = new Map<string, string[]>()
  for (const id of ids) {
    const label = w.get(id)!.label
    if (!groups.has(label)) groups.set(label, [])
    groups.get(label)!.push(id)
  }
  return groups
}

// 第一周每个精锐组一名胜者，余下为次名。晋升后被清零的积分，用已知的第 2、3 周分组反推。
function secondBatch(ids: string[], a: Week, b: Week, c: Week) {
  const candidates = [...byGroup(ids, a).values()]
  let best = -1
  let result: string[] = []
  const winners = new Set<string>()
  function visit(n: number) {
    if (n < candidates.length) {
      for (const id of candidates[n]) {
        winners.add(id)
        visit(n + 1)
        winners.delete(id)
      }
      return
    }
    const ranks = new Map(ids.map(id => [id, winners.has(id) ? 12 : 11]))
    const h2 = hits(order(ids, a, ranks), b, 3)
    const h3 = hits(order(ids, b, ranks), c, 4)
    // 先比较两周总命中，平手优先最近一周。
    const score = (h2 + h3) * 13 + h3
    if (score > best) {
      best = score
      result = order(ids, c, ranks)
    }
  }
  visit(0)
  return result
}

// 第 2 周精锐每组发 12、11、… 分。只在 12 个已晋升盟的组内分配缺失分值，
// 用第 3 周实际落组消歧；禁止使用目标周数据或跨区/跨月借用历史。
function thirdBatch(ids: string[], a: Week, b: Week, c: Week) {
  const gone = new Set(ids)
  const elite = [...b.keys()].filter(i => !b.get(i)!.divine)
  const remaining = elite.filter(i => !gone.has(i))
  const floor = Math.max(0, ...remaining.map(i => b.get(i)!.score ?? 0))
  const slots: { id: string; points: Set<number> }[] = []
  let permutations = 1
  const groups = byGroup(elite, b)
  for (const label of [...groups.keys()].sort()) {
    const group = groups.get(label)!
    const promoted = group.filter(i => gone.has(i)).sort()
    if (!promoted.length) continue
    if (group.length > 12) return null
    const free = new Set(group.map((_, i) => 12 - i))
    for (const id of group) {
      if (!gone.has(id) && !free.delete(b.get(id)!.weeklyPoints ?? 0)) return null
    }
    for (const [n, id] of promoted.entries()) {
      permutations *= n + 1
      if (permutations > 20_000 || (a.get(id)!.score ?? 0) <= 0) return null
      slots.push({ id, points: free })
    }
  }
  let best = -1
  let result: string[] | null = null
  const scores = new Map<string, number>()
  function visit(n: number) {
    if (n === slots.length) {
      const score = hits(order(ids, b, scores), c, 4)
      if (score > best) {
        best = score
        result = order(ids, c, scores)
      }
      return
    }
    const { id, points } = slots[n]
    for (const p of [...points].sort((x, y) => y - x)) {
      const score = a.get(id)!.score! + p
      if (score < floor) continue
      scores.set(id, score)
      points.delete(p)
      visit(n + 1)
      points.add(p)
    }
  }
  if (slots.length !== 12) return null
  visit(0)
  return result
}

function seedOrder(ids: string[], week: Week) {
  const groups = byGroup(ids, week)
  const columns = [...groups.keys()].sort().map(key => groups.get(key)!.sort((a, b) =>
    week.get(a)!.seedRank - week.get(b)!.seedRank))
  return ids.flatMap((_, i) => columns.flatMap(col => col.slice(i, i + 1)))
}

export function week4Draw(source: Input, history: Input[], ranked: JiuyouAllianceRow[]) {
  if (ranked.length !== 48) throw new Error('第 3 周应有 48 个神威妖盟，请核对快照')
  const prior = week4History(source, history)
  const ids = ranked.map(r => r.unionId).sort()
  if (prior.length === 2) {
    const [a, b, c] = [...prior, source].map(index)
    const first = ids.filter(i => a.get(i)?.divine)
    const second = ids.filter(i => !a.get(i)?.divine && b.get(i)?.divine)
    const third = ids.filter(i => !b.get(i)?.divine)
    const count = (w: Week) => [...w.values()].filter(row => row.divine).length
    if (count(a) === 24 && count(b) === 36 && count(c) === 48
        && ids.every(i => a.has(i) && b.has(i)) && first.every(i => b.get(i)!.divine)
        && first.length === 24 && second.length === 12 && third.length === 12) {
      const recovered = thirdBatch(third, a, b, c)
      const ordered = [...(recovered ?? seedOrder(third, c)), ...secondBatch(second, a, b, c), ...order(first, c)]
      // 最新晋升 12 盟已占 A 起的前 12 个位置，接着从 C、E、B 连续轮排。
      return {
        method: (recovered ? 'cohorts' : 'seed') as Week4Method,
        positions: new Map(ordered.map((id, i) => [id, (12 + i) % 5])),
      }
    }
  }
  // 历史不全：保留原战力顺序，先预留新晋升的 3/3/2/2/2 个名额，满组跳过。
  const free = [9, 9, 10, 10, 10]
  let cursor = 0
  const positions = new Map<string, number>()
  for (const { unionId } of ranked) {
    do { cursor = (cursor + 1) % 5 } while (!free[cursor])
    positions.set(unionId, cursor)
    free[cursor]--
  }
  return { method: 'balanced' as Week4Method, positions }
}
