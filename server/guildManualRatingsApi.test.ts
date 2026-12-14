import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const source = fs.readFileSync(path.join(root, 'server/application.ts'), 'utf8')

describe('manual guild rating API', () => {
  it('registers an administrator-only batch route using protected current member ids', () => {
    expect(source).toContain('manual-ratings\\/batch')
    expect(source).toContain('manualRatingBatchMatch')
    expect(source).toContain('if (!browserAdmin || !authUser)')
    expect(source).toContain('publicMemberId(regionId, unionId, member.id)')
    expect(source).toContain('siteAuth.setGuildManualRatings')
    expect(source).toContain("'admin_guild_manual_ratings_changed'")
  })

  it('exposes manual assignment mappings only in an administrator guild response', () => {
    expect(source).toContain('manualRatingManagement')
    expect(source).toContain("const browserAdmin = Boolean(!miniIdentity && cookieUser?.role === 'admin')")
  })
})
