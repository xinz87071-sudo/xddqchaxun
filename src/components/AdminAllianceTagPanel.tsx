import { useEffect, useState, type CSSProperties, type FormEvent } from 'react'
import { clearAllianceTag, fetchAllianceTags, saveAllianceTag } from '../api/endpoints'
import type { AllianceTagAdminRow, AllianceTagCatalogItem } from '../api/types'
import { PowerText } from './PowerText'

const DEFAULT_TAG_COLOR = '#d3a649'

export function AdminAllianceTagPanel() {
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState<AllianceTagAdminRow[]>([])
  const [tags, setTags] = useState<AllianceTagCatalogItem[]>([])
  const [total, setTotal] = useState(0)
  const [selected, setSelected] = useState<AllianceTagAdminRow | null>(null)
  const [tagName, setTagName] = useState('')
  const [tagColor, setTagColor] = useState(DEFAULT_TAG_COLOR)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  async function load(search = query, keepSelected?: { regionId: number; unionId: string }) {
    setLoading(true)
    setError(null)
    try {
      const data = await fetchAllianceTags(search.trim())
      setRows(data.rows)
      setTags(data.tags)
      setTotal(data.total)
      if (keepSelected) {
        const nextSelected = data.rows.find((row) => (
          row.regionId === keepSelected.regionId && row.unionId === keepSelected.unionId
        )) || null
        setSelected(nextSelected)
        setTagName(nextSelected?.tag?.name || '')
        setTagColor(nextSelected?.tag?.color || DEFAULT_TAG_COLOR)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '加载联盟标签失败')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load('') }, [])

  async function search(event: FormEvent) {
    event.preventDefault()
    setSelected(null)
    setMessage(null)
    await load()
  }

  function choose(row: AllianceTagAdminRow) {
    setSelected(row)
    setTagName(row.tag?.name || '')
    setTagColor(row.tag?.color || DEFAULT_TAG_COLOR)
    setMessage(null)
    setError(null)
  }

  function changeTagName(value: string) {
    setTagName(value)
    const existing = tags.find((tag) => tag.name.toLocaleLowerCase() === value.trim().toLocaleLowerCase())
    if (existing) setTagColor(existing.color)
  }

  async function save() {
    if (!selected || !tagName.trim()) return
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      await saveAllianceTag({
        regionId: selected.regionId,
        unionId: selected.unionId,
        tagName: tagName.trim(),
        tagColor,
      })
      await load(query, selected)
      setMessage(`${selected.allianceName} 已归入 ${tagName.trim()}`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存联盟标签失败')
    } finally {
      setBusy(false)
    }
  }

  async function clear() {
    if (!selected?.tag) return
    setBusy(true)
    setMessage(null)
    setError(null)
    try {
      await clearAllianceTag(selected.regionId, selected.unionId)
      const allianceName = selected.allianceName
      await load(query, selected)
      setMessage(`${allianceName} 的联盟标签已清除`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '清除联盟标签失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="section admin-membership admin-alliance-tags">
      <div className="toolbar">
        <div>
          <h2>妖盟联盟标签</h2>
          <p className="hint">已配置 {tags.length} 个联盟，当前匹配 {total} 个妖盟。</p>
        </div>
        <form className="admin-membership-search" onSubmit={search}>
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="妖盟、联盟、山头或 union_id"
          />
          <button className="btn btn-ghost" type="submit" disabled={loading}>
            {loading ? '查询中…' : '查询'}
          </button>
        </form>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="hint" role="status">{message}</p>}

      <div className="admin-membership-layout">
        <div className="admin-alliance-list" role="listbox" aria-label="选择设置联盟标签的妖盟">
          {rows.map((row) => {
            const active = selected?.regionId === row.regionId && selected.unionId === row.unionId
            return (
              <button
                key={`${row.regionId}-${row.unionId}`}
                type="button"
                className={active ? 'selected' : ''}
                onClick={() => choose(row)}
                role="option"
                aria-selected={active}
              >
                <span>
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
              </button>
            )
          })}
          {!rows.length && !loading && <div className="empty">没有匹配的妖盟</div>}
        </div>

        <aside className="admin-renew-card admin-tag-editor">
          {selected ? (
            <>
              <span className="muted">当前妖盟</span>
              <h3>{selected.allianceName}</h3>
              <p>{selected.regionName} · #{selected.unionId}</p>
              <label>
                <span>联盟名称</span>
                <input
                  value={tagName}
                  onChange={(event) => changeTagName(event.target.value)}
                  list="admin-alliance-tag-options"
                  maxLength={32}
                  placeholder="选择或输入联盟名称"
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
                  />
                  <code>{tagColor}</code>
                </span>
              </label>
              <div className="admin-tag-actions">
                <button
                  type="button"
                  className="btn"
                  disabled={busy || !tagName.trim()}
                  onClick={() => void save()}
                >
                  {busy ? '处理中…' : '保存标签'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost"
                  disabled={busy || !selected.tag}
                  onClick={() => void clear()}
                >
                  清除标签
                </button>
              </div>
            </>
          ) : <div className="empty">从左侧选择妖盟</div>}
        </aside>
      </div>
    </section>
  )
}
