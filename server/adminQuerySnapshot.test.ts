import { expect, it, vi } from 'vitest'
import { AdminQuerySnapshot } from './adminQuerySnapshot.ts'

it('shares concurrent work, caches for a bounded TTL and reloads after expiry', async () => {
  let time = 0
  const snapshot = new AdminQuerySnapshot<number>(30, 5, () => time)
  let finish!: (n: number) => void
  const load = vi.fn(() => new Promise<number>((resolve) => { finish = resolve }))
  const first = snapshot.get('day', load)
  const second = snapshot.get('day', load)
  expect(second).toBe(first)
  await Promise.resolve()
  finish(7)
  expect(await first).toBe(7)
  expect(await snapshot.get('day', load)).toBe(7)
  expect(load).toHaveBeenCalledTimes(1)
  time = 31
  const third = snapshot.get('day', load)
  await Promise.resolve()
  finish(8)
  expect(await third).toBe(8)
  expect(load).toHaveBeenCalledTimes(2)
})

it('serializes changed keys and cannot create a child-process stampede', async () => {
  const snapshot = new AdminQuerySnapshot<number>()
  let finish!: (n: number) => void
  const oldLoad = vi.fn(() => new Promise<number>((resolve) => { finish = resolve }))
  const newLoad = vi.fn(async () => 2)
  const old = snapshot.get('old', oldLoad)
  const next = snapshot.get('new', newLoad)
  const other = snapshot.get('new', newLoad)
  await Promise.resolve()
  expect(newLoad).not.toHaveBeenCalled()
  finish(1)
  expect(await old).toBe(1)
  expect(await next).toBe(2)
  expect(await other).toBe(2)
  expect(newLoad).toHaveBeenCalledTimes(1)
})

it('uses a short failure cooldown, never returns a stale successful count on failure', async () => {
  let time = 0
  const snapshot = new AdminQuerySnapshot<number>(30, 5, () => time)
  const load = vi.fn(async () => { throw new Error('query_unavailable') })
  await expect(snapshot.get('day', load)).rejects.toThrow('query_unavailable')
  await expect(snapshot.get('day', load)).rejects.toThrow('query_unavailable')
  expect(load).toHaveBeenCalledTimes(1)
  time = 6
  expect(await snapshot.get('day', async () => 0)).toBe(0)
})

it('keeps a default snapshot while inputs are unchanged, regardless of elapsed time', async () => {
  let time = 0
  const snapshot = new AdminQuerySnapshot<number>(undefined, undefined, () => time)
  const load = vi.fn(async () => 9)
  expect(await snapshot.get('version-1', load)).toBe(9)
  time = 24 * 60 * 60 * 1000
  expect(await snapshot.get('version-1', load)).toBe(9)
  expect(load).toHaveBeenCalledTimes(1)
  expect(await snapshot.get('version-2', load)).toBe(9)
  expect(load).toHaveBeenCalledTimes(2)
})
