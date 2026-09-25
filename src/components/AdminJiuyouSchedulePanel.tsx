import { useEffect, useMemo, useState } from 'react'
import { fetchJiuyouSchedule, updateJiuyouSchedule } from '../localData/client'
import type { JiuyouScheduleConfig, JiuyouScheduleView } from '../localData/types'

export function AdminJiuyouSchedulePanel() {
  const [view, setView] = useState<JiuyouScheduleView | null>(null)
  const [config, setConfig] = useState<JiuyouScheduleConfig | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    void fetchJiuyouSchedule().then((result) => { setView(result); setConfig(result.config) }).catch((reason) => setError(reason instanceof Error ? reason.message : '加载九幽计划失败'))
  }, [])
  const grouped = useMemo(() => view?.accounts.filter((account) => account.scopeKey && account.status === 'success' && !account.disabled) || [], [view])
  if (!config) return <section className="section"><p className="hint">九幽自动采集计划加载中…</p>{error && <p className="error">{error}</p>}</section>
  const set = (patch: Partial<JiuyouScheduleConfig>) => setConfig((current) => current ? { ...current, ...patch } : current)
  async function save() {
    setBusy(true); setError(null); setMessage(null)
    try { const current = config; if (!current) return; const result = await updateJiuyouSchedule(current); setView(result); setConfig(result.config); setMessage('九幽自动采集计划已保存') }
    catch (reason) { setError(reason instanceof Error ? reason.message : '保存失败') }
    finally { setBusy(false) }
  }
  return <section className="section jiuyou-schedule-panel" aria-labelledby="jiuyou-schedule-title">
    <div className="toolbar"><div><h3 id="jiuyou-schedule-title">九幽自动采集（方案 A）</h3><p className="hint">每个“战区·半区”锁定一个跨服账号；账号必须先完成发现。</p></div><button type="button" className="btn" disabled={busy} onClick={() => void save()}>{busy ? '保存中…' : '保存计划'}</button></div>
    <div className="jiuyou-admin-filters">
      <label><span>启用</span><input type="checkbox" checked={config.enabled} onChange={(event) => set({ enabled: event.target.checked })} /></label>
      <label><span>发现日</span><input type="number" min={1} max={28} value={config.discoveryDay} onChange={(event) => set({ discoveryDay: Number(event.target.value) })} /></label>
      <label><span>发现时间</span><input type="time" value={config.discoveryTime} onChange={(event) => set({ discoveryTime: event.target.value })} /></label>
      <label><span>采集时间</span><input type="time" value={config.collectionTime} onChange={(event) => set({ collectionTime: event.target.value })} /></label>
      <label><span>采集星期</span><select multiple value={config.collectionWeekdays.map(String)} onChange={(event) => set({ collectionWeekdays: [...event.target.selectedOptions].map((option) => Number(option.value)) })}><option value="1">周一</option><option value="2">周二</option><option value="3">周三</option><option value="4">周四</option><option value="5">周五</option><option value="6">周六</option><option value="7">周日</option></select></label>
    </div>
    {view?.scopes.length ? <div className="jiuyou-admin-filters">{view.scopes.map((scope) => <label key={scope}><span>{scope.replace(':upper', '·上半区').replace(':lower', '·下半区')}</span><select value={config.primaryAccounts[scope] || ''} onChange={(event) => set({ primaryAccounts: { ...config.primaryAccounts, [scope]: event.target.value } })}><option value="">自动选择</option>{grouped.filter((account) => account.scopeKey === scope).map((account) => <option key={account.accountId} value={account.accountId}>{account.accountId}（已锁定可用）</option>)}</select></label>)}</div> : <p className="hint">当前月份还没有完成发现的半区，完成发现后才能锁定主账号。</p>}
    {message && <p className="hint" role="status">{message}</p>}{error && <p className="error" role="alert">{error}</p>}
  </section>
}
