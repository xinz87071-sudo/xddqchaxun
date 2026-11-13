export type SupremeLineValue = {
  targetDate: string
  power: string | null
  range: { lower: string; upper: string } | null
  status: 'estimated' | 'stale' | 'insufficient' | 'pending_regrade'
  message: string
}

export type GuildSupremeLinesData = {
  scope: { id: number; name: string; mergeSize: number | null } | null
  asOfDay: string
  dailyFallback?: { requestedDay: string }
  latestPowerAt: string | null
  anchorAt: string | null
  anchorKind: 'monthly' | 'merge' | null
  sampleCount: number
  supremeCount: number
  growthSampleCount: number
  today: SupremeLineValue
  nextMonth: SupremeLineValue
  assumptions: string | null
  model?: {
    method: 'shared_segments_v1'
    segment: number[]
    flags: string[]
    balancedError: number | null
    localSampleCount: number
    anchorBackcastCount: number
  }
}
