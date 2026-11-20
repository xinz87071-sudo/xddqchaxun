import { expect, it } from 'vitest'
import { createJsonArtifactCache } from './jsonArtifactCache.ts'

function source(files: Record<string, string>) {
  const reads: string[] = []
  const versions = new Map<string, number>()
  const cache = createJsonArtifactCache({
    maxBytes: 30,
    maxEntries: 2,
    stat: async file => file in files
      ? { size: Buffer.byteLength(files[file]), version: String(versions.get(file) ?? 0) }
      : null,
    read: async file => { reads.push(file); return files[file] },
  })
  return { cache, reads, versions }
}

it('evicts the least recently read artifact instead of retaining the whole catalog', async () => {
  const { cache, reads } = source({ a: '{"id":"a"}', b: '{"id":"b"}', c: '{"id":"c"}' })
  for (const file of ['a', 'b', 'a', 'c', 'a', 'b']) {
    expect(await cache.read(file, null)).toEqual({ id: file })
  }
  expect(reads).toEqual(['a', 'b', 'c', 'b'])
})

it('bounds retained source bytes without dropping large valid results', async () => {
  const { cache, reads } = source({ a: '"12345678901234567"', b: '"98765432109876543"', huge: JSON.stringify('a'.repeat(31)) })
  for (const file of ['a', 'b', 'a']) expect(await cache.read(file, null)).not.toBeNull()
  expect(await cache.read('huge', null)).toBe('a'.repeat(31))
  expect(await cache.read('huge', null)).toBe('a'.repeat(31))
  expect(reads).toEqual(['a', 'b', 'a', 'huge', 'huge'])
})

it('coalesces simultaneous reads, invalidates on change, and never caches caller fallbacks', async () => {
  const files = { a: '{"rev":1}' }
  const { cache, reads, versions } = source(files)
  expect(await Promise.all([cache.read('a', null), cache.read('a', null)])).toEqual([{ rev: 1 }, { rev: 1 }])
  expect(reads).toEqual(['a'])
  versions.set('a', 1); files.a = '{"rev":2}'
  expect(await cache.read('a', null)).toEqual({ rev: 2 })
  versions.set('a', 2); files.a = 'invalid'
  expect(await cache.read('a', 'one')).toBe('one')
  expect(await cache.read('a', 'two')).toBe('two')
  expect(await cache.read('missing', null)).toBeNull()
})
