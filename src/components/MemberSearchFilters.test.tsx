import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MemberSearchFilters } from './MemberSearchFilters'
import { MemberDetailDrawer } from './MemberDetailDrawer'
import type { Member } from '../api/types'
describe('personal server and custom filters', () => {
  it('renders user-editable range, units and removable selections', () => {
    const html = renderToStaticMarkup(<MemberSearchFilters value={{ servers: [311099], conditions: [{ field: 'power', op: 'between', value: '20', max: '30' }] }} onChange={() => {}} />)
    for (const text of ['区服（多选）', '添加条件', '万亿', '条件1上限', '删除条件1', '移除区服 311099']) expect(html).toContain(text)
    expect(html).toContain('placeholder="蓬莱山1服"')
    expect(html.match(/aria-haspopup="listbox"/g)).toHaveLength(2)
    expect(html).not.toContain('<select')
  })
  it('shows mapped player server in the personal drawer', () => {
    const member = { id: 'test', role_name: '道友', role_level: 1, latest_power: '0', server_id: 311099, server_label: '碣石山19服' } as Member
    const html = renderToStaticMarkup(<MemberDetailDrawer member={member} history={[]} loading={false} days={30} showRating={false} onDaysChange={() => {}} onClose={() => {}} />)
    expect(html).toContain('碣石山19服')
  })
})
