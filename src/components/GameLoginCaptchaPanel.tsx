import { useCallback, useEffect, useRef, useState } from 'react'
import { useAuth } from '../auth/AuthContext'
import {
  cancelManualCaptchaChallenge,
  createManualCaptchaPoller,
  fetchManualCaptchaChallenges,
  type ManualCaptchaChallenge,
  submitManualCaptchaProof,
} from '../localData/manualCaptcha'
import { CAPTCHA_APP_ID, createTencentCaptcha, type TencentCaptchaInstance } from '../localData/tencentCaptcha'
import './GameLoginCaptchaPanel.css'

type ChallengeState = {
  identityKey: string | null
  challenges: ManualCaptchaChallenge[]
  error: string | null
}

type CaptchaUiState = {
  key: string
  identityKey: string
  phase: 'loading' | 'open' | 'submitting' | 'closed' | 'error'
  message?: string
} | null
type CaptchaUiPhase = NonNullable<CaptchaUiState>['phase']

const EMPTY_CHALLENGES: ManualCaptchaChallenge[] = []

function challengeKey(challenge: Pick<ManualCaptchaChallenge, 'id' | 'attemptId'>) {
  return `${challenge.id}\u0000${challenge.attemptId}`
}

function remainingSeconds(challenge: ManualCaptchaChallenge, now: number) {
  const expiry = Date.parse(challenge.expiresAt)
  if (!Number.isFinite(expiry) || challenge.serverClockOffsetMs === undefined) return null
  return Math.max(0, Math.ceil((expiry - (now + challenge.serverClockOffsetMs)) / 1_000))
}

function sourceLabel(source: string) {
  switch (source) {
    case '刷新登录 JSON':
    case 'cross-account-refresh':
      return '刷新登录 JSON'
    case '妖盟活动查询':
    case 'guild-overview':
      return '妖盟活动查询'
    case 'cross-account':
    case 'manual-rating':
    case '跨服与评级更新':
      return '跨服与评级更新'
    case '九幽采集':
    case 'jiuyou':
    case 'jiuyou-capture':
      return '九幽采集'
    case '九幽批量采集':
      return '九幽批量采集'
    case '归墟采集':
    case 'guixu':
    case 'guixu-collection':
      return '归墟采集'
    case '全服妖盟采集':
      return '全服妖盟采集'
    case '全服成员采集':
      return '全服成员采集'
    case '手动补评级':
      return '手动补评级'
    case '注册补录采集':
      return '注册补录采集'
    case '批量补评级':
      return '批量补评级'
    case '评级账号采集':
      return '评级账号采集'
    default:
      return '游戏登录任务'
  }
}

function isBusyPhase(phase: CaptchaUiPhase) {
  return phase === 'loading' || phase === 'open' || phase === 'submitting'
}

export function GameLoginCaptchaPanel() {
  const { user, loading } = useAuth()
  const identityKey = !loading && user ? `${user.id}:${user.role || 'user'}` : null
  const identityRef = useRef<string | null>(identityKey)
  identityRef.current = identityKey

  const [challengeState, setChallengeState] = useState<ChallengeState>({
    identityKey: null,
    challenges: EMPTY_CHALLENGES,
    error: null,
  })
  const challengeStateRef = useRef(challengeState)
  challengeStateRef.current = challengeState
  const [captchaUi, setCaptchaUi] = useState<CaptchaUiState>(null)
  const captchaUiRef = useRef<CaptchaUiState>(captchaUi)
  captchaUiRef.current = captchaUi
  const [cancelingKeys, setCancelingKeys] = useState<Set<string>>(() => new Set())
  const cancelingKeysRef = useRef(new Set<string>())
  const [now, setNow] = useState(() => Date.now())

  const generationRef = useRef(0)
  const activeSdkRef = useRef<{ key: string; generation: number; instance: TencentCaptchaInstance } | null>(null)
  const expiredChallengeKeysRef = useRef(new Set<string>())
  const mountedRef = useRef(false)

  const visibleChallenges = challengeState.identityKey === identityKey
    ? challengeState.challenges
    : EMPTY_CHALLENGES

  const setCaptchaUiState = useCallback((next: CaptchaUiState) => {
    captchaUiRef.current = next
    setCaptchaUi(next)
  }, [])

  const destroyActiveSdk = useCallback((key?: string) => {
    const active = activeSdkRef.current
    if (!active || (key && active.key !== key)) return
    activeSdkRef.current = null
    try {
      active.instance.destroy?.()
    } catch {
      // SDK teardown is best-effort; never expose vendor exception details.
    }
  }, [])

  const replaceChallenges = useCallback((
    nextIdentityKey: string,
    challenges: ManualCaptchaChallenge[],
    error: string | null = null,
  ) => {
    if (identityRef.current !== nextIdentityKey || !mountedRef.current) return
    const nextState = { identityKey: nextIdentityKey, challenges, error }
    challengeStateRef.current = nextState
    setChallengeState(nextState)
    const active = activeSdkRef.current
    if (active && !challenges.some((row) => challengeKey(row) === active.key)) {
      generationRef.current += 1
      destroyActiveSdk()
      setCaptchaUiState(null)
    }
  }, [destroyActiveSdk, setCaptchaUiState])

  const isCurrentChallenge = useCallback((challenge: ManualCaptchaChallenge, expectedIdentityKey: string) => {
    if (!mountedRef.current || identityRef.current !== expectedIdentityKey) return false
    const snapshot = challengeStateRef.current
    return snapshot.identityKey === expectedIdentityKey
      && snapshot.challenges.some((row) => row.id === challenge.id
        && row.attemptId === challenge.attemptId
        && row.appid === CAPTCHA_APP_ID)
  }, [])

  const cancelChallenge = useCallback(async (challenge: ManualCaptchaChallenge) => {
    const expectedIdentityKey = identityKey
    if (!expectedIdentityKey || !isCurrentChallenge(challenge, expectedIdentityKey)) return
    const key = challengeKey(challenge)
    if (cancelingKeysRef.current.has(key)) return

    cancelingKeysRef.current.add(key)
    setCancelingKeys(new Set(cancelingKeysRef.current))
    const active = activeSdkRef.current
    const matchingUi = captchaUiRef.current?.key === key
      && captchaUiRef.current.identityKey === expectedIdentityKey
    if (active?.key === key || matchingUi) {
      // Invalidate an SDK load that is still pending as well as a visible SDK.
      generationRef.current += 1
      destroyActiveSdk(key)
      setCaptchaUiState(null)
    }
    try {
      await cancelManualCaptchaChallenge(challenge.id)
      if (isCurrentChallenge(challenge, expectedIdentityKey)) {
        const next = challengeStateRef.current.challenges.filter((row) => challengeKey(row) !== key)
        replaceChallenges(expectedIdentityKey, next)
      }
    } catch {
      if (isCurrentChallenge(challenge, expectedIdentityKey)) {
        setCaptchaUiState({
          key,
          identityKey: expectedIdentityKey,
          phase: 'error',
          message: '取消验证码等待未确认；可以重试取消。',
        })
      }
    } finally {
      cancelingKeysRef.current.delete(key)
      if (mountedRef.current && identityRef.current === expectedIdentityKey) {
        setCancelingKeys(new Set(cancelingKeysRef.current))
      }
    }
  }, [destroyActiveSdk, identityKey, isCurrentChallenge, replaceChallenges, setCaptchaUiState])

  useEffect(() => {
    if (!identityKey) {
      mountedRef.current = false
      challengeStateRef.current = { identityKey: null, challenges: EMPTY_CHALLENGES, error: null }
      setChallengeState(challengeStateRef.current)
      cancelingKeysRef.current.clear()
      setCancelingKeys(new Set())
      expiredChallengeKeysRef.current.clear()
      generationRef.current += 1
      destroyActiveSdk()
      setCaptchaUiState(null)
      return undefined
    }

    mountedRef.current = true
    challengeStateRef.current = { identityKey, challenges: EMPTY_CHALLENGES, error: null }
    setChallengeState(challengeStateRef.current)
    cancelingKeysRef.current.clear()
    setCancelingKeys(new Set())
    expiredChallengeKeysRef.current.clear()
    generationRef.current += 1
    destroyActiveSdk()
    setCaptchaUiState(null)

    const poller = createManualCaptchaPoller({
      fetchChallenges: fetchManualCaptchaChallenges,
      onChallenges: (challenges) => replaceChallenges(identityKey, challenges),
      onAuthenticationFailure: () => replaceChallenges(identityKey, [], null),
      onError: () => replaceChallenges(identityKey, challengeStateRef.current.challenges, '暂时无法读取验证码任务，请稍后重试。'),
    })
    void poller.start()

    return () => {
      poller.dispose()
      mountedRef.current = false
      generationRef.current += 1
      destroyActiveSdk()
      setCaptchaUiState(null)
    }
  }, [destroyActiveSdk, identityKey, replaceChallenges, setCaptchaUiState])

  useEffect(() => {
    if (!identityKey || visibleChallenges.length === 0) return undefined
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1_000)
    return () => window.clearInterval(timer)
  }, [identityKey, visibleChallenges.length])

  useEffect(() => {
    if (!identityKey) return
    for (const challenge of visibleChallenges) {
      const key = challengeKey(challenge)
      if (remainingSeconds(challenge, now) !== 0 || expiredChallengeKeysRef.current.has(key)) continue
      expiredChallengeKeysRef.current.add(key)
      const active = activeSdkRef.current
      const ui = captchaUiRef.current
      if (active?.key === key || (ui?.key === key && ui.identityKey === identityKey)) {
        generationRef.current += 1
        destroyActiveSdk(key)
        setCaptchaUiState({
          key,
          identityKey,
          phase: 'closed',
          message: '验证码等待已到期，正在等待服务端刷新。',
        })
      }
    }
  }, [destroyActiveSdk, identityKey, now, setCaptchaUiState, visibleChallenges])

  const openCaptcha = useCallback(async (challenge: ManualCaptchaChallenge) => {
    const expectedIdentityKey = identityKey
    if (!expectedIdentityKey || !isCurrentChallenge(challenge, expectedIdentityKey)
      || remainingSeconds(challenge, Date.now()) === 0) return
    const ui = captchaUiRef.current
    if (ui && isBusyPhase(ui.phase)) return

    const key = challengeKey(challenge)
    const generation = generationRef.current + 1
    generationRef.current = generation
    let callbackHandled = false
    setCaptchaUiState({ key, identityKey: expectedIdentityKey, phase: 'loading' })

    const stillCurrent = () => generationRef.current === generation
      && isCurrentChallenge(challenge, expectedIdentityKey)
      && remainingSeconds(challenge, Date.now()) !== 0

    try {
      const instance = await createTencentCaptcha((result) => {
        if (callbackHandled || !stillCurrent()) return
        callbackHandled = true

        if (result.kind === 'closed') {
          destroyActiveSdk(key)
          generationRef.current += 1
          setCaptchaUiState({ key, identityKey: expectedIdentityKey, phase: 'closed', message: '验证码窗口已关闭，可重新打开同一验证。' })
          return
        }
        if (result.kind === 'error') {
          destroyActiveSdk(key)
          generationRef.current += 1
          setCaptchaUiState({ key, identityKey: expectedIdentityKey, phase: 'error', message: '验证码未通过；请重新打开验证。' })
          return
        }

        setCaptchaUiState({ key, identityKey: expectedIdentityKey, phase: 'submitting' })
        destroyActiveSdk(key)
        void submitManualCaptchaProof(challenge, result.proof).then(() => {
          if (!stillCurrent()) return
          const next = challengeStateRef.current.challenges.filter((row) => challengeKey(row) !== key)
          replaceChallenges(expectedIdentityKey, next)
          setCaptchaUiState(null)
        }).catch(() => {
          if (!stillCurrent()) return
          setCaptchaUiState({
            key,
            identityKey: expectedIdentityKey,
            phase: 'error',
            message: '验证码提交未确认；可重新打开验证，不会自动重试登录。',
          })
        })
      }, stillCurrent)

      if (callbackHandled) {
        try { instance.destroy?.() } catch { /* best-effort synchronous callback teardown */ }
        return
      }
      if (!stillCurrent()) {
        try { instance.destroy?.() } catch { /* best-effort stale SDK teardown */ }
        return
      }
      activeSdkRef.current = { key, generation, instance }
      setCaptchaUiState({ key, identityKey: expectedIdentityKey, phase: 'open' })
      instance.show()
    } catch {
      if (stillCurrent() && !callbackHandled) {
        generationRef.current += 1
        destroyActiveSdk(key)
        setCaptchaUiState({ key, identityKey: expectedIdentityKey, phase: 'error', message: '验证码未能打开；请重试。' })
      }
    }
  }, [destroyActiveSdk, identityKey, isCurrentChallenge, replaceChallenges, setCaptchaUiState])

  if (!identityKey || (visibleChallenges.length === 0 && !challengeState.error)) return null

  const isAdmin = user?.role === 'admin'
  const busyCaptcha = captchaUi?.identityKey === identityKey && isBusyPhase(captchaUi.phase)

  return (
    <aside className="game-login-captcha-panel" aria-label="游戏登录验证码任务">
      <header className="game-login-captcha-panel__header">
        <div>
          <strong>{isAdmin ? '待处理的游戏验证码' : '我的游戏验证码'}</strong>
          <small>{visibleChallenges.length} 个等待中的登录任务</small>
        </div>
        <span className="game-login-captcha-panel__count" aria-label={`${visibleChallenges.length} 个任务`}>
          {visibleChallenges.length}
        </span>
      </header>
      <p className="game-login-captcha-panel__notice">
        仅续交原登录请求；成功后原任务继续。不额外发起登录或采集，验证码内容不会保存。
      </p>
      {challengeState.error && <p className="game-login-captcha-panel__error" role="status">{challengeState.error}</p>}
      {visibleChallenges.length > 0 && (
        <ul className="game-login-captcha-panel__list">
          {visibleChallenges.map((challenge) => {
            const key = challengeKey(challenge)
            const remaining = remainingSeconds(challenge, now)
            const rowUi = captchaUi?.key === key && captchaUi.identityKey === identityKey ? captchaUi : null
            const canceling = cancelingKeys.has(key)
            return (
              <li key={key} className="game-login-captcha-panel__item">
                <div className="game-login-captcha-panel__summary">
                  <strong>{challenge.accountLabel}</strong>
                  <span>
                    {sourceLabel(challenge.source)} · 任务 {challenge.jobId.slice(-8)} · {
                      remaining === null ? '等待服务端确认剩余时间'
                        : remaining > 0 ? `剩余 ${remaining} 秒` : '已到期，等待服务端清理'
                    }
                  </span>
                </div>
                <div className="game-login-captcha-panel__actions">
                  <button
                    type="button"
                    className="game-login-captcha-panel__primary"
                    disabled={remaining === 0 || busyCaptcha || canceling}
                    onClick={() => void openCaptcha(challenge)}
                  >
                    {rowUi?.phase === 'loading' ? '正在打开…' : rowUi?.phase === 'submitting' ? '正在提交…' : '打开验证码'}
                  </button>
                  <button
                    type="button"
                    className="game-login-captcha-panel__secondary"
                    disabled={canceling || (rowUi?.phase === 'submitting')}
                    onClick={() => void cancelChallenge(challenge)}
                  >
                    {canceling ? '取消中…' : remaining === 0 ? '取消已到期等待' : '取消本次登录等待'}
                  </button>
                </div>
                {rowUi?.message && <small className="game-login-captcha-panel__feedback" role="status">{rowUi.message}</small>}
              </li>
            )
          })}
        </ul>
      )}
    </aside>
  )
}
