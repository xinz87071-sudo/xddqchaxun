import { useEffect, useRef, useState } from 'react'
import { fetchAttributeTrendPreferences, saveAttributeTrendPreferences } from '../api/attributeTrendPreferences'
import { ATTRIBUTE_TREND_COLUMNS, type AttributeTrendColumnKey } from './attributeTrendColumns'

const defaultColumns = new Set(ATTRIBUTE_TREND_COLUMNS.filter(column => column.defaultVisible).map(column => column.key))
const pendingSaves = new Map<number, Promise<void>>()

type ColumnSelection = {
  accountId: number
  columns: Set<AttributeTrendColumnKey>
  status: 'ready' | 'load-error' | 'saving' | 'save-error'
}

export function useAttributeTrendPreferences(accountId: number | undefined, enabled: boolean) {
  const [selection, setSelection] = useState<ColumnSelection | null>(null)
  const [loadAttempt, setLoadAttempt] = useState(0)
  const draft = useRef<ColumnSelection | null>(null)
  const current = accountId && selection?.accountId === accountId ? selection : null
  const hasSelection = current !== null

  function update(next: ColumnSelection) {
    draft.current = next
    setSelection(next)
  }

  // The mini program may change the same selection while the power tab is open.
  // Keep unsaved drafts for retry, but reload any settled selection on re-entry.
  useEffect(() => {
    if (!enabled && selection?.status === 'ready') {
      draft.current = null
      setSelection(null)
    }
  }, [enabled, selection?.status])

  useEffect(() => {
    if (!accountId || !enabled || hasSelection) return
    let active = true
    const settled = pendingSaves.get(accountId)?.catch(() => undefined)
    void Promise.resolve(settled).then(async () => {
      if (!active) return
      try {
        const response = await fetchAttributeTrendPreferences()
        if (response.accountId !== accountId) throw new Error('登录账号已变化')
        if (active) update({ accountId, columns: new Set(response.columns ?? defaultColumns), status: 'ready' })
      } catch {
        if (active) update({ accountId, columns: defaultColumns, status: 'load-error' })
      }
    })
    return () => { active = false }
  }, [accountId, enabled, hasSelection, loadAttempt])

  function save(columns: Set<AttributeTrendColumnKey>) {
    if (!accountId) return
    const next: ColumnSelection = { accountId, columns, status: 'saving' }
    update(next)
    const previous = pendingSaves.get(accountId)
    const keys = ATTRIBUTE_TREND_COLUMNS.filter(column => columns.has(column.key)).map(column => column.key)
    const pending = (previous ?? Promise.resolve()).catch(() => undefined)
      .then(() => saveAttributeTrendPreferences(accountId, keys))
    pendingSaves.set(accountId, pending)
    void pending.then(
      () => { if (draft.current === next) update({ ...next, status: 'ready' }) },
      () => { if (draft.current === next) update({ ...next, status: 'save-error' }) },
    ).finally(() => {
      if (pendingSaves.get(accountId) === pending) pendingSaves.delete(accountId)
    })
  }

  const status = current?.status ?? (accountId ? 'loading' : 'ready')
  const columns = current?.columns ?? defaultColumns
  return {
    columns,
    status,
    toggle(key: AttributeTrendColumnKey) {
      if (!accountId || status === 'loading' || status === 'load-error') return
      const next = new Set(draft.current?.accountId === accountId ? draft.current.columns : columns)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      save(next)
    },
    retry() {
      if (status === 'load-error') {
        draft.current = null
        setSelection(null)
        setLoadAttempt(attempt => attempt + 1)
      } else if (status === 'save-error') {
        save(columns)
      }
    },
  }
}
