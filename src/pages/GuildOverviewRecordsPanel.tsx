import { useEffect, useRef, useState, type FormEvent } from 'react'
import {
  GuildOverviewApiError,
  fetchGuildOverviewRecord,
  fetchGuildOverviewRecords,
  importLatestGuildOverviewSnapshot,
  saveGuildOverviewRecord,
  type GuildOverviewActivitySnapshot,
  type GuildOverviewRecord,
  type GuildOverviewRecordActivity,
  type GuildOverviewRecordInput,
  type GuildOverviewRecordSummary,
} from '../localData/guildOverview'
import { isValidGuildOverviewRecordInput } from './guildActivityOverviewModel'
import { GuildOverviewRecordDatePicker } from './GuildOverviewRecordDatePicker'
import { guildOverviewRecordMaxDate, isGuildOverviewRecordWithinFutureLimit } from '../../shared/guildOverviewRecords'

function emptyInput(activity: GuildOverviewRecordActivity): GuildOverviewRecordInput {
  return {
    activity,
    label: '',
    startDate: '',
    endDate: '',
    seasonName: activity === 'wanmeng' ? '' : null,
    seasonStartDate: activity === 'wanmeng' ? '' : null,
    seasonEndDate: activity === 'wanmeng' ? '' : null,
  }
}

function inputFromSummary(record: GuildOverviewRecordSummary): GuildOverviewRecordInput {
  return {
    activity: record.activity,
    label: record.label,
    startDate: record.startDate || '',
    endDate: record.endDate || '',
    seasonName: record.activity === 'wanmeng' ? record.seasonName || '' : null,
    seasonStartDate: record.activity === 'wanmeng' ? record.seasonStartDate || '' : null,
    seasonEndDate: record.activity === 'wanmeng' ? record.seasonEndDate || '' : null,
  }
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof GuildOverviewApiError ? error.message : fallback
}

function isAccessError(error: unknown): error is GuildOverviewApiError {
  return error instanceof GuildOverviewApiError && (
    error.status === 401
    || error.status === 403
    || error.code === 'guild_overview_disabled'
    || error.code === 'guild_disabled'
  )
}

function formatRecordStartDate(startDate: string | null): string {
  if (!startDate) return '日期待设置'
  const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(startDate)
  if (!match) return '日期待设置'
  const [, year, month, day] = match
  const monthNumber = Number(month)
  const dayNumber = Number(day)
  if (monthNumber < 1 || monthNumber > 12 || dayNumber < 1) return '日期待设置'
  const yearNumber = Number(year)
  const isLeapYear = yearNumber % 4 === 0 && (yearNumber % 100 !== 0 || yearNumber % 400 === 0)
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
  if (dayNumber > daysInMonth[monthNumber - 1]) return '日期待设置'
  return `${year}年${monthNumber}月${dayNumber}日`
}

function recordQualifier(record: GuildOverviewRecordSummary): string {
  return [record.activity === 'wanmeng' ? record.seasonName : null, record.label]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join(' · ')
}

export function GuildOverviewRecordChips({
  records,
  selectedRecordId,
  detailLoading,
  disabled,
  onSelect,
}: {
  records: GuildOverviewRecordSummary[]
  selectedRecordId: string | null
  detailLoading: boolean
  disabled: boolean
  onSelect: (recordId: string) => void
}) {
  return (
    <div className="guild-overview-records__chips" role="group" aria-label="选择活动记录">
      {records.map((record) => {
        const selected = selectedRecordId === record.id
        const date = formatRecordStartDate(record.startDate)
        const qualifier = recordQualifier(record)
        const accessibleName = qualifier ? `${date}，${qualifier}` : date
        return (
          <button
            type="button"
            className={`guild-overview-record-chip${selected ? ' is-active' : ''}`}
            key={record.id}
            aria-pressed={selected}
            aria-label={accessibleName}
            title={accessibleName}
            aria-busy={selected && detailLoading ? true : undefined}
            onClick={() => onSelect(record.id)}
            disabled={disabled || (selected && detailLoading)}
          >
            {date}
          </button>
        )
      })}
    </div>
  )
}

type RecordFormFieldChange = <K extends keyof GuildOverviewRecordInput>(key: K, value: GuildOverviewRecordInput[K]) => void

export function GuildOverviewRecordFormFields({
  activity,
  formInput,
  operationBusy,
  onChangeField,
}: {
  activity: GuildOverviewRecordActivity
  formInput: GuildOverviewRecordInput
  operationBusy: boolean
  onChangeField: RecordFormFieldChange
}) {
  const maxDate = guildOverviewRecordMaxDate()
  return (
    <>
      {activity === 'wanmeng' && (
        <>
          <label>
            <span>赛季名称</span>
            <input value={formInput.seasonName || ''} onChange={(event) => onChangeField('seasonName', event.target.value)} placeholder="例如：秋季赛" disabled={operationBusy} />
          </label>
          <div className="guild-overview-record-form__dates">
            <div className="guild-overview-record-form__date-field">
              <label><span>赛季开始日期（北京时间）</span></label>
              <GuildOverviewRecordDatePicker
                label="赛季开始日期"
                value={formInput.seasonStartDate || ''}
                otherDate={formInput.seasonEndDate || ''}
                endpoint="start"
                disabled={operationBusy}
                onChange={(value) => onChangeField('seasonStartDate', value)}
              />
            </div>
            <div className="guild-overview-record-form__date-field">
              <label><span>赛季结束日期（北京时间）</span></label>
              <GuildOverviewRecordDatePicker
                label="赛季结束日期"
                value={formInput.seasonEndDate || ''}
                otherDate={formInput.seasonStartDate || ''}
                endpoint="end"
                disabled={operationBusy}
                onChange={(value) => onChangeField('seasonEndDate', value)}
              />
            </div>
          </div>
        </>
      )}
      <label>
        <span>{activity === 'wanmeng' ? '轮次名称' : '期次名称'}</span>
        <input
          autoComplete="off"
          value={formInput.label}
          onChange={(event) => onChangeField('label', event.target.value)}
          placeholder={activity === 'wanmeng' ? '例如：第 1 轮' : '例如：10 月第 2 期'}
          disabled={operationBusy}
        />
      </label>
      <div className="guild-overview-record-form__dates">
        <div className="guild-overview-record-form__date-field">
          <label><span>{activity === 'wanmeng' ? '本轮开始日期（北京时间）' : '活动开始日期（北京时间）'}</span></label>
          <GuildOverviewRecordDatePicker
            label={activity === 'wanmeng' ? '本轮开始日期' : '活动开始日期'}
            value={formInput.startDate}
            otherDate={formInput.endDate}
            endpoint="start"
            disabled={operationBusy}
            maxDate={maxDate}
            onChange={(value) => onChangeField('startDate', value)}
          />
        </div>
        <div className="guild-overview-record-form__date-field">
          <label><span>{activity === 'wanmeng' ? '本轮结束日期（北京时间）' : '活动结束日期（北京时间）'}</span></label>
          <GuildOverviewRecordDatePicker
            label={activity === 'wanmeng' ? '本轮结束日期' : '活动结束日期'}
            value={formInput.endDate}
            otherDate={formInput.startDate}
            endpoint="end"
            disabled={operationBusy}
            maxDate={maxDate}
            onChange={(value) => onChangeField('endDate', value)}
          />
        </div>
      </div>
    </>
  )
}

export function GuildOverviewRecordsListStatus({
  loading,
  hasRecords,
  loadFailed,
}: {
  loading: boolean
  hasRecords: boolean
  loadFailed: boolean
}) {
  if (loading) return <p className="guild-overview-empty" role="status">正在加载活动档案…</p>
  if (loadFailed || hasRecords) return null
  return <p className="guild-overview-empty">暂无活动记录</p>
}

export function GuildOverviewRecordsPanel({
  regionId,
  unionId,
  activity,
  queryBusy,
  latestSnapshot,
  reloadToken,
  onSelectionChange,
  onAccessRevoked,
}: {
  regionId: number
  unionId: string
  activity: GuildOverviewRecordActivity
  queryBusy: boolean
  latestSnapshot: GuildOverviewActivitySnapshot | null
  reloadToken: number
  onSelectionChange: (record: GuildOverviewRecord | null, recordId: string | null, loading: boolean) => void
  onAccessRevoked: (error: GuildOverviewApiError) => void
}) {
  const scopeKey = `${regionId}:${unionId}:${activity}`
  const [records, setRecords] = useState<GuildOverviewRecordSummary[]>([])
  const [selectedRecordId, setSelectedRecordId] = useState<string | null>(null)
  const [selectedRecord, setSelectedRecord] = useState<GuildOverviewRecord | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [listLoading, setListLoading] = useState(true)
  const [listLoadFailed, setListLoadFailed] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [editingRecordId, setEditingRecordId] = useState<string | null>(null)
  const [formInput, setFormInput] = useState<GuildOverviewRecordInput>(() => emptyInput(activity))
  const [operationBusy, setOperationBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [success, setSuccess] = useState<string | null>(null)
  const [localReloadToken, setLocalReloadToken] = useState(0)
  const selectedRecordIdRef = useRef<string | null>(null)
  const selectedRecordRef = useRef<GuildOverviewRecord | null>(null)
  const manageDetailsRef = useRef<HTMLDetailsElement>(null)
  const scopeRef = useRef(scopeKey)
  const listControllerRef = useRef<AbortController | null>(null)
  const detailControllerRef = useRef<AbortController | null>(null)
  const operationControllerRef = useRef<AbortController | null>(null)
  const onSelectionChangeRef = useRef(onSelectionChange)
  const onAccessRevokedRef = useRef(onAccessRevoked)
  scopeRef.current = scopeKey
  onSelectionChangeRef.current = onSelectionChange
  onAccessRevokedRef.current = onAccessRevoked
  selectedRecordIdRef.current = selectedRecordId
  selectedRecordRef.current = selectedRecord

  function publishSelection(record: GuildOverviewRecord | null, recordId: string | null, loading: boolean) {
    onSelectionChangeRef.current(record, recordId, loading)
  }

  function publishAccessError(problem: unknown): boolean {
    if (!isAccessError(problem)) return false
    onAccessRevokedRef.current(problem)
    return true
  }

  async function loadSelectedRecord(recordId: string, expectedScope: string) {
    detailControllerRef.current?.abort()
    const controller = new AbortController()
    detailControllerRef.current = controller
    setDetailLoading(true)
    try {
      const response = await fetchGuildOverviewRecord(regionId, unionId, recordId, controller.signal)
      if (controller.signal.aborted || scopeRef.current !== expectedScope || selectedRecordIdRef.current !== recordId) return
      setSelectedRecord(response.record)
      selectedRecordRef.current = response.record
      publishSelection(response.record, recordId, false)
      setError(null)
    } catch (problem) {
      if (controller.signal.aborted || scopeRef.current !== expectedScope) return
      if (publishAccessError(problem)) return
      setError(errorText(problem, '加载所选活动档案失败。'))
      const lastKnownRecord = selectedRecordIdRef.current === recordId ? selectedRecordRef.current : null
      publishSelection(lastKnownRecord, recordId, false)
    } finally {
      if (scopeRef.current === expectedScope && selectedRecordIdRef.current === recordId) setDetailLoading(false)
    }
  }

  useEffect(() => {
    const expectedScope = scopeKey
    const controller = new AbortController()
    listControllerRef.current?.abort()
    listControllerRef.current = controller
    setListLoading(true)
    setListLoadFailed(false)
    setError(null)
    const selectedId = selectedRecordIdRef.current
    const selectedDetailController = selectedId ? new AbortController() : null
    if (selectedDetailController) {
      detailControllerRef.current?.abort()
      detailControllerRef.current = selectedDetailController
      setDetailLoading(true)
    }

    void fetchGuildOverviewRecords(regionId, unionId, controller.signal)
      .then((response) => {
        if (controller.signal.aborted || scopeRef.current !== expectedScope) return
        setRecords(response.records.filter((record) => record.activity === activity))
        setListLoadFailed(false)
      })
      .catch((problem: unknown) => {
        if (controller.signal.aborted || scopeRef.current !== expectedScope) return
        setListLoadFailed(true)
        if (publishAccessError(problem)) return
        setError(errorText(problem, '加载活动档案失败。'))
      })
      .finally(() => {
        if (scopeRef.current === expectedScope) setListLoading(false)
      })

    if (selectedId && selectedDetailController) {
      void fetchGuildOverviewRecord(regionId, unionId, selectedId, selectedDetailController.signal)
        .then((response) => {
          if (selectedDetailController.signal.aborted || scopeRef.current !== expectedScope
            || selectedRecordIdRef.current !== selectedId) return
          setSelectedRecord(response.record)
          selectedRecordRef.current = response.record
          publishSelection(response.record, selectedId, false)
          setError(null)
        })
        .catch((problem: unknown) => {
          if (selectedDetailController.signal.aborted || scopeRef.current !== expectedScope) return
          if (publishAccessError(problem)) return
          setError(errorText(problem, '刷新所选活动档案失败。'))
          const lastKnownRecord = selectedRecordIdRef.current === selectedId ? selectedRecordRef.current : null
          publishSelection(lastKnownRecord, selectedId, false)
        })
        .finally(() => {
          if (scopeRef.current === expectedScope && selectedRecordIdRef.current === selectedId) setDetailLoading(false)
        })
    }

    return () => {
      controller.abort()
      selectedDetailController?.abort()
    }
  }, [activity, localReloadToken, regionId, reloadToken, scopeKey, unionId])

  useEffect(() => () => {
    listControllerRef.current?.abort()
    detailControllerRef.current?.abort()
    operationControllerRef.current?.abort()
  }, [])

  function selectRecord(recordId: string) {
    const sameSelection = selectedRecordIdRef.current === recordId
    if (!sameSelection) {
      setSelectedRecord(null)
      selectedRecordRef.current = null
    }
    selectedRecordIdRef.current = recordId
    setSelectedRecordId(recordId)
    setError(null)
    setSuccess(null)
    setDetailLoading(true)
    publishSelection(sameSelection ? selectedRecordRef.current : null, recordId, true)
    void loadSelectedRecord(recordId, scopeKey)
  }

  function startEditing(record: GuildOverviewRecordSummary) {
    if (manageDetailsRef.current) manageDetailsRef.current.open = false
    setEditingRecordId(record.id)
    setFormInput(inputFromSummary(record))
    setFormOpen(true)
    setError(null)
    setSuccess(null)
  }

  function startCreating() {
    if (manageDetailsRef.current) manageDetailsRef.current.open = false
    setEditingRecordId(null)
    setFormInput(emptyInput(activity))
    setFormOpen(true)
    setError(null)
    setSuccess(null)
  }

  function closeForm() {
    if (operationBusy) return
    setFormOpen(false)
    setEditingRecordId(null)
    setFormInput(emptyInput(activity))
    setError(null)
  }

  function changeField<K extends keyof GuildOverviewRecordInput>(key: K, value: GuildOverviewRecordInput[K]) {
    setFormInput((current) => ({ ...current, [key]: value }))
  }

  async function submitForm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const input: GuildOverviewRecordInput = {
      ...formInput,
      label: formInput.label.trim(),
      ...(activity === 'wanmeng'
        ? { seasonName: formInput.seasonName?.trim() || '', seasonStartDate: formInput.seasonStartDate || '', seasonEndDate: formInput.seasonEndDate || '' }
        : { seasonName: null, seasonStartDate: null, seasonEndDate: null }),
    }
    if (!isValidGuildOverviewRecordInput(input)) {
      setError(activity === 'wanmeng'
        ? '请填写期次、活动开始和结束日期，以及赛季名称和赛季起止日期；结束日期不能早于开始日期。'
        : '请填写期次、开始和结束日期；结束日期不能早于开始日期。')
      setSuccess(null)
      return
    }
    if (!isGuildOverviewRecordWithinFutureLimit(input)) {
      setError('活动日期不能超过北京时间今天之后7天。')
      setSuccess(null)
      return
    }

    const expectedScope = scopeKey
    operationControllerRef.current?.abort()
    const controller = new AbortController()
    operationControllerRef.current = controller
    setOperationBusy(true)
    setError(null)
    setSuccess(null)
    try {
      const response = await saveGuildOverviewRecord(regionId, unionId, input, editingRecordId || undefined, controller.signal)
      if (controller.signal.aborted || scopeRef.current !== expectedScope) return
      const saved = response.record
      if (editingRecordId && selectedRecordIdRef.current === saved.id && selectedRecordRef.current) {
        const merged = { ...selectedRecordRef.current, ...saved }
        setSelectedRecord(merged)
        selectedRecordRef.current = merged
        publishSelection(merged, saved.id, false)
      }
      setSuccess(editingRecordId ? '档案日历已保存；已有采集结果保持不变。' : '活动档案已创建。')
      setFormOpen(false)
      setEditingRecordId(null)
      if (!editingRecordId) {
        selectedRecordIdRef.current = saved.id
        setSelectedRecordId(saved.id)
        setSelectedRecord(null)
        selectedRecordRef.current = null
        setDetailLoading(true)
        publishSelection(null, saved.id, true)
        void loadSelectedRecord(saved.id, expectedScope)
      }
      setLocalReloadToken((current) => current + 1)
    } catch (problem) {
      if (controller.signal.aborted || scopeRef.current !== expectedScope) return
      if (publishAccessError(problem)) return
      setError(errorText(problem, '保存活动档案失败。'))
      setSuccess(null)
    } finally {
      if (scopeRef.current === expectedScope && operationControllerRef.current === controller) setOperationBusy(false)
    }
  }

  async function importLatest(record: GuildOverviewRecordSummary) {
    if (!latestSnapshot || latestSnapshot.activity !== activity || queryBusy || operationBusy) return
    if (manageDetailsRef.current) manageDetailsRef.current.open = false
    const expectedScope = scopeKey
    const selectedBeforeImport = selectedRecordIdRef.current
    operationControllerRef.current?.abort()
    const controller = new AbortController()
    operationControllerRef.current = controller
    setOperationBusy(true)
    setError(null)
    setSuccess(null)
    try {
      const response = await importLatestGuildOverviewSnapshot(regionId, unionId, record.id, controller.signal)
      if (controller.signal.aborted || scopeRef.current !== expectedScope) return
      if (selectedRecordIdRef.current === selectedBeforeImport) {
        selectedRecordIdRef.current = record.id
        setSelectedRecordId(record.id)
        setSelectedRecord(response.record)
        selectedRecordRef.current = response.record
        publishSelection(response.record, record.id, false)
      }
      setSuccess('现有快照已保存到此档案；没有发起游戏查询。')
      setLocalReloadToken((current) => current + 1)
    } catch (problem) {
      if (controller.signal.aborted || scopeRef.current !== expectedScope) return
      if (publishAccessError(problem)) return
      setError(errorText(problem, '保存现有活动快照失败。'))
    } finally {
      if (scopeRef.current === expectedScope && operationControllerRef.current === controller) setOperationBusy(false)
    }
  }

  const activityName = activity === 'weiyang' ? '未央仙境'
    : activity === 'wanmeng' ? '万盟争锋'
      : activity === 'beiming' ? '北冥' : '天魔'
  const selectedRecordSummary = records.find((record) => record.id === selectedRecordId) || null
  const snapshotAvailable = Boolean(latestSnapshot && latestSnapshot.activity === activity)

  return (
    <section className="guild-overview-records" aria-label={`${activityName}记录`}>
      <div className="guild-overview-records__toolbar">
        <GuildOverviewRecordChips
          records={records}
          selectedRecordId={selectedRecordId}
          detailLoading={detailLoading}
          disabled={operationBusy}
          onSelect={selectRecord}
        />
        <details className="guild-overview-records__manage" ref={manageDetailsRef}>
          <summary aria-label="管理活动记录">管理</summary>
          <div className="guild-overview-records__menu">
            <button type="button" className="btn btn-ghost" onClick={startCreating} disabled={operationBusy || queryBusy}>
              新建记录
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => { if (selectedRecordSummary) startEditing(selectedRecordSummary) }}
              disabled={operationBusy || queryBusy || !selectedRecordSummary}
            >编辑日期</button>
            {snapshotAvailable && (
              <button
                type="button"
                className="btn btn-ghost"
                onClick={() => { if (selectedRecordSummary) void importLatest(selectedRecordSummary) }}
                disabled={operationBusy || queryBusy || !selectedRecordSummary}
                title="只拷贝当前已有快照，不会发起游戏查询；查询日必须位于本档案日期范围内。"
              >保存现有快照</button>
            )}
          </div>
        </details>
      </div>

      {(activity === 'beiming' || activity === 'tianmo') ? (
        <p className="guild-overview-records__notice">此活动目前仅开放记录日期，不支持游戏查询；档案日期和查询能力相互独立。</p>
      ) : null}

      {formOpen && (
        <form className="guild-overview-record-form" onSubmit={(event) => void submitForm(event)}>
          <div className="guild-overview-record-form__head">
            <h3>{activityName} · {editingRecordId ? '编辑记录' : '新建记录'}</h3>
            <button type="button" className="btn btn-ghost" onClick={closeForm} disabled={operationBusy}>取消</button>
          </div>
          <GuildOverviewRecordFormFields
            activity={activity}
            formInput={formInput}
            operationBusy={operationBusy}
            onChangeField={changeField}
          />
          <div className="guild-overview-record-form__actions">
            <button type="submit" className="btn" disabled={operationBusy || queryBusy}>
              {operationBusy ? '保存中…' : editingRecordId ? '保存档案日历' : '创建档案'}
            </button>
          </div>
        </form>
      )}

      {error && <p className="guild-overview-error" role="alert">{error}</p>}
      {success && <p className="guild-overview-success" role="status">{success}</p>}

      <div className="guild-overview-records__status" aria-live="polite">
        <GuildOverviewRecordsListStatus
          loading={listLoading}
          hasRecords={records.length > 0}
          loadFailed={listLoadFailed || Boolean(error && !records.length)}
        />
      </div>
    </section>
  )
}
