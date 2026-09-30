import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  isMiniAllowedLocalDataPath,
  isMiniReadOnlyLocalDataPath,
  miniDatabaseDataPath,
} from './miniDataPaths.ts'

const applicationSource = fs.readFileSync(
  path.resolve(path.dirname(fileURLToPath(import.meta.url)), './application.ts'),
  'utf8',
)

describe('mini database data paths', () => {
  it('maps cross-guild detail and history reads to the existing local-data handlers', () => {
    expect(miniDatabaseDataPath('/api/mini/data/cross/408/union/3112702255'))
      .toBe('/local-data/cross/408/union/3112702255')
    expect(miniDatabaseDataPath('/api/mini/data/cross/408/3112702255/power-history'))
      .toBe('/local-data/cross/408/3112702255/power-history')
    expect(miniDatabaseDataPath('/api/mini/data/cross/408/3112702255/member/m-public/history'))
      .toBe('/local-data/cross/408/3112702255/member/m-public/history')
    expect(miniDatabaseDataPath('/api/mini/data/cross/408/union/3112702255/export'))
      .toBe('/local-data/cross/408/union/3112702255/export')
    expect(miniDatabaseDataPath('/api/mini/data/cross/408/union/3112702255/rating-account'))
      .toBe('/local-data/cross/408/union/3112702255/rating-account')
  })

  it('keeps detail aliases inside the mini read-only data boundary', () => {
    expect(isMiniReadOnlyLocalDataPath('/local-data/cross/408/union/3112702255')).toBe(true)
    expect(isMiniReadOnlyLocalDataPath('/local-data/cross/408/3112702255/power-history')).toBe(true)
    expect(isMiniReadOnlyLocalDataPath('/local-data/cross/408/3112702255/member/m-public/history')).toBe(true)
    expect(isMiniReadOnlyLocalDataPath('/local-data/cross/408/union/3112702255/export')).toBe(true)
    expect(isMiniReadOnlyLocalDataPath('/local-data/cross/408/union/3112702255/manual-ratings/batch')).toBe(false)
    expect(isMiniAllowedLocalDataPath('/local-data/cross/408/union/3112702255/rating-account', 'POST')).toBe(true)
    expect(isMiniAllowedLocalDataPath('/local-data/cross/408/union/3112702255/manual-ratings/batch', 'POST')).toBe(false)
  })

  it('routes the normalized mini paths through the established detail permission handlers', () => {
    expect(applicationSource).toContain('const ownedCrossGuildMatch = resolvedLocalDataPath.match')
    expect(applicationSource).toContain('const crossPowerHistoryMatch = resolvedLocalDataPath.match')
    expect(applicationSource).toContain('const crossMemberHistoryMatch = resolvedLocalDataPath.match')
    expect(applicationSource).toContain('const ownedCrossExportMatch = resolvedLocalDataPath.match')
    expect(applicationSource).toContain('const memberRatingAccountMatch = resolvedLocalDataPath.match')
    expect(applicationSource).toContain('if (!premiumAllowed)')
    expect(applicationSource).toContain('canExportGuildMembers(authUser, candidateRegionId, unionId)')
    expect(applicationSource).toContain('const accessRegionIds = resolvedGuildRegionIds')
  })
})
