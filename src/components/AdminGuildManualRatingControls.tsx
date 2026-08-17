import { CheckSquare, X } from 'lucide-react'
import type { ManualGuildRating } from '../localData/types'

const RATING_OPTIONS: Array<{ value: ManualGuildRating; label: string }> = [
  { value: 0, label: '云游' },
  { value: 1, label: '逍遥' },
  { value: 2, label: '精锐' },
  { value: 3, label: '巅峰' },
  { value: 4, label: '至尊' },
]

export function AdminGuildManualRatingControls({
  selectedCount,
  filteredCount,
  allFilteredSelected,
  rating,
  busy,
  onSelectFiltered,
  onClear,
  onRatingChange,
  onApply,
}: {
  selectedCount: number
  filteredCount: number
  allFilteredSelected: boolean
  rating: ManualGuildRating
  busy: boolean
  onSelectFiltered: () => void
  onClear: () => void
  onRatingChange: (rating: ManualGuildRating) => void
  onApply: () => void
}) {
  return (
    <div className="admin-guild-rating-controls" role="group" aria-label="成员人工评级批量设置" aria-busy={busy}>
      <div className="admin-guild-rating-controls__selection">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy || filteredCount === 0 || allFilteredSelected}
          onClick={onSelectFiltered}
        >
          <CheckSquare size={15} aria-hidden="true" />
          全选当前筛选结果
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy || selectedCount === 0}
          onClick={onClear}
        >
          <X size={15} aria-hidden="true" />
          取消选择
        </button>
        <span className="admin-guild-rating-controls__count" role="status">已选择 {selectedCount} 人</span>
      </div>
      <div className="admin-guild-rating-controls__action">
        <label>
          <span>批量人工评级</span>
          <select
            aria-label="批量人工评级"
            value={rating}
            disabled={busy}
            onChange={(event) => onRatingChange(Number(event.target.value) as ManualGuildRating)}
          >
            {RATING_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <button type="button" className="btn btn-sm" disabled={busy || selectedCount === 0} onClick={onApply}>
          批量设置
        </button>
      </div>
    </div>
  )
}

export { RATING_OPTIONS }
