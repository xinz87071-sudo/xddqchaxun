import { useState } from 'react'
import { List, Table2 } from 'lucide-react'
import type { DepartedMember, JoinedMember, Member } from '../api/types'
import { formatDate, formatNumber } from '../utils/format'
import { JoinedMembersTable } from './JoinedMembersTable'
import { MemberListRow, type MemberView } from './MemberListRow'
import { MemberTable } from './MemberTable'
import { PowerText } from './PowerText'

interface Props {
  members: Member[]
  joined?: JoinedMember[]
  departed: DepartedMember[]
  onSelect: (member: Member) => void
  showRating: boolean
}

export function GuildMemberSection({ members, joined, departed, onSelect, showRating }: Props) {
  const [tab, setTab] = useState<'active' | 'joined' | 'departed'>('active')
  const [view, setView] = useState<MemberView>('table')

  return (
    <section className="section guild-section guild-member-section" aria-label="成员">
      <div className="toolbar guild-section__header">
        <h2>成员</h2>
        <div className="tabs" role="group" aria-label="成员范围">
          <button type="button" className={`tab ${tab === 'active' ? 'active' : ''}`}
            aria-pressed={tab === 'active'} onClick={() => setTab('active')}>在盟 ({members.length})</button>
          {joined && <button type="button" className={`tab ${tab === 'joined' ? 'active' : ''}`}
            aria-pressed={tab === 'joined'} onClick={() => setTab('joined')}>新入盟 ({joined.length})</button>}
          <button type="button" className={`tab ${tab === 'departed' ? 'active' : ''}`}
            aria-pressed={tab === 'departed'} onClick={() => setTab('departed')}>退盟 ({departed.length})</button>
        </div>
        <div className="guild-member-switch" role="group" aria-label="成员显示方式">
          <button type="button" aria-pressed={view === 'table'} onClick={() => setView('table')}>
            <Table2 size={15} aria-hidden />表格
          </button>
          <button type="button" aria-pressed={view === 'list'} onClick={() => setView('list')}>
            <List size={16} aria-hidden />简洁列表
          </button>
        </div>
      </div>
      {view === 'table' && tab === 'active' && members.length > 0 && (
        <p className="guild-member-detail-hint">点击成员查看 58 项角色属性和个人历史</p>
      )}
      <div className={view === 'table' ? 'guild-members-panel' : 'guild-members-plain'}>
        {tab === 'active' && (
          <MemberTable members={members} onSelect={onSelect} showRating={showRating} view={view} />
        )}
        {tab === 'joined' && joined && <JoinedMembersTable members={joined} view={view} />}
        {tab === 'departed' && <DepartedMembers members={departed} view={view} />}
      </div>
    </section>
  )
}

function DepartedMembers({ members, view }: { members: DepartedMember[]; view: MemberView }) {
  if (view === 'list') {
    return (
      <ol className="guild-member-list" aria-label="退盟成员">
        {members.map((m, i) => (
          <MemberListRow key={m.id} index={i} name={m.role_name} power={m.last_power} powerLabel="最后战力">
            <span>Lv.{m.role_level ?? '—'}</span>
            <span>退盟于 {formatDate(m.departed_at, true)}</span>
          </MemberListRow>
        ))}
        {!members.length && <li className="empty">暂无退盟记录</li>}
      </ol>
    )
  }
  return (
    <div className="table-wrap">
      <table className="data">
        <thead>
          <tr><th>角色</th><th className="num">等级</th><th className="num">最后战力</th><th>退盟时间</th></tr>
        </thead>
        <tbody>
          {members.map(m => (
            <tr key={m.id}>
              <td>{m.role_name}</td>
              <td className="num">{formatNumber(m.role_level)}</td>
              <td className="num"><PowerText value={m.last_power} /></td>
              <td>{formatDate(m.departed_at, true)}</td>
            </tr>
          ))}
          {!members.length && <tr><td colSpan={4} className="empty">暂无退盟记录</td></tr>}
        </tbody>
      </table>
    </div>
  )
}
