import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { crossProjectionVersion, readCrossProjectionVersion, type CrossProjectionPaths } from './crossProjectionVersion.ts'

const roots: string[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })))
})

describe('cross projection input versions', () => {
  it.each(['algorithm', 'regions', 'mountains', 'reference', 'discoveries', 'state'])(
    'invalidates physical topology when %s changes', (part) => {
      const before = crossProjectionVersion({ [part]: 'old', db: '1' })
      const after = crossProjectionVersion({ [part]: 'new', db: '1' })
      expect(before.topologyKey).not.toBe(after.topologyKey)
      expect(before.key).not.toBe(after.key)
    },
  )
  it.each(['db', 'wal', 'full'])('keeps topology stable on a %s collection update', (part) => {
    const before = crossProjectionVersion({ [part]: 'old', state: '1' })
    const after = crossProjectionVersion({ [part]: 'new', state: '1' })
    expect(before.topologyKey).toBe(after.topologyKey)
    expect(before.key).not.toBe(after.key)
  })

  it('detects missing-file creation and same-size atomic replacement with nanosecond metadata', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cross-projection-version-'))
    roots.push(root)
    const paths = Object.fromEntries(['db', 'regions', 'mountains', 'reference', 'full', 'discoveries', 'state']
      .map((name) => [name, path.join(root, name)])) as unknown as CrossProjectionPaths
    const missing = await readCrossProjectionVersion(paths)
    expect(missing.parts.wal).toBe('missing')
    await fs.writeFile(paths.full, 'old')
    const created = await readCrossProjectionVersion(paths)
    expect(created.key).not.toBe(missing.key)
    expect(created.topologyKey).toBe(missing.topologyKey)
    await fs.writeFile(paths.full + '.tmp', 'new')
    await fs.utimes(paths.full + '.tmp', new Date('2020-01-01'), new Date('2020-01-01'))
    await fs.rename(paths.full + '.tmp', paths.full)
    expect((await readCrossProjectionVersion(paths)).key).not.toBe(created.key)
    const beforeEmptyWal = await readCrossProjectionVersion(paths)
    await fs.writeFile(paths.db + '-wal', '')
    expect(await readCrossProjectionVersion(paths)).toEqual(beforeEmptyWal)
    await fs.writeFile(paths.db + '-wal', 'fixture')
    expect((await readCrossProjectionVersion(paths)).parts.wal).not.toBe('missing')
  })

  it('does not treat permission or I/O failures as missing inputs', async () => {
    vi.spyOn(fs, 'stat').mockRejectedValue(Object.assign(new Error('fixture denied'), { code: 'EACCES' }))
    const paths = Object.fromEntries(['db', 'regions', 'mountains', 'reference', 'full', 'discoveries', 'state']
      .map((name) => [name, name])) as unknown as CrossProjectionPaths
    await expect(readCrossProjectionVersion(paths)).rejects.toThrow('fixture denied')
  })

  it('ignores derived DB changes and identical input rewrites', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cross-projection-version-'))
    roots.push(root)
    const paths = Object.fromEntries(['db', 'regions', 'mountains', 'reference', 'full', 'discoveries', 'state', 'projectionDb']
      .map((name) => [name, path.join(root, name)])) as unknown as CrossProjectionPaths
    await fs.writeFile(paths.regions, '[]')
    const before = await readCrossProjectionVersion(paths)
    await fs.writeFile(paths.regions + '.tmp', '[]')
    await fs.rename(paths.regions + '.tmp', paths.regions)
    await fs.writeFile(paths.projectionDb!, 'derived write is not an input')
    expect(await readCrossProjectionVersion(paths)).toEqual(before)
    expect(before.parts.algorithm).toMatch(/^[0-9a-f]{64}$/)
  })
})
