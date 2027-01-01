import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Search } from 'lucide-react'
import type { Member } from '../api/types'
import {
  comparePower,
  formatNumber,
  rateLabel,
  rateTone,
} from '../utils/format'
import {
  compareMemberAttributeValues,
  getMemberAttributeDefinition,
  isMemberAttributeKey,
  loadMemberAttributeSelection,
  MEMBER_ATTRIBUTE_GROUPS,
  MEMBER_ATTRIBUTE_OPTIONS,
  memberAttributeDisplay,
  memberAttributeSortValue,
  saveMemberAttributeSelection,
} from '../utils/memberAttributes'
import { MemberAttributePicker } from './MemberAttributePicker'
import { MemberFilterSelect } from './MemberFilterSelect'
import { MemberListRow, type MemberView } from './MemberListRow'
import { PowerText } from './PowerText'

const baseColumns = [
  { key: 'role_name', label: '角色' },
  { key: 'rate', label: '评级' },
  { key: 'role_level', label: '等级' },
  { key: 'latest_power', label: '战力' },
] as const

function RateBadge({ rate }: { rate: Member['rate'] }) {
  if (rate == null || rate === '') return null
  return <span className={`badge badge-${rateTone(rate) ?? 'c'}`}>{rateLabel(rate)}</span>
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
  const [sort, setSort] = useState<{ key: string; asc: boolean }>({ key: 'latest_power', asc: false })
  const [attributeSelection, setAttributeSelection] = useState<{ table: Set<string>; list: Set<string> }>(() => ({
    table: loadMemberAttributeSelection('table'),
    list: loadMemberAttributeSelection('list'),
  }))
  useEffect(() => {
    saveMemberAttributeSelection('table', attributeSelection.table)
  }, [attributeSelection.table])
  useEffect(() => {
    saveMemberAttributeSelection('list', attributeSelection.list)
  }, [attributeSelection.list])

  const selectedAttributes = view === 'list' ? attributeSelection.list : attributeSelection.table
  const visibleAttributeDefinitions = useMemo(
    () => MEMBER_ATTRIBUTE_OPTIONS.filter(option => selectedAttributes.has(option.key)),
    [selectedAttributes],
  )
  const visibleColumns = useMemo(() => [
    ...baseColumns.filter(column => column.key !== 'rate' || showRating),
    ...visibleAttributeDefinitions.map(({ key, label }) => ({ key, label })),
  ], [showRating, visibleAttributeDefinitions])
  const activeColumn = visibleColumns.find(column => column.key === sort.key)
  const sortKey = activeColumn ? activeColumn.key : 'latest_power'
  const sortLabel = activeColumn ? activeColumn.label : '战力'
  const asc = activeColumn ? sort.asc : false

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase()
    const list = kw ? members.filter(m => m.role_name.toLowerCase().includes(kw)) : [...members]
    return list.sort((a, b) => {
      let cmp = 0
      if (sortKey === 'role_name') {
        cmp = a.role_name.localeCompare(b.role_name, 'zh')
      } else if (sortKey === 'latest_power') {
        cmp = comparePower(a.latest_power, b.latest_power)
      } else if (sortKey === 'rate' || sortKey === 'role_level') {
        cmp = Number(a[sortKey] ?? 0) - Number(b[sortKey] ?? 0)
      } else if (isMemberAttributeKey(sortKey)) {
        const definition = getMemberAttributeDefinition(sortKey)
        const left = definition ? memberAttributeSortValue(a, definition) : null
        const right = definition ? memberAttributeSortValue(b, definition) : null
        if (left == null || right == null) {
          return left === right ? 0 : left == null ? 1 : -1
        }
        cmp = compareMemberAttributeValues(left, right)
      }
      return asc ? cmp : -cmp
    })
  }, [members, q, sortKey, asc])

  function selectSortKey(key: string) {
    if (key === sortKey) return
    setSort({ key, asc: key === 'role_name' })
  }

  function toggleHeaderSort(key: string) {
    if (key === sortKey) setSort({ key, asc: !asc })
    else setSort({ key, asc: key === 'role_name' })
  }

  function toggleAttribute(key: string) {
    const next = new Set(selectedAttributes)
    const removing = next.has(key)
    if (removing) next.delete(key)
    else next.add(key)
    if (removing && sort.key === key) setSort({ key: 'latest_power', asc: false })
    setAttributeSelection(current => ({ ...current, [view]: next }))
  }

  function th(key: string, label: string) {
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
          onClick={() => toggleHeaderSort(key)}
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

  const sortOptions = visibleColumns.map(({ key, label }) => ({ value: key, label: `按${label}` }))
  const attributePicker = (
    <MemberAttributePicker
      groups={MEMBER_ATTRIBUTE_GROUPS}
      selected={selectedAttributes}
      onToggle={toggleAttribute}
    />
  )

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
          {view === 'table' ? attributePicker : (
            <div className="guild-list-sort">
              {attributePicker}
              <MemberFilterSelect
                label="成员排序字段"
                value={sortKey}
                options={sortOptions}
                onChange={selectSortKey}
              />
              <button
                type="button"
                className="guild-list-sort__direction"
                aria-label={`切换为${sortLabel}${asc ? '降序' : '升序'}`}
                onClick={() => setSort({ key: sortKey, asc: !asc })}
              >
                {asc ? <ArrowUp size={15} aria-hidden /> : <ArrowDown size={15} aria-hidden />}
                {asc ? '升序' : '降序'}
              </button>
            </div>
          )}
        </div>
      </div>
      {view === 'list' ? (
        <ol className="guild-member-list guild-member-list--active" aria-label="在盟成员">
          {filtered.map((m, i) => (
            <MemberListRow key={m.id} index={i} name={m.role_name} power={m.latest_power}
              badge={showRating && <RateBadge rate={m.rate} />}
              onSelect={onSelect && (() => onSelect(m))}>
              <span>Lv.{m.role_level ?? '—'}</span>
              {visibleAttributeDefinitions.map(definition => (
                <span key={definition.key}>{definition.label} {memberAttributeDisplay(m, definition)}</span>
              ))}
            </MemberListRow>
          ))}
          {!filtered.length && <li className="empty">无匹配成员</li>}
        </ol>
      ) : (
        <div className="table-wrap">
          <table className="data">
            <thead>
              <tr>
                <th className="num">#</th>
                {visibleColumns.map(({ key, label }) => th(key, label))}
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
                  {visibleAttributeDefinitions.map(definition => (
                    <td key={definition.key} className="num">{memberAttributeDisplay(m, definition)}</td>
                  ))}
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
