import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const script = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'loadtest.mjs'),
  'utf8',
)

describe('readonly load test', () => {
  it('caps the probe and only accepts public GET targets', () => {
    expect(script).toContain("const MAX_CONNECTIONS = 20")
    expect(script).toContain("const MAX_DURATION_SECONDS = 30")
    expect(script).toContain("const PUBLIC_PATHS = new Set(['/', '/local-data/rankings'])")
    expect(script).toContain("target.search === '?board=union_power'")
    expect(script).toContain("method: 'GET'")
    expect(script).toContain("--host-header")
    expect(script).toContain('client.request')
    expect(script).not.toContain('credentials:')
  })
})
