import type { GuildSupremeLinesData } from '../shared/supremeLines.ts'
import { unavailableSupremeLines } from './supremeLinesService.ts'
import type { SupremeDailyScope } from './supremeDailyStore.ts'

export const supremeShanghaiDay = (now: Date) => new Date(now.getTime() + 8 * 3600_000).toISOString().slice(0, 10)

/** HTTP reads frozen daily data only; no model runner or background writes. */
export function createSupremeDailyLinesService(options: {
  read: (day: string, scope: SupremeDailyScope, now: Date) => GuildSupremeLinesData | null
}) {
  return {
    async read(scope: SupremeDailyScope | null, now = new Date()): Promise<GuildSupremeLinesData> {
      if (!scope) return unavailableSupremeLines(now, null, '未取得可用的自推跨服范围。')
      try {
        const value = options.read(supremeShanghaiDay(now), scope, now)
        if (value) return value
      } catch { /* A missing or unavailable store never starts computation. */ }
      return unavailableSupremeLines(now, scope, '今日固定预测尚未生成。')
    },
  }
}
