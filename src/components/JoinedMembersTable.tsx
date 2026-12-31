import type { JoinedMember } from '../api/types'
import { formatDate, formatNumber } from '../utils/format'
import { PowerText } from './PowerText'
import { MemberListRow, type MemberView } from './MemberListRow'

function joinedMemberStatus(member: JoinedMember) {
  return member.current_member == null ? '待确认' : member.current_member ? '在盟' : '已退盟'
}

export function JoinedMembersTable({ members, view = 'table' }: { members: JoinedMember[]; view?: MemberView }) {
  if (view === 'list') {
    return (
      <ol className="guild-member-list" aria-label="新入盟成员">
        {members.map((m, i) => (
          <MemberListRow key={m.id} index={i} name={m.role_name} power={m.joined_power} powerLabel="入盟时战力"
            badge={<span className="guild-list-status">{joinedMemberStatus(m)}</span>}>
            <span>入盟时 Lv.{m.role_level ?? '—'}</span>
            <span>{formatDate(m.joined_at, true)}</span>
          </MemberListRow>
        ))}
        {!members.length && <li className="empty">近 30 日暂无已确认的新入盟记录</li>}
      </ol>
    )
  }
  return (
    <div className="table-wrap">
      <table className="data">
        <thead><tr>
          <th>角色</th><th className="num">入盟时等级</th><th className="num">入盟时战力</th>
          <th>发现入盟时间</th><th>当前状态</th>
        </tr></thead>
        <tbody>
          {members.map((member) => <tr key={member.id}>
            <td>{member.role_name}</td>
            <td className="num">{formatNumber(member.role_level)}</td>
            <td className="num"><PowerText value={member.joined_power} /></td>
            <td>{formatDate(member.joined_at, true)}</td>
            <td>{joinedMemberStatus(member)}</td>
          </tr>)}
          {!members.length && <tr><td colSpan={5} className="empty">近 30 日暂无已确认的新入盟记录</td></tr>}
        </tbody>
      </table>
    </div>
  )
}
