import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const viteSource = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../vite.config.ts'),
  'utf8',
)

describe('Vite runtime watch boundary', () => {
  it('never recursively watches persistent runtime data and backups', () => {
    expect(viteSource).toContain('watch: {')
    expect(viteSource).toContain("'**/runtime/**'")
  })
})
