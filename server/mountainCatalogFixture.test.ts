import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildMountainCatalog } from '../src/localData/ownedCrossRegions.ts'
import type { ReferenceUnionIndex } from '../src/localData/types.ts'

const fixturePath = path.resolve(process.cwd(), 'samples', 'mountains.json')

describe('maintained mountain catalog fixture', () => {
  it('contains the reconciled 1055-row mountain sequence', () => {
    const fixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8')) as ReferenceUnionIndex & {
      mountains?: Array<{ sid?: number; name?: string; bid?: number; eid?: number }>
    }
    const mountains = fixture.mountains || []
    const catalog = buildMountainCatalog([], fixture)

    expect(fixture.mountainCount).toBe(1055)
    expect(fixture.mountainMaxSid).toBe(1055)
    expect(mountains).toHaveLength(1055)
    expect(mountains.map((mountain) => mountain.sid)).toEqual(
      Array.from({ length: 1055 }, (_, index) => index + 1),
    )
    expect(new Set(mountains.map((mountain) => mountain.name)).size).toBe(1055)
    expect(catalog).toMatchObject({ minSid: 1, maxSid: 1055 })

    expect(mountains[1018]).toMatchObject({ sid: 1019, name: '陈伯山', bid: 3120361, eid: 3120372 })
    expect(mountains[1019]).toMatchObject({ sid: 1020, name: '逐鹿山', bid: 3120373, eid: 3120380 })
    expect(mountains[1043]).toMatchObject({ sid: 1044, name: '悟玄山', bid: 3120841, eid: 3120854 })
    expect(mountains[1044]).toMatchObject({ sid: 1045, name: '通天山', bid: 3120870, eid: 3120880 })
    expect(mountains[1054]).toMatchObject({ sid: 1055, name: '拂云山', bid: 3121061, eid: 3121070 })
  })
})
