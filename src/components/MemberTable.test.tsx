import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { Member } from '../api/types'
import { MemberTable } from './MemberTable'

const member: Member = {
  id: 1,
  role_name: '测试道友',
  role_level: 88,
  rate: 4,
  latest_power: '123456789',
  damage_buff: 12,
  damage_reduction: 8,
  strong_heal: 3,
  weak_heal: 2,
  strong_spirit: 4,
  weak_spirit: 1,
}

describe('MemberTable', () => {
  it('renders a labelled member toolbar and semantic sort controls', () => {
    const html = renderToStaticMarkup(<MemberTable members={[member]} />)

    expect(html).toContain('class="member-table-controls"')
    expect(html).toContain('aria-live="polite"')
    expect(html).toContain('aria-label="按战力降序排序"')
    expect(html).toContain('aria-sort="descending"')
  })

  it('hides the rating column when the cross server has no rating account', () => {
    const html = renderToStaticMarkup(<MemberTable members={[member]} showRating={false} />)

    expect(html).not.toContain('按评级')
    expect(html).not.toContain('>评级<')
    expect(html).not.toContain('>S<')
  })

  it('renders administrator-only manual rating controls without quota copy', () => {
    const html = renderToStaticMarkup(
      <MemberTable
        members={[member]}
        manualRatingEditor={{
          assignments: { '1': 3 },
          saving: false,
          onSave: async () => undefined,
        }}
      />,
    )

    expect(html).toContain('人工评级')
    expect(html).toContain('aria-label="选择测试道友"')
    expect(html).not.toContain('上限')
    expect(html).not.toContain('超额')
    expect(html).not.toContain('当前使用')
  })

  it('leaves a missing game rating cell empty while showing returned ratings', () => {
    const html = renderToStaticMarkup(
      <MemberTable
        members={[member, { ...member, id: 2, role_name: '未评级', rate: null }]}
        showRating
      />,
    )

    expect(html).toContain('>至尊<')
    expect(html).toContain('>未评级<')
    expect(html).not.toContain('>云游<')
  })
})
