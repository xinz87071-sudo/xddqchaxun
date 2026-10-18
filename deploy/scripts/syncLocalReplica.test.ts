import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildLocalReplicaSyncPlan, syncLocalReplica } from './syncLocalReplica.mjs'

const temporaryRoots: string[] = []

async function fixture() {
  const root = await mkdtemp(path.join(tmpdir(), 'wendingtai-local-sync-'))
  temporaryRoots.push(root)
  const source = path.join(root, 'source')
  const target = path.join(root, 'target')
  await mkdir(path.join(source, 'server'), { recursive: true })
  await mkdir(path.join(source, 'runtime', 'scripts'), { recursive: true })
  await mkdir(path.join(source, 'runtime', 'data'), { recursive: true })
  await mkdir(path.join(target, 'server'), { recursive: true })
  await mkdir(path.join(target, 'runtime', 'data'), { recursive: true })
  await writeFile(path.join(source, 'server', 'application.ts'), 'new source')
  await writeFile(path.join(source, 'runtime', 'scripts', 'collector.py'), 'new collector')
  await writeFile(path.join(source, 'runtime', 'data', 'source.sqlite3'), 'source data')
  await writeFile(path.join(source, 'package.json'), '{"name":"fixture"}')
  await writeFile(path.join(target, 'server', 'application.ts'), 'old source')
  await writeFile(path.join(target, 'runtime', 'data', 'state.sqlite3'), 'persistent data')
  return { source, target }
}

afterEach(async () => {
  const { rm } = await import('node:fs/promises')
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('local replica sync', () => {
  it('includes the shared activity calendar contract used by both browser and server', async () => {
    const { source, target } = await fixture()
    await mkdir(path.join(source, 'shared'), { recursive: true })
    await writeFile(path.join(source, 'shared', 'guildOverviewRecords.ts'), 'export type Fixture = string')
    const plan = await buildLocalReplicaSyncPlan(source, target)
    expect(plan.files.map(item => item.relativePath)).toContain('shared/guildOverviewRecords.ts')
  })
  it('plans only code paths and never includes persistent runtime data', async () => {
    const { source, target } = await fixture()
    const plan = await buildLocalReplicaSyncPlan(source, target)
    expect(plan.files.map((item) => item.relativePath)).toContain('server/application.ts')
    expect(plan.files.map((item) => item.relativePath)).toContain('runtime/scripts/collector.py')
    expect(plan.files.map((item) => item.relativePath)).not.toContain('runtime/data/source.sqlite3')
    expect(plan.excludedDirectories).toContain('runtime/data')
  })

  it('backs up changed code before copying and leaves runtime data untouched', async () => {
    const { source, target } = await fixture()
    const result = await syncLocalReplica({ source, target })
    expect(result.copied).toBe(3)
    expect(result.backedUp).toBe(1)
    expect(await readFile(path.join(target, 'server', 'application.ts'), 'utf8')).toBe('new source')
    expect(await readFile(path.join(target, 'runtime', 'data', 'state.sqlite3'), 'utf8')).toBe('persistent data')
    expect(await readFile(path.join(result.backupDirectory, 'server', 'application.ts'), 'utf8')).toBe('old source')
  })

  it('does not write when dry-run is enabled', async () => {
    const { source, target } = await fixture()
    const result = await syncLocalReplica({ source, target, dryRun: true })
    expect(result.copied).toBe(0)
    expect(result.plannedCopies).toBe(3)
    expect(await readFile(path.join(target, 'server', 'application.ts'), 'utf8')).toBe('old source')
  })

  it('never copies stale Python bytecode into the runtime replica', async () => {
    const { source, target } = await fixture()
    await mkdir(path.join(source, 'runtime', 'scripts', '__pycache__'), { recursive: true })
    await writeFile(path.join(source, 'runtime', 'scripts', '__pycache__', 'collector.cpython-312.pyc'), 'stale')
    await writeFile(path.join(source, 'runtime', 'scripts', 'collector.pyc'), 'stale')
    const plan = await buildLocalReplicaSyncPlan(source, target)
    expect(plan.files.some(file => file.relativePath.includes('__pycache__') || file.relativePath.endsWith('.pyc'))).toBe(false)
    expect(plan.files.map(file => file.relativePath)).toContain('runtime/scripts/collector.py')
  })
})
