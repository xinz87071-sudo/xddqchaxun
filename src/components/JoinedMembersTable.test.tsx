import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { JoinedMembersTable } from './JoinedMembersTable'

describe('JoinedMembersTable', () => {
  it('renders observation time, join-time power and all current membership states', () => {
    const markup = renderToStaticMarkup(createElement(JoinedMembersTable, {
      members: [true, false, null].map((current_member, index) => ({
        id: `public-${index}`, role_name: `<fixture-${index}>`, role_level: 1024,
        joined_power: '1250000000000', joined_at: '2026-10-13 10:00:00', current_member,
      })),
    }))
    for (const text of ['入盟时等级', '入盟时战力', '发现入盟时间', '当前状态',
      '在盟', '已退盟', '待确认', '1.25', '2026-10-13']) {
      expect(markup).toContain(text)
    }
    expect(markup).not.toContain('按角色去重')
    expect(markup).not.toContain('首次采集仅作基线')
    expect(markup).toContain('&lt;fixture-0&gt;')
    expect(markup).not.toContain('<fixture-0>')
    expect(markup).not.toContain('暂无已确认')
  })

  it('does not present an empty history as proof nobody joined', () => {
    const markup = renderToStaticMarkup(createElement(JoinedMembersTable, { members: [] }))
    expect(markup).toContain('近 30 日暂无已确认的新入盟记录')
    expect(markup).toContain('colSpan="5"')
  })
})
