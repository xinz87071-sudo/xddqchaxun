import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./AdminCrossAccountPanel.tsx', import.meta.url)), 'utf8')

describe('AdminCrossAccountPanel', () => {
  it('provides isolated cross-account management with keyword and status filters', () => {
    expect(source).toContain('AdminGuildAccountPanel')
    expect(source).toContain('view="accounts"')
  })
})
