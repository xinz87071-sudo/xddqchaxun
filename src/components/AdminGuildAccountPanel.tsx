import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Database, Layers3, MapPinned, MonitorDown, RefreshCw, Trash2 } from 'lucide-react'
import {
  addManagedAlliance,
  fetchManagedAllianceDiscovery,
  fetchManagedAllianceRefresh,
  fetchManagedAlliances,
  setManagedAllianceStatus,
  startManagedAllianceRefresh,
  type ManagedAllianceRefreshJob,
} from '../api/endpoints'
import type { ManagedAllianceAdminRow } from '../api/types'
import {
  captureMumuLoginMaterialCrossAccount,
  clearCrossAccountManualRatingScope,
  collectExistingLoginCrossAccount,
  deleteCrossAccount,
  fetchAdminCrossRegionOptions,
  fetchCollectionJob,
  fetchCrossAccounts,
  fetchPrivateCrossCredentials,
  saveCatalogCrossRegionCredential,
  saveCrossRegionCredential,
  startCrossAccountManualRatingCollection,
  startRatingAccountCollection,
  updateCrossAccountManualRatingScope,
} from '../localData/client'
import { classifyCrossAccountLoginState, crossAccountLoginStateLabel } from '../localData/crossAccountState'
import { loginDiagnosticLines, wssVerificationText } from '../localData/loginDiagnostics'
import { useAccountJsonRefreshJobs } from './adminAccountJsonRefresh'
import { findAdminCrossRegionMountainRange } from '../localData/adminCrossRegionOptions'
import type { AdminCrossRegionOption, PrivateCrossCredential, SafeCrossAccount } from '../localData/types'
import { formatDate } from '../utils/format'
import {
  isSameManualRatingRange,
  parseManualRatingScopeDraft,
  saveCurrentManualRatingRangeAndStart,
  type ManualRatingRange,
} from './adminGuildAccountManualRating'
import type { JiuyouGroupAccountData } from './adminGuildAccountJiuyou'
import { useAccountJiuyouGroupJobs } from './adminGuildAccountJiuyouJobs'
import { jiuyouSettlementStateLabel } from './adminJiuyouSettlement'
import { MountainRangeFilter } from './MountainRangeFilter'
import type { MountainRangeCatalog, MountainRangeValue } from './mountainRange'
import {
  filterCrossAccounts,
  formatAccountHomeMountain,
  formatManualRatingScope,
  formatRatingCoverageRanges,
  getPlayerSubmittedAt,
  sortCrossAccountsByHomeMountain,
  type AccountPoolStatusFilter,
} from './adminGuildAccountViewModel'

type AllianceStatusFilter = 'all' | 'active' | 'excluded'
type AllianceRefreshState = {
  status: 'starting' | 'running' | 'success' | 'partial' | 'failed'
  jobId?: string
  message: string
}

function isAllianceRefreshBusy(state: AllianceRefreshState | undefined) {
  return state?.status === 'starting' || state?.status === 'running'
}

function completedAllianceRefresh(job: ManagedAllianceRefreshJob): AllianceRefreshState {
  const members = job.refresh?.membersUpdated ?? 0
  const power = job.refresh?.unionPowerUpdated === true
  const ratings = job.refresh?.monthlyRatingsUpdated === true
  const ratedMembers = job.refresh?.ratedMembers ?? 0
  const quotas = job.refresh?.ratingQuotasUpdated === true
  const ratingText = ratings
    ? `本月成员评级已更新 ${ratedMembers} 人`
    : ratedMembers > 0 ? `本月成员评级仅更新 ${ratedMembers} 人` : '本月成员评级未更新'
  const detail = [
    members > 0 ? `已更新 ${members} 人的今日战力` : '今日成员战力未更新',
    power ? '妖盟今日总战力已更新' : '妖盟今日总战力未更新',
    ratingText,
    quotas ? '四档人数及名额上限已更新' : '四档人数及名额上限未更新',
  ].join('；')
  if (job.status === 'success' && members > 0 && power && ratings && quotas) return { status: 'success', message: detail }
  const status = members > 0 || power || ratings || ratedMembers > 0 || quotas ? 'partial' : 'failed'
  const reason = job.message ? `。${job.message}` : ''
  return { status, message: `${status === 'partial' ? '部分完成' : '更新失败'}：${detail}${reason}` }
}

function useAllianceRefreshJobs() {
  const [states, setStates] = useState<Partial<Record<string, AllianceRefreshState>>>({})
  const statesRef = useRef(states)
  const mounted = useRef(true)
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  useEffect(() => {
    mounted.current = true
    const pending = timers.current
    return () => {
      mounted.current = false
      pending.forEach(clearTimeout)
      pending.clear()
    }
  }, [])

  const update = useCallback((unionId: string, state: AllianceRefreshState) => {
    if (!mounted.current) return
    statesRef.current = { ...statesRef.current, [unionId]: state }
    setStates(statesRef.current)
  }, [])

  const poll = useCallback(async function pollJob(unionId: string, jobId: string) {
    const isCurrent = () => mounted.current && statesRef.current[unionId]?.jobId === jobId
    if (!isCurrent()) return
    timers.current.delete(unionId)
    try {
      const job = await fetchManagedAllianceRefresh(jobId)
      if (!isCurrent()) return
      if (job.id !== jobId || job.unionId !== unionId) throw new Error('任务编号或目标妖盟不匹配')
      if (job.status === 'success' || job.status === 'failed') {
        update(unionId, completedAllianceRefresh(job))
        return
      }
      update(unionId, { status: 'running', jobId, message: job.message || '正在更新成员与今日战力…' })
    } catch (reason) {
      if (!isCurrent()) return
      const detail = reason instanceof Error ? `：${reason.message}` : ''
      update(unionId, { status: 'running', jobId, message: `进度暂时无法读取，将继续查询原任务${detail}` })
    }
    timers.current.set(unionId, setTimeout(() => { void pollJob(unionId, jobId) }, 2000))
  }, [update])

  const start = useCallback(async (row: ManagedAllianceAdminRow) => {
    if (row.status !== 'active' || isAllianceRefreshBusy(statesRef.current[row.unionId])) return
    update(row.unionId, { status: 'starting', message: '正在提交更新任务…' })
    try {
      const result = await startManagedAllianceRefresh(row.unionId, row.regionId)
      if (!mounted.current) return
      if (!result.jobId) throw new Error('服务端未返回更新任务编号')
      update(row.unionId, { status: 'running', jobId: result.jobId, message: '正在更新成员与今日战力…' })
      void poll(row.unionId, result.jobId)
    } catch (reason) {
      update(row.unionId, { status: 'failed',
        message: reason instanceof Error ? reason.message : '启动妖盟更新失败' })
    }
  }, [poll, update])

  return { states, start }
}

type AccountImportMode = 'catalog' | 'manual'
type AccountJobAction = 'mumu-login' | 'collect-data' | 'manual-rating'
type JiuyouGroupAccountResult = JiuyouGroupAccountData & {
  success: boolean
  groupCount?: number
  addedGroupCount?: number
  sessionRefreshAttempted?: boolean
  sessionRefreshRecovered?: boolean
  originalWSFailureReason?: 'login_no_response' | 'session_expired'
}

export function CrossAccountJiuyouGroupCaptureControl({
  account,
  busy,
  starting,
  running,
  queryError,
  result,
  onStart,
}: {
  account: SafeCrossAccount
  busy: boolean
  starting: boolean
  running: boolean
  queryError?: string
  result?: JiuyouGroupAccountResult
  onStart: (account: SafeCrossAccount) => void | Promise<void>
}) {
  return (
    <>
      <button
        type="button"
        className="btn btn-ghost btn-sm"
        disabled={account.canUseExistingLoginJson !== true || busy}
        onClick={() => onStart(account)}
      >
        <Layers3 size={14} aria-hidden="true" />
        {starting ? '启动中…' : running ? '九幽分组采集中…' : '当前 JSON 采集九幽分组'}
      </button>
      {(running || starting) && <small role="status">九幽分组采集中</small>}
      {running && queryError && <small role="alert">任务进度查询异常，将继续查询原任务（不会重新启动）：{queryError}</small>}
      {!running && !starting && result && (
        <>
          <small role="status">
            {result.success ? result.partial ? '九幽采集完成，部分数据未齐' : '九幽分组采集成功' : '九幽分组采集失败'}
            {result.groupCount != null ? ` · ${result.groupCount} 个分组` : ''}
          </small>
          {result.powerCollectedCount != null && <small>已读取妖盟战力 {result.powerCollectedCount} 项</small>}
          {result.powerMissingCount != null && result.powerMissingCount > 0 && <small role="alert">战力缺失 {result.powerMissingCount} 项</small>}
          {result.missingRankCount != null && result.missingRankCount > 0 && <small role="alert">积分/排名缺失 {result.missingRankCount} 项</small>}
          {result.settlementState && <small>{jiuyouSettlementStateLabel(result.settlementState)}</small>}
          {result.success && result.partial === false && <small>可在九幽管理中审核发布</small>}
          {result.updatedCount != null && result.updatedCount > 0 && <small>已更新已有记录 {result.updatedCount} 条</small>}
          {result.success && result.addedGroupCount != null && (
            <small>
              新增入库 {result.addedGroupCount} 个{result.addedGroupCount === 0 ? ' · 分组已存在' : ''}
            </small>
          )}
          {result.originalWSFailureReason === 'login_no_response' && <small>已有会话无响应</small>}
          {result.originalWSFailureReason === 'session_expired' && <small>已有会话已失效</small>}
          {result.sessionRefreshAttempted === true && <small>已尝试重新登录</small>}
          {result.sessionRefreshRecovered === true && <small>重新登录后已恢复</small>}
        </>
      )}
    </>
  )
}

function buildAccountMountainCatalog(
  accounts: readonly SafeCrossAccount[],
  crossRegions: readonly AdminCrossRegionOption[],
): MountainRangeCatalog {
  const maxSid = Math.max(
    1,
    ...accounts.flatMap((account) => [account.homeMountainSid])
      .filter((value): value is number => Number.isSafeInteger(value) && Number(value) > 0),
    ...crossRegions.flatMap((region) => [region.mountainMinSid, region.mountainMaxSid])
      .filter((value): value is number => Number.isSafeInteger(value) && Number(value) > 0),
  )
  const names = Array.from({ length: maxSid }, () => '')
  for (const account of accounts) {
    const sid = account.homeMountainSid
    if (!Number.isSafeInteger(sid) || Number(sid) <= 0 || !account.homeMountainName) continue
    names[Number(sid) - 1] = account.homeMountainName
  }
  return { minSid: 1, maxSid, names }
}

function isManualRatingScopeWithinCatalog(
  scope: { minSid: number; maxSid: number } | null | undefined,
  catalogMaxSid: number,
) {
  return Boolean(Number.isSafeInteger(catalogMaxSid)
    && catalogMaxSid >= 1
    && scope
    && Number.isSafeInteger(scope.minSid)
    && Number.isSafeInteger(scope.maxSid)
    && scope.minSid >= 1
    && scope.maxSid >= scope.minSid
    && scope.maxSid <= catalogMaxSid)
}

const EMPTY_ACCOUNT_FORM = {
  regionId: '',
  crossServerName: '',
  serverRange: '',
  account: '',
  password: '',
  topN: '3',
}

export function AdminGuildAccountPanel({ view }: { view: 'alliances' | 'accounts' }) {
  const [rows, setRows] = useState<ManagedAllianceAdminRow[]>([])
  const [accounts, setAccounts] = useState<SafeCrossAccount[]>([])
  const [crossRegions, setCrossRegions] = useState<AdminCrossRegionOption[]>([])
  const [mountainCatalogMaxSid, setMountainCatalogMaxSid] = useState(0)
  const [summary, setSummary] = useState({ active: 0, excluded: 0, matched: 0 })
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<AllianceStatusFilter>('all')
  const [unionId, setUnionId] = useState('')
  const [discoveryJobId, setDiscoveryJobId] = useState<string | null>(null)
  const [discoveryMessage, setDiscoveryMessage] = useState('')
  const [accountForm, setAccountForm] = useState(EMPTY_ACCOUNT_FORM)
  const [accountImportMode, setAccountImportMode] = useState<AccountImportMode>('catalog')
  const [crossRegionQuery, setCrossRegionQuery] = useState('')
  const [selectedRegionId, setSelectedRegionId] = useState('')
  const [accountPoolQuery, setAccountPoolQuery] = useState('')
  const [accountPoolStatus, setAccountPoolStatus] = useState<AccountPoolStatusFilter>('all')
  const [scopeDrafts, setScopeDrafts] = useState<Record<string, { minSid: string; maxSid: string }>>({})
  const [accountMountainRange, setAccountMountainRange] = useState<MountainRangeValue | null>(null)
  const [activeAccountJob, setActiveAccountJob] = useState<{
    accountId: string
    jobId: string
    action: AccountJobAction
    requestedRange?: ManualRatingRange
  } | null>(null)
  const [startingManualRatingScope, setStartingManualRatingScope] = useState<{
    accountId: string
    range: ManualRatingRange
  } | null>(null)
  const manualRatingStartLocks = useRef(new Set<string>())
  const [activeAccountJobPhase, setActiveAccountJobPhase] = useState('')
  const [catalogError, setCatalogError] = useState('')
  const [loading, setLoading] = useState(false)
  const [busyKey, setBusyKey] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [credentialPassword, setCredentialPassword] = useState('')
  const [privateCredentials, setPrivateCredentials] = useState<PrivateCrossCredential[] | null>(null)
  const [credentialError, setCredentialError] = useState<string | null>(null)

  const load = useCallback(async (nextQuery: string, nextStatus: AllianceStatusFilter) => {
    setLoading(true)
    setError(null)
    try {
      const regionOptionsRequest = view === 'accounts'
        ? fetchAdminCrossRegionOptions()
        .then((result) => ({ rows: result.rows, mountainCatalogMaxSid: result.mountainCatalogMaxSid, error: '' }))
        .catch((reason: unknown) => ({
          rows: [] as AdminCrossRegionOption[],
          mountainCatalogMaxSid: 0,
          error: reason instanceof Error ? reason.message : '加载跨服目录失败',
        }))
        : Promise.resolve({ rows: [] as AdminCrossRegionOption[], mountainCatalogMaxSid: 0, error: '' })
      const alliancesRequest = view === 'alliances'
        ? fetchManagedAlliances(nextQuery.trim(), nextStatus)
        : Promise.resolve(null)
      const accountsRequest = view === 'accounts'
        ? fetchCrossAccounts()
        : Promise.resolve([] as SafeCrossAccount[])
      const [alliances, accountRows, regionOptions] = await Promise.all([
        alliancesRequest,
        accountsRequest,
        regionOptionsRequest,
      ])
      if (alliances) {
        setRows(alliances.rows)
        setSummary({ active: alliances.active, excluded: alliances.excluded, matched: alliances.total })
      }
      if (view === 'accounts') {
        setAccounts(accountRows)
        setCrossRegions(regionOptions.rows)
        setMountainCatalogMaxSid(regionOptions.mountainCatalogMaxSid)
        setCatalogError(regionOptions.error)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '加载妖盟与账号管理数据失败')
    } finally {
      setLoading(false)
    }
  }, [view])

  const jsonRefresh = useAccountJsonRefreshJobs(() => load(query, status))
  const jiuyouGroupJobs = useAccountJiuyouGroupJobs(() => load(query, status))
  const allianceRefresh = useAllianceRefreshJobs()

  useEffect(() => { void load('', 'all') }, [load])

  useEffect(() => {
    if (!discoveryJobId) return
    let cancelled = false
    const poll = async () => {
      try {
        const job = await fetchManagedAllianceDiscovery(discoveryJobId)
        if (cancelled) return
        setDiscoveryMessage(job.message)
        if (job.status === 'queued' || job.status === 'running') return
        setDiscoveryJobId(null)
        if (job.status === 'failed') {
          setError(job.message)
          return
        }
        await addManagedAlliance(job.unionId)
        setUnionId('')
        setMessage(`${job.result?.allianceName || `妖盟 #${job.unionId}`} 已加入采集清单`)
        await load(query, status)
      } catch (reason) {
        if (!cancelled) {
          setDiscoveryJobId(null)
          setError(reason instanceof Error ? reason.message : '读取妖盟添加进度失败')
        }
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [discoveryJobId, load, query, status])

  useEffect(() => {
    if (!activeAccountJob) return
    const { jobId, action } = activeAccountJob
    let cancelled = false
    const poll = async () => {
      try {
        const job = await fetchCollectionJob(jobId)
        if (cancelled) return
        if (job.status === 'running') {
          if (action === 'manual-rating') {
            setActiveAccountJobPhase(job.progress?.phase || '')
            const range = activeAccountJob.requestedRange
            setMessage(job.message || (range
              ? `正在执行单账号手动补评级任务（山头 ${range.minSid}–${range.maxSid}）…`
              : '正在执行单账号手动补评级任务…'))
          }
          return
        }
        setActiveAccountJob(null)
        setActiveAccountJobPhase('')
        await load(query, status)
        if (job.status === 'success') {
          let label = '账号数据采集已完成'
          if (action === 'manual-rating') {
            const coverageRanges = formatRatingCoverageRanges(
              job.completeMissingMountainRanges,
              job.noTargetMountainRanges,
            )
            label = [
              `采集范围：山头 ${job.requestedMinSid || '—'}–${job.requestedMaxSid || '—'}`,
              `评级与名额完整妖盟 ${job.targetUnionSuccess || 0}`,
              `评级与名额未完整妖盟 ${job.targetUnionFailed || 0}`,
              `已入库评级 ${job.persistedMemberRatingCount || 0}`,
              `未完整覆盖山头 ${coverageRanges}`,
            ].join('；')
          } else if (action === 'mumu-login') {
            label = '当前 MuMu 登录 JSON 已获取'
          }
          setMessage(label)
        } else {
          setError(job.message || '账号采集失败，请查看失败原因后重试')
        }
      } catch (reason) {
        if (!cancelled) {
          setActiveAccountJob(null)
          setError(reason instanceof Error ? reason.message : '读取账号采集任务状态失败')
        }
      }
    }
    void poll()
    const timer = window.setInterval(() => void poll(), 2000)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [activeAccountJob, load, query, status])

  const accountMountainCatalog = useMemo(
    () => buildAccountMountainCatalog(accounts, crossRegions),
    [accounts, crossRegions],
  )
  const effectiveAccountMountainRange = useMemo(
    () => accountMountainRange || {
      minSid: accountMountainCatalog.minSid,
      maxSid: accountMountainCatalog.maxSid,
    },
    [accountMountainCatalog.maxSid, accountMountainCatalog.minSid, accountMountainRange],
  )

  const visibleAccounts = useMemo(() => {
    return sortCrossAccountsByHomeMountain(filterCrossAccounts(accounts, {
      query: accountPoolQuery,
      status: accountPoolStatus,
      range: effectiveAccountMountainRange,
      catalogRange: accountMountainCatalog,
    }))
  }, [accountMountainCatalog, accountPoolQuery, accountPoolStatus, effectiveAccountMountainRange, accounts])

  const filteredCrossRegions = useMemo(() => {
    const normalized = crossRegionQuery.trim().toLocaleLowerCase()
    return crossRegions.filter((region) => (
      String(region.id) === selectedRegionId
      || !normalized
      || `${region.id} ${region.name} ${region.mountainRange} ${region.serverRange}`.toLocaleLowerCase().includes(normalized)
    ))
  }, [crossRegionQuery, crossRegions, selectedRegionId])

  async function search(event: FormEvent) {
    event.preventDefault()
    await load(query, status)
  }

  async function addAlliance(event: FormEvent) {
    event.preventDefault()
    const value = unionId.trim()
    if (!/^\d{6,20}$/.test(value)) {
      setError('请输入正确的数字妖盟 ID')
      return
    }
    setBusyKey('add-alliance')
    setError(null)
    setMessage(null)
    try {
      const result = await addManagedAlliance(value)
      if (result.status === 'discovering' && result.jobId) {
        setDiscoveryJobId(result.jobId)
        setDiscoveryMessage('正在定位妖盟所属山头并采集基础数据…')
      } else {
        setUnionId('')
        setMessage(`${result.alliance?.allianceName || `妖盟 #${value}`} 已恢复并加入采集清单`)
        await load(query, status)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '添加妖盟失败')
    } finally {
      setBusyKey('')
    }
  }

  async function changeAllianceStatus(row: ManagedAllianceAdminRow) {
    const nextStatus = row.status === 'active' ? 'excluded' : 'active'
    if (nextStatus === 'excluded' && !window.confirm(
      `停用“${row.allianceName}”后，排行榜、搜索、跨服页及后续采集都将忽略该妖盟。历史数据会保留。确定继续吗？`,
    )) return
    setBusyKey(`alliance:${row.unionId}`)
    setError(null)
    setMessage(null)
    try {
      await setManagedAllianceStatus(row.unionId, nextStatus)
      setMessage(nextStatus === 'excluded'
        ? `${row.allianceName} 已停用，后续不会继续采集`
        : `${row.allianceName} 已恢复采集`)
      await load(query, status)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '更新妖盟状态失败')
    } finally {
      setBusyKey('')
    }
  }

  async function addAccount(event: FormEvent) {
    event.preventDefault()
    const regionId = Number(accountImportMode === 'catalog' ? selectedRegionId : accountForm.regionId)
    if (!Number.isInteger(regionId) || regionId <= 0) {
      setError(accountImportMode === 'catalog' ? '请选择已有跨服' : '请输入正确的跨服编号')
      return
    }
    setBusyKey('add-account')
    setError(null)
    setMessage(null)
    try {
      const range = accountForm.serverRange.match(/(\d+)\D+(\d+)/)
      const result = accountImportMode === 'catalog'
        ? await saveCatalogCrossRegionCredential({
            regionId,
            account: accountForm.account.trim(),
            password: accountForm.password,
          })
        : await saveCrossRegionCredential({
            regionId,
            crossServerName: accountForm.crossServerName.trim(),
            serverRange: accountForm.serverRange.trim(),
            serverStart: range ? Number(range[1]) : null,
            serverEnd: range ? Number(range[2]) : null,
            account: accountForm.account.trim(),
            password: accountForm.password,
            topN: Number(accountForm.topN) || 3,
          })
      setAccounts(result.rows)
      setAccountForm(EMPTY_ACCOUNT_FORM)
      setSelectedRegionId('')
      setCrossRegionQuery('')
      setMessage('跨服账号已导入私密账号表，等待登录材料刷新')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存跨服账号失败')
    } finally {
      setBusyKey('')
    }
  }

  async function revealPrivateCredentials(event: FormEvent) {
    event.preventDefault()
    if (!credentialPassword) return
    setCredentialError(null)
    setBusyKey('private-credentials')
    try {
      setPrivateCredentials(await fetchPrivateCrossCredentials(credentialPassword))
      setCredentialPassword('')
    } catch (reason) {
      setPrivateCredentials(null)
      setCredentialError(reason instanceof Error ? reason.message : '读取私密凭据失败')
    } finally {
      setBusyKey('')
    }
  }

  async function removeAccount(account: SafeCrossAccount) {
    if (jsonRefresh.isBusy(account.id)) return
    if (!window.confirm(`确定移除“${account.crossServerName || account.label}”的这个账号吗？`)) return
    setBusyKey(`account:${account.id}`)
    setError(null)
    setMessage(null)
    try {
      const result = await deleteCrossAccount(account.id)
      setAccounts(result.rows)
      setMessage('账号已从采集账号配置中移除')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '移除账号失败')
    } finally {
      setBusyKey('')
    }
  }

  async function startAccountJob(account: SafeCrossAccount, action: AccountJobAction) {
    if (jsonRefresh.isBusy(account.id) || jiuyouGroupJobs.hasBusy()) return
    if (action === 'manual-rating') {
      await startManualRatingCollection(account)
      return
    }
    setBusyKey(`collect:${account.id}`)
    setError(null)
    setMessage(null)
    try {
      const result = action === 'mumu-login'
        ? await captureMumuLoginMaterialCrossAccount(account.id)
        : account.ratingAccount
            ? await startRatingAccountCollection(account.id)
            : await collectExistingLoginCrossAccount(account.id)
      setActiveAccountJob({ accountId: account.id, jobId: result.jobId, action })
      setActiveAccountJobPhase('')
      setMessage(action === 'mumu-login'
        ? '正在从当前 MuMu 获取登录 JSON…'
        : account.ratingAccount
            ? '正在重新采集游戏评级…'
            : '正在使用现有登录 JSON 采集跨服…')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '启动账号采集失败')
    } finally {
      setBusyKey('')
    }
  }

  async function startManualRatingCollection(account: SafeCrossAccount) {
    if (jsonRefresh.isBusy(account.id)) return
    if (activeAccountJob || jiuyouGroupJobs.hasBusy()
      || startingManualRatingScope || manualRatingStartLocks.current.size > 0
      || busyKey === `scope:${account.id}`) return

    const draft = getScopeDraft(account)
    const flow = saveCurrentManualRatingRangeAndStart({
      accountId: account.id,
      draft,
      savedRange: account.manualRatingScope,
      catalogMaxSid: mountainCatalogMaxSid,
      inFlight: manualRatingStartLocks.current,
      saveRange: (range) => updateCrossAccountManualRatingScope(account.id, range),
      onRangeSaved: (result) => {
        setAccounts(result.rows)
        setScopeDrafts((current) => {
          const next = { ...current }
          delete next[account.id]
          return next
        })
      },
      startCollection: (range) => startCrossAccountManualRatingCollection(account.id, range),
      onStarting: (range) => {
        setStartingManualRatingScope({ accountId: account.id, range })
        setBusyKey(`collect:${account.id}`)
        setError(null)
        setMessage(null)
      },
      onStarted: (result) => {
        const requestedRange = { minSid: result.requestedMinSid, maxSid: result.requestedMaxSid }
        setActiveAccountJob({
          accountId: account.id,
          jobId: result.jobId,
          action: 'manual-rating',
          requestedRange,
        })
        setActiveAccountJobPhase('refresh-login')
        setMessage(`正在刷新 JSON，随后采集山头 ${requestedRange.minSid}–${requestedRange.maxSid}…`)
      },
      onFinished: () => {
        setStartingManualRatingScope(null)
        setBusyKey('')
      },
    })

    try {
      const result = await flow
      if (result.status === 'invalid') {
        setError(`请填写 1–${mountainCatalogMaxSid} 内的有效山头范围，且起点不能大于终点`)
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '启动手动补评级采集失败')
    }
  }

  async function startJiuyouGroupCapture(account: SafeCrossAccount) {
    if (jsonRefresh.isBusy(account.id)) return
    try {
      await jiuyouGroupJobs.start(account, {
        busy: Boolean(activeAccountJob || startingManualRatingScope) || manualRatingStartLocks.current.size > 0 || busyKey.startsWith('collect:'),
        confirmStart: (message) => window.confirm(message),
        onConfirmed: () => {
          setError(null)
          setMessage(null)
        },
      })
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '启动九幽分组采集失败')
    }
  }

  function startJsonRefresh(accountId: string, selection?: { serverId: number; selectionJobId: string }, captchaMode?: 'auto' | 'manual') {
    if (jiuyouGroupJobs.isBusy(accountId)) return
    void jsonRefresh.start(accountId, selection, captchaMode)
  }

  function getScopeDraft(account: SafeCrossAccount) {
    return scopeDrafts[account.id] ?? {
      minSid: account.manualRatingScope ? String(account.manualRatingScope.minSid) : '',
      maxSid: account.manualRatingScope ? String(account.manualRatingScope.maxSid) : '',
    }
  }

  function updateScopeDraft(account: SafeCrossAccount, field: 'minSid' | 'maxSid', value: string) {
    const savedDraft = {
      minSid: account.manualRatingScope ? String(account.manualRatingScope.minSid) : '',
      maxSid: account.manualRatingScope ? String(account.manualRatingScope.maxSid) : '',
    }
    setScopeDrafts((current) => ({
      ...current,
      [account.id]: { ...(current[account.id] ?? savedDraft), [field]: value },
    }))
  }

  async function saveManualRatingScope(account: SafeCrossAccount) {
    const draft = getScopeDraft(account)
    const range = parseManualRatingScopeDraft(draft, mountainCatalogMaxSid)
    if (!range) {
      setError(`请填写 1–${mountainCatalogMaxSid} 内的有效山头范围，且起点不能大于终点`)
      return
    }
    setBusyKey(`scope:${account.id}`)
    setError(null)
    setMessage(null)
    try {
      const result = await updateCrossAccountManualRatingScope(account.id, range)
      setAccounts(result.rows)
      setScopeDrafts((current) => {
        const next = { ...current }
        delete next[account.id]
        return next
      })
      setMessage(`${account.label} 的手动补评级范围已保存`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存手动补评级范围失败')
    } finally {
      setBusyKey('')
    }
  }

  async function clearManualRatingScope(account: SafeCrossAccount) {
    setBusyKey(`scope:${account.id}`)
    setError(null)
    setMessage(null)
    try {
      const result = await clearCrossAccountManualRatingScope(account.id)
      setAccounts(result.rows)
      setScopeDrafts((current) => {
        const next = { ...current }
        delete next[account.id]
        return next
      })
      setMessage(`${account.label} 的手动补评级范围已清除`)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '清除手动补评级范围失败')
    } finally {
      setBusyKey('')
    }
  }

  return (
    <section className="section admin-resource-management">
      <div className="toolbar admin-resource-management__heading">
        <div>
          <h2>{view === 'alliances' ? '妖盟管理' : '跨服采集账号管理'}</h2>
          <p className="hint">{view === 'alliances'
            ? `采集中 ${summary.active} 个，已停用 ${summary.excluded} 个。`
            : `已配置 ${accounts.length} 个跨服采集账号。`}</p>
        </div>
        <button type="button" className="btn btn-ghost btn-sm" disabled={loading} onClick={() => void load(query, status)}>
          {loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {message && <p className="hint" role="status">{message}</p>}

      {view === 'alliances' && <div className="admin-resource-pane">
          <h3>妖盟采集清单</h3>
          <form className="admin-inline-form" onSubmit={addAlliance}>
            <label>
              <span>新增妖盟编号</span>
              <input
                inputMode="numeric"
                value={unionId}
                onChange={(event) => setUnionId(event.target.value.replace(/\D/g, ''))}
                placeholder="输入 union_id"
                maxLength={20}
              />
            </label>
            <button className="btn" type="submit" disabled={busyKey === 'add-alliance' || Boolean(discoveryJobId)}>
              {discoveryJobId ? '正在添加…' : '添加妖盟'}
            </button>
          </form>
          {discoveryJobId && <p className="admin-progress-note" role="status">{discoveryMessage}</p>}

          <form className="admin-list-filter" onSubmit={search}>
            <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="搜索妖盟、山头或编号" />
            <select
              value={status}
              onChange={(event) => {
                const next = event.target.value as AllianceStatusFilter
                setStatus(next)
                void load(query, next)
              }}
              aria-label="妖盟状态"
            >
              <option value="all">全部状态</option>
              <option value="active">采集中</option>
              <option value="excluded">已停用</option>
            </select>
            <button className="btn btn-ghost" type="submit">查询</button>
          </form>

          <div className="admin-managed-list">
            {rows.map((row) => {
              const isActive = row.status === 'active'
              const refresh = allianceRefresh.states[row.unionId]
              const isBusy = isAllianceRefreshBusy(refresh)
              const hasRefreshWarning = refresh?.status === 'failed' || refresh?.status === 'partial'
              return (
                <div className={`admin-managed-row ${isActive ? '' : 'is-excluded'}`} key={`${row.regionId}:${row.unionId}`}>
                  <span>
                    <strong>{row.allianceName || `妖盟 #${row.unionId}`}</strong>
                    <small>{row.regionName} · #{row.unionId}</small>
                    {refresh && (
                      <small className={hasRefreshWarning ? 'admin-alliance-refresh-warning' : undefined}
                        role={hasRefreshWarning ? 'alert' : 'status'}>{refresh.message}</small>
                    )}
                  </span>
                  <span className="admin-managed-actions">
                    <em>{isActive ? '采集中' : '已停用'}</em>
                    {isActive && (
                      <button type="button" className="btn btn-ghost btn-sm admin-alliance-refresh-button"
                        disabled={isBusy || busyKey === `alliance:${row.unionId}`}
                        aria-busy={isBusy}
                        onClick={() => void allianceRefresh.start(row)}>
                        <RefreshCw size={14} aria-hidden="true" />
                        {isBusy ? '更新中…' : '更新成员与战力'}
                      </button>
                    )}
                    <button
                      type="button"
                      className={isActive ? 'btn btn-danger btn-sm' : 'btn btn-ghost btn-sm'}
                      disabled={busyKey === `alliance:${row.unionId}`}
                      onClick={() => void changeAllianceStatus(row)}
                    >
                      {isActive ? '停用' : '恢复'}
                    </button>
                  </span>
                </div>
              )
            })}
            {!rows.length && !loading && <div className="empty">没有匹配的妖盟</div>}
          </div>
          {summary.matched > rows.length && (
            <p className="hint">当前显示前 {rows.length} 个，共匹配 {summary.matched} 个；可使用上方搜索精确定位。</p>
          )}
      </div>}

      {view === 'accounts' && <div className="admin-resource-pane admin-account-pane">
          <h3>跨服采集账号</h3>
          <div className="admin-account-mode" role="group" aria-label="账号导入方式">
            <button type="button" className={accountImportMode === 'catalog' ? 'is-active' : undefined} aria-pressed={accountImportMode === 'catalog'} onClick={() => setAccountImportMode('catalog')}>选择已有跨服</button>
            <button type="button" className={accountImportMode === 'manual' ? 'is-active' : undefined} aria-pressed={accountImportMode === 'manual'} onClick={() => setAccountImportMode('manual')}>手动录入</button>
          </div>
          {accountImportMode === 'catalog' && catalogError && (
            <div className="admin-account-catalog-error">
              <span className="error" role="alert">{catalogError}</span>
              <button type="button" className="btn btn-ghost btn-sm" disabled={loading} onClick={() => void load(query, status)}>重试</button>
            </div>
          )}
          <form className={`admin-account-form is-${accountImportMode}`} onSubmit={addAccount}>
            {accountImportMode === 'catalog' ? (
              <>
                <label><span>筛选跨服</span><input type="search" value={crossRegionQuery} onChange={(event) => setCrossRegionQuery(event.target.value)} placeholder="跨服、山头或服段" /></label>
                <label>
                  <span>已有跨服</span>
                  <select required disabled={!crossRegions.length} value={selectedRegionId} onChange={(event) => setSelectedRegionId(event.target.value)}>
                    <option value="">{crossRegions.length ? '请选择' : '暂无可用跨服'}</option>
                    {filteredCrossRegions.map((region) => (
                      <option value={region.id} key={region.id}>#{region.id} · {region.name}{region.mountainRange ? ` · 山头 ${region.mountainRange}` : ''} · {region.serverRange}</option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <>
                <label><span>跨服编号</span><input inputMode="numeric" required value={accountForm.regionId} onChange={(event) => setAccountForm({ ...accountForm, regionId: event.target.value.replace(/\D/g, '') })} /></label>
                <label><span>跨服名称</span><input required value={accountForm.crossServerName} onChange={(event) => setAccountForm({ ...accountForm, crossServerName: event.target.value })} /></label>
                <label><span>服段</span><input required placeholder="例如 311185-311216" value={accountForm.serverRange} onChange={(event) => setAccountForm({ ...accountForm, serverRange: event.target.value })} /></label>
              </>
            )}
            <label><span>账号</span><input required autoComplete="off" value={accountForm.account} onChange={(event) => setAccountForm({ ...accountForm, account: event.target.value })} /></label>
            <label><span>密码</span><input required type="password" autoComplete="new-password" value={accountForm.password} onChange={(event) => setAccountForm({ ...accountForm, password: event.target.value })} /></label>
            {accountImportMode === 'manual' && <label><span>采集妖盟数</span><input type="number" min="1" max="10" value={accountForm.topN} onChange={(event) => setAccountForm({ ...accountForm, topN: event.target.value })} /></label>}
            <button className="btn admin-account-submit" type="submit" disabled={busyKey === 'add-account'}>{busyKey === 'add-account' ? '导入中…' : '导入账号'}</button>
          </form>

          <div className="admin-list-filter admin-account-pool-filter" role="search" aria-label="跨服采集账号筛选">
            <input
              type="search"
              value={accountPoolQuery}
              onChange={(event) => setAccountPoolQuery(event.target.value)}
              placeholder="跨服、编号、服段、采集账号或山头"
            />
            <select value={accountPoolStatus} onChange={(event) => setAccountPoolStatus(event.target.value as AccountPoolStatusFilter)} aria-label="账号状态">
              <option value="all">全部状态</option>
              <option value="available">材料已获取（含 WSS 未验证）</option>
              <option value="verified">最近 WSS 认证通过</option>
              <option value="unavailable">待验证或最近任务未完成</option>
              <option value="risk">验证码/防刷限制</option>
              <option value="rating">评级账号</option>
              <option value="player-submitted">玩家提交</option>
            </select>
          </div>

          <details className="admin-private-credentials">
            <summary>查看玩家提交账号凭据（需要二级密码）</summary>
            <form className="admin-private-credentials__form" onSubmit={revealPrivateCredentials}>
              <label>
                <span>二级密码</span>
                <input
                  type="password"
                  autoComplete="current-password"
                  value={credentialPassword}
                  onChange={(event) => setCredentialPassword(event.target.value)}
                  placeholder="输入管理员专用二级密码"
                />
              </label>
              <button type="submit" className="btn btn-ghost btn-sm" disabled={!credentialPassword || busyKey === 'private-credentials'}>
                {busyKey === 'private-credentials' ? '验证中…' : '验证并查看'}
              </button>
            </form>
            {credentialError ? <p className="error" role="alert">{credentialError}</p> : null}
            {privateCredentials ? (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>账号</th><th>密码</th><th>跨服</th><th>提交账号</th></tr></thead>
                  <tbody>
                    {privateCredentials.filter((credential) => accounts.some((account) => account.id === credential.accountId && getPlayerSubmittedAt(account))).map((credential) => (
                      <tr key={credential.accountId || `${credential.regionId}:${credential.account}`}>
                        <td><code>{credential.account}</code></td>
                        <td><code>{credential.password}</code></td>
                        <td>{credential.crossServerName || `跨服 ${credential.regionId}`}</td>
                        <td>玩家提交</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </details>

          <div className="admin-account-mountain-filter">
            <MountainRangeFilter
              heading="所在山头范围"
              catalog={accountMountainCatalog}
              value={effectiveAccountMountainRange}
              onChange={setAccountMountainRange}
              onReset={() => setAccountMountainRange(null)}
            />
          </div>

          <div className="admin-managed-list admin-account-list">
            {visibleAccounts.map((account) => {
              const loginState = classifyCrossAccountLoginState(account)
              const playerSubmittedAt = getPlayerSubmittedAt(account)
              const collecting = activeAccountJob?.accountId === account.id
              const refreshJob = jsonRefresh.states[account.id]
              const refreshing = jsonRefresh.isBusy(account.id)
              const canUseLoginMaterial = account.hasLoginMaterial && account.loginMaterialFileExists !== false
                && account.tokenStatus !== 'expired'
              const diagnosticLines = loginDiagnosticLines(account.loginDiagnostics)
              const capturedAt = account.loginMaterialCapturedAt || account.loginDiagnostics?.stages.material?.at
              const crossRegionMountainRange = findAdminCrossRegionMountainRange(crossRegions, account.regionId)
              const scopeDraft = getScopeDraft(account)
              const manualRatingDraftRange = parseManualRatingScopeDraft(scopeDraft, mountainCatalogMaxSid)
              const manualRatingScopeReady = isManualRatingScopeWithinCatalog(
                account.manualRatingScope,
                mountainCatalogMaxSid,
              )
              const manualRatingScopeChanged = manualRatingDraftRange != null
                && !isSameManualRatingRange(account.manualRatingScope, manualRatingDraftRange)
              const savingScope = busyKey === `scope:${account.id}`
              const accountJobBusy = Boolean(activeAccountJob || jiuyouGroupJobs.hasBusy()
                || startingManualRatingScope || refreshing)
              const accountCollecting = busyKey === `collect:${account.id}`
              const rangeEditorDisabled = savingScope || accountJobBusy || accountCollecting
              const jiuyouJob = jiuyouGroupJobs.states[account.id]
              const collectingJiuyouGroups = jiuyouJob?.status === 'queued' || jiuyouJob?.status === 'running'
              const startingJiuyouGroups = jiuyouJob?.status === 'starting'
              const jiuyouCaptureBusy = Boolean(activeAccountJob || startingManualRatingScope || refreshing)
                || busyKey.startsWith('collect:') || jiuyouGroupJobs.isBusy(account.id)
              const refreshBlocked = refreshing || collecting || collectingJiuyouGroups || startingJiuyouGroups
                || startingManualRatingScope?.accountId === account.id || savingScope || accountCollecting
              const jiuyouResult = jiuyouJob?.status === 'success' || jiuyouJob?.status === 'failed'
                ? { ...jiuyouJob, success: jiuyouJob.status === 'success' }
                : undefined
              return (
                <article className={`admin-account-row admin-account-card is-${loginState}`} key={account.id} data-account-id={account.id} aria-label={`${account.crossServerName || account.label} 采集账号`}>
                  <header className="admin-account-card-header">
                    <div className="admin-account-card-heading">
                      <strong>{account.crossServerName || account.label}</strong>
                      <small>跨服 {account.regionId || '—'} · {account.serverRange || '未填服段'}</small>
                    </div>
                    <em className={`admin-cross-account-status is-${loginState}`}>{crossAccountLoginStateLabel(loginState)}</em>
                  </header>
                  <div className="admin-account-card-body">
                    <div className="admin-account-card-mountain">所在山头：<strong>{formatAccountHomeMountain(account)}</strong></div>
                    <small className="admin-account-card-id">采集编号：<code>{account.id}</code></small>
                    {(account.ratingAccount || playerSubmittedAt) ? <div className="admin-account-card-tags">{account.ratingAccount ? <b className="admin-account-purpose">评级账号</b> : null}{playerSubmittedAt ? <b className="admin-account-purpose">玩家提交</b> : null}</div> : null}
                    {playerSubmittedAt ? <small>玩家提交时间：{formatDate(playerSubmittedAt, true)}</small> : null}
                    <small>登录 JSON 采集：{capturedAt ? formatDate(capturedAt, true) : '未记录（旧资料不推断验证阶段）'}</small>
                    <small>游戏 WSS：{wssVerificationText(account.loginDiagnostics)}</small>
                    {account.loginMaterialFileExists === false ? <small className="admin-account-error">登录材料文件缺失或不可访问</small> : null}
                    {refreshJob?.status === 'needs_selection' ? (
                      <div className="admin-account-server-selection">
                        <label>
                          <span>选择角色区服（不会自动遍历）</span>
                          <select value={refreshJob.chosen || ''} disabled={refreshBlocked}
                            onChange={event => jsonRefresh.choose(account.id, event.target.value)}>
                            <option value="">请明确选择区服</option>
                            {refreshJob.candidates?.map(sid => <option key={sid} value={sid}>{sid}</option>)}
                          </select>
                        </label>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={refreshBlocked || !refreshJob.chosen}
                          onClick={() => {
                            const serverId = Number(refreshJob.chosen)
                            if (window.confirm(`选择区服 ${serverId} 将发起一次新的登录尝试，不会自动重试。是否继续？`)) {
                              startJsonRefresh(account.id, { serverId, selectionJobId: refreshJob.jobId! })
                            }
                          }}>用所选区服登录一次</button>
                      </div>
                    ) : null}
                    <small>跨服数据采集：{account.lastCollectedAt ? formatDate(account.lastCollectedAt, true) : '尚未采集'}</small>
                    {account.lastError ? <small className="admin-account-error">最近任务失败原因：{account.lastError}</small> : null}
                    <details className="admin-account-scope-settings">
                      <summary>山头范围设置</summary>
                      <small>
                        跨服目录参考范围：{crossRegionMountainRange
                          ? `${crossRegionMountainRange.minSid}–${crossRegionMountainRange.maxSid}`
                          : '暂无目录范围（手动范围仍可设置）'}
                      </small>
                      <small>
                        已保存山头范围：{formatManualRatingScope(account.manualRatingScope)}
                        {account.manualRatingScope && !manualRatingScopeReady ? '（超出当前山头目录，请重新设置）' : ''}
                      </small>
                      <small>
                        本次手动补评级范围：{manualRatingDraftRange
                          ? `山头 ${manualRatingDraftRange.minSid}–${manualRatingDraftRange.maxSid}${manualRatingScopeChanged ? '（启动前自动保存）' : ''}`
                          : '请填写有效范围'}
                      </small>
                      <div className="admin-account-scope-editor" aria-label={`${account.label} 手动补评级范围`}>
                        <label>
                          <span>起始山头</span>
                          <input type="number" min={1} max={mountainCatalogMaxSid} step={1} value={scopeDraft.minSid}
                            disabled={rangeEditorDisabled}
                            onChange={(event) => updateScopeDraft(account, 'minSid', event.target.value)} />
                        </label>
                        <label>
                          <span>结束山头</span>
                          <input type="number" min={1} max={mountainCatalogMaxSid} step={1} value={scopeDraft.maxSid}
                            disabled={rangeEditorDisabled}
                            onChange={(event) => updateScopeDraft(account, 'maxSid', event.target.value)} />
                        </label>
                        <button type="button" className="btn btn-ghost btn-sm"
                          disabled={rangeEditorDisabled || !manualRatingDraftRange}
                          onClick={() => void saveManualRatingScope(account)}>
                          {savingScope ? '保存中…' : '保存山头范围'}
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={rangeEditorDisabled || !account.manualRatingScope} onClick={() => void clearManualRatingScope(account)}>
                          清除范围
                        </button>
                      </div>
                    </details>
                    {diagnosticLines.length > 0 ? (
                      <details className="admin-account-login-diagnostics">
                        <summary>分阶段登录诊断</summary>
                        {diagnosticLines.map((entry) => (
                          <small key={entry.phase}>
                            {entry.label}：{entry.text}
                            {entry.code != null ? ` · 返回码 ${entry.code}` : ''}
                            {entry.httpStatus != null ? ` · HTTP ${entry.httpStatus}` : ''}
                            {` · ${formatDate(entry.at, true)}`}
                          </small>
                        ))}
                      </details>
                    ) : null}
                  </div>
                  <footer className="admin-account-card-footer">
                    <div className="admin-account-actions">
                      <button type="button" className="btn btn-ghost btn-sm" disabled={accountJobBusy || busyKey === `collect:${account.id}`} onClick={() => void startAccountJob(account, 'mumu-login')}>
                        <MonitorDown size={14} aria-hidden="true" />
                        {collecting && activeAccountJob?.action === 'mumu-login' ? '获取中…' : '当前 MuMu 获取 JSON'}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={refreshBlocked} onClick={() => startJsonRefresh(account.id)}>
                        <RefreshCw size={14} aria-hidden="true" />
                        {refreshing ? '重取中…' : '重新获取 JSON'}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={refreshBlocked}
                        title="验证码由你手动完成，后台继续登录并保存 JSON；不会自动重试"
                        onClick={() => startJsonRefresh(account.id, undefined, 'manual')}>
                        {refreshing && refreshJob?.captchaMode === 'manual' ? '手动获取中…'
                          : (refreshJob?.status === 'failed' && refreshJob.captchaMode !== 'manual')
                            || (!refreshJob && account.loginDiagnostics?.lastFailure?.phase === 'captcha')
                            ? '改为手动验证' : '手动验证后获取 JSON'}
                      </button>
                      <button type="button" className="btn btn-ghost btn-sm" disabled={!canUseLoginMaterial || accountJobBusy || busyKey === `collect:${account.id}`} onClick={() => void startAccountJob(account, 'collect-data')}>
                        <Database size={14} aria-hidden="true" />
                        {collecting && activeAccountJob?.action === 'collect-data'
                          ? '采集中…'
                          : account.ratingAccount ? '重新采集评级' : '使用 JSON 采集跨服'}
                      </button>
                      <div className="admin-account-jiuyou-action">
                        <CrossAccountJiuyouGroupCaptureControl
                          account={account}
                          busy={jiuyouCaptureBusy}
                          starting={startingJiuyouGroups}
                          running={collectingJiuyouGroups}
                          queryError={jiuyouJob?.queryError}
                          result={jiuyouResult}
                          onStart={startJiuyouGroupCapture}
                        />
                      </div>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={!manualRatingDraftRange || accountJobBusy || savingScope || accountCollecting}
                        title={manualRatingDraftRange
                          ? `先刷新登录 JSON，再采集山头 ${manualRatingDraftRange.minSid}–${manualRatingDraftRange.maxSid}${manualRatingScopeChanged ? '（将先保存此范围）' : ''}`
                          : '请先填写有效的山头范围'}
                        onClick={() => void startAccountJob(account, 'manual-rating')}
                      >
                        <MapPinned size={14} aria-hidden="true" />
                        {startingManualRatingScope?.accountId === account.id
                          ? `正在准备山头 ${startingManualRatingScope.range.minSid}–${startingManualRatingScope.range.maxSid}…`
                          : collecting && activeAccountJob?.action === 'manual-rating'
                          ? activeAccountJobPhase === 'refresh-login'
                            ? `正在刷新 JSON（${activeAccountJob.requestedRange?.minSid}–${activeAccountJob.requestedRange?.maxSid}）…`
                            : `正在采集 ${activeAccountJob.requestedRange?.minSid}–${activeAccountJob.requestedRange?.maxSid}…`
                          : manualRatingDraftRange
                            ? manualRatingScopeChanged ? '保存范围并采集' : '刷新 JSON 并采集范围'
                            : '请先填写有效的山头范围'}
                      </button>
                      <button type="button" className="btn btn-danger btn-sm" disabled={accountJobBusy || busyKey === `account:${account.id}`} onClick={() => void removeAccount(account)}><Trash2 size={14} aria-hidden="true" />移除</button>
                      {refreshJob ? <small role={refreshJob.status === 'failed' ? 'alert' : 'status'}
                        className={refreshJob.status === 'failed' ? 'admin-account-error' : undefined}>{refreshJob.message}</small> : null}
                    </div>
                  </footer>
                </article>
              )
            })}
            {!visibleAccounts.length && <div className="empty">没有匹配的跨服账号</div>}
          </div>
      </div>}
    </section>
  )
}
