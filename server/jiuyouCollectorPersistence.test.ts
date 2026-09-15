import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./application.ts', import.meta.url)), 'utf8')

describe('Jiuyou collector persistence wiring', () => {
  it('passes the authoritative SQLite path to server-side collection and settlement workers', () => {
    expect(source).toContain('XDDQ_JIUYOU_DB: LOCAL_JIUYOU_DATABASE')
  })

  it('allows a bounded larger body only for authenticated Jiuyou local-import packages', () => {
    expect(source).toContain('const JIUYOU_IMPORT_MAX_BODY_BYTES = 1_048_576')
    expect(source).toContain('await readRequestJson(req, JIUYOU_IMPORT_MAX_BODY_BYTES)')
  })
})
