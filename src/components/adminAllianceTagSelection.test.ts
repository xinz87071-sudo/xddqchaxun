import { describe, expect, it } from 'vitest'
import {
  allianceKey,
  clearAllianceSelection,
  emptyAllianceTagSelection,
  isAllianceSelected,
  parseAllianceKey,
  selectAllFiltered,
  selectionCount,
  toBatchSelection,
  toggleAllianceSelection,
} from './adminAllianceTagSelection'

describe('admin alliance tag selection', () => {
  it('toggles stable region and union keys in explicit mode', () => {
    const key = allianceKey({ regionId: 408, unionId: '3111907704' })
    const selected = toggleAllianceSelection(emptyAllianceTagSelection(), key)

    expect(key).toBe('408:3111907704')
    expect(isAllianceSelected(selected, key)).toBe(true)
    expect(selectionCount(selected)).toBe(1)
    expect(toBatchSelection(selected)).toEqual({
      mode: 'explicit',
      keys: [{ regionId: 408, unionId: '3111907704' }],
    })

    expect(toggleAllianceSelection(selected, key)).toEqual(emptyAllianceTagSelection())
  })

  it('tracks exclusions without expanding a full filtered selection', () => {
    const filter = { query: '无极', tagName: '九霄联盟', minSid: 100, maxSid: 200 }
    const key = '408:3111907704'
    const all = selectAllFiltered(filter, 600, 'catalog-digest')
    const excluded = toggleAllianceSelection(all, key)

    expect(selectionCount(all)).toBe(600)
    expect(selectionCount(excluded)).toBe(599)
    expect(isAllianceSelected(excluded, key)).toBe(false)
    expect(toBatchSelection(excluded)).toEqual({
      mode: 'all-filtered',
      filter,
      expectedTotal: 600,
      expectedSelectionDigest: 'catalog-digest',
      excludedKeys: [{ regionId: 408, unionId: '3111907704' }],
    })

    const restored = toggleAllianceSelection(excluded, key)
    expect(selectionCount(restored)).toBe(600)
    expect(isAllianceSelected(restored, key)).toBe(true)
  })

  it('clears either selection mode and rejects malformed keys', () => {
    expect(clearAllianceSelection(selectAllFiltered({ query: '', tagName: '', minSid: 1, maxSid: 1019 }, 2111)))
      .toEqual(emptyAllianceTagSelection())
    expect(() => parseAllianceKey('invalid')).toThrow(/妖盟标识无效/)
    expect(() => parseAllianceKey('0:123')).toThrow(/妖盟标识无效/)
  })
})
