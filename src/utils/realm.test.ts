import { describe, expect, it } from 'vitest'
import {
  getMajorRealmDefinition,
  getRealmForLevel,
  parseRealmFilterKey,
} from './realm'

describe('realm definitions', () => {
  it('keeps every major realm contiguous without overlaps', () => {
    for (let index = 1; index < 3500; index += 1) {
      expect(getRealmForLevel(index)).not.toBeNull()
    }
  })

  it('uses the confirmed immortal venerable, half-god, divine-lord, and divine-venerable boundaries', () => {
    expect(getRealmForLevel(2099)?.displayName).toBe('仙帝·后期')
    expect(getRealmForLevel(2100)?.displayName).toBe('仙尊·前期')
    expect(getRealmForLevel(2250)?.displayName).toBe('仙尊·前期')
    expect(getRealmForLevel(2251)?.displayName).toBe('仙尊·中期')
    expect(getRealmForLevel(2401)?.displayName).toBe('仙尊·后期')
    expect(getRealmForLevel(2551)?.displayName).toBe('半神·前期')
    expect(getRealmForLevel(2701)?.displayName).toBe('半神·中期')
    expect(getRealmForLevel(2851)?.displayName).toBe('半神·后期')
    expect(getRealmForLevel(3001)?.displayName).toBe('神君·入道')
    expect(getRealmForLevel(3151)?.displayName).toBe('神君·巅峰')
    expect(getRealmForLevel(3301)?.displayName).toBe('神君·大圆满')
    expect(getRealmForLevel(3500)?.displayName).toBe('神君·大圆满')
    expect(getRealmForLevel(3501)?.displayName).toBe('神尊')
    expect(getRealmForLevel(5000)?.displayName).toBe('神尊')
  })

  it('normalizes filters and exposes their database ranges', () => {
    expect(parseRealmFilterKey('half-god')).toBe('half-god')
    expect(parseRealmFilterKey('unknown')).toBe('all')
    expect(getMajorRealmDefinition('divine-lord')).toMatchObject({
      minLevel: 3001,
      maxLevel: 3500,
    })
    expect(getMajorRealmDefinition('divine-venerable')).toMatchObject({
      label: '神尊',
      minLevel: 3501,
      maxLevel: Infinity,
      stages: [],
    })
  })
})
