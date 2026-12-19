import type { JiuyouCapture } from '../../localData/types'
import { predictJiuyouNextWeek, resolveJiuyouPredictionSource } from './predict'
import { createJiuyouPredictionPosterBlob } from './poster'

export function forecastBatch(captures: JiuyouCapture[], eventMonth: string) {
  const rows = captures.filter(c => c.eventMonth === eventMonth && c.half !== 'final')
  const zones = [...new Set(rows.map(c => c.zone))].sort((a, b) => a - b)
  const sources: NonNullable<ReturnType<typeof resolveJiuyouPredictionSource>['capture']>[] = []
  const skipped: string[] = []
  for (const zone of zones) {
    for (const half of ['upper', 'lower'] as const) {
      if (!rows.some(c => c.zone === zone && c.half === half)) continue
      const { capture, message } = resolveJiuyouPredictionSource(rows, { eventMonth, zone, half })
      if (capture) sources.push(capture)
      else skipped.push(message)
    }
  }
  return { sources, skipped, history: rows.filter(c => c.weekIndex < 3) }
}

export async function buildForecastArchive(
  plan: ReturnType<typeof forecastBatch>,
  onProgress: (count: number) => void,
  signal: AbortSignal,
) {
  const { zipSync } = await import('fflate')
  const files: Record<string, Uint8Array> = {}
  const completed: string[] = []
  const skipped = [...plan.skipped]
  const generatedAt = new Date()
  for (const [index, capture] of plan.sources.entries()) {
    signal.throwIfAborted()
    try {
      const prediction = predictJiuyouNextWeek(capture, undefined, plan.history)
      const { blob, filename } = await createJiuyouPredictionPosterBlob(prediction, { generatedAt })
      files[filename] = new Uint8Array(await blob.arrayBuffer())
      completed.push(capture.id)
    } catch (reason) {
      const name = '第 ' + capture.zone + ' 战区' + (capture.half === 'upper' ? '上半区' : '下半区')
      skipped.push(name + '：' + (reason instanceof Error ? reason.message : '生成失败'))
    }
    signal.throwIfAborted()
    onProgress(index + 1)
  }
  const archive = completed.length
    ? new Blob([zipSync(files, { level: 0 }).slice().buffer], { type: 'application/zip' })
    : null
  return { archive, completed, skipped }
}
