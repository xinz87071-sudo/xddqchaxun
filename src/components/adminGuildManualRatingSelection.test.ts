import { describe, expect, it } from 'vitest'
import {
  buildGuildManualRatingBatch,
  selectFilteredGuildMembers,
  toggleGuildMemberSelection,
} from './adminGuildManualRatingSelection'

describe('admin guild manual rating selection', () => {
  it('selects exactly the current filtered members and creates one rating batch', () => {
    const selected = selectFilteredGuildMembers(new Set(['hidden-member']), ['member-a', 'member-b'])
    const batch = buildGuildManualRatingBatch(selected, 3)

    expect([...selected]).toEqual(['member-a', 'member-b'])
    expect(batch).toEqual({ memberIds: ['member-a', 'member-b'], rating: 3 })
  })

  it('toggles one selected member without changing the other selected members', () => {
    const selected = toggleGuildMemberSelection(new Set(['member-a', 'member-b']), 'member-a')

    expect([...selected]).toEqual(['member-b'])
  })
})
