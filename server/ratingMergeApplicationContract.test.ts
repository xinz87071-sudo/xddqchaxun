import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const applicationSource = readFileSync(new URL('./application.ts', import.meta.url), 'utf8')

function blockBetween(startMarker: string, endMarker: string): string {
  const start = applicationSource.indexOf(startMarker)
  const end = applicationSource.indexOf(endMarker, start + startMarker.length)
  if (start < 0 || end < 0) throw new Error(`application source contract marker missing: ${startMarker}`)
  return applicationSource.slice(start, end)
}

describe('rating-merge application wiring (source contract only)', () => {
  it('gates the local own-guild result after loading current rating visibility', () => {
    const ownGuildLoader = blockBetween('async function loadLocalGuildData()', 'async function loadCrossTop()')
    const stateLoad = ownGuildLoader.indexOf('loadCurrentRatingVisibility(')
    const applyGate = ownGuildLoader.indexOf('gateOwnGuildRatings(data, ratingState)')

    expect(stateLoad).toBeGreaterThanOrEqual(0)
    expect(applyGate).toBeGreaterThan(stateLoad)
  })

  it('gates cross-guild detail data before projection and disables manual fallback on invalidation', () => {
    const crossGuildLoader = blockBetween('async function loadOwnedCrossGuild(', 'async function loadHistoryUnionMembers(')
    const stateLoad = crossGuildLoader.indexOf('loadCurrentRatingVisibility(')
    const rawGate = crossGuildLoader.indexOf('gateLegacyRatingBundle(bundle, ratingState)')
    const projection = crossGuildLoader.indexOf('buildLocalCrossGuildData(')

    expect(stateLoad).toBeGreaterThanOrEqual(0)
    expect(rawGate).toBeGreaterThan(stateLoad)
    expect(projection).toBeGreaterThan(rawGate)
    expect(crossGuildLoader).toContain(
      'manualRatings: ratingState.invalidatedAt ? new Map() : guildManualRatingsForRegions(candidateRegionIds, unionId)',
    )
  })

  it('gates legacy output bundles before the member-export manifest is built', () => {
    const legacyOutputLoader = blockBetween('async function loadOwnedCrossOutput(', 'function parseExportScope(')
    expect(legacyOutputLoader).toContain('return gateLegacyRatingBundle(bundle, state)')

    const exportRoute = blockBetween(
      'const ownedCrossExportMatch = resolvedLocalDataPath.match(',
      'const manualRatingBatchMatch = pathname.match(',
    )
    const loadOutput = exportRoute.indexOf('loadOwnedCrossOutput(')
    const buildManifest = exportRoute.indexOf('buildDeduplicatedExportRegions(regionSources)')
    const invokeExporter = exportRoute.indexOf('runPythonBinary(')

    expect(loadOutput).toBeGreaterThanOrEqual(0)
    expect(buildManifest).toBeGreaterThan(loadOutput)
    expect(invokeExporter).toBeGreaterThan(buildManifest)
  })
})
