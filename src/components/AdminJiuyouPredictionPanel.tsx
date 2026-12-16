import { useEffect, useMemo, useRef, useState } from 'react'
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
  const [half, setHalf] = useState<JiuyouPredictableHalf>('lower')
  const source = useMemo(() => resolveJiuyouPredictionSource(captures, { eventMonth, zone, half }),
    [captures, eventMonth, zone, half])
  const result = useMemo(() => {
    if (!source.capture) return { prediction: null, message: source.message }
    try {
      return { prediction: predictJiuyouNextWeek(source.capture), message: source.message }
    } catch (error) {
      return { prediction: null, message: error instanceof Error ? error.message : '快照不完整，暂时无法预测' }
    }
  }, [source])
  // Reset both the preview and in-flight exports when the input actually changes.
  const revision = useMemo(() => JSON.stringify([source.capture?.id, result.prediction]), [source.capture, result.prediction])
  return (
    <section className="jiuyou-prediction-panel" aria-labelledby="jiuyou-prediction-title">
      <div className="jiuyou-match-export">
        <div>
          <h3 id="jiuyou-prediction-title">下周分组预测图</h3>
          <p className="hint" role="status">{result.message}</p>
        </div>
        <div className="jiuyou-match-export-actions">
          <label>
            <span>预测半区</span>
            <select disabled={disabled} value={half} onChange={(event) => setHalf(event.target.value as JiuyouPredictableHalf)}>
              <option value="upper">上半区</option>
              <option value="lower">下半区</option>
            </select>
          </label>
          {!result.prediction && <button type="button" className="btn btn-sm" disabled>生成下周分组预测图</button>}
        </div>
      </div>
      {result.prediction && <PredictionExport key={revision} prediction={result.prediction} disabled={disabled} />}
    </section>
  )
}

function PredictionExport({ prediction, disabled }: { prediction: JiuyouNextWeekPrediction; disabled: boolean }) {
  const [preview, setPreview] = useState<{ url: string; filename: string } | null>(null)
  const [error, setError] = useState('')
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
      if (request.current === id) setPreview({ url: URL.createObjectURL(blob), filename })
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
          <a className="btn btn-ghost btn-sm" href={preview.url} download={preview.filename}>
            <Download size={15} aria-hidden="true" />下载预测图
          </a>
        ) : (
          <button type="button" className="btn btn-sm" disabled={disabled || busy} onClick={() => void generate()}>
            {busy ? '生成中…' : '生成下周分组预测图'}
          </button>
        )}
      </div>
      {error && <p className="error" role="alert">{error}</p>}
      {preview && (
        <div className="jiuyou-prediction-preview__frame" role="region" aria-label={summary} tabIndex={0}>
          <img src={preview.url} alt={summary + ' 分组预测图'} />
        </div>
      )}
    </div>
  )
}
