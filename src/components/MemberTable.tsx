import { useMemo, useState } from 'react'
import type { Member } from '../api/types'
import {
  comparePower,
  formatAttrPercent,
  formatNumber,
  rateLabel,
  rateTone,
} from '../utils/format'
import { PowerText } from './PowerText'

type SortKey =
  | 'role_name'
  | 'role_level'
  | 'rate'
  | 'latest_power'
  | 'damage_buff'
  | 'damage_reduction'
  | 'bonus_sum'
  | 'strong_heal'
  | 'weak_heal'
  | 'strong_spirit'
  | 'weak_spirit'

function bonusSum(m: Member) {
  return (m.damage_buff || 0) + (m.damage_reduction || 0)
}

function RateBadge({ rate }: { rate: Member['rate'] }) {
  const label = rateLabel(rate)
  const tone = rateTone(rate)
  const cls = tone ? `badge badge-${tone}` : 'badge badge-c'
  return <span className={cls}>{label}</span>
}

export function MemberTable({
  members,
  onSelect,
  showRating = true,
}: {
  members: Member[]
  onSelect?: (m: Member) => void
  showRating?: boolean
}) {
  const [q, setQ] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('latest_power')
  const [asc, setAsc] = useState(false)

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase()
    let list = members
    if (kw) list = list.filter((m) => m.role_name.toLowerCase().includes(kw))
    const sorted = [...list].sort((a, b) => {
      let cmp = 0
      switch (sortKey) {
        case 'role_name':
          cmp = a.role_name.localeCompare(b.role_name, 'zh')
          break
        case 'latest_power':
          cmp = comparePower(a.latest_power, b.latest_power)
          break
        case 'bonus_sum':
          cmp = bonusSum(a) - bonusSum(b)
          break
        case 'rate':
          cmp = Number(a.rate ?? 0) - Number(b.rate ?? 0)
          break
        default:
          cmp = Number(a[sortKey] ?? 0) - Number(b[sortKey] ?? 0)
      }
      return asc ? cmp : -cmp
    })
    return sorted
  }, [members, q, sortKey, asc])

  function toggleSort(key: SortKey) {
    if (sortKey === key) setAsc(!asc)
    else {
      setSortKey(key)
      setAsc(key === 'role_name')
    }
  }

  function th(key: SortKey, label: string, num = false) {
    const active = sortKey === key
    const direction = asc ? '升序' : '降序'
    return (
      <th
        className={`${num ? 'num ' : ''}${active ? 'sorted' : ''}`}
        aria-sort={active ? (asc ? 'ascending' : 'descending') : 'none'}
      >
        <button
          type="button"
          className="member-sort-button"
          onClick={() => toggleSort(key)}
          aria-label={`按${label}${active ? direction : key === 'role_name' ? '升序' : '降序'}排序`}
        >
          <span>{label}</span>
          <span aria-hidden="true" className="member-sort-indicator">
            {active ? (asc ? '↑' : '↓') : '↕'}
          </span>
        </button>
      </th>
    )
  }

  return (
    <div className="member-table">
      <div className="member-table-controls">
        <label className="member-table-search">
          <span>检索成员</span>
          <input
            aria-label="按角色名筛选成员"
            placeholder="输入角色名…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
        </label>
        <span className="member-table-count" aria-live="polite">
          显示 {filtered.length} / {members.length} 人
        </span>
      </div>
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th className="num">#</th>
              {th('role_name', '角色')}
              {showRating && th('rate', '评级')}
              {th('role_level', '等级', true)}
              {th('latest_power', '战力', true)}
              {th('damage_buff', '增伤', true)}
              {th('damage_reduction', '减伤', true)}
              {th('bonus_sum', '增减和', true)}
              {th('strong_spirit', '强灵', true)}
              {th('weak_spirit', '弱灵', true)}
              {th('strong_heal', '强疗', true)}
              {th('weak_heal', '弱疗', true)}
            </tr>
          </thead>
          <tbody>
            {filtered.map((m, i) => (
              <tr
                key={m.id}
                className={onSelect ? 'clickable' : undefined}
                onClick={() => onSelect?.(m)}
              >
                <td className="num muted">{i + 1}</td>
                <td>{m.role_name}</td>
                {showRating && (
                  <td>
                    <RateBadge rate={m.rate} />
                  </td>
                )}
                <td className="num">{formatNumber(m.role_level)}</td>
                <td className="num">
                  <PowerText value={m.latest_power} />
                </td>
                <td className="num">{formatAttrPercent(m.damage_buff)}</td>
                <td className="num">{formatAttrPercent(m.damage_reduction)}</td>
                <td className="num">{formatAttrPercent(bonusSum(m))}</td>
                <td className="num">{formatAttrPercent(m.strong_spirit)}</td>
                <td className="num">{formatAttrPercent(m.weak_spirit)}</td>
                <td className="num">{formatAttrPercent(m.strong_heal)}</td>
                <td className="num">{formatAttrPercent(m.weak_heal)}</td>
              </tr>
            ))}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={showRating ? 12 : 11} className="empty">
                  无匹配成员
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  )
}
