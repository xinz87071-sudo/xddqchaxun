import {
  Check,
  CalendarRange,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CornerDownRight,
  Crown,
  ListOrdered,
  MessageSquareText,
  RefreshCw,
  Swords,
  ThumbsUp,
  Trash2,
  Trophy,
  Vote,
  X,
} from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  clearJiuyouPrediction,
  createJiuyouDiscussionReply,
  createJiuyouDiscussionTopic,
  deleteJiuyouDiscussionEntry,
  fetchJiuyouDiscussion,
  fetchJiuyouPredictions,
  fetchLocalJiuyouPage,
  newPointsVisit,
  setJiuyouPrediction,
  setJiuyouDiscussionTopicLiked,
} from '../localData/client'
import type {
  JiuyouDiscussionPage,
  JiuyouDiscussionReply,
  JiuyouDiscussionScope,
  JiuyouHalf,
  JiuyouMonthlyAlliance,
  JiuyouMonthlyBoard,
  JiuyouPublicCapture,
  JiuyouPublicGroup,
  JiuyouPublicNavigation,
  JiuyouPredictionPage,
  JiuyouZonePowerBoard,
} from '../localData/types'
import { Link, useSearchParams } from '../router'
import type { JiuyouPublicForecast, JiuyouPosterGroup } from '../features/jiuyouPrediction/predict'
import { formatPower } from '../utils/format'
import { findActiveJiuyouGroupIndex, sortJiuyouGroups } from './jiuyouGroupNavigation'

const DEFAULT_ZONE = 1
const DEFAULT_HALF: JiuyouHalf = 'upper'
const SIDEBAR_STORAGE_KEY = 'wendingtai:jiuyou-sidebar-collapsed-v1'
// The discussion implementation and its data routes remain available, but the
// player-facing panel is temporarily hidden until the feature is needed again.
const JIUYOU_DISCUSSION_ENABLED = false
type JiuyouPageView = 'weekly' | 'monthly' | 'forecast' | 'zonePower'
type JiuyouResultView = 'seed' | 'settled'
type JiuyouDiscussionFeedView = 'all' | 'hot' | 'mine'

function readPositiveInteger(value: string | null, fallback: number) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback
}

function readHalf(value: string | null): JiuyouHalf {
  return value === 'lower' || value === 'final' ? value : DEFAULT_HALF
}

function readPageView(value: string | null): JiuyouPageView {
  if (value === 'power') return 'zonePower'
  return value === 'monthly' || value === 'forecast' ? value : 'weekly'
}

function readResultView(value: string | null): JiuyouResultView {
  return value === 'settled' ? 'settled' : 'seed'
}

function readMonthlyTier(value: string | null): JiuyouPublicGroup['tier'] {
  return value === 'elite' ? 'elite' : 'divine'
}

function readSidebarCollapsed() {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true'
  } catch {
    return false
  }
}

function writeSidebarCollapsed(value: boolean) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(value))
  } catch {
    // Storage can be disabled by the browser; the in-memory state still works.
  }
}

function halfLabel(value: JiuyouHalf) {
  return value === 'upper' ? '上半区' : value === 'lower' ? '下半区' : '九幽决赛'
}

function tierLabel(value: JiuyouPublicGroup['tier']) {
  return value === 'divine' ? '神威' : '精锐'
}

function compareJiuyouResultRows(
  left: JiuyouPublicGroup['alliances'][number],
  right: JiuyouPublicGroup['alliances'][number],
) {
  return (left.finalRank ?? Number.MAX_SAFE_INTEGER) - (right.finalRank ?? Number.MAX_SAFE_INTEGER)
    || (left.overallRank ?? Number.MAX_SAFE_INTEGER) - (right.overallRank ?? Number.MAX_SAFE_INTEGER)
    || left.seedRank - right.seedRank
}

function formatPredictionCloseAt(value: string) {
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

interface SidebarSelectOption {
  value: string
  label: string
}

interface SidebarSelectProps {
  label: string
  value: string
  options: SidebarSelectOption[]
  placeholder: string
  disabled?: boolean
  emphasis?: boolean
  onChange: (value: string) => void
}

function SidebarSelect({ label, value, options, placeholder, disabled, emphasis, onChange }: SidebarSelectProps) {
  const id = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const [open, setOpen] = useState(false)
  const selectedIndex = Math.max(0, options.findIndex((option) => option.value === value))
  const selected = options.find((option) => option.value === value)

  useEffect(() => {
    if (!open) return
    const closeOnOutsidePress = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', closeOnOutsidePress)
    return () => document.removeEventListener('pointerdown', closeOnOutsidePress)
  }, [open])

  useEffect(() => {
    if (!open) return
    optionRefs.current[selectedIndex]?.focus()
  }, [open, selectedIndex])

  function selectOption(option: SidebarSelectOption) {
    onChange(option.value)
    setOpen(false)
    triggerRef.current?.focus({ preventScroll: true })
  }

  function moveOptionFocus(currentIndex: number, direction: number) {
    const next = (currentIndex + direction + options.length) % options.length
    optionRefs.current[next]?.focus()
  }

  return (
    <div className={`jiuyou-filter-field${emphasis ? ' is-primary' : ''}`} ref={rootRef}>
      <span id={`${id}-label`}>{label}</span>
      <button
        ref={triggerRef}
        type="button"
        className="jiuyou-filter-trigger"
        aria-labelledby={`${id}-label ${id}-value`}
        aria-controls={`${id}-listbox`}
        aria-expanded={open}
        aria-haspopup="listbox"
        disabled={disabled || !options.length}
        onClick={() => setOpen((current) => !current)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            setOpen(true)
          }
        }}
      >
        <span id={`${id}-value`}>{selected?.label || placeholder}</span>
        <ChevronDown size={16} aria-hidden="true" />
      </button>
      {open && (
        <div id={`${id}-listbox`} className="jiuyou-filter-menu" role="listbox" aria-labelledby={`${id}-label`}>
          {options.map((option, index) => (
            <button
              ref={(node) => { optionRefs.current[index] = node }}
              type="button"
              role="option"
              aria-selected={option.value === value}
              className={option.value === value ? 'is-selected' : undefined}
              key={option.value}
              onClick={() => selectOption(option)}
              onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                  event.preventDefault()
                  moveOptionFocus(index, 1)
                } else if (event.key === 'ArrowUp') {
                  event.preventDefault()
                  moveOptionFocus(index, -1)
                } else if (event.key === 'Home') {
                  event.preventDefault()
                  optionRefs.current[0]?.focus()
                } else if (event.key === 'End') {
                  event.preventDefault()
                  optionRefs.current.at(-1)?.focus()
                } else if (event.key === 'Escape') {
                  event.preventDefault()
                  setOpen(false)
                  triggerRef.current?.focus()
                }
              }}
            >
              <span>{option.label}</span>
              {option.value === value && <Check size={15} aria-hidden="true" />}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

function GuildNameLink({ name, guildPath }: { name: string; guildPath?: string }) {
  const label = name || '未命名妖盟'
  return guildPath
    ? <Link to={guildPath} className="jiuyou-guild-link" title={label}>{label}</Link>
    : <span title={label}>{label}</span>
}

function PageViewSwitch({ value, onChange }: {
  value: JiuyouPageView
  onChange: (value: JiuyouPageView) => void
}) {
  return (
    // From Uiverse.io by andrew-demchenk0; adapted as a labeled project mode switch.
    <div className="jiuyou-view-switch" role="radiogroup" aria-label="九幽页面内容">
      <button
        type="button"
        role="radio"
        aria-checked={value === 'weekly'}
        className={value === 'weekly' ? 'is-active' : undefined}
        onClick={() => onChange('weekly')}
      >
        <ListOrdered size={15} aria-hidden="true" />
        本周分组
      </button>
      <button type="button" role="radio" aria-checked={value === 'forecast'}
        className={value === 'forecast' ? 'is-active' : undefined} onClick={() => onChange('forecast')}>
        <CalendarRange size={15} aria-hidden="true" />
        下周预测
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value === 'monthly'}
        className={value === 'monthly' ? 'is-active' : undefined}
        onClick={() => onChange('monthly')}
      >
        <Trophy size={15} aria-hidden="true" />
        月度积分榜
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value === 'zonePower'}
        className={value === 'zonePower' ? 'is-active' : undefined}
        onClick={() => onChange('zonePower')}
      >
        <Swords size={15} aria-hidden="true" />
        战区战力榜
      </button>
    </div>
  )
}

function ResultViewSwitch({ value, settled, onChange }: {
  value: JiuyouResultView
  settled: boolean
  onChange: (value: JiuyouResultView) => void
}) {
  return (
    <div className="jiuyou-result-switch" role="radiogroup" aria-label="分组名单状态">
      <button
        type="button"
        role="radio"
        aria-checked={value === 'seed'}
        className={value === 'seed' ? 'is-active' : undefined}
        onClick={() => onChange('seed')}
      >
        初始状态
      </button>
      <button
        type="button"
        role="radio"
        aria-checked={value === 'settled'}
        className={value === 'settled' ? 'is-active' : undefined}
        disabled={!settled}
        title={settled ? '查看本组结算排名' : '本组尚未结算'}
        onClick={() => onChange('settled')}
      >
        结算状态
      </button>
    </div>
  )
}

function MonthlyAllianceTable({
  alliances,
  tier,
}: {
  alliances: JiuyouMonthlyAlliance[]
  tier: JiuyouPublicGroup['tier']
}) {
  const rankLabel = tier === 'divine' ? '月榜' : '周榜'
  const pointsLabel = tier === 'divine' ? '累计积分' : '本周积分'
  if (!alliances.length) return <div className="empty">当前半区暂无{pointsLabel}</div>
  return (
    <div className={`table-wrap jiuyou-public-table jiuyou-monthly-table is-${tier}`}>
      <table className="data">
        <thead>
          <tr>
            <th className="num">{rankLabel}</th>
            <th>妖盟</th>
            <th className="num">{pointsLabel}</th>
            <th className="num">妖力</th>
            <th>晋级状态</th>
          </tr>
        </thead>
        <tbody>
          {alliances.map((alliance) => (
            <tr key={`${alliance.guildPath || alliance.name}:${alliance.monthlyRank}`}>
              <td className="num" data-label={rankLabel}>{alliance.monthlyRank}</td>
              <td data-label="妖盟"><GuildNameLink name={alliance.name} guildPath={alliance.guildPath} /></td>
              <td className="num" data-label={pointsLabel}>{alliance.monthlyPoints} 分</td>
              <td className="num" data-label="妖力">
                {alliance.power ? formatPower(alliance.power) : '—'}
              </td>
              <td data-label="晋级状态">
                {alliance.qualified ? (
                  <span className="jiuyou-qualified">
                    {tier === 'divine' ? '晋级巅峰对决' : '晋级神威'}
                  </span>
                ) : alliance.qualificationZone ? (
                  <span className="jiuyou-qualification-zone">
                    {tier === 'divine' ? '当前前 6' : '当前前 12'}
                  </span>
                ) : <span className="muted">排名竞争中</span>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ZonePowerBoardPanel({ board, zone }: { board: JiuyouZonePowerBoard | null; zone: number }) {
  if (!board || !board.rows.length) {
    return (
      <div className="jiuyou-state">
        <strong>第 {zone} 战区暂无已发布的九幽分组，无法生成战力榜</strong>
      </div>
    )
  }
  const range = board.mountainRange
  const mountain = (name: string, sid: number) => name ? `${name}（#${sid}）` : `#${sid}`
  const rangeText = range
    ? `${mountain(range.startName, range.minSid)} ～ ${mountain(range.endName, range.maxSid)}`
    : '山头范围暂缺'
  return (
    <section className="jiuyou-group-panel jiuyou-zone-power-board" aria-labelledby="jiuyou-zone-power-title">
      <header className="jiuyou-group-heading">
        <div>
          <p className="eyebrow">{board.eventMonth} · 第 {board.weekIndex} 周</p>
          <h2 id="jiuyou-zone-power-title">第 {zone} 战区 · 九幽参与妖盟战力榜</h2>
          <p className="jiuyou-zone-power-range">
            <span>山头范围</span>
            <strong>{rangeText}</strong>
          </p>
        </div>
        <span className="jiuyou-tier-badge">共 {board.rows.length} 盟</span>
      </header>
      <div className="table-wrap jiuyou-zone-power-table">
        <table className="data">
          <thead>
            <tr>
              <th className="num">排名</th>
              <th>妖盟</th>
              <th className="num">妖力</th>
              <th>分组</th>
              <th>半区</th>
            </tr>
          </thead>
          <tbody>
            {board.rows.map((row) => (
              <tr key={row.rank}>
                <td className="num" data-label="排名">{row.rank}</td>
                <td data-label="妖盟"><GuildNameLink name={row.name} guildPath={row.guildPath} /></td>
                <td className="num" data-label="妖力">{row.power ? formatPower(row.power) : '—'}</td>
                <td data-label="分组">
                  <span className={`jiuyou-zone-power-group is-${row.tier}`}>{row.groupLabel}</span>
                </td>
                <td data-label="半区">{halfLabel(row.half)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

function formatDiscussionTime(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date)
}

interface DiscussionReplyTarget {
  topicId: number
  parentReplyId: number | null
  parentAuthorName?: string
}

interface JiuyouReplyComposerProps {
  body: string
  disabled: boolean
  parentAuthorName?: string
  onBodyChange: (value: string) => void
  onCancel: () => void
  onSubmit: (event: FormEvent<HTMLFormElement>) => void
}

function JiuyouReplyComposer({
  body,
  disabled,
  parentAuthorName,
  onBodyChange,
  onCancel,
  onSubmit,
}: JiuyouReplyComposerProps) {
  const label = parentAuthorName ? `回复 ${parentAuthorName}` : '回复主题'
  return (
    <form className="jiuyou-reply-composer" onSubmit={onSubmit}>
      <label className="sr-only" htmlFor={parentAuthorName ? `jiuyou-reply-${parentAuthorName}` : 'jiuyou-reply-topic'}>
        {label}
      </label>
      <textarea
        id={parentAuthorName ? `jiuyou-reply-${parentAuthorName}` : 'jiuyou-reply-topic'}
        value={body}
        maxLength={1200}
        rows={2}
        required
        disabled={disabled}
        placeholder={label}
        onChange={(event) => onBodyChange(event.target.value)}
      />
      <div>
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel} disabled={disabled}>
          取消
        </button>
        <button type="submit" className="btn jiuyou-discussion-publish btn-sm" disabled={disabled}>
          {disabled ? '发布中' : '发布回复'}
        </button>
      </div>
    </form>
  )
}

interface JiuyouDiscussionReplyItemProps {
  reply: JiuyouDiscussionReply
  topicId: number
  replyTarget: DiscussionReplyTarget | null
  replyBody: string
  postingReply: boolean
  deletingId: string | null
  onBodyChange: (value: string) => void
  onCancelReply: () => void
  onOpenReply: (topicId: number, parentReplyId: number, parentAuthorName: string) => void
  onPublishReply: (event: FormEvent<HTMLFormElement>) => void
  onDelete: (id: number) => void
}

function JiuyouDiscussionReplyItem({
  reply,
  topicId,
  replyTarget,
  replyBody,
  postingReply,
  deletingId,
  onBodyChange,
  onCancelReply,
  onOpenReply,
  onPublishReply,
  onDelete,
}: JiuyouDiscussionReplyItemProps) {
  const composerOpen = replyTarget?.topicId === topicId && replyTarget.parentReplyId === reply.id
  return (
    <div className={`jiuyou-reply${reply.deleted ? ' is-deleted' : ''}`}>
      <div className="jiuyou-reply-meta">
        <span className="jiuyou-reply-floor">
          {reply.floor === 1 && <Crown size={14} aria-label="一楼" />}
          {reply.floor} 楼
        </span>
        <span>{reply.authorName}</span>
        <time>{formatDiscussionTime(reply.createdAt)}</time>
        {!reply.deleted && (
          <button
            type="button"
            className="btn btn-ghost btn-sm jiuyou-reply-action"
            title={`回复 ${reply.authorName}`}
            aria-label={`回复 ${reply.authorName} 的第 ${reply.floor} 楼`}
            onClick={() => onOpenReply(topicId, reply.id, reply.authorName)}
          >
            <CornerDownRight size={14} aria-hidden="true" />
            回复
          </button>
        )}
        {reply.canDelete && (
          <button
            type="button"
            className="icon-btn jiuyou-discussion-delete"
            disabled={deletingId === `reply:${reply.id}`}
            title="删除回复"
            aria-label="删除回复"
            onClick={() => onDelete(reply.id)}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      <p>{reply.body}</p>
      {composerOpen && (
        <JiuyouReplyComposer
          body={replyBody}
          disabled={postingReply}
          parentAuthorName={reply.authorName}
          onBodyChange={onBodyChange}
          onCancel={onCancelReply}
          onSubmit={onPublishReply}
        />
      )}
      {reply.replies.length > 0 && (
        <div className="jiuyou-replies jiuyou-reply-children">
          {reply.replies.map((child) => (
            <JiuyouDiscussionReplyItem
              key={child.id}
              reply={child}
              topicId={topicId}
              replyTarget={replyTarget}
              replyBody={replyBody}
              postingReply={postingReply}
              deletingId={deletingId}
              onBodyChange={onBodyChange}
              onCancelReply={onCancelReply}
              onOpenReply={onOpenReply}
              onPublishReply={onPublishReply}
              onDelete={onDelete}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function JiuyouDiscussionPanel({ scope }: { scope: JiuyouDiscussionScope }) {
  const [discussion, setDiscussion] = useState<JiuyouDiscussionPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [body, setBody] = useState('')
  const [postingTopic, setPostingTopic] = useState(false)
  const [discussionFeedView, setDiscussionFeedView] = useState<JiuyouDiscussionFeedView>('all')
  const [expandedReplyTopicIds, setExpandedReplyTopicIds] = useState<Set<number>>(() => new Set())
  const [replyTarget, setReplyTarget] = useState<DiscussionReplyTarget | null>(null)
  const [replyBody, setReplyBody] = useState('')
  const [postingReply, setPostingReply] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [likingTopicId, setLikingTopicId] = useState<number | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setError(null)
    void fetchJiuyouDiscussion(scope, { signal: controller.signal })
      .then((value) => {
        if (active) setDiscussion(value)
      })
      .catch((reason: unknown) => {
        if (!active || (reason instanceof DOMException && reason.name === 'AbortError')) return
        setDiscussion(null)
        setError(reason instanceof Error ? reason.message : '加载讨论失败')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [reloadKey, scope])

  const publishTopic = async () => {
    setPostingTopic(true)
    setError(null)
    try {
      const result = await createJiuyouDiscussionTopic(scope, { body })
      setDiscussion(result.discussion)
      setBody('')
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '发布主题失败')
    } finally {
      setPostingTopic(false)
    }
  }

  const publishReply = async () => {
    if (!replyTarget) return
    setPostingReply(true)
    setError(null)
    try {
      const result = await createJiuyouDiscussionReply(replyTarget.topicId, {
        body: replyBody,
        ...(replyTarget.parentReplyId == null ? {} : { parentReplyId: replyTarget.parentReplyId }),
      })
      setDiscussion(result.discussion)
      setExpandedReplyTopicIds((current) => new Set(current).add(replyTarget.topicId))
      setReplyBody('')
      setReplyTarget(null)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '发布回复失败')
    } finally {
      setPostingReply(false)
    }
  }

  const deleteEntry = async (kind: 'topic' | 'reply', id: number) => {
    const key = `${kind}:${id}`
    setDeletingId(key)
    setError(null)
    try {
      const result = await deleteJiuyouDiscussionEntry(kind, id)
      setDiscussion(result.discussion)
      if ((kind === 'topic' && replyTarget?.topicId === id)
        || (kind === 'reply' && replyTarget?.parentReplyId === id)) {
        setReplyTarget(null)
        setReplyBody('')
      }
      if (kind === 'topic') {
        setExpandedReplyTopicIds((current) => {
          const next = new Set(current)
          next.delete(id)
          return next
        })
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '删除讨论失败')
    } finally {
      setDeletingId(null)
    }
  }

  const openReplyComposer = (topicId: number, parentReplyId: number | null, parentAuthorName?: string) => {
    setReplyTarget((current) => (
      current?.topicId === topicId && current.parentReplyId === parentReplyId
        ? null
        : { topicId, parentReplyId, parentAuthorName }
    ))
    setReplyBody('')
  }

  const closeReplyComposer = () => {
    setReplyTarget(null)
    setReplyBody('')
  }

  const toggleTopicReplies = (topicId: number) => {
    setExpandedReplyTopicIds((current) => {
      const next = new Set(current)
      if (next.has(topicId)) next.delete(topicId)
      else next.add(topicId)
      return next
    })
  }

  const toggleTopicLike = async (topicId: number, liked: boolean) => {
    setLikingTopicId(topicId)
    setError(null)
    try {
      const result = await setJiuyouDiscussionTopicLiked(topicId, !liked)
      setDiscussion(result.discussion)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '点赞操作失败')
    } finally {
      setLikingTopicId(null)
    }
  }

  const visibleTopics = useMemo(() => {
    const topics = discussion?.topics || []
    if (discussionFeedView === 'mine') return topics.filter((topic) => topic.isAuthor)
    if (discussionFeedView === 'hot') {
      return [...topics].sort((left, right) => (
        right.likeCount - left.likeCount
        || right.replyCount - left.replyCount
        || Date.parse(right.createdAt) - Date.parse(left.createdAt)
        || right.id - left.id
      ))
    }
    return topics
  }, [discussion, discussionFeedView])

  return (
    <section className="jiuyou-discussion" aria-labelledby="jiuyou-discussion-title">
      <header className="jiuyou-discussion-heading">
        <div>
          <p className="eyebrow">
            {scope.eventMonth} · 第 {scope.weekIndex} 周 · {scope.groupLabel}
          </p>
          <h2 id="jiuyou-discussion-title">
            <MessageSquareText size={19} aria-hidden="true" />
            比赛讨论
          </h2>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          onClick={() => setReloadKey((value) => value + 1)}
          disabled={loading || postingTopic || postingReply}
          title="刷新讨论"
        >
          <RefreshCw size={15} aria-hidden="true" />
          刷新
        </button>
      </header>

      <div className="jiuyou-discussion-tabs" role="tablist" aria-label="讨论筛选">
        {([
          ['all', '全部'],
          ['hot', '热门'],
          ['mine', '我的'],
        ] as const).map(([value, label]) => (
          <button
            type="button"
            role="tab"
            key={value}
            aria-selected={discussionFeedView === value}
            className={discussionFeedView === value ? 'is-active' : undefined}
            onClick={() => setDiscussionFeedView(value)}
          >
            {label}
          </button>
        ))}
      </div>

      <form
        className="jiuyou-feed-composer"
        onSubmit={(event) => {
          event.preventDefault()
          void publishTopic()
        }}
      >
        <label className="sr-only" htmlFor="jiuyou-feed-body">发布讨论</label>
        <textarea
          id="jiuyou-feed-body"
          value={body}
          maxLength={1200}
          rows={1}
          required
          disabled={postingTopic}
          placeholder="说说你对本场比赛的看法..."
          onChange={(event) => setBody(event.target.value)}
        />
        <button type="submit" className="btn jiuyou-discussion-publish" disabled={postingTopic || !body.trim()}>
          {postingTopic ? '发布中' : '发布'}
        </button>
      </form>

      {error && (
        <div className="jiuyou-discussion-error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={() => setReloadKey((value) => value + 1)}>
            重试
          </button>
        </div>
      )}

      {loading ? (
        <div className="jiuyou-discussion-state" aria-busy="true">加载讨论中</div>
      ) : !discussion?.topics.length ? (
        <div className="jiuyou-discussion-state">还没有主题，可以从一个对局分析开始。</div>
      ) : !visibleTopics.length ? (
        <div className="jiuyou-discussion-state">当前筛选下还没有主题。</div>
      ) : (
        <div className="jiuyou-discussion-list">
          {visibleTopics.map((topic) => (
            <article className={`jiuyou-topic${topic.deleted ? ' is-deleted' : ''}`} key={topic.id}>
              <header className="jiuyou-topic-header">
                <div className="jiuyou-topic-author">
                  <strong>{topic.authorName}</strong>
                  <time>{formatDiscussionTime(topic.createdAt)}</time>
                </div>
                {topic.canDelete && (
                  <button
                    type="button"
                    className="icon-btn jiuyou-discussion-delete"
                    disabled={deletingId === `topic:${topic.id}`}
                    title="删除主题"
                    aria-label="删除主题"
                    onClick={() => void deleteEntry('topic', topic.id)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                )}
              </header>
              <p className="jiuyou-topic-body">{topic.body}</p>
              {!topic.deleted && (
                <div className="jiuyou-topic-footer">
                  <button
                    type="button"
                    className={`jiuyou-topic-like${topic.liked ? ' is-liked' : ''}`}
                    disabled={likingTopicId === topic.id}
                    aria-pressed={topic.liked}
                    title={topic.liked ? '取消点赞' : '点赞'}
                    onClick={() => void toggleTopicLike(topic.id, topic.liked)}
                  >
                    <ThumbsUp size={15} aria-hidden="true" />
                    <span>{topic.likeCount || '点赞'}</span>
                  </button>
                  <button
                    type="button"
                    className="jiuyou-topic-reply-toggle"
                    aria-expanded={expandedReplyTopicIds.has(topic.id)}
                    onClick={() => toggleTopicReplies(topic.id)}
                  >
                    <MessageSquareText size={15} aria-hidden="true" />
                    <span>{expandedReplyTopicIds.has(topic.id) ? '收起回复' : `${topic.replyCount} 条回复`}</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm jiuyou-topic-reply-action"
                    onClick={() => openReplyComposer(topic.id, null)}
                  >
                    回复
                  </button>
                </div>
              )}
              {!topic.deleted && expandedReplyTopicIds.has(topic.id) && topic.replies.length > 0 && (
                <div className="jiuyou-replies">
                  {topic.replies.map((reply) => (
                    <JiuyouDiscussionReplyItem
                      key={reply.id}
                      reply={reply}
                      topicId={topic.id}
                      replyTarget={replyTarget}
                      replyBody={replyBody}
                      postingReply={postingReply}
                      deletingId={deletingId}
                      onBodyChange={setReplyBody}
                      onCancelReply={closeReplyComposer}
                      onOpenReply={openReplyComposer}
                      onPublishReply={(event) => {
                        event.preventDefault()
                        void publishReply()
                      }}
                      onDelete={(id) => void deleteEntry('reply', id)}
                    />
                  ))}
                </div>
              )}
              {replyTarget?.topicId === topic.id && replyTarget.parentReplyId == null && (
                <JiuyouReplyComposer
                  body={replyBody}
                  disabled={postingReply}
                  onBodyChange={setReplyBody}
                  onCancel={closeReplyComposer}
                  onSubmit={(event) => {
                    event.preventDefault()
                    void publishReply()
                  }}
                />
              )}
            </article>
          ))}
        </div>
      )}
    </section>
  )
}

function JiuyouPredictionPanel({
  scope,
  factions,
  alliances,
}: {
  scope: JiuyouDiscussionScope
  factions: JiuyouPublicGroup['factions']
  alliances: JiuyouPublicGroup['alliances']
}) {
  const [prediction, setPrediction] = useState<JiuyouPredictionPage | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setError(null)
    void fetchJiuyouPredictions(scope, { signal: controller.signal })
      .then((next) => {
        if (active) setPrediction(next)
      })
      .catch((reason: unknown) => {
        if (!active || (reason instanceof DOMException && reason.name === 'AbortError')) return
        setPrediction(null)
        setError(reason instanceof Error ? reason.message : '加载胜负预测失败')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [reloadKey, scope])

  async function chooseFaction(label: string) {
    setBusy(true)
    setError(null)
    try {
      setPrediction(await setJiuyouPrediction(scope, label))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '提交胜负预测失败')
      setReloadKey((value) => value + 1)
    } finally {
      setBusy(false)
    }
  }

  async function clearPrediction() {
    setBusy(true)
    setError(null)
    try {
      setPrediction(await clearJiuyouPrediction(scope))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '取消胜负预测失败')
      setReloadKey((value) => value + 1)
    } finally {
      setBusy(false)
    }
  }

  const neutralFactions = (factions || []).filter((faction) => faction.neutral)
  const configuredPrediction = (prediction?.factions?.length || 0) >= 2 ? prediction : null

  function factionMembers(label: string) {
    return alliances.filter((alliance) => alliance.factionLabel === label)
  }

  return (
    <section className="jiuyou-prediction" aria-labelledby="jiuyou-prediction-title">
      <header className="jiuyou-prediction__heading">
        <div>
          <p className="eyebrow">胜负预测</p>
          <h2 id="jiuyou-prediction-title"><Vote size={19} aria-hidden="true" />押胜负</h2>
        </div>
        {prediction && (
          <span className={`jiuyou-prediction-status${prediction.open ? ' is-open' : ' is-closed'}`}>
            {prediction.open ? `截止 ${formatPredictionCloseAt(prediction.closesAt)}` : '本场预测已截止'}
          </span>
        )}
      </header>

      {loading ? (
        <div className="jiuyou-prediction-state" aria-busy="true">加载预测状态中…</div>
      ) : error ? (
        <div className="jiuyou-prediction-state is-error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => setReloadKey((value) => value + 1)}>重试</button>
        </div>
      ) : !configuredPrediction ? (
        <div className="jiuyou-prediction-state">管理员尚未完成可预测阵营配置。</div>
      ) : (
        <div className="jiuyou-prediction-options">
          {configuredPrediction.factions.map((faction) => {
            const members = factionMembers(faction.label)
            return (
              <article
                className={`jiuyou-prediction-option${faction.selected ? ' is-selected' : ''}`}
                key={faction.label}
              >
                <div className="jiuyou-prediction-option__header">
                  <div>
                    <strong>{faction.label}</strong>
                    <span>{faction.voteCount} 票</span>
                  </div>
                  <button
                    type="button"
                    className={faction.selected ? 'btn btn-ghost btn-sm' : 'btn btn-sm'}
                    disabled={busy || !configuredPrediction.open}
                    onClick={() => void chooseFaction(faction.label)}
                  >
                    {faction.selected ? '已选择' : configuredPrediction.open ? '选择此阵营' : '已截止'}
                  </button>
                </div>
                <div className="jiuyou-prediction-members">
                  <span className="jiuyou-prediction-members__label">本阵妖盟</span>
                  {members.length ? (
                    <div className="jiuyou-prediction-members__list">
                      {members.map((alliance) => (
                        <span className="jiuyou-prediction-member" key={alliance.guildPath || alliance.name}>
                          <GuildNameLink name={alliance.name} guildPath={alliance.guildPath} />
                        </span>
                      ))}
                    </div>
                  ) : <span className="jiuyou-prediction-members__empty">暂未划入妖盟</span>}
                </div>
              </article>
            )
          })}
        </div>
      )}

      {neutralFactions.length > 0 && (
        <div className="jiuyou-neutral-factions" aria-label="中立阵营">
          {neutralFactions.map((faction) => {
            const members = factionMembers(faction.label)
            return (
              <article className="jiuyou-neutral-faction" key={faction.label}>
                <span className="jiuyou-faction-chip is-neutral">
                  {faction.label} · 中立，不参与押注 · {faction.allianceCount} 个妖盟
                </span>
                <div className="jiuyou-prediction-members">
                  <span className="jiuyou-prediction-members__label">本阵妖盟</span>
                  {members.length ? (
                    <div className="jiuyou-prediction-members__list">
                      {members.map((alliance) => (
                        <span className="jiuyou-prediction-member" key={alliance.guildPath || alliance.name}>
                          <GuildNameLink name={alliance.name} guildPath={alliance.guildPath} />
                        </span>
                      ))}
                    </div>
                  ) : <span className="jiuyou-prediction-members__empty">暂未划入妖盟</span>}
                </div>
              </article>
            )
          })}
        </div>
      )}

      {prediction?.selectedFactionLabel && prediction.open && (
        <button type="button" className="btn btn-ghost btn-sm jiuyou-prediction-clear" disabled={busy} onClick={() => void clearPrediction()}>
          <X size={15} aria-hidden="true" />
          取消预测
        </button>
      )}
    </section>
  )
}

function JiuyouGroupPanel({ capture, group, resultView, onResultChange }: {
  capture: JiuyouPublicCapture
  group: JiuyouPublicGroup
  resultView: JiuyouResultView
  onResultChange: (value: JiuyouResultView) => void
}) {
  const titleId = useId()
  const [showPrediction, setShowPrediction] = useState(false)
  const hasResult = Boolean(group.settled || group.resultAvailable)
  const isFinalSettlement = capture.half === 'final' && resultView === 'settled'
  const visibleAlliances = useMemo(() => resultView === 'settled'
    ? [...group.alliances].sort(compareJiuyouResultRows)
    : group.alliances, [group.alliances, resultView])
  const hasPredictableFactions = (group.factions || []).filter((faction) => !faction.neutral).length >= 2
  const discussionScope: JiuyouDiscussionScope | null = capture.half === 'final' ? null : {
    eventMonth: capture.eventMonth,
    weekIndex: capture.weekIndex,
    zone: capture.zone,
    half: capture.half,
    groupLabel: group.label,
  }
  return (
    <section className="jiuyou-group-panel" aria-labelledby={titleId} data-jiuyou-group={group.label}>
      <header className="jiuyou-group-heading">
        <div>
          <p className="eyebrow">{capture.eventMonth} · {capture.half === 'final' ? '九幽决赛' : `第 ${capture.weekIndex} 周`}</p>
          <h2 id={titleId}>
            第 {capture.zone} 战区 · {halfLabel(capture.half)} · {group.label}
          </h2>
        </div>
        <div className="jiuyou-group-actions">
          <ResultViewSwitch
            value={resultView}
            settled={hasResult}
            onChange={onResultChange}
          />
          <span className="jiuyou-tier-badge">{tierLabel(group.tier)}</span>
        </div>
      </header>
      <div className={`table-wrap jiuyou-public-table ${isFinalSettlement ? 'is-final-settlement' : `is-${resultView}`}`}>
        <table className="data">
          <thead>
            {isFinalSettlement ? (
              <tr>
                <th className="num">结束排名</th>
                <th>妖盟</th>
                <th className="num">妖力</th>
                <th>盟主</th>
              </tr>
            ) : resultView === 'settled' ? (
              <tr>
                <th className="num">结束排名</th>
                <th>妖盟</th>
                <th className="num">战力</th>
                <th className="num">本周加分</th>
                <th className="num">累计积分</th>
                <th className="num">总榜</th>
              </tr>
            ) : (
              <tr>
                <th className="num">初始排名</th>
                <th>妖盟</th>
                <th className="num">战力</th>
                <th>盟主</th>
              </tr>
            )}
          </thead>
          <tbody>
            {visibleAlliances.map((alliance) => isFinalSettlement ? (
              <tr key={`${alliance.guildPath || alliance.name}:${alliance.finalRank}`}>
                <td className="num" data-label="结束排名">{alliance.finalRank ?? '—'}</td>
                <td data-label="妖盟">
                  <div className="jiuyou-alliance-with-faction">
                    <GuildNameLink name={alliance.name} guildPath={alliance.guildPath} />
                    {group.tier === 'divine' && alliance.finalRank === 1 && (
                      <span className="jiuyou-final-champion">
                        <Trophy size={14} aria-hidden="true" />
                        九幽冠军
                      </span>
                    )}
                  </div>
                </td>
                <td className="num" data-label="妖力">{formatPower(alliance.power)}</td>
                <td data-label="盟主" title={alliance.leaderName}>{alliance.leaderName || '—'}</td>
              </tr>
            ) : resultView === 'settled' ? (
              <tr key={`${alliance.guildPath || alliance.name}:${alliance.finalRank}`}>
                <td className="num" data-label="结束排名">{alliance.finalRank ?? '—'}</td>
                <td data-label="妖盟">
                  <div className="jiuyou-alliance-with-faction">
                    <GuildNameLink name={alliance.name} guildPath={alliance.guildPath} />
                    {alliance.factionLabel && (
                      <span className={`jiuyou-alliance-faction${alliance.factionNeutral ? ' is-neutral' : ''}`}>
                        {alliance.factionLabel}{alliance.factionNeutral ? ' · 中立' : ''}
                      </span>
                    )}
                  </div>
                </td>
                <td className="num" data-label="战力">{formatPower(alliance.power)}</td>
                <td className="num jiuyou-weekly-points" data-label="本周加分">
                  {alliance.weeklyPoints == null ? '—' : `+${alliance.weeklyPoints}`}
                </td>
                <td className="num" data-label="累计积分">
                  {alliance.score == null ? '—' : `${alliance.score} 分`}
                </td>
                <td className="num" data-label="总榜">
                  {alliance.overallRank ?? '—'}
                </td>
              </tr>
            ) : (
              <tr key={`${alliance.guildPath || alliance.name}:${alliance.seedRank}`}>
                <td className="num" data-label="初始排名">{alliance.seedRank || '—'}</td>
                <td data-label="妖盟">
                  <div className="jiuyou-alliance-with-faction">
                    <GuildNameLink name={alliance.name} guildPath={alliance.guildPath} />
                    {alliance.factionLabel && (
                      <span className={`jiuyou-alliance-faction${alliance.factionNeutral ? ' is-neutral' : ''}`}>
                        {alliance.factionLabel}{alliance.factionNeutral ? ' · 中立' : ''}
                      </span>
                    )}
                  </div>
                </td>
                <td className="num" data-label="战力">{formatPower(alliance.power)}</td>
                <td data-label="盟主" title={alliance.leaderName}>{alliance.leaderName || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!visibleAlliances.length && <div className="empty">当前分组暂无妖盟数据</div>}
      {discussionScope && hasPredictableFactions && (
        <div className="jiuyou-group-prediction">
          <button type="button" className="btn btn-sm" aria-expanded={showPrediction}
            onClick={() => setShowPrediction((current) => !current)}>
            {showPrediction ? '收起阵营预测' : '查看阵营预测'}
          </button>
          {showPrediction && <JiuyouPredictionPanel scope={discussionScope} factions={group.factions} alliances={group.alliances} />}
        </div>
      )}
      {JIUYOU_DISCUSSION_ENABLED && discussionScope && <JiuyouDiscussionPanel scope={discussionScope} />}
    </section>
  )
}

function groupResultView(capture: JiuyouPublicCapture, group: JiuyouPublicGroup, views: Record<string, JiuyouResultView>) {
  if (!group.settled && !group.resultAvailable) return 'seed'
  return views[group.label] ?? (capture.half === 'final' ? 'settled' : 'seed')
}

function ForecastGroup({ data, group }: { data: JiuyouPublicForecast; group: JiuyouPosterGroup }) {
  const title = useId()
  return (
    <section className="jiuyou-group-panel" aria-labelledby={title} data-jiuyou-group={group.label}>
      <header className="jiuyou-group-heading">
        <div>
          <p className="eyebrow">{data.eventMonth} · 第 {data.targetWeek} 周预测</p>
          <h2 id={title}>第 {data.zone} 战区 · {halfLabel(data.half)} · {group.label}</h2>
        </div>
        <span className="jiuyou-tier-badge">{tierLabel(group.tier)}</span>
      </header>
      <div className="table-wrap jiuyou-public-table is-seed is-forecast">
        <table className="data">
          <thead><tr><th className="num">预计排名</th><th>妖盟</th><th className="num">战力</th></tr></thead>
          <tbody>{group.members.map(member => (
            <tr key={member.seed}>
              <td className="num">{member.seed}</td>
              <td><GuildNameLink name={member.name} guildPath={member.guildPath} /></td>
              <td className="num">{formatPower(String(member.power))}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
    </section>
  )
}

export function JiuyouPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const [zone, setZone] = useState(() => readPositiveInteger(searchParams.get('zone'), DEFAULT_ZONE))
  const [half, setHalf] = useState<JiuyouHalf>(
    () => searchParams.get('phase') === 'final' ? 'final' : readHalf(searchParams.get('half')),
  )
  const [groupLabel, setGroupLabel] = useState(() => searchParams.get('group') || '')
  const [eventMonth, setEventMonth] = useState(() => searchParams.get('month') || '')
  const [weekIndex, setWeekIndex] = useState(() => readPositiveInteger(searchParams.get('week'), 0))
  const [finalPhase, setFinalPhase] = useState(() => searchParams.get('phase') === 'final' || searchParams.get('half') === 'final')
  const [monthlyTier, setMonthlyTier] = useState<JiuyouPublicGroup['tier']>(
    () => readMonthlyTier(searchParams.get('tier')),
  )
  const [capture, setCapture] = useState<JiuyouPublicCapture | null>(null)
  const [zonePower, setZonePower] = useState<JiuyouZonePowerBoard | null>(null)
  const [forecast, setForecast] = useState<JiuyouPublicForecast | null>(null)
  const [navigation, setNavigation] = useState<JiuyouPublicNavigation>({
    eventMonth: '',
    weekIndex: 0,
    periods: [],
    rows: [],
  })
  const [monthly, setMonthly] = useState<JiuyouMonthlyBoard>({ eventMonth: '', rows: [] })
  const [pageView, setPageView] = useState<JiuyouPageView>(() => readPageView(searchParams.get('view')))
  const [viewOverrides, setViewOverrides] = useState<{ scope: string; views: Record<string, JiuyouResultView> } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [reloadKey, setReloadKey] = useState(0)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(readSidebarCollapsed)
  const pendingLink = useRef<{ label: string | null; result: string | null } | null>(
    { label: searchParams.get('group'), result: searchParams.get('result') },
  )
  const readyScope = useRef<string | null>(null)
  const [pointsVisit] = useState(newPointsVisit)
  const groupListRef = useRef<HTMLDivElement>(null)
  const pageRef = useRef<HTMLElement>(null)
  const lastJump = useRef<{ top: number; label: string } | null>(null)

  const toggleSidebar = () => {
    setSidebarCollapsed((current) => {
      const next = !current
      writeSidebarCollapsed(next)
      return next
    })
  }

  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setLoading(true)
    setError(null)
    void fetchLocalJiuyouPage({
      eventMonth: eventMonth || undefined,
      weekIndex: pageView === 'monthly' || pageView === 'zonePower' ? undefined : weekIndex || undefined,
      ...(pageView === 'zonePower' ? { zonePower: true } : {}),
      forecast: pageView === 'forecast',
      zone,
      half: pageView === 'zonePower' ? undefined : finalPhase ? 'final' : half,
    }, { signal: controller.signal, visit: pointsVisit })
      .then((next) => {
        if (!active) return
        setCapture(next.capture)
        setForecast(next.forecast ?? null)
        setZonePower(next.zonePower ?? null)
        setNavigation(next.navigation)
        setMonthly(next.monthly)
        if (!eventMonth && next.navigation.eventMonth) setEventMonth(next.navigation.eventMonth)
        if (!weekIndex && next.navigation.weekIndex) setWeekIndex(next.navigation.weekIndex)
      })
      .catch((reason: unknown) => {
        if (!active || (reason instanceof DOMException && reason.name === 'AbortError')) return
        setCapture(null)
        setForecast(null)
        setZonePower(null)
        setMonthly({ eventMonth: '', rows: [] })
        setError(reason instanceof Error ? reason.message : '加载九幽分组失败')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [eventMonth, finalPhase, half, pageView, pointsVisit, reloadKey, weekIndex, zone])

  const periodOptions = useMemo(() => {
    const periods = navigation.periods?.length
      ? navigation.periods
      : navigation.eventMonth
        ? [{ eventMonth: navigation.eventMonth, weeks: [navigation.weekIndex] }]
        : []
    const options = periods.map((period) => ({ value: period.eventMonth, label: period.eventMonth }))
    if (pageView === 'zonePower' && /^\d{4}-(0[1-9]|1[0-2])$/.test(eventMonth) && !options.some(item => item.value === eventMonth)) {
      options.unshift({ value: eventMonth, label: eventMonth })
    }
    return options
  }, [eventMonth, navigation.eventMonth, navigation.periods, navigation.weekIndex, pageView])

  const selectedEventMonth = eventMonth || navigation.eventMonth
  const selectedPeriod = navigation.periods?.find((period) => period.eventMonth === selectedEventMonth)
  const weekOptions = useMemo(() => {
    const weeks = selectedPeriod?.weeks?.length
      ? selectedPeriod.weeks
      : selectedEventMonth === navigation.eventMonth && navigation.weekIndex > 0
        ? [navigation.weekIndex]
        : []
    const finalWeeks = selectedPeriod?.finalWeeks || []
    return [
      ...weeks.map((value) => ({ value: String(value), label: `第 ${value} 周` })),
      ...(finalWeeks.length ? [{ value: 'final', label: '九幽决赛' }] : []),
    ]
  }, [navigation.eventMonth, navigation.weekIndex, selectedEventMonth, selectedPeriod])
  const finalWeekIndex = selectedPeriod?.finalWeeks?.at(-1) || 0

  useEffect(() => {
    if (!periodOptions.length) return
    if (!periodOptions.some((option) => option.value === selectedEventMonth)) {
      const next = periodOptions[0].value
      const period = navigation.periods.find((item) => item.eventMonth === next)
      setEventMonth(next)
      const nextWeek = period?.weeks.at(-1) || navigation.weekIndex || 1
      const nextFinal = Boolean(period?.finalWeeks?.includes(nextWeek))
      setWeekIndex(nextWeek)
      setFinalPhase(nextFinal)
      setHalf(nextFinal ? 'final' : DEFAULT_HALF)
    }
  }, [navigation.periods, navigation.weekIndex, periodOptions, selectedEventMonth])

  useEffect(() => {
    if (!weekOptions.length) return
    if (!weekOptions.some((option) => Number(option.value) === weekIndex)) {
      setWeekIndex(Number(weekOptions.at(-1)?.value || navigation.weekIndex || 1))
    }
  }, [navigation.weekIndex, weekIndex, weekOptions])

  useEffect(() => {
    if (finalPhase && navigation.periods.length && !finalWeekIndex) setFinalPhase(false)
  }, [finalPhase, finalWeekIndex, navigation.periods.length])

  useEffect(() => {
    if (pageView !== 'forecast') return
    if (finalPhase || half === 'final') {
      setFinalPhase(false)
      setHalf(DEFAULT_HALF)
    }
    if (weekIndex >= 4) {
      const latest = selectedPeriod?.weeks.filter(w => w < 4).at(-1)
      if (latest) setWeekIndex(latest)
    }
  }, [pageView, finalPhase, half, weekIndex, selectedPeriod])

  const zoneOptions = useMemo(() => {
    let zones = (pageView === 'monthly' ? monthly.rows : navigation.rows).map(row => row.zone)
    if (pageView === 'zonePower') {
      // Weekly navigation can be newer than the latest published week in this zone.
      if (!zonePower || zonePower.eventMonth !== selectedEventMonth) return []
      zones = zonePower.availableZones ?? [
        ...[...monthly.rows, ...navigation.rows].filter(row => row.half !== 'final').map(row => row.zone),
        ...(zonePower.rows.length ? [zonePower.zone] : []),
      ]
    }
    return [...new Set(zones)]
      .sort((left, right) => left - right)
      .map((value) => ({ value: String(value), label: `第 ${value} 战区` }))
  }, [monthly.rows, navigation.rows, pageView, selectedEventMonth, zonePower])

  const halfOptions = useMemo(() => {
    const values = new Set(
      navigation.rows.filter((row) => row.zone === zone).map((row) => row.half),
    )
    return (['upper', 'lower'] as const)
      .filter((value) => values.has(value))
      .map((value) => ({ value, label: halfLabel(value) }))
  }, [navigation.rows, zone])
  const isFinalScope = finalPhase

  useEffect(() => {
    if (!zoneOptions.length || zoneOptions.some((option) => Number(option.value) === zone)) return
    setZone(Number(zoneOptions[0].value))
  }, [zone, zoneOptions])

  useEffect(() => {
    if (finalPhase) {
      if (half !== 'final') setHalf('final')
      return
    }
    if (!halfOptions.length || halfOptions.some((option) => option.value === half)) return
    setHalf(halfOptions[0].value)
  }, [finalPhase, half, halfOptions])

  const requestedHalf = finalPhase ? 'final' : half
  const visibleCapture = capture && capture.half === requestedHalf && capture.zone === zone
    && (!eventMonth || capture.eventMonth === eventMonth) && (!weekIndex || capture.weekIndex === weekIndex)
    ? capture : null
  const visibleForecast = pageView === 'forecast' && forecast && visibleCapture
    && forecast.eventMonth === visibleCapture.eventMonth && forecast.fromWeek === visibleCapture.weekIndex
    && forecast.zone === zone && forecast.half === half ? forecast : null
  const scopeKey = visibleForecast
    ? ['forecast', visibleForecast.eventMonth, visibleForecast.fromWeek, zone, half].join(':')
    : visibleCapture
    ? [visibleCapture.eventMonth, visibleCapture.weekIndex, visibleCapture.zone, visibleCapture.half].join(':')
    : ''
  const groups = useMemo(() => sortJiuyouGroups(visibleCapture?.groups ?? []), [visibleCapture])
  const displayGroups = useMemo(() => pageView === 'forecast' ? visibleForecast?.groups ?? [] : groups,
    [groups, pageView, visibleForecast])
  const groupOptions = useMemo(() => displayGroups.map(({ label }) => ({ value: label, label })), [displayGroups])
  const selectedGroup = groups.find((group) => group.label === groupLabel) ?? groups[0]
  const selectedGroupLabel = pageView === 'forecast'
    ? (displayGroups.find(g => g.label === groupLabel) ?? displayGroups[0])?.label ?? ''
    : selectedGroup?.label ?? ''
  const groupViews = viewOverrides?.scope === scopeKey ? viewOverrides.views : {}
  const selectedResult = visibleCapture && selectedGroup ? groupResultView(visibleCapture, selectedGroup, groupViews) : null
  const hasSelectedOverride = selectedGroupLabel && Object.hasOwn(groupViews, selectedGroupLabel)

  const activationLine = useCallback(
    () => Math.max(64, document.querySelector('.topbar')?.getBoundingClientRect().bottom ?? 0) + 12,
    [],
  )

  const jumpToGroup = useCallback((label: string) => {
    const panel = [...(groupListRef.current?.children ?? [])]
      .find((element) => (element as HTMLElement).dataset.jiuyouGroup === label)
    if (!panel) return
    const limit = document.documentElement.scrollHeight - window.innerHeight
    const target = Math.max(0, window.scrollY + panel.getBoundingClientRect().top - activationLine())
    const top = limit > 0 ? Math.min(target, limit) : target
    lastJump.current = { top, label }
    setGroupLabel(label)
    window.scrollTo({ top, behavior: 'instant' })
  }, [activationLine])

  useEffect(() => {
    const topbar = document.querySelector('.topbar')
    if (!topbar) return
    const measure = () => pageRef.current?.style.setProperty('--jiuyou-topbar-height',
      `${Math.max(64, topbar.getBoundingClientRect().height)}px`)
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(topbar)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (loading || pageView === 'monthly' || pageView === 'zonePower' || !displayGroups.length || readyScope.current === scopeKey) return
    const link = pendingLink.current
    const linkedGroup = displayGroups.find((group) => group.label === link?.label)
    const label = (linkedGroup ?? displayGroups[0]).label
    if (link?.result) setViewOverrides({ scope: scopeKey, views: { [label]: readResultView(link.result) } })
    pendingLink.current = null
    lastJump.current = null
    if (linkedGroup || (readyScope.current && pageView !== 'forecast')) jumpToGroup(label)
    else {
      if (readyScope.current && pageView === 'forecast') window.scrollTo({ top: 0, behavior: 'instant' })
      setGroupLabel(label)
    }
    readyScope.current = scopeKey
  }, [displayGroups, jumpToGroup, loading, pageView, scopeKey])

  useEffect(() => {
    if (loading || pageView === 'monthly' || pageView === 'zonePower' || !displayGroups.length) return
    let frame: number | null = null
    const update = () => {
      frame = null
      const panels = groupListRef.current?.children
      if (!panels?.length) return
      const scrollY = window.scrollY
      if (lastJump.current && Math.abs(lastJump.current.top - scrollY) <= 2) return
      lastJump.current = null
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight
      const atBottom = maxScroll > 0 && scrollY >= maxScroll - 2
      const index = findActiveJiuyouGroupIndex(
        Array.from(panels, (panel) => panel.getBoundingClientRect().top), activationLine() + 2, atBottom,
      )
      if (displayGroups[index]) setGroupLabel(displayGroups[index].label)
    }
    const scheduleUpdate = () => {
      if (frame === null) frame = window.requestAnimationFrame(update)
    }
    window.addEventListener('scroll', scheduleUpdate, { passive: true })
    window.addEventListener('resize', scheduleUpdate)
    return () => {
      window.removeEventListener('scroll', scheduleUpdate)
      window.removeEventListener('resize', scheduleUpdate)
      if (frame !== null) window.cancelAnimationFrame(frame)
    }
  }, [activationLine, displayGroups, loading, pageView])

  useEffect(() => {
    setSearchParams((current) => {
      const params = new URLSearchParams(current)
      if (eventMonth) params.set('month', eventMonth)
      else params.delete('month')
      params.set('zone', String(zone))
      if (pageView !== 'monthly' && pageView !== 'zonePower') {
        if (weekIndex > 0) params.set('week', String(weekIndex))
        else params.delete('week')
        if (finalPhase || half === 'final') params.delete('half')
        else params.set('half', half)
        if (finalPhase) params.set('phase', 'final')
        else params.delete('phase')
        if (!loading && selectedGroupLabel) {
          params.set('group', selectedGroupLabel)
          if (pageView === 'weekly' && (selectedResult === 'settled' || (selectedResult === 'seed' && hasSelectedOverride && finalPhase))) {
            params.set('result', selectedResult)
          } else params.delete('result')
        } else if (!loading) {
          params.delete('group')
          params.delete('result')
        }
      } else {
        params.delete('week')
        params.delete('half')
        params.delete('phase')
        params.delete('group')
        params.delete('result')
      }
      if (pageView !== 'weekly') params.set('view', pageView === 'zonePower' ? 'power' : pageView)
      else params.delete('view')
      if (monthlyTier === 'elite') params.set('tier', monthlyTier)
      else params.delete('tier')
      return params.toString() === current.toString() ? current : params
    }, { replace: true })
  }, [eventMonth, finalPhase, half, hasSelectedOverride, loading, monthlyTier, pageView, selectedGroupLabel, selectedResult, setSearchParams, weekIndex, zone])

  const monthlyRows = useMemo(
    () => monthly.rows.filter((row) => row.zone === zone && row.tier === monthlyTier),
    [monthly.rows, monthlyTier, zone],
  )
  const monthlyHalves = useMemo(() => {
    const order: Record<JiuyouHalf, number> = { upper: 0, lower: 1, final: 2 }
    return [...new Set(monthlyRows.map((row) => row.half))].sort((left, right) => order[left] - order[right])
  }, [monthlyRows])
  return (
    <section
      ref={pageRef}
      className={`jiuyou-page${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`}
      aria-labelledby="jiuyou-title"
    >
      <aside className="jiuyou-group-sidebar" aria-label="九幽分组筛选">
          <div className="jiuyou-sidebar-header">
            <div className="jiuyou-sidebar-brand">
              <span className="jiuyou-sidebar-mark" aria-hidden="true">
                <Swords size={18} />
              </span>
              <div className="jiuyou-sidebar-copy">
                <strong>九幽分组</strong>
                <span>WENDINGTAI JIUYOU</span>
              </div>
            </div>
            <button
              type="button"
              className="jiuyou-sidebar-toggle"
              aria-label={sidebarCollapsed ? '展开九幽分组侧栏' : '收起九幽分组侧栏'}
              aria-expanded={!sidebarCollapsed}
              aria-controls="jiuyou-sidebar-filters"
              title={sidebarCollapsed ? '展开九幽分组侧栏' : '收起九幽分组侧栏'}
              onClick={toggleSidebar}
            >
              {sidebarCollapsed ? (
                <ChevronRight size={17} aria-hidden="true" />
              ) : (
                <ChevronLeft size={17} aria-hidden="true" />
              )}
            </button>
          </div>

          <div id="jiuyou-sidebar-filters" className="jiuyou-filters">
            <SidebarSelect
              label="月份"
              value={selectedEventMonth}
              options={periodOptions}
              placeholder="暂无月份"
              emphasis
              onChange={(value) => {
                const period = navigation.periods.find((item) => item.eventMonth === value)
                const nextWeek = period?.weeks.at(-1) || 1
                const nextFinal = Boolean(period?.finalWeeks?.includes(nextWeek))
                setEventMonth(value)
                setWeekIndex(nextWeek)
                setFinalPhase(nextFinal)
                setHalf(nextFinal ? 'final' : DEFAULT_HALF)
              }}
            />
            {pageView === 'forecast' && (
              <SidebarSelect label="预测周次" value={String(weekIndex)}
                options={weekOptions.filter(o => Number(o.value) < 4).map(o => ({
                  value: o.value, label: '第 ' + (Number(o.value) + 1) + ' 周',
                }))}
                placeholder="暂无预测周次"
                onChange={value => { setWeekIndex(Number(value)); setFinalPhase(false) }} />
            )}
            {pageView === 'weekly' && (
              <SidebarSelect
                label="周次"
                value={finalPhase ? 'final' : String(weekIndex || navigation.weekIndex || '')}
                options={weekOptions}
                placeholder="暂无周次"
                disabled={!periodOptions.length}
                onChange={(value) => {
                  const nextFinal = value === 'final'
                  const nextWeek = nextFinal ? finalWeekIndex : Number(value)
                  setWeekIndex(nextWeek)
                  setFinalPhase(nextFinal)
                  setHalf(nextFinal ? 'final' : DEFAULT_HALF)
                }}
              />
            )}
            <SidebarSelect
              label="战区"
              value={String(zone)}
              options={zoneOptions}
              placeholder="暂无战区"
              onChange={(value) => setZone(Number(value))}
            />
            {pageView !== 'monthly' && pageView !== 'zonePower' && !isFinalScope && (
              <SidebarSelect
                label="半区"
                value={half}
                options={halfOptions}
                placeholder="暂无半区"
                onChange={(value) => setHalf(value as JiuyouHalf)}
              />
            )}
            {pageView !== 'monthly' && pageView !== 'zonePower' && (
              <div className="jiuyou-sidebar-group-jump">
                <SidebarSelect
                  label="分组"
                  value={selectedGroupLabel}
                  options={groupOptions}
                  placeholder="暂无分组"
                  disabled={loading}
                  onChange={jumpToGroup}
                />
              </div>
            )}
            {pageView === 'monthly' && (
              <SidebarSelect
                label="榜单"
                value={monthlyTier}
                options={[
                  { value: 'divine', label: '神威' },
                  { value: 'elite', label: '精锐' },
                ]}
                placeholder="暂无榜单"
                onChange={(value) => setMonthlyTier(value as JiuyouPublicGroup['tier'])}
              />
            )}
          </div>
      </aside>

      <div className="jiuyou-page-main">
          <header className="jiuyou-page-heading">
            <div>
              <h1 id="jiuyou-title" className="page-title">九幽分组</h1>
            </div>
            <div className="jiuyou-heading-actions">
              <PageViewSwitch value={pageView} onChange={setPageView} />
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={loading}
                onClick={() => setReloadKey((value) => value + 1)}
                title="重新加载九幽分组"
              >
                <RefreshCw size={15} aria-hidden="true" />
                {loading ? '加载中…' : '刷新'}
              </button>
            </div>
          </header>

          <div className="jiuyou-group-content">
            {error && (
              <div className="jiuyou-state jiuyou-error" role="alert">
                <span>{error}</span>
                <button type="button" className="btn btn-sm" onClick={() => setReloadKey((value) => value + 1)}>
                  重试
                </button>
              </div>
            )}

            {loading ? (
              <div className="jiuyou-state" aria-busy="true">加载中…</div>
            ) : error ? null : pageView === 'monthly' ? (
              !monthlyRows.length ? (
                <div className="jiuyou-state">
                  <strong>
                    当前战区暂无{tierLabel(monthlyTier)}{monthlyTier === 'divine' ? '累计积分' : '本周积分'}
                  </strong>
                </div>
              ) : (
                <section className="jiuyou-group-panel jiuyou-monthly-board" aria-labelledby="jiuyou-monthly-title">
                  <header className="jiuyou-group-heading">
                    <div>
                      <p className="eyebrow">{monthly.eventMonth || navigation.eventMonth}</p>
                      <h2 id="jiuyou-monthly-title">
                        第 {zone} 战区 · {tierLabel(monthlyTier)}{monthlyTier === 'divine' ? '月度' : '本周'}积分排名
                      </h2>
                    </div>
                    <span className="jiuyou-tier-badge">{tierLabel(monthlyTier)}</span>
                  </header>
                  <div className="jiuyou-monthly-halves">
                    {monthlyHalves.map((value) => {
                      const row = monthlyRows.find((item) => item.half === value)
                      return (
                        <section className="jiuyou-monthly-half" aria-labelledby={`jiuyou-monthly-${value}`} key={value}>
                          <h3 id={`jiuyou-monthly-${value}`}>{halfLabel(value)}</h3>
                          <MonthlyAllianceTable alliances={row?.alliances || []} tier={monthlyTier} />
                        </section>
                      )
                    })}
                  </div>
                </section>
              )
            ) : pageView === 'zonePower' ? (
              <ZonePowerBoardPanel board={zonePower?.zone === zone && zonePower.eventMonth === eventMonth ? zonePower : null} zone={zone} />
            ) : pageView === 'forecast' ? (
              visibleForecast ? (
                <div className="jiuyou-group-list" ref={groupListRef}>
                  {visibleForecast.groups.map(group => <ForecastGroup key={group.label} data={visibleForecast} group={group} />)}
                </div>
              ) : (
                <div className="jiuyou-state">
                  <strong>{weekIndex >= 4 ? '本月常规赛已结束' : '当前半区暂无下周分组预测'}</strong>
                  <span>可切换战区、半区或预测周次查看。</span>
                </div>
              )
            ) : !visibleCapture ? (
              <div className="jiuyou-state">
                <strong>{finalPhase ? '当前战区暂无已发布的九幽决赛分组' : '暂无本周已发布的九幽分组'}</strong>
              </div>
            ) : !selectedGroup ? (
              <div className="jiuyou-state">
                <strong>当前筛选暂无分组</strong>
                <span>请切换战区、半区或稍后再试。</span>
              </div>
            ) : (
              <div className="jiuyou-group-list" ref={groupListRef}>
                {groups.map((group) => (
                  <JiuyouGroupPanel
                    key={`${scopeKey}:${group.label}`}
                    capture={visibleCapture}
                    group={group}
                    resultView={groupResultView(visibleCapture, group, groupViews)}
                    onResultChange={(value) => setViewOverrides((current) => ({
                      scope: scopeKey,
                      views: { ...(current?.scope === scopeKey ? current.views : {}), [group.label]: value },
                    }))}
                  />
                ))}
              </div>
            )}
          </div>
      </div>
    </section>
  )
}
