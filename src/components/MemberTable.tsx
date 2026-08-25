import { useEffect, useMemo, useState } from 'react'
import type { Member } from '../api/types'
import type { ManualGuildRating } from '../localData/types'
import {
  comparePower,
  formatAttrPercent,
  formatNumber,
  rateLabel,
  rateTone,
} from '../utils/format'
import { PowerText } from './PowerText'
import { AdminGuildManualRatingControls, RATING_OPTIONS } from './AdminGuildManualRatingControls'
import {
  buildGuildManualRatingBatch,
  selectFilteredGuildMembers,
  toggleGuildMemberSelection,
} from './adminGuildManualRatingSelection'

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
  if (rate == null || rate === '') return null
  const label = rateLabel(rate)
  const tone = rateTone(rate)
  return <span className={tone ? `badge badge-${tone}` : 'badge badge-c'}>{label}</span>
}

export interface MemberTableManualRatingEditor {
  assignments: Record<string, ManualGuildRating>
  saving: boolean
  onSave: (input: { memberIds: string[]; rating: ManualGuildRating }) => Promise<void>
}

export function MemberTable({
  members,
  onSelect,
  showRating = true,
  manualRatingEditor,
}: {
  members: Member[]
  onSelect?: (m: Member) => void
  showRating?: boolean
  manualRatingEditor?: MemberTableManualRatingEditor
}) {
  const [q, setQ] = useState('')
  const [sortKey, setSortKey] = useState<SortKey>('latest_power')
  const [asc, setAsc] = useState(false)
  const [selectedManualMemberIds, setSelectedManualMemberIds] = useState<Set<string>>(() => new Set())
  const [bulkManualRating, setBulkManualRating] = useState<ManualGuildRating>(0)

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

  useEffect(() => {
    const existing = new Set(members.map((member) => String(member.id)))
    setSelectedManualMemberIds((current) => new Set([...current].filter((memberId) => existing.has(memberId))))
  }, [members])

  function toggleSort(key: SortKey) {
    if (sortKey === key) setAsc(!asc)
    else {
      setSortKey(key)
      setAsc(key === 'role_name')
    }
  }

  const filteredManualMemberIds = filtered.map((member) => String(member.id))
  const allFilteredManualMembersSelected = filteredManualMemberIds.length > 0
    && filteredManualMemberIds.every((memberId) => selectedManualMemberIds.has(memberId))
  const columnCount = (showRating ? 12 : 11) + (manualRatingEditor ? 2 : 0)

  function saveManualRatings(memberIds: string[], rating: ManualGuildRating, clearSelection = false) {
    if (!manualRatingEditor || !memberIds.length) return
    void manualRatingEditor.onSave({ memberIds, rating })
      .then(() => {
        if (clearSelection) setSelectedManualMemberIds(new Set())
      })
      .catch(() => undefined)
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
            disabled={manualRatingEditor?.saving}
            onChange={(e) => {
              setQ(e.target.value)
              setSelectedManualMemberIds(new Set())
            }}
          />
        </label>
        <span className="member-table-count" aria-live="polite">
          显示 {filtered.length} / {members.length} 人
        </span>
      </div>
      {manualRatingEditor && (
        <AdminGuildManualRatingControls
          selectedCount={selectedManualMemberIds.size}
          filteredCount={filteredManualMemberIds.length}
          allFilteredSelected={allFilteredManualMembersSelected}
          rating={bulkManualRating}
          busy={manualRatingEditor.saving}
          onSelectFiltered={() => setSelectedManualMemberIds(selectFilteredGuildMembers(
            selectedManualMemberIds,
            filteredManualMemberIds,
          ))}
          onClear={() => setSelectedManualMemberIds(new Set())}
          onRatingChange={setBulkManualRating}
          onApply={() => saveManualRatings(
            buildGuildManualRatingBatch(selectedManualMemberIds, bulkManualRating).memberIds,
            bulkManualRating,
            true,
          )}
        />
      )}
      <div className="table-wrap">
        <table className="data">
          <thead>
            <tr>
              <th className="num">#</th>
              {manualRatingEditor && <th className="member-manual-selection">选择</th>}
              {th('role_name', '角色')}
              {showRating && th('rate', '评级')}
              {manualRatingEditor && <th>人工评级</th>}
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
                {manualRatingEditor && (
                  <td className="member-manual-selection">
                    <input
                      type="checkbox"
                      aria-label={`选择${m.role_name}`}
                      checked={selectedManualMemberIds.has(String(m.id))}
                      disabled={manualRatingEditor.saving}
                      onClick={(event) => event.stopPropagation()}
                      onChange={() => setSelectedManualMemberIds((current) => toggleGuildMemberSelection(current, String(m.id)))}
                    />
                  </td>
                )}
                <td>{m.role_name}</td>
                {showRating && (
                  <td>
                    <RateBadge rate={m.rate} />
                  </td>
                )}
                {manualRatingEditor && (
                  <td className="member-manual-rating">
                    <select
                      aria-label={`${m.role_name}人工评级`}
                      value={manualRatingEditor.assignments[String(m.id)] ?? 0}
                      disabled={manualRatingEditor.saving}
                      onClick={(event) => event.stopPropagation()}
                      onChange={(event) => saveManualRatings(
                        [String(m.id)],
                        Number(event.target.value) as ManualGuildRating,
                      )}
                    >
                      {RATING_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                    </select>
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
                <td colSpan={columnCount} className="empty">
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
