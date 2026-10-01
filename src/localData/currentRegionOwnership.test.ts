import { describe, expect, it } from 'vitest'
import {
  explicitOwnershipUnionIds,
  ownershipBounds,
  ownershipNumber,
  resolveCurrentRegionOwnership,
} from './currentRegionOwnership'

interface FixtureRegion {
  id: number
  sourceRegionIds: number[]
  unionIds?: string[]
  bid?: number | string | null
  eid?: number | string | null
}

const oldRegion: FixtureRegion = {
  id: 644,
  sourceRegionIds: [644],
  unionIds: ['31120019940'],
  bid: 3112001,
  eid: 3112032,
}

const observedRegion: FixtureRegion = {
  id: 311200932,
  sourceRegionIds: [644],
  unionIds: ['31120099940'],
  bid: 3112009,
  eid: 3112040,
}

describe('current region ownership helper', () => {
  it('does not turn null or empty bounds into a fake zero range', () => {
    expect(ownershipNumber(null)).toBeNull()
    expect(ownershipNumber('')).toBeNull()
    expect(ownershipNumber('  ')).toBeNull()
    expect(ownershipBounds({ id: 1, bid: null, eid: null })).toBeNull()
    expect(ownershipBounds({ id: 1, bid: '', eid: 1 })).toBeNull()
  })

  it('admits an unlisted numeric union only when its home range is unique', () => {
    expect(resolveCurrentRegionOwnership(
      [oldRegion, observedRegion],
      644,
      { unionId: '31120029940' },
    )?.id).toBe(oldRegion.id)
    expect(resolveCurrentRegionOwnership(
      [oldRegion, observedRegion],
      644,
      { unionId: '31120109940' },
    )).toBeNull()
  })

  it('keeps numeric admissions open for one unbounded source definition', () => {
    const folded = {
      ...oldRegion,
      bid: null,
      eid: null,
      unionIds: ['31120019940'],
    }

    // A folded 16+16 definition has no legal exact interval to compare, but
    // its sole trusted source still supplies the ownership boundary.  The
    // observed numeric id must not be lost merely because it was not listed.
    expect(resolveCurrentRegionOwnership(
      [folded],
      644,
      { unionId: '31120029940' },
    )?.id).toBe(folded.id)

    // A bounded owner remains closed to out-of-range numeric homes; the
    // unbounded fallback must not widen ordinary range ownership.
    expect(resolveCurrentRegionOwnership(
      [oldRegion],
      644,
      { unionId: '31120409940' },
    )).toBeNull()
    expect(resolveCurrentRegionOwnership(
      [{ ...oldRegion, unionIds: [] }],
      644,
      { unionId: '31120409940' },
    )).toBeNull()
  })

  it('prioritizes one explicit owner and rejects duplicate explicit ownership', () => {
    expect(resolveCurrentRegionOwnership(
      [oldRegion, observedRegion],
      644,
      { unionId: '31120099940' },
    )?.id).toBe(observedRegion.id)

    const duplicate = { ...observedRegion, id: 311201032 }
    expect(resolveCurrentRegionOwnership(
      [oldRegion, observedRegion, duplicate],
      644,
      { unionId: '31120099940' },
    )).toBeNull()
    expect(explicitOwnershipUnionIds(oldRegion)).toEqual(new Set(['31120019940']))
  })

  it('lets a globally unique explicit union outrank a neighboring source hint', () => {
    const canonical: FixtureRegion = {
      id: 1000,
      sourceRegionIds: [1000],
      unionIds: ['31136958914'],
      bid: 3113691,
      eid: 3113700,
    }
    const physicalNeighbor: FixtureRegion = {
      id: 1001,
      sourceRegionIds: [1001],
      unionIds: [],
      bid: 3113701,
      eid: 3113732,
    }

    expect(resolveCurrentRegionOwnership(
      [canonical, physicalNeighbor],
      1001,
      { unionId: '31136958914' },
    )?.id).toBe(canonical.id)
  })

  it('uses one global home-range owner when a known source alias misses locally', () => {
    const canonical: FixtureRegion = {
      id: 1000,
      sourceRegionIds: [1000],
      unionIds: [],
      bid: 3113691,
      eid: 3113700,
    }
    const physicalNeighbor: FixtureRegion = {
      id: 1001,
      sourceRegionIds: [1001],
      unionIds: [],
      bid: 3113701,
      eid: 3113732,
    }
    const globallyAmbiguous: FixtureRegion = {
      id: 1002,
      sourceRegionIds: [1002],
      unionIds: [],
      bid: 3113694,
      eid: 3113703,
    }

    expect(resolveCurrentRegionOwnership(
      [canonical, physicalNeighbor],
      1001,
      { unionId: '31136959999' },
    )?.id).toBe(canonical.id)
    expect(resolveCurrentRegionOwnership(
      [canonical, physicalNeighbor, globallyAmbiguous],
      1001,
      { unionId: '31136959999' },
    )).toBeNull()
  })

  it('does not resolve one unlisted union differently across equal physical aliases', () => {
    const first: FixtureRegion = {
      id: 2000,
      sourceRegionIds: [2000],
      unionIds: [],
      bid: 3115021,
      eid: 3115052,
    }
    const second: FixtureRegion = {
      id: 2001,
      sourceRegionIds: [2001],
      unionIds: [],
      bid: 3115021,
      eid: 3115052,
    }
    const union = { unionId: '31150259999' }

    expect(resolveCurrentRegionOwnership([first, second], 2000, union)).toBeNull()
    expect(resolveCurrentRegionOwnership([first, second], 2001, union)).toBeNull()
  })

  it('does not source-fallback a short unknown id when explicit scope exists', () => {
    expect(resolveCurrentRegionOwnership(
      [{ ...oldRegion, unionIds: ['legacy-a'] }],
      644,
      { unionId: 'legacy-b' },
    )).toBeNull()
  })

  it('requires the complete ownership universe for overlap decisions', () => {
    const selectedCard = oldRegion
    const completeUniverse = [selectedCard, observedRegion]
    // The selected card is rendered only after the complete catalog resolves
    // the union.  Equal-width overlap remains unresolved rather than making
    // the selected card a synthetic sole owner.
    expect(resolveCurrentRegionOwnership(
      completeUniverse,
      644,
      { unionId: '31120109940' },
    )?.id === selectedCard.id).toBe(false)
    expect(resolveCurrentRegionOwnership(completeUniverse, 644, {
      unionId: '31120029940',
    })?.id).toBe(selectedCard.id)
  })
})
