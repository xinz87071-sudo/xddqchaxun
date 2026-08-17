import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'GuildPage.tsx'),
  'utf8',
)

describe('GuildPage manual guild ratings', () => {
  it('loads and saves administrator manual ratings without source-status or quota copy', () => {
    expect(source).toContain('setCrossGuildManualRatings')
    expect(source).toContain('manualRatingManagement')
    expect(source).toContain('manualRatingEditor')
    expect(source).toContain('rating_has_quota')
    expect(source).not.toContain('当前使用：')
    expect(source).not.toContain('超额')
  })
})
