import { describe, expect, it } from 'vitest'
import { TtlCache } from './ttlCache.ts'

describe('TtlCache', () => {
  it('deduplicates concurrent work and returns fresh values within its TTL', async () => {
    let now = 1_000
    let calls = 0
    const cache = new TtlCache<number>(60_000, () => now)
    const load = async () => {
      calls += 1
      return calls
    }

    await expect(Promise.all([
      cache.getOrLoad('ranking', 'db-a', load),
      cache.getOrLoad('ranking', 'db-a', load),
    ])).resolves.toEqual([1, 1])
    await expect(cache.getOrLoad('ranking', 'db-a', load)).resolves.toBe(1)
    expect(calls).toBe(1)

    now += 60_001
    await expect(cache.getOrLoad('ranking', 'db-a', load)).resolves.toBe(2)
    expect(calls).toBe(2)
  })

  it('invalidates a cached result when the backing data version changes', async () => {
    let calls = 0
    const cache = new TtlCache<number>(60_000)
    const load = () => ++calls

    await expect(cache.getOrLoad('ranking', 'db-a', load)).resolves.toBe(1)
    await expect(cache.getOrLoad('ranking', 'db-b', load)).resolves.toBe(2)
  })

  it('does not retain failed loads', async () => {
    const cache = new TtlCache<number>(60_000)
    await expect(cache.getOrLoad('ranking', 'db-a', () => {
      throw new Error('temporary failure')
    })).rejects.toThrow('temporary failure')
    await expect(cache.getOrLoad('ranking', 'db-a', () => 2)).resolves.toBe(2)
  })
})
