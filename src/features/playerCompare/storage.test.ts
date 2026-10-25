import { describe, expect, it } from 'vitest'
import { addPlayer, makeSnapshot } from './model'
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
    const store = { ...emptyStore(), snapshots: [makeSnapshot(player())] }
    expect(writeStore(storage, 1, store)).toBe('')
    expect(readStore(storage, 1).snapshots).toHaveLength(1)
    expect(readStore(storage, 2).snapshots).toEqual([])
    expect(storageKey(1)).not.toBe(storageKey(2))
    expect(storage.data.get('wendingtai.playerCompare.v2')).toContain('standalone-demo')
  })
  it('roundtrips only normalized values and metadata, never an entire API or auth response', () => {
    const storage = memoryStorage(), snapshot = makeSnapshot(player())
    expect(writeStore(storage, 1, { ...emptyStore(), snapshots: [snapshot], favorites: ['parry'] })).toBe('')
    const loaded = readStore(storage, 1)
    expect(loaded.snapshots[0].values.parry).toBe('900719925474099312345.678901')
    expect(loaded.snapshots[0].values.damage_buff).toBe(1265.1)
    expect(loaded.favorites).toEqual(['parry'])
    expect(storage.data.get(storageKey(1))).not.toMatch(/password|token|username|authorization/i)
  })
  it.each(['{broken', JSON.stringify({ version: 99, snapshots: [], favorites: [] })])('does not overwrite unreadable or future-version data', (raw) => {
    const storage = memoryStorage(); storage.setItem(storageKey(1), raw)
    const loaded = readStore(storage, 1)
    expect(loaded.blocked).toBe(true)
    expect(writeStore(storage, 1, { ...loaded, snapshots: [makeSnapshot(player())] })).not.toBe('')
    expect(storage.data.get(storageKey(1))).toBe(raw)
  })
  it('reports storage read/write failures honestly, and permits retry after a quota failure', () => {
    const storage = memoryStorage()
    expect(readStore({ ...storage, getItem() { throw new Error('SecurityError') } }, 1).blocked).toBe(true)
    const failed = writeStore({ ...storage, setItem() { throw new Error('QuotaExceeded') } }, 1, emptyStore())
    expect(failed).toContain('仅本页有效')
    expect(writeStore(storage, 1, emptyStore())).toBe('')
  })
  it('drops corrupted snapshots and invalid favorites without trusting forged identity fields', () => {
    const storage = memoryStorage(), good = makeSnapshot(player())
    storage.setItem(storageKey(1), JSON.stringify({ version: 1, snapshots: [good, { ...good, id: 'bad', playerKey: 'different' },
      { ...good, id: 'wrong-date', savedAt: '2026-02-31T01:00:00Z' }, { ...good, id: 'different-source', regionId: null }],
      favorites: ['parry', 'alien', 'parry'] }))
    const result = readStore(storage, 1)
    expect(result.snapshots).toHaveLength(1)
    expect(result.favorites).toEqual(['parry'])
  })
  it('restores tab-local lineup without automatically creating any history', () => {
    const storage = memoryStorage()
    const lineup = [player(), player({ playerId: 'b' })].reduce(addPlayer, [] as ReturnType<typeof player>[])
    expect(writeLineup(storage, 1, lineup)).toBe('')
    expect(readLineup(storage, 1).map((p) => p.id)).toEqual(lineup.map((p) => p.id))
    expect(readLineup(storage, 2)).toEqual([])
    expect(readStore(storage, 1).snapshots).toEqual([])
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
