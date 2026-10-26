import { describe, expect, it } from 'vitest'
import { addPlayer } from './model'
import { emptyStore, lineupKey, readLineup, readStore, storageKey, writeLineup, writeStore, type StorageLike } from './storage'
import { player } from './testSupport'

function memoryStorage(): StorageLike & { data: Map<string, string> } {
  const data = new Map<string, string>()
  return { data, getItem: (key) => data.get(key) ?? null, setItem: (key, value) => { data.set(key, value) } }
}
describe('per-account browser comparison storage', () => {
  it('keeps website account namespaces separate from each other and standalone demo history', () => {
    const storage = memoryStorage()
    storage.setItem('wendingtai.playerCompare.v2', JSON.stringify({ version: 2, snapshots: ['standalone-demo'] }))
    expect(writeStore(storage, 1, { ...emptyStore(), favorites: ['parry'] })).toBe('')
    expect(readStore(storage, 1).favorites).toEqual(['parry'])
    expect(readStore(storage, 2).favorites).toEqual(emptyStore().favorites)
    expect(storageKey(1)).not.toBe(storageKey(2))
    expect(storage.data.get('wendingtai.playerCompare.v2')).toContain('standalone-demo')
  })
  it('writes only favorites and never stores player snapshots or auth response data', () => {
    const storage = memoryStorage()
    expect(writeStore(storage, 1, { ...emptyStore(), favorites: ['parry'] })).toBe('')
    const loaded = readStore(storage, 1)
    expect(loaded.favorites).toEqual(['parry'])
    const raw = storage.data.get(storageKey(1))!
    expect(JSON.parse(raw)).toEqual({ version: 2, favorites: ['parry'] })
    expect(raw).not.toMatch(/snapshot|password|token|username|authorization/i)
  })
  it.each(['{broken', JSON.stringify({ version: 99, snapshots: [], favorites: [] })])('does not overwrite unreadable or future-version data', (raw) => {
    const storage = memoryStorage(); storage.setItem(storageKey(1), raw)
    const loaded = readStore(storage, 1)
    expect(loaded.blocked).toBe(true)
    expect(writeStore(storage, 1, loaded)).not.toBe('')
    expect(storage.data.get(storageKey(1))).toBe(raw)
  })
  it('reports storage read/write failures honestly, and permits retry after a quota failure', () => {
    const storage = memoryStorage()
    expect(readStore({ ...storage, getItem() { throw new Error('SecurityError') } }, 1).blocked).toBe(true)
    const failed = writeStore({ ...storage, setItem() { throw new Error('QuotaExceeded') } }, 1, emptyStore())
    expect(failed).toContain('仅本页有效')
    expect(writeStore(storage, 1, emptyStore())).toBe('')
  })
  it('ignores legacy browser snapshots while migrating valid favorites', () => {
    const storage = memoryStorage()
    storage.setItem(storageKey(1), JSON.stringify({ version: 1, snapshots: [{ playerId: 'legacy-secret' }], favorites: ['parry', 'alien', 'parry'] }))
    const result = readStore(storage, 1)
    expect(result.favorites).toEqual(['parry'])
  })
  it('restores tab-local lineup without automatically creating any history', () => {
    const storage = memoryStorage()
    const lineup = [player(), player({ playerId: 'b' })].reduce(addPlayer, [] as ReturnType<typeof player>[])
    expect(writeLineup(storage, 1, lineup)).toBe('')
    expect(readLineup(storage, 1).map((p) => p.id)).toEqual(lineup.map((p) => p.id))
    expect(readLineup(storage, 2)).toEqual([])
    expect(lineupKey(1)).not.toBe(storageKey(1))
  })
  it('rejects standalone fixture records and bounds invalid session input', () => {
    const storage = memoryStorage()
    storage.setItem(lineupKey(1), JSON.stringify({ version: 1, players: [{ id: 'a', playerId: 'a', name: 'demo', values: {} }] }))
    expect(readLineup(storage, 1)).toEqual([])
    storage.setItem(storageKey(1), 'x'.repeat(1_000_001))
    expect(readStore(storage, 1).blocked).toBe(true)
  })
})
