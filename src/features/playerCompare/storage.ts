import { ATTRIBUTES, boundSnapshots, captureTime, normalizeValues, playerKey, type AttributeKey, type ComparePlayer, type CompareSnapshot } from './model'

export interface CompareStore { snapshots: CompareSnapshot[]; favorites: AttributeKey[]; blocked: boolean; warning: string }
export interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void }
export const storageKey = (userId: number) => `wendingtai.playerCompare.web.v1.user.${userId}`
export const lineupKey = (userId: number) => `${storageKey(userId)}.lineup`
export function emptyStore(): CompareStore { return { snapshots: [], favorites: ['damage_buff', 'damage_reduction', 'strong_spirit', 'weak_spirit'], blocked: false, warning: '' } }

export function sanitizePlayer(input: unknown): ComparePlayer | null {
  if (!input || typeof input !== 'object') return null
  const value = input as Record<string, unknown>
  const text = (key: string, limit = 150) => typeof value[key] === 'string' && (value[key] as string).length <= limit ? value[key] as string : ''
  const playerId = text('playerId'), name = text('name'), unionId = text('unionId', 100)
  const regionId = value.regionId, serverId = value.serverId
  if (!playerId || !name || !unionId || typeof regionId !== 'number' || !Number.isSafeInteger(regionId) || regionId < 1) return null
  if (serverId != null && (typeof serverId !== 'number' || !Number.isSafeInteger(serverId) || serverId < 1)) return null
  if (!value.values || typeof value.values !== 'object' || Array.isArray(value.values)) return null
  const player = { playerId, name, unionId, regionId, serverId: serverId as number | null ?? null,
    server: text('server') || '区服未知', guild: text('guild'), power: text('power') || '—',
    level: typeof value.level === 'number' && Number.isFinite(value.level) && value.level >= 0 ? value.level : null,
    capturedAt: captureTime(value.capturedAt), colorIndex: Number.isInteger(value.colorIndex) && Number(value.colorIndex) >= 0 && Number(value.colorIndex) < 4 ? Number(value.colorIndex) : 0,
    values: normalizeValues(value.values) }
  return { ...player, id: playerKey(player) }
}
function sanitizeSnapshot(input: unknown): CompareSnapshot | null {
  const player = sanitizePlayer(input)
  if (!player) return null
  const value = input as Record<string, unknown>, savedAt = captureTime(value.savedAt)
  if (typeof value.id !== 'string' || !/^[\w-]{1,100}$/.test(value.id) || !savedAt || value.playerKey !== player.id) return null
  return { ...player, id: value.id, playerKey: player.id, savedAt }
}
export function readStore(storage: StorageLike, userId: number): CompareStore {
  try {
    const raw = storage.getItem(storageKey(userId)); if (!raw) return emptyStore()
    if (raw.length > 1_000_000) throw new Error('too large')
    const data = JSON.parse(raw)
    if (data?.version !== 1 || !Array.isArray(data.snapshots) || !Array.isArray(data.favorites)) throw new Error('invalid schema')
    return { snapshots: boundSnapshots(data.snapshots.slice(0, 1000).map(sanitizeSnapshot).filter((record: CompareSnapshot | null): record is CompareSnapshot => record != null)),
      favorites: ATTRIBUTES.filter((attr) => data.favorites.includes(attr.key)).map((attr) => attr.key), blocked: false, warning: '' }
  } catch { return { ...emptyStore(), blocked: true, warning: '本地记录不可读，原数据未覆盖；修改仅本页有效' } }
}
export function writeStore(storage: StorageLike, userId: number, store: CompareStore): string {
  if (store.blocked) return store.warning
  try {
    storage.setItem(storageKey(userId), JSON.stringify({ version: 1, snapshots: store.snapshots, favorites: store.favorites }))
    return ''
  } catch { return '本地写入失败，修改仅本页有效' }
}
export function readLineup(storage: StorageLike, userId: number): ComparePlayer[] {
  try {
    const raw = storage.getItem(lineupKey(userId)); if (!raw || raw.length > 100_000) return []
    const data = JSON.parse(raw); if (data?.version !== 1 || !Array.isArray(data.players)) return []
    const used = new Set<string>(), colors = new Set<number>()
    return data.players.slice(0, 4).map(sanitizePlayer).filter((player: ComparePlayer | null): player is ComparePlayer => {
      if (!player || used.has(player.id)) return false
      used.add(player.id)
      if (colors.has(player.colorIndex)) player.colorIndex = [0, 1, 2, 3].find((index) => !colors.has(index)) ?? 0
      colors.add(player.colorIndex); return true
    })
  } catch { return [] }
}
export function writeLineup(storage: StorageLike, userId: number, players: ComparePlayer[]) {
  try { storage.setItem(lineupKey(userId), JSON.stringify({ version: 1, players })); return '' }
  catch { return '阵容仅本页有效，刷新后可能丢失' }
}
