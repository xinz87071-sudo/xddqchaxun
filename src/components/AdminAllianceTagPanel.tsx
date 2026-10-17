import { useEffect, useRef, useState, type CSSProperties, type FormEvent } from 'react'
import { batchAllianceTags, fetchAllianceTags } from '../api/endpoints'
import type {
  AllianceTagAdminRow,
  AllianceTagCatalogItem,
  AllianceTagFilter,
} from '../api/types'
import {
  allianceKey,
  clearAllianceSelection,
  emptyAllianceTagSelection,
  isAllianceSelected,
  selectAllFiltered,
  selectionCount,
  toBatchSelection,
  toggleAllianceSelection,
  type AllianceTagSelectionState,
} from './adminAllianceTagSelection'
import { MountainRangeFilter } from './MountainRangeFilter'
import type { MountainRangeCatalog, MountainRangeValue } from './mountainRange'
import { PowerText } from './PowerText'

const DEFAULT_TAG_COLOR = '#d3a649'
const UNTAGGED_TAG_FILTER = '__untagged__'
const EMPTY_MOUNTAINS: MountainRangeCatalog = { minSid: 1, maxSid: 1, names: [] }

function requestError(reason: unknown, fallback: string) {
  const data = (reason as {
    response?: { data?: { error?: string; message?: string } }
  })?.response?.data
  return data?.message || data?.error || (reason instanceof Error ? reason.message : fallback)
}

function isSelectionChanged(reason: unknown) {
  const response = (reason as {
    response?: { status?: number; data?: { error?: string } }
  })?.response
  return response?.status === 409 || response?.data?.error === 'selection_changed'
}

export function AdminAllianceTagPanel() {
  const [query, setQuery] = useState('')
  const [allianceTagFilter, setAllianceTagFilter] = useState('')
  const [mountains, setMountains] = useState<MountainRangeCatalog>(EMPTY_MOUNTAINS)
  const [range, setRange] = useState<MountainRangeValue>(EMPTY_MOUNTAINS)
  const [appliedFilter, setAppliedFilter] = useState<AllianceTagFilter | null>(null)
  const [rows, setRows] = useState<AllianceTagAdminRow[]>([])
  const [tags, setTags] = useState<AllianceTagCatalogItem[]>([])
  const [total, setTotal] = useState(0)
  const [selectionDigest, setSelectionDigest] = useState('')
  const [selection, setSelection] = useState<AllianceTagSelectionState>(emptyAllianceTagSelection)
  const [tagName, setTagName] = useState('')
  const [tagColor, setTagColor] = useState(DEFAULT_TAG_COLOR)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const selectAllRef = useRef<HTMLInputElement>(null)

  const selectedCount = selectionCount(selection)
  const visibleSelectedCount = rows.filter((row) => isAllianceSelected(selection, allianceKey(row))).length
  const fullSelectionChecked = selection.mode === 'all-filtered'
    && selection.excludedKeys.size === 0
    && total > 0
  const partialSelection = selection.mode === 'all-filtered'
    ? selection.excludedKeys.size > 0 && selectedCount > 0
    : visibleSelectedCount > 0
  const singleSelected = selection.mode === 'explicit' && selection.keys.size === 1
    ? rows.find((row) => selection.keys.has(allianceKey(row))) || null
    : null
  const locked = loading || busy

  function resetSelection() {
    setSelection(clearAllianceSelection())
    setTagName('')
    setTagColor(DEFAULT_TAG_COLOR)
  }

  async function load(filter?: AllianceTagFilter) {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchAllianceTags(filter ? {
        query: filter.query,
        tagName: filter.tagName || '',
        minSid: filter.minSid,
        maxSid: filter.maxSid,
      } : undefined)
      const nextRange = filter
        ? {
            minSid: Math.max(data.mountains.minSid, Math.min(data.mountains.maxSid, filter.minSid)),
            maxSid: Math.max(data.mountains.minSid, Math.min(data.mountains.maxSid, filter.maxSid)),
          }
        : { minSid: data.mountains.minSid, maxSid: data.mountains.maxSid }
      const nextFilter = {
        query: filter?.query.trim() || '',
        tagName: filter?.tagName?.trim() || '',
        minSid: Math.min(nextRange.minSid, nextRange.maxSid),
        maxSid: Math.max(nextRange.minSid, nextRange.maxSid),
      }
      setRows(data.rows)
      setTags(data.tags)
      setTotal(data.total)
      setSelectionDigest(data.selectionDigest)
      setMountains(data.mountains)
      setRange({ minSid: nextFilter.minSid, maxSid: nextFilter.maxSid })
      setAppliedFilter(nextFilter)
    } catch (reason) {
      setRows([])
      setTotal(0)
      setSelectionDigest('')
      setError(requestError(reason, '加载联盟标签失败'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = partialSelection
  }, [partialSelection])

  async function applyFilters(event: FormEvent) {
    event.preventDefault()
    resetSelection()
    setMessage(null)
    await load({ query: query.trim(), tagName: allianceTagFilter, minSid: range.minSid, maxSid: range.maxSid })
  }

  function changeQuery(value: string) {
    setQuery(value)
    if (selectedCount > 0) resetSelection()
    setMessage(null)
    setError(null)
  }

  function changeRange(value: MountainRangeValue) {
    setRange(value)
    if (selectedCount > 0) resetSelection()
    setMessage(null)
    setError(null)
  }

  function resetRange() {
    changeRange({ minSid: mountains.minSid, maxSid: mountains.maxSid })
  }

  function syncEditor(next: AllianceTagSelectionState) {
    if (next.mode === 'explicit' && next.keys.size === 1) {
      const key = [...next.keys][0]
      const row = rows.find((candidate) => allianceKey(candidate) === key)
      setTagName(row?.tag?.name || '')
      setTagColor(row?.tag?.color || DEFAULT_TAG_COLOR)
      return
    }
    setTagName('')
    setTagColor(DEFAULT_TAG_COLOR)
  }

  function toggleRow(row: AllianceTagAdminRow) {
    const next = toggleAllianceSelection(selection, allianceKey(row))
    setSelection(next)
    syncEditor(next)
    setMessage(null)
    setError(null)
  }

  function selectAll() {
    if (!appliedFilter || total <= 0) return
    const next = selectAllFiltered(appliedFilter, total, selectionDigest)
    setSelection(next)
    syncEditor(next)
    setMessage(null)
    setError(null)
  }

  function cancelSelection() {
    resetSelection()
    setMessage(null)
    setError(null)
  }

  function changeTagName(value: string) {
    setTagName(value)
    const existing = tags.find((tag) => tag.name.toLocaleLowerCase() === value.trim().toLocaleLowerCase())
    if (existing) setTagColor(existing.color)
  }

  async function refreshAfterBatch() {
    if (appliedFilter) await load(appliedFilter)
    else await load()
  }

  async function runBatch(operation: 'set' | 'clear') {
    if (selectedCount <= 0 || (operation === 'set' && !tagName.trim())) return
    const description = operation === 'set'
      ? `将 ${selectedCount} 个妖盟统一设置为“${tagName.trim()}”`
      : `清除 ${selectedCount} 个妖盟的联盟标签`
    if (!window.confirm(`确认${description}吗？`)) return

    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      const result = await batchAllianceTags({
        operation,
        selection: toBatchSelection(selection),
        ...(operation === 'set' ? { tagName: tagName.trim(), tagColor } : {}),
      })
      resetSelection()
      await refreshAfterBatch()
      setMessage(`${description}：已更新 ${result.changed} 个，保持不变 ${result.unchanged} 个。`)
    } catch (reason) {
      if (isSelectionChanged(reason)) {
        resetSelection()
        await refreshAfterBatch()
        setError('筛选结果已变化，请重新选择')
      } else {
        setError(requestError(
          reason,
          operation === 'set' ? '批量保存联盟标签失败' : '批量清除联盟标签失败',
        ))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="section admin-membership admin-alliance-tags" aria-busy={locked}>
      <div className="toolbar">
        <div>
          <h2>妖盟联盟标签</h2>
          <p className="hint">已配置 {tags.length} 个联盟，当前匹配 {total} 个妖盟。</p>
        </div>
      </div>

      <form className="admin-alliance-filter" onSubmit={applyFilters}>
        <label className="admin-alliance-query">
          <span>搜索妖盟</span>
          <input
            value={query}
            onChange={(event) => changeQuery(event.target.value)}
            placeholder="妖盟、联盟、跨服或 union_id"
            disabled={locked}
          />
        </label>
        <label className="admin-alliance-query admin-alliance-tag-filter">
          <span>联盟筛选</span>
          <select
            value={allianceTagFilter}
            onChange={(event) => {
              setAllianceTagFilter(event.target.value)
              if (selectedCount > 0) resetSelection()
              setMessage(null)
              setError(null)
            }}
            disabled={locked}
          >
            <option value="">全部联盟</option>
            <option value={UNTAGGED_TAG_FILTER}>未设置联盟</option>
            {tags.map((tag) => <option key={`${tag.name}:${tag.color}`} value={tag.name}>{tag.name}</option>)}
          </select>
        </label>
        <MountainRangeFilter
          catalog={mountains}
          value={range}
          onChange={changeRange}
          onReset={resetRange}
          disabled={locked}
        />
        <button className="btn btn-ghost" type="submit" disabled={locked}>
          {loading ? '筛选中…' : '筛选'}
        </button>
      </form>

      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="hint" role="status">{message}</p>}

      <div className="admin-alliance-batch-toolbar">
        <strong className="admin-alliance-selection-count" role="status">已选择 {selectedCount} 个妖盟</strong>
        <span className="muted">
          {rows.length < total ? `列表显示前 ${rows.length} 个匹配结果` : `列表显示 ${rows.length} 个结果`}
        </span>
        <div>
          <label className="admin-alliance-select-all">
            <input
              ref={selectAllRef}
              type="checkbox"
              checked={fullSelectionChecked}
              onChange={(event) => event.target.checked ? selectAll() : cancelSelection()}
              disabled={locked || total <= 0}
            />
            <span>全选筛选结果</span>
          </label>
          <button type="button" className="btn btn-ghost" onClick={cancelSelection} disabled={locked || selectedCount <= 0}>
            取消选择
          </button>
        </div>
      </div>

      <div className="admin-membership-layout">
        <div className="admin-alliance-list" role="list" aria-label="选择设置联盟标签的妖盟">
          {rows.map((row) => {
            const checked = isAllianceSelected(selection, allianceKey(row))
            return (
              <label
                key={`${row.regionId}-${row.unionId}`}
                className={`admin-alliance-check-row${checked ? ' selected' : ''}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleRow(row)}
                  disabled={locked}
                  aria-label={`选择妖盟 ${row.allianceName}`}
                />
                <span className="admin-alliance-check-info">
                  <strong>{row.allianceName}</strong>
                  <small>{row.regionName} · #{row.unionId}</small>
                </span>
                <span className="admin-alliance-meta">
                  <PowerText value={row.totalPower} />
                  {row.tag ? (
                    <em className="admin-tag-pill" style={{ '--tag-color': row.tag.color } as CSSProperties}>
                      {row.tag.name}
                    </em>
                  ) : <em>无联盟</em>}
                </span>
              </label>
            )
          })}
          {!rows.length && !loading && <div className="empty">没有匹配的妖盟</div>}
        </div>

        <aside className="admin-renew-card admin-tag-editor">
          {selectedCount > 0 ? (
            <>
              <span className="muted">{singleSelected ? '当前妖盟' : '批量设置'}</span>
              <h3>{singleSelected?.allianceName || `已选择 ${selectedCount} 个妖盟`}</h3>
              <p className="admin-tag-editor-summary">
                {singleSelected
                  ? `${singleSelected.regionName} · #${singleSelected.unionId}`
                  : '所选妖盟将统一使用同一个联盟标签。'}
              </p>
              <label>
                <span>联盟名称</span>
                <input
                  value={tagName}
                  onChange={(event) => changeTagName(event.target.value)}
                  list="admin-alliance-tag-options"
                  maxLength={32}
                  placeholder="选择或输入联盟名称"
                  disabled={busy}
                />
                <datalist id="admin-alliance-tag-options">
                  {tags.map((tag) => (
                    <option key={`${tag.name}\u001f${tag.color}`} value={tag.name}>
                      {tag.count} 个妖盟 · {tag.color}
                    </option>
                  ))}
                </datalist>
              </label>
              <label>
                <span>标签颜色</span>
                <span className="admin-tag-color-field">
                  <input
                    type="color"
                    value={tagColor}
                    onChange={(event) => setTagColor(event.target.value)}
                    aria-label="选择标签颜色"
                    disabled={busy}
                  />
                  <code>{tagColor}</code>
                </span>
              </label>
              <div className="admin-tag-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !tagName.trim()}
                  onClick={() => void runBatch('set')}
                >
                  {busy ? '处理中…' : '批量保存标签'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy}
                  onClick={() => void runBatch('clear')}
                >
                  批量清除标签
                </button>
              </div>
            </>
          ) : <div className="empty">从左侧选择一个或多个妖盟</div>}
        </aside>
      </div>
    </section>
  )
}
