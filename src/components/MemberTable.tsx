import { useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Search } from 'lucide-react'
import type { Member } from '../api/types'
import {
  comparePower,
  formatAttrPercent,
  formatNumber,
  rateLabel,
  rateTone,
} from '../utils/format'
import { PowerText } from './PowerText'
import { MemberListRow, type MemberView } from './MemberListRow'

const powerColumn = ['latest_power', '战力'] as const
const columns = [
  ['role_name', '角色'], ['rate', '评级'], ['role_level', '等级'], powerColumn,
  ['damage_buff', '增伤'], ['damage_reduction', '减伤'], ['bonus_sum', '增减和'],
  ['strong_spirit', '强灵'], ['weak_spirit', '弱灵'], ['strong_heal', '强疗'], ['weak_heal', '弱疗'],
] as const
type SortKey = typeof columns[number][0]

function bonusSum(m: Member) {
  return (m.damage_buff || 0) + (m.damage_reduction || 0)
}

function RateBadge({ rate }: { rate: Member['rate'] }) {
  if (rate == null || rate === '') return null
  return <span className={`badge badge-${rateTone(rate) ?? 'c'}`}>{rateLabel(rate)}</span>
}

function extraSortValue(m: Member, key: SortKey) {
  switch (key) {
    case 'bonus_sum': return formatAttrPercent(bonusSum(m))
    case 'strong_spirit':
    case 'weak_spirit':
    case 'strong_heal':
    case 'weak_heal': return formatAttrPercent(m[key])
    default: return null
  }
}

export function MemberTable({
  members,
  onSelect,
  showRating = true,
  view = 'table',
}: {
  members: Member[]
  onSelect?: (m: Member) => void
  showRating?: boolean
  view?: MemberView
}) {
  const [q, setQ] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; asc: boolean }>({ key: 'latest_power', asc: false })
  const visibleColumns = columns.filter(([key]) => key !== 'rate' || showRating)
  const [sortKey, sortLabel] = visibleColumns.find(([key]) => key === sort.key) ?? powerColumn
  const asc = sortKey === sort.key && sort.asc
  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase()
    const list = kw ? members.filter(m => m.role_name.toLowerCase().includes(kw)) : [...members]
    return list.sort((a, b) => {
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
        default:
          cmp = Number(a[sortKey] ?? 0) - Number(b[sortKey] ?? 0)
      }
      return asc ? cmp : -cmp
    })
  }, [members, q, sortKey, asc])

  function toggleSort(key: SortKey) {
    setSort({ key, asc: key === sortKey ? !asc : key === 'role_name' })
  }

  function th(key: SortKey, label: string) {
    const active = sortKey === key
    const num = key !== 'role_name' && key !== 'rate'
    const direction = asc ? '升序' : '降序'
    return (
      <th key={key}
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
      <div className={view === 'table' ? 'member-table-controls' : 'guild-list-controls'}>
        <label className={view === 'table' ? 'member-table-search' : 'guild-list-search'}>
          {view === 'table' ? <span>检索成员</span> : <Search size={16} aria-hidden />}
          <input
            aria-label="按角色名筛选成员"
            placeholder={view === 'table' ? '输入角色名…' : '搜索成员'}
            value={q}
            onChange={e => setQ(e.target.value)}
          />
        </label>
        <div className="member-view-tools">
          <span className={view === 'list' && !q.trim() ? 'sr-only' : 'member-table-count'} aria-live="polite">
            显示 {filtered.length} / {members.length} 人
          </span>
          {view === 'list' && <div className="guild-list-sort">
            <select aria-label="成员排序字段" value={sortKey} onChange={e => toggleSort(e.target.value as SortKey)}>
              {visibleColumns.map(([key, label]) => <option key={key} value={key}>按{label}</option>)}
            </select>
            <button type="button" aria-label={`切换为${sortLabel}${asc ? '降序' : '升序'}`} onClick={() => toggleSort(sortKey)}>
              {asc ? <ArrowUp size={15} aria-hidden /> : <ArrowDown size={15} aria-hidden />}
              {asc ? '升序' : '降序'}
            </button>
          </div>}
        </div>
      </div>
      {view === 'list' ? (
        <ol className="guild-member-list guild-member-list--active" aria-label="在盟成员">
          {filtered.map((m, i) => {
            const extra = extraSortValue(m, sortKey)
            return <MemberListRow key={m.id} index={i} name={m.role_name} power={m.latest_power}
              badge={showRating && <RateBadge rate={m.rate} />}
              onSelect={onSelect && (() => onSelect(m))}>
              <span>Lv.{m.role_level ?? '—'}</span>
              <span>增伤 {formatAttrPercent(m.damage_buff)}</span>
              <span>减伤 {formatAttrPercent(m.damage_reduction)}</span>
              {extra && <span>{sortLabel} {extra}</span>}
            </MemberListRow>
          })}
          {!filtered.length && <li className="empty">无匹配成员</li>}
        </ol>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th className="num">#</th>
                {visibleColumns.map(([key, label]) => th(key, label))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((m, i) => (
                <tr key={m.id} className={onSelect ? 'clickable' : undefined} onClick={() => onSelect?.(m)}>
                  <td className="num muted">{i + 1}</td>
                  <td>{m.role_name}</td>
                  {showRating && <td><RateBadge rate={m.rate} /></td>}
                  <td className="num">{formatNumber(m.role_level)}</td>
                  <td className="num"><PowerText value={m.latest_power} /></td>
                  <td className="num">{formatAttrPercent(m.damage_buff)}</td>
                  <td className="num">{formatAttrPercent(m.damage_reduction)}</td>
                  <td className="num">{formatAttrPercent(bonusSum(m))}</td>
                  <td className="num">{formatAttrPercent(m.strong_spirit)}</td>
                  <td className="num">{formatAttrPercent(m.weak_spirit)}</td>
                  <td className="num">{formatAttrPercent(m.strong_heal)}</td>
                  <td className="num">{formatAttrPercent(m.weak_heal)}</td>
                </tr>
              ))}
              {!filtered.length && <tr><td colSpan={visibleColumns.length + 1} className="empty">无匹配成员</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
