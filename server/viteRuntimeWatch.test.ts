import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const viteSource = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../vite.config.ts'),
  'utf8',
)
const applicationSource = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), './application.ts'),
  'utf8',
)
const collectionControlSource = fs.readFileSync(new URL('./collectionJobControl.ts', import.meta.url), 'utf8')

describe('Vite runtime watch boundary', () => {
  it('never recursively watches persistent runtime data and backups', () => {
    expect(viteSource).toContain('watch: {')
    expect(viteSource).toContain("'**/runtime/**'")
  })
})

describe('Full-member collector default throughput', () => {
  it('uses a bounded 12-session pool with a three-request attribute window', () => {
    expect(applicationSource).toContain('const FULL_MEMBER_POOL_SIZE = Math.min(')
    expect(applicationSource).toContain('process.env.XDDQ_FULL_MEMBER_POOL_SIZE) ?? 12')
    expect(applicationSource).toContain('const FULL_MEMBER_ATTRIBUTE_WINDOW = Math.min(')
    expect(applicationSource).toContain('process.env.XDDQ_FULL_MEMBER_ATTRIBUTE_WINDOW) ?? 3')
    expect(applicationSource).toContain("'--attribute-window', String(FULL_MEMBER_ATTRIBUTE_WINDOW)")
  })
})

describe('Scheduled collection overlap guard', () => {
  it('lets manual tasks use free accounts during the scheduled collection', () => {
    expect(applicationSource).not.toContain('isDailyCollectionServiceActive')
    expect(applicationSource).not.toContain("'-E', '75', '-n', COLLECTION_LOCK_FILE")
    expect(applicationSource).toContain('return spawn(command, args, options)')
    expect(applicationSource).toContain('spawnLockedCollection(fullUpdateCommand, fullUpdateArgs')
    expect(collectionControlSource).toContain('run.code === 75')
  })
})
