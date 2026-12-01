export interface SupremeDailyRecalculationState {
  enabled: boolean
  day: string
  status: 'idle' | 'running' | 'complete' | 'failed'
  startedAt: string | null
  finishedAt: string | null
}
