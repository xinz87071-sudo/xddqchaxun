import type { CompatiblePoolValidationProgress } from '../localData/types'
import {
  getPoolValidationPauseMessage,
  getPoolValidationProgressText,
  getPoolValidationStateLabel,
  getPoolValidationTimingText,
  shouldShowPoolValidation,
  type PoolValidationJobStatus,
} from './poolValidationFormat'

interface PoolValidationProgressProps {
  validation: CompatiblePoolValidationProgress | null | undefined
  jobStatus: PoolValidationJobStatus
  /** Used only for old snapshots that predate selectionState. */
  legacyValidationActive?: boolean
}

export function PoolValidationProgress({
  validation,
  jobStatus,
  legacyValidationActive = false,
}: PoolValidationProgressProps) {
  if (!shouldShowPoolValidation({ validation, jobStatus, legacyValidationActive }) || !validation) return null

  const progressText = getPoolValidationProgressText(validation)
  const timingText = getPoolValidationTimingText(validation, jobStatus)
  const pauseMessage = getPoolValidationPauseMessage(validation.automaticRefreshPause)
  const stateLabel = getPoolValidationStateLabel(validation.selectionState, jobStatus, validation)

  return (
    <div className="pool-validation-progress" role="status" aria-live="polite" style={{ marginTop: '0.75rem' }}>
      <p style={{ margin: 0 }}>
        <strong>账号校验</strong> · {stateLabel}
        {progressText.length > 0 ? ` · ${progressText.join(' · ')}` : ''}
      </p>
      {timingText ? <p className="hint" style={{ margin: '0.35rem 0 0' }}>{timingText}</p> : null}
      {pauseMessage ? <p className="hint" style={{ margin: '0.35rem 0 0' }}>{pauseMessage}</p> : null}
    </div>
  )
}
