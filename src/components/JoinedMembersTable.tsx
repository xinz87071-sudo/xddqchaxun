import type { JoinedMember } from '../api/types'
import { formatDate, formatNumber } from '../utils/format'
import { PowerText } from './PowerText'

export function JoinedMembersTable({ members }: { members: JoinedMember[] }) {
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
            <td>{member.current_member == null ? '待确认' : member.current_member ? '在盟' : '已退盟'}</td>
          </tr>)}
          {!members.length && <tr><td colSpan={5} className="empty">近 30 日暂无已确认的新入盟记录</td></tr>}
        </tbody>
      </table>
    </div>
  )
}
