import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { saveCatalogCrossRegionCredential, saveCrossRegionCredential } from '../localData/client'
import type { AdminCrossRegionOption, SafeCrossAccount } from '../localData/types'
import { matchingCrossRegions, MAX_ACCOUNT_ROWS, parseAccountRoster, resolveCrossRegion } from './adminAccountRoster'
import '../styles/adminAccountAdd.css'

interface Props {
  regions: AdminCrossRegionOption[]
  catalogError: string
  loading: boolean
  onReload: () => void
  groups: string[]
  initialGroup: string
  onAdded: (account: SafeCrossAccount) => void
  onClose: (added: number) => void
}

function field(form: HTMLFormElement, id: string) {
  return form.elements.namedItem(id) as HTMLInputElement
}

function manualRegion(form: HTMLFormElement) {
  const regionId = Number(field(form, 'add-region-id').value)
  const crossServerName = field(form, 'add-region-name').value.trim()
  const range = field(form, 'add-server-range').value.trim().match(/^(\d+)\s*[-–—~～至]\s*(\d+)$/)
  const serverStart = Number(range?.[1]), serverEnd = Number(range?.[2])
  const topN = Number(field(form, 'add-top-n').value)
  if (!Number.isSafeInteger(regionId) || regionId < 1) return '请输入正确的跨服编号。'
  if (!crossServerName) return '请填写跨服名称。'
  if (!Number.isSafeInteger(serverStart) || !Number.isSafeInteger(serverEnd) || serverStart < 1 || serverEnd < serverStart) {
    return '请填写从小到大的服段，例如 311185-311216。'
  }
  if (!Number.isInteger(topN) || topN < 1 || topN > 10) return '采集妖盟数应为 1 至 10 的整数。'
  return { regionId, crossServerName, serverRange: `${serverStart}-${serverEnd}`, serverStart, serverEnd, topN }
}

function saveError(reason: unknown) {
  const status = (reason as { status?: number } | null)?.status
  if (status === 409) return '该账号在这个跨服已存在，未覆盖原记录。'
  if (status === 401 || status === 403) return '请重新登录管理员账号后再添加。'
  if (status === 404) return '跨服目录已变化，请刷新目录后重选。'
  return '未能确认保存结果，请核对账号列表后再试。'
}

export function AdminAccountAddDialog({ regions, catalogError, loading, onReload, groups, initialGroup, onAdded, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const locked = useRef(false)
  const [saving, setSaving] = useState(false)
  const [batch, setBatch] = useState(false)
  const [manual, setManual] = useState(false)
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState('')
  const [list, setList] = useState('')
  const [group, setGroup] = useState(initialGroup.startsWith('group:') ? initialGroup : 'ungrouped')
  const [error, setError] = useState('')
  const [saved, setSaved] = useState(() => new Set<string>())
  const filtered = useMemo(() => matchingCrossRegions(regions, query), [regions, query])
  const roster = useMemo(() => parseAccountRoster(list, regions), [list, regions])
  const pending = roster.rows.filter(row => !saved.has(row.key))
  const needsCatalog = batch || !manual
  const selectedRegion = filtered.find(region => String(region.id) === selected)

  useEffect(() => {
    const el = dialog.current!
    if (!el.open) {
      if (el.showModal) el.showModal()
      else el.open = true
    }
    return () => { if (el.open) el.close?.() }
  }, [])
  useEffect(() => { dialog.current?.querySelector<HTMLElement>(batch ? '#add-batch-data' : '#add-account')?.focus() }, [batch])

  function changeMode(next: boolean) {
    if (locked.current || next === batch) return
    setError('')
    setQuery('')
    setSelected('')
    setManual(false)
    setList('')
    setBatch(next)
  }
  function identify() {
    const match = resolveCrossRegion(regions, query)
    setSelected(match ? String(match.id) : '')
    setError(match ? '' : '请填写跨服编号、名称或服号，或在下方直接选择跨服。')
  }
  function close() { if (!locked.current) onClose(saved.size) }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (locked.current || (needsCatalog && loading)) return
    const form = event.currentTarget
    const groupName = group === 'new' ? field(form, 'add-new-group-name').value.trim()
      : group === 'ungrouped' ? '' : group.slice('group:'.length)
    if (group === 'new' && !groupName) return setError('请填写新分组名称。')
    if (group === 'new' && groups.includes(groupName)) return setError('分组已存在，请直接选择。')
    const details = !batch && manual ? manualRegion(form) : undefined
    if (typeof details === 'string') return setError(details)
    if (batch && (roster.errors.length || !pending.length)) return
    const entries = (batch ? pending : []).map(({ account, region, line, key }) => ({
      account, regionId: region.id, line, key, input: field(form, `add-batch-password-${line}`),
    }))
    if (!batch) {
      const regionId = details?.regionId ?? selectedRegion?.id
      if (!regionId) return setError('请选择已有跨服。')
      entries.push({ account: field(form, 'add-account').value.trim(), regionId,
        input: field(form, 'add-accountPwd'), line: 1, key: 'single' })
    }
    const missing = entries.find(row => !row.account || !row.input.value.trim())
    if (missing) {
      if (missing.account) missing.input.focus()
      else field(form, 'add-account').focus()
      return setError(batch ? `第 ${missing.line} 行：请填写游戏密码。` : '请填写游戏账号和密码。')
    }
    locked.current = true
    setSaving(true)
    setError('')
    const completed = new Set(saved)
    let line = 0
    try {
      // Configuration writes only. Stop on the first failure; never start a login or a collection.
      for (const entry of entries) {
        if (!dialog.current) return
        line = entry.line
        const input = { regionId: entry.regionId, account: entry.account, password: entry.input.value, groupName, createOnly: true }
        const result = details ? await saveCrossRegionCredential({ ...details, ...input }) : await saveCatalogCrossRegionCredential(input)
        if (result?.status !== 'saved' || !result.account?.id) throw new Error('Invalid save receipt')
        entry.input.value = ''
        if (!dialog.current) return
        completed.add(entry.key)
        setSaved(new Set(completed))
        if (group === 'new') setGroup(`group:${groupName}`)
        onAdded(result.account)
      }
      onClose(completed.size)
    } catch (reason) {
      setError((batch ? `第 ${line} 行：` : '') + saveError(reason))
    } finally {
      locked.current = false
      setSaving(false)
    }
  }

  return <dialog ref={dialog} className="admin-add-dialog" aria-labelledby="add-account-title"
    onCancel={event => { event.preventDefault(); close() }}>
    <form autoComplete="off" noValidate onSubmit={submit} onChange={() => setError('')} aria-busy={saving}>
      <header><h3 id="add-account-title">添加账号</h3>
        <button type="button" aria-label="关闭" className="add-close" onClick={close} disabled={saving}>×</button>
      </header>
      <div role="group" aria-label="添加方式" className="add-mode">
        <button type="button" onClick={() => changeMode(false)} aria-pressed={!batch} disabled={saving || saved.size > 0}>单个添加</button>
        <button type="button" onClick={() => changeMode(true)} aria-pressed={batch} disabled={saving}>批量添加</button>
      </div>
      <p>同一账号可添加到不同跨服。已有记录不会被覆盖，添加后不会自动登录。</p>
      {needsCatalog && catalogError && <div className="admin-account-catalog-error">
        <span role="alert">{catalogError}</span><button type="button" onClick={onReload} disabled={saving || loading}>重试</button>
      </div>}
      {batch ? <fieldset disabled={saving} key="batch">
        <label>账号清单<textarea id="add-batch-data" rows={5} spellCheck={false} autoCapitalize="off" value={list}
          onChange={event => setList(event.target.value)} aria-describedby="add-batch-guide" placeholder={'账号A，#8\n账号B，跨服名称'} /></label>
        <p id="add-batch-guide">每行填写“账号，跨服”，用逗号或制表符分隔，最多 {MAX_ACCOUNT_ROWS} 行。可填跨服编号、全名或服号。请在下方分别填写密码，不要粘贴密码清单。</p>
        {roster.errors.length > 0 && <div role="alert">{roster.errors.map(message => <div key={message}>{message}</div>)}</div>}
        {roster.rows.length > 0 && <div className="add-preview">
          {roster.rows.map(row => <label key={row.key} className="add-roster-row">
            <span>第 {row.line} 行 · {row.account}<small>#{row.region.id} · {row.region.name}</small></span>
            {saved.has(row.key) ? <strong>已添加</strong> : <input id={`add-batch-password-${row.line}`} type="password"
              aria-label={`第 ${row.line} 行游戏密码`} autoComplete="new-password" placeholder="游戏密码" />}
          </label>)}
        </div>}
        {saved.size > 0 && <p role="status">已添加 {saved.size} 个账号，剩余 {pending.length} 个。已添加的行不会重复保存。</p>}
      </fieldset> : <fieldset disabled={saving} key="single">
        <label>游戏账号<input type="text" id="add-account" spellCheck={false} autoCapitalize="off" /></label>
        <label>游戏密码<input type="password" id="add-accountPwd" autoComplete="new-password" /></label>
        <div role="group" aria-label="跨服录入方式" className="add-mode add-region-mode">
          <button type="button" aria-pressed={!manual} onClick={() => { setManual(false); setError('') }}>选择已有跨服</button>
          <button type="button" aria-pressed={manual} onClick={() => { setManual(true); setError('') }}>手动录入</button>
        </div>
        {manual ? <div className="add-manual" key="manual">
          <label>跨服编号<input id="add-region-id" inputMode="numeric" /></label>
          <label>跨服名称<input id="add-region-name" /></label>
          <label>服段<input id="add-server-range" placeholder="311185-311216" /></label>
          <label>采集妖盟数<input id="add-top-n" type="number" min="1" max="10" defaultValue="3" /></label>
        </div> : <>
          <div className="add-search">
            <label>筛选跨服<input type="search" id="add-region-filter" placeholder="跨服、山头或服段" value={query}
              onChange={event => { setQuery(event.target.value); setSelected('') }} /></label>
            <button type="button" onClick={identify} disabled={!regions.length}>识别跨服</button>
          </div>
          <label>已有跨服<select id="add-server-choice" value={selectedRegion ? selected : ''} disabled={!filtered.length}
            onChange={event => setSelected(event.target.value)}>
            <option value="">{!regions.length ? '暂无可用跨服' : filtered.length ? '请选择跨服' : '没有匹配的跨服'}</option>
            {filtered.map(region => <option value={region.id} key={region.id}>#{region.id} · {region.name}{region.mountainRange ? ` · 山头 ${region.mountainRange}` : ''} · {region.serverRange}</option>)}
          </select></label>
          <p>仅匹配本站跨服目录，不查询游戏角色。</p>
        </>}
      </fieldset>}
      <label>添加到分组<select id="add-group-name" value={group} onChange={event => setGroup(event.target.value)} disabled={saving || saved.size > 0}>
        <option value="ungrouped">未分组</option>
        {groups.map(name => <option key={name} value={`group:${name}`}>{name}</option>)}
        <option value="new">新建分组</option>
      </select></label>
      {group === 'new' && <label>新分组名称<input id="add-new-group-name" maxLength={64} disabled={saving || saved.size > 0} /></label>}
      {error && <div role="alert">{error}</div>}
      <footer>
        <button type="button" onClick={close} disabled={saving}>取消</button>
        <button type="submit" className="add-primary" disabled={saving || (needsCatalog && loading)
          || (batch ? !!roster.errors.length || !pending.length : !manual && !selectedRegion)}>{saving ? '添加中…' : '添加'}</button>
      </footer>
    </form>
  </dialog>
}
