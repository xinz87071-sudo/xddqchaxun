import { useEffect, useMemo, useRef, useState } from 'react'
import { publishJiuyouForecasts } from '../localData/client'
import { buildForecastArchive, forecastBatch } from '../features/jiuyouPrediction/batch'
import { Download } from 'lucide-react'
import type { JiuyouCapture } from '../localData/types'
import {
  predictJiuyouNextWeek, resolveJiuyouPredictionSource, predictionNotes,
  type JiuyouPredictableHalf, type JiuyouNextWeekPrediction,
} from '../features/jiuyouPrediction/predict'
import { createJiuyouPredictionPosterBlob } from '../features/jiuyouPrediction/poster'

interface Props {
  captures: JiuyouCapture[]
  eventMonth: string
  zone: number | null
  disabled: boolean
}

export function AdminJiuyouPredictionPanel({ captures, eventMonth, zone, disabled }: Props) {
  const plan = useMemo(() => forecastBatch(captures, eventMonth), [captures, eventMonth])
  const batchKey = useMemo(() => JSON.stringify([eventMonth, plan]), [eventMonth, plan])
  const [half, setHalf] = useState<JiuyouPredictableHalf>('lower')
  const source = useMemo(() => resolveJiuyouPredictionSource(captures, { eventMonth, zone, half }),
    [captures, eventMonth, zone, half])
  const result = useMemo(() => {
    if (!source.capture) return { prediction: null, message: source.message }
    try {
      return { prediction: predictJiuyouNextWeek(source.capture, undefined, captures), message: source.message }
    } catch (error) {
      return { prediction: null, message: error instanceof Error ? error.message : '快照不完整，暂时无法预测' }
    }
  }, [source, captures])
  // Reset both the preview and in-flight exports when the input actually changes.
  const revision = useMemo(() => JSON.stringify([source.capture?.id, result.prediction]), [source.capture, result.prediction])
  return (
    <section className="jiuyou-prediction-panel" aria-labelledby="jiuyou-prediction-title">
      <div className="jiuyou-match-export">
        <div>
          <h3 id="jiuyou-prediction-title">下周分组预测图</h3>
          <p className="hint" role="status">{zone == null && eventMonth ? '全部战区 · 按各半区最新结算周生成' : result.message}</p>
          <p className="hint">已发布的分组生成后将显示在九幽「下周预测」中。</p>
        </div>
        <div className="jiuyou-match-export-actions">
          <label>
            <span>预测半区</span>
            <select disabled={disabled} value={half} onChange={(event) => setHalf(event.target.value as JiuyouPredictableHalf)}>
              <option value="upper">上半区</option>
              <option value="lower">下半区</option>
            </select>
          </label>
          {!result.prediction && <button type="button" className="btn btn-ghost btn-sm" disabled>生成下周分组预测图</button>}
          <BatchExport key={batchKey} plan={plan} month={eventMonth} disabled={disabled} />
        </div>
      </div>
      {result.prediction && <PredictionExport key={revision} prediction={result.prediction} captureId={source.capture!.id} disabled={disabled} />}
    </section>
  )
}

async function publish(ids: string[]) {
  try {
    const { published, rejected } = await publishJiuyouForecasts(ids)
    return '九幽页已更新 ' + published.length + ' 个半区' + (rejected.length ? '，' + rejected.length + ' 个来源未发布或已变化，仅可下载' : '')
  } catch (reason) {
    return '九幽页更新失败，请重新生成：' + (reason instanceof Error ? reason.message : '请检查网络')
  }
}

function BatchExport({ plan, month, disabled }: {
  plan: ReturnType<typeof forecastBatch>; month: string; disabled: boolean
}) {
  const [progress, setProgress] = useState<number | null>(null)
  const [result, setResult] = useState<{ message: string; skipped: string[]; url?: string } | null>(null)
  const task = useRef<AbortController | null>(null)
  const count = plan.sources.length
  const filename = '九幽分组预测_' + month + '_全部战区.zip'
  useEffect(() => () => task.current?.abort(), [])
  useEffect(() => () => { if (result?.url) URL.revokeObjectURL(result.url) }, [result?.url])

  async function generateAll() {
    if (disabled || !count || task.current) return
    const controller = new AbortController()
    task.current = controller
    const signal = controller.signal
    setProgress(0)
    setResult(null)
    try {
      const { archive, completed, skipped } = await buildForecastArchive(plan, setProgress, signal)
      if (!archive) {
        setResult({ message: '没有可生成的预测图', skipped })
        return
      }
      signal.throwIfAborted()
      const status = await publish(completed)
      signal.throwIfAborted()
      const url = URL.createObjectURL(archive)
      setResult({ message: '已生成 ' + completed.length + ' 张，' + status, skipped, url })
      const link = document.createElement('a')
      link.href = url
      link.download = filename
      link.click()
    } catch (reason) {
      if (!signal.aborted) setResult({ message: reason instanceof Error ? reason.message : '批量生成失败，请重试', skipped: [] })
    } finally {
      task.current = null
      if (!signal.aborted) setProgress(null)
    }
  }
  return (
    <>
      <button type="button" className="btn btn-sm jiuyou-batch-generate" disabled={disabled || !count || progress != null}
        onClick={() => void generateAll()}>
        {progress != null ? '生成中 ' + progress + '/' + count : '一键生成全部预测图' + (count ? '（' + count + '）' : '')}
      </button>
      {(result || !count && plan.skipped.length > 0) && (
        <div className="jiuyou-batch-result" role="status">
          {result?.message}
          {result?.url && <a href={result.url} download={filename}>下载 ZIP</a>}
          {(result?.skipped ?? plan.skipped).length > 0 && (
            <details>
              <summary>已跳过 {(result?.skipped ?? plan.skipped).length} 个半区</summary>
              {(result?.skipped ?? plan.skipped).map(message => <div key={message}>{message}</div>)}
            </details>
          )}
        </div>
      )}
    </>
  )
}

function PredictionExport({ prediction, captureId, disabled }: { prediction: JiuyouNextWeekPrediction; captureId: string; disabled: boolean }) {
  const [preview, setPreview] = useState<{ url: string; filename: string } | null>(null)
  const [error, setError] = useState('')
  const [publication, setPublication] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef(0)
  useEffect(() => () => { request.current++ }, [])
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview.url) }, [preview])
  async function generate() {
    if (busy || disabled) return
    const id = ++request.current
    setBusy(true)
    setError('')
    try {
      const { blob, filename } = await createJiuyouPredictionPosterBlob(prediction)
      if (request.current !== id) return
      const status = await publish([captureId])
      if (request.current === id) {
        setPreview({ url: URL.createObjectURL(blob), filename })
        setPublication(status)
      }
    } catch (reason) {
      if (request.current === id) setError(reason instanceof Error ? reason.message : '生成预测图失败，请重试')
    } finally {
      if (request.current === id) setBusy(false)
    }
  }
  const summary = `${prediction.eventMonth} · 第 ${prediction.targetWeek} 周 · 第 ${prediction.zone} 战区${prediction.half === 'upper' ? '上半区' : '下半区'}`
  const notes = predictionNotes(prediction)
  return (
    <div className="jiuyou-prediction-preview">
      {notes.length > 0 && <p className="jiuyou-prediction-note">{notes.join(' ')}</p>}
      <div className="jiuyou-prediction-preview__bar">
        <strong>{prediction.promotionMode === 'preslotted' ? '占位估算' : '周榜推算'} · 神威 {prediction.divineGroupCount} 组 · 精锐 {prediction.eliteGroupCount} 组 · 晋升 {prediction.promoted.length} 盟</strong>
        {preview ? (
          <div className="jiuyou-match-export-actions">
            <button type="button" className="btn btn-ghost btn-sm" disabled={disabled || busy} onClick={() => void generate()}>重新生成</button>
            <a className="btn btn-ghost btn-sm" href={preview.url} download={preview.filename}>
              <Download size={15} aria-hidden="true" />下载预测图
            </a>
          </div>
        ) : (
          <button type="button" className="btn btn-sm" disabled={disabled || busy} onClick={() => void generate()}>
            {busy ? '生成中…' : '生成下周分组预测图'}
          </button>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {publication && <p className="hint" role="status">{publication}</p>}
      {preview && (
        <div className="jiuyou-prediction-preview__frame" role="region" aria-label={summary} tabIndex={0}>
          <img src={preview.url} alt={summary + ' 分组预测图'} />
        </div>
      )}
    </div>
  )
}
