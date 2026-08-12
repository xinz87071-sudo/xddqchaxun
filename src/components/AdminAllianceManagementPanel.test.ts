import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./AdminAllianceManagementPanel.tsx', import.meta.url)), 'utf8')

describe('AdminAllianceManagementPanel', () => {
  it('keeps alliance collection management independent from cross-account credentials', () => {
    expect(source).toContain('AdminGuildAccountPanel')
    expect(source).toContain('view="alliances"')
  })
})
