import type { CrossMergeStage, CrossMergeStageSummary } from '../pages/crossMergeStages'

const CROSS_MERGE_STAGES: readonly CrossMergeStage[] = [32, 16, 8, 4]

function stageLabel(stage: CrossMergeStage) {
  return `${stage}合`
}

function mountainNames(summary: CrossMergeStageSummary) {
  const firstRange = summary.ranges[0]
  const lastRange = summary.ranges[summary.ranges.length - 1]
  if (!firstRange || !lastRange) return '暂无数据'

  const startName = firstRange.startName.trim()
  const endName = lastRange.endName.trim()
  if (!startName) return endName || '暂无数据'
  if (!endName || startName === endName) return startName
  return `${startName}—${endName}`
}

function mountainBounds(summary: CrossMergeStageSummary) {
  if (summary.minSid === null || summary.maxSid === null) return null
  return `${summary.minSid}—${summary.maxSid}山头`
}

function emptySummary(tier: CrossMergeStage): CrossMergeStageSummary {
  return {
    tier,
    minSid: null,
    maxSid: null,
    mountainCount: 0,
    ranges: [],
  }
}

export type CrossMergeStageShortcutsProps = {
  summaries: CrossMergeStageSummary[]
  selected: CrossMergeStage | null
  onSelect: (summary: CrossMergeStageSummary) => void
  disabled?: boolean
}

export function CrossMergeStageShortcuts({
  summaries,
  selected,
  onSelect,
  disabled = false,
}: CrossMergeStageShortcutsProps) {
  const summaryByTier = new Map(summaries.map((summary) => [summary.tier, summary]))

  return (
    <section className="distribution-merge-shortcuts" aria-label="合区范围快捷筛选">
      <div className="distribution-merge-shortcuts-grid">
        {CROSS_MERGE_STAGES.map((tier) => {
          const summary = summaryByTier.get(tier) ?? emptySummary(tier)
          const bounds = mountainBounds(summary)
          const hasData = bounds !== null
          const isDisabled = disabled || !hasData
          const names = hasData ? mountainNames(summary) : '暂无数据'
          const label = hasData
            ? `${stageLabel(tier)}，${names}，${bounds}`
            : `${stageLabel(tier)}，暂无数据`

          return (
            <button
              key={tier}
              type="button"
              className={`distribution-merge-shortcut${selected === tier ? ' is-selected' : ''}`}
              aria-label={label}
              aria-controls="cross-region-list"
              aria-pressed={selected === tier}
              disabled={isDisabled}
              onClick={() => onSelect(summary)}
            >
              <span className="distribution-merge-shortcut-tier">{stageLabel(tier)}</span>
              <span className="distribution-merge-shortcut-names">{names}</span>
              {hasData ? <span className="distribution-merge-shortcut-count">{bounds}</span> : null}
            </button>
          )
        })}
      </div>
    </section>
  )
}
