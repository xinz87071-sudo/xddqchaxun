import { describe, expect, it } from 'vitest'
import { buildCrossFallbackPlacements } from './crossFallbackProjection.js'

const mountains = {
  mountains: [
    { sid: 1007, name: '归隐山', bid: 3120121, eid: 3120140 },
    { sid: 1008, name: '飞羽山', bid: 3120141, eid: 3120160 },
  ],
}

describe('cross fallback projection', () => {
  it('projects a stale historical source region from current member evidence', () => {
    const placements = buildCrossFallbackPlacements({
      targets: [{ sourceRegionId: 900, unionId: '31201379940', serverId: 3120137 }],
      members: [
        { regionId: 900, unionId: '31201379940', serverId: 3120137, lastSeenAt: '2026-09-29T00:00:00Z' },
        { regionId: 900, unionId: '31201379940', serverId: 3120138, lastSeenAt: '2026-09-29T00:00:00Z' },
        { regionId: 900, unionId: '31201379940', serverId: 3120139, lastSeenAt: '2026-09-29T00:00:00Z' },
        { regionId: 900, unionId: '31201379940', serverId: 3120140, lastSeenAt: '2026-09-29T00:00:00Z' },
      ],
      mountainReference: mountains,
    })

    expect(placements.get('900:31201379940')).toMatchObject({
      sourceRegionId: 900,
      unionId: '31201379940',
      bid: 3120137,
      eid: 3120140,
      label: '归隐山17服-归隐山20服',
      minSid: 1007,
      maxSid: 1007,
      size: 4,
      bandLabel: '4合区',
    })
  })

  it('keeps a genuine one-server fallback as unmerged', () => {
    const placements = buildCrossFallbackPlacements({
      targets: [{ sourceRegionId: 901, unionId: '31201510001', serverId: 3120151 }],
      members: [
        { regionId: 901, unionId: '31201510001', serverId: 3120151, lastSeenAt: '2026-09-29T00:00:00Z' },
      ],
      mountainReference: mountains,
    })

    expect(placements.get('901:31201510001')).toMatchObject({
      bid: 3120151,
      eid: 3120151,
      label: '飞羽山11服',
      minSid: 1008,
      maxSid: 1008,
      size: 1,
      bandLabel: '不合区',
    })
  })

  it('aligns sparse evidence to the maintained four-server window', () => {
    const placements = buildCrossFallbackPlacements({
      targets: [{ sourceRegionId: 902, unionId: '31201379941', serverId: 3120137 }],
      members: [
        { regionId: 902, unionId: '31201379941', serverId: 3120137, lastSeenAt: '2026-09-29T00:00:00Z' },
        { regionId: 902, unionId: '31201379941', serverId: 3120140, lastSeenAt: '2026-09-29T00:00:00Z' },
      ],
      mountainReference: mountains,
    })

    expect(placements.get('902:31201379941')).toMatchObject({
      bid: 3120137,
      eid: 3120140,
      size: 4,
      bandLabel: '4合区',
    })
  })

  it('does not guess an unmerged placement before member evidence exists', () => {
    const placements = buildCrossFallbackPlacements({
      targets: [{ sourceRegionId: 903, unionId: '31201520001', serverId: 3120152 }],
      members: [],
      mountainReference: mountains,
    })

    expect(placements.has('903:31201520001')).toBe(false)
  })

  it('does not promote a remote outlier outside the aligned merge window', () => {
    const placements = buildCrossFallbackPlacements({
      targets: [{ sourceRegionId: 904, unionId: '31201379942', serverId: 3120137 }],
      members: [
        { regionId: 904, unionId: '31201379942', serverId: 3120137, lastSeenAt: '2026-09-29T00:00:00Z' },
        { regionId: 904, unionId: '31201379942', serverId: 3120151, lastSeenAt: '2026-09-29T00:00:00Z' },
      ],
      mountainReference: mountains,
    })

    expect(placements.get('904:31201379942')).toMatchObject({
      bid: 3120137,
      eid: 3120137,
      size: 1,
      bandLabel: '不合区',
    })
  })
})
