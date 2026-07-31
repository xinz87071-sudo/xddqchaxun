import type { MountainZone } from './crossServerTypes'

/**
 * 把区服名拆成起止山头区。
 * 例：
 *   「鹿蹄9-朝歌20」→ 鹿蹄9 … 朝歌20
 *   「方丈13-瀛洲-泰山4」→ 方丈13 … 泰山4（中间山头忽略进区间文案）
 *   「钱来17-青丘-不周8」→ 钱来17 … 不周8
 */
export function parseMountainZone(segment: string): MountainZone {
  const raw = segment.trim()
  // 尾部连续数字为区号
  const m = raw.match(/^(.*?)(\d+)$/)
  if (!m) {
    return { mountain: raw || '—', zone: null, raw: raw || '—' }
  }
  return {
    mountain: m[1] || raw,
    zone: Number(m[2]),
    raw,
  }
}

export function parseRegionRange(name: string): {
  from: MountainZone
  to: MountainZone
  rangeLabel: string
} {
  const parts = name
    .split('-')
    .map((s) => s.trim())
    .filter(Boolean)
  if (parts.length === 0) {
    const empty = parseMountainZone('')
    return { from: empty, to: empty, rangeLabel: name || '—' }
  }
  if (parts.length === 1) {
    const only = parseMountainZone(parts[0])
    return {
      from: only,
      to: only,
      rangeLabel: formatZone(only),
    }
  }
  const from = parseMountainZone(parts[0])
  const to = parseMountainZone(parts[parts.length - 1])
  return {
    from,
    to,
    rangeLabel: `${formatZone(from)} → ${formatZone(to)}`,
  }
}

export function formatZone(z: MountainZone): string {
  if (z.zone == null) return z.mountain || z.raw
  return `${z.mountain} ${z.zone} 区`
}
