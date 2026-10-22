import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { performance } from 'node:perf_hooks'

export const MANUAL_CAPTCHA_BROKER_URL_ENV = 'XDDQ_MANUAL_CAPTCHA_URL'
export const MANUAL_CAPTCHA_BROKER_TOKEN_ENV = 'XDDQ_MANUAL_CAPTCHA_TOKEN'
export const MANUAL_CAPTCHA_APP_ID = '190330050'
export const MANUAL_CAPTCHA_MAX_WAIT_SECONDS = 180

const LOOPBACK_HOST = '127.0.0.1'
const MAX_BODY_BYTES = 12 * 1024
const MAX_SESSIONS = 128
const MAX_CHALLENGES = 128
const MAX_ACCOUNT_LABEL_CHARS = 64
const MAX_SOURCE_CHARS = 80
const MAX_JOB_ID_CHARS = 128
const TOKEN_BYTES = 32
const DISALLOWED_TEXT = /[\s\p{Cc}\p{Cf}]/u
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/
const CONTROL_TEXT = /[\p{Cc}\p{Cf}]/u
const MASK_TEXT = /[*•●×…]/u

export interface ManualCaptchaUser {
  id: number
  role: string
}

export interface ManualCaptchaChallenge {
  id: string
  attemptId: string
  appid: typeof MANUAL_CAPTCHA_APP_ID
  accountLabel: string
  source: string
  jobId: string
  createdAt: string
  expiresAt: string
}

export interface ManualCaptchaProof {
  attemptId: string
  appid: typeof MANUAL_CAPTCHA_APP_ID
  ret: 0
  errorCode?: 0
  ticket: string
  randstr: string
}

export type ManualCaptchaChallengeState = 'waiting' | 'submitted' | 'cancelled' | 'expired'

export class ManualCaptchaError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'ManualCaptchaError'
    this.status = status
    this.code = code
  }
}

interface BrokerSession {
  token: string
  ownerUserId: number
  source: string
  jobId: string
  challengeIds: Set<string>
  pendingChallengeId: string | null
  closed: boolean
}

interface ChallengeRecord extends ManualCaptchaChallenge {
  sessionToken: string
  state: ManualCaptchaChallengeState
  expiresAtMonotonic: number
  proof?: ManualCaptchaProof
  proofTaken: boolean
  timer?: ReturnType<typeof setTimeout>
}

interface ChallengeRequest {
  attemptId: string
  appid: string
  accountLabel: string
  timeoutSeconds: number
}

const ERROR_MESSAGES = {
  notStarted: '人工验证码服务暂不可用',
  closed: '人工验证码会话已关闭',
  capacity: '人工验证码服务繁忙，请稍后重试',
  unauthorized: '人工验证码请求无效',
  invalidRequest: '人工验证码请求无效',
  forbidden: '无权处理此人工验证码',
  notFound: '未找到人工验证码任务',
  pending: '该登录会话已有待处理验证码',
  notWaiting: '人工验证码任务已结束或已提交',
  expired: '人工验证码已超时，请重新登录',
  proofConsumed: '验证码结果已被使用',
  requestTooLarge: '人工验证码请求无效',
  internal: '人工验证码服务暂不可用',
} as const

function error(status: number, code: string, message: string): ManualCaptchaError {
  return new ManualCaptchaError(status, code, message)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function safeUserId(user: ManualCaptchaUser): number {
  if (!Number.isSafeInteger(user?.id) || user.id <= 0) {
    throw error(401, 'authentication_required', '请登录后访问')
  }
  return user.id
}

function safeText(value: unknown, maxChars: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= maxChars
    && value.trim() === value && !CONTROL_TEXT.test(value)
}

function maskedAccountLabel(value: unknown): value is string {
  return safeText(value, MAX_ACCOUNT_LABEL_CHARS) && MASK_TEXT.test(value)
}

function parseChallengeRequest(value: unknown): ChallengeRequest {
  if (!isRecord(value)
    || !safeText(value.attemptId, 128)
    || DISALLOWED_TEXT.test(value.attemptId)
    || value.appid !== MANUAL_CAPTCHA_APP_ID
    || !maskedAccountLabel(value.accountLabel)
    || !Number.isSafeInteger(value.timeoutSeconds)
    || (value.timeoutSeconds as number) < 1
    || (value.timeoutSeconds as number) > MANUAL_CAPTCHA_MAX_WAIT_SECONDS) {
    throw error(400, 'invalid_captcha_challenge', ERROR_MESSAGES.invalidRequest)
  }
  return {
    attemptId: value.attemptId,
    appid: MANUAL_CAPTCHA_APP_ID,
    accountLabel: value.accountLabel,
    timeoutSeconds: value.timeoutSeconds as number,
  }
}

function parseProof(value: unknown, record: ChallengeRecord): ManualCaptchaProof {
  if (!isRecord(value)) throw error(400, 'invalid_captcha_proof', ERROR_MESSAGES.invalidRequest)
  const allowedKeys = new Set(['attemptId', 'appid', 'ret', 'errorCode', 'ticket', 'randstr'])
  if (Object.keys(value).some(key => !allowedKeys.has(key))) {
    throw error(400, 'invalid_captcha_proof', ERROR_MESSAGES.invalidRequest)
  }
  const { attemptId, appid, ret, errorCode, ticket, randstr } = value
  if (attemptId !== record.attemptId || appid !== MANUAL_CAPTCHA_APP_ID || ret !== 0
    || (errorCode !== undefined && errorCode !== 0)
    || typeof ticket !== 'string' || ticket.length < 1 || ticket.length > 4096
    || typeof randstr !== 'string' || randstr.length < 1 || randstr.length > 512
    || !PRINTABLE_ASCII.test(ticket) || !PRINTABLE_ASCII.test(randstr)
    || /trerror_/i.test(ticket) || /trerror_/i.test(randstr)) {
    throw error(400, 'invalid_captcha_proof', ERROR_MESSAGES.invalidRequest)
  }
  return {
    attemptId: record.attemptId,
    appid: MANUAL_CAPTCHA_APP_ID,
    ret: 0,
    ...(errorCode === 0 ? { errorCode: 0 as const } : {}),
    ticket,
    randstr,
  }
}

function respondJson(res: ServerResponse, status: number, value: unknown) {
  if (res.writableEnded || res.destroyed) return
  const body = Buffer.from(JSON.stringify(value), 'utf8')
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Content-Length', String(body.byteLength))
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.end(body)
}

function writeError(res: ServerResponse, cause: unknown) {
  if (cause instanceof ManualCaptchaError) {
    respondJson(res, cause.status, { ok: false, error: cause.code, message: cause.message })
    return
  }
  respondJson(res, 500, { ok: false, error: 'manual_captcha_unavailable', message: ERROR_MESSAGES.internal })
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const contentType = String(req.headers['content-type'] || '').split(';', 1)[0].trim().toLowerCase()
  if (contentType !== 'application/json') {
    throw error(415, 'unsupported_media_type', ERROR_MESSAGES.invalidRequest)
  }
  const contentLength = Number(req.headers['content-length'] || 0)
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
    throw error(413, 'request_too_large', ERROR_MESSAGES.requestTooLarge)
  }
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    total += bytes.byteLength
    if (total > MAX_BODY_BYTES) {
      throw error(413, 'request_too_large', ERROR_MESSAGES.requestTooLarge)
    }
    chunks.push(bytes)
  }
  try {
    return JSON.parse(Buffer.concat(chunks, total).toString('utf8')) as unknown
  } catch {
    throw error(400, 'invalid_json', ERROR_MESSAGES.invalidRequest)
  }
}

function bearerToken(req: IncomingMessage): string | null {
  const value = req.headers.authorization
  if (typeof value !== 'string') return null
  const match = value.match(/^Bearer ([A-Za-z0-9_-]{43,})$/)
  return match?.[1] || null
}

function isLoopbackPeer(req: IncomingMessage): boolean {
  const address = req.socket.remoteAddress
  return address === LOOPBACK_HOST || address === `::ffff:${LOOPBACK_HOST}`
}

function publicChallenge(record: ChallengeRecord): ManualCaptchaChallenge {
  return {
    id: record.id,
    attemptId: record.attemptId,
    appid: MANUAL_CAPTCHA_APP_ID,
    accountLabel: record.accountLabel,
    source: record.source,
    jobId: record.jobId,
    createdAt: record.createdAt,
    expiresAt: record.expiresAt,
  }
}

function validSessionInput(input: { ownerUserId: number; source: string; jobId: string }) {
  // ID zero is reserved for internal website system tasks. Public caller
  // identities remain strictly positive in safeUserId().
  return Number.isSafeInteger(input?.ownerUserId) && input.ownerUserId >= 0
    && safeText(input?.source, MAX_SOURCE_CHARS)
    && safeText(input?.jobId, MAX_JOB_ID_CHARS)
    && /^[A-Za-z0-9_-]+$/.test(input.jobId)
}

export class ManualCaptchaBroker {
  private server: Server | null = null
  private port: number | null = null
  private startPromise: Promise<void> | null = null
  private closed = false
  private readonly sessions = new Map<string, BrokerSession>()
  private readonly challenges = new Map<string, ChallengeRecord>()

  async start(): Promise<void> {
    if (this.closed) throw error(503, 'manual_captcha_broker_closed', ERROR_MESSAGES.closed)
    if (this.server?.listening && this.port !== null) return
    if (this.startPromise) return await this.startPromise

    const server = createServer((req, res) => { void this.handleRequest(req, res) })
    this.server = server
    this.startPromise = new Promise<void>((resolve, reject) => {
      const onError = () => {
        server.off('listening', onListening)
        if (this.server === server) this.server = null
        this.port = null
        this.startPromise = null
        reject(error(503, 'manual_captcha_broker_unavailable', ERROR_MESSAGES.internal))
      }
      const onListening = () => {
        server.off('error', onError)
        const address = server.address()
        if (!address || typeof address === 'string') {
          this.server = null
          this.port = null
          this.startPromise = null
          reject(error(503, 'manual_captcha_broker_unavailable', ERROR_MESSAGES.internal))
          return
        }
        this.port = address.port
        resolve()
      }
      server.once('error', onError)
      server.once('listening', onListening)
      server.listen(0, LOOPBACK_HOST)
    })
    return await this.startPromise
  }

  createSession(input: { ownerUserId: number; source: string; jobId: string }): {
    environment: NodeJS.ProcessEnv
    close(): void
  } {
    if (this.closed) throw error(503, 'manual_captcha_broker_closed', ERROR_MESSAGES.closed)
    if (!this.server?.listening || this.port === null) {
      throw error(503, 'manual_captcha_broker_not_started', ERROR_MESSAGES.notStarted)
    }
    if (!validSessionInput(input)) throw error(400, 'invalid_manual_captcha_session', ERROR_MESSAGES.invalidRequest)
    if (this.sessions.size >= MAX_SESSIONS) throw error(503, 'manual_captcha_capacity', ERROR_MESSAGES.capacity)

    const token = randomBytes(TOKEN_BYTES).toString('base64url')
    const session: BrokerSession = {
      token,
      ownerUserId: input.ownerUserId,
      source: input.source,
      jobId: input.jobId,
      challengeIds: new Set(),
      pendingChallengeId: null,
      closed: false,
    }
    this.sessions.set(token, session)
    let released = false
    return {
      environment: {
        [MANUAL_CAPTCHA_BROKER_URL_ENV]: `http://${LOOPBACK_HOST}:${this.port}`,
        [MANUAL_CAPTCHA_BROKER_TOKEN_ENV]: token,
      },
      close: () => {
        if (released) return
        released = true
        this.closeSession(session)
      },
    }
  }

  list(user: ManualCaptchaUser): ManualCaptchaChallenge[] {
    const userId = safeUserId(user)
    const isAdmin = user.role === 'admin'
    const now = performance.now()
    const result: ManualCaptchaChallenge[] = []
    for (const record of this.challenges.values()) {
      if (record.state === 'waiting' && now >= record.expiresAtMonotonic) this.expireChallenge(record)
      if (record.state !== 'waiting') continue
      const session = this.sessions.get(record.sessionToken)
      if (!session || session.closed) continue
      if (isAdmin || (session.ownerUserId > 0 && session.ownerUserId === userId)) result.push(publicChallenge(record))
    }
    return result.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
  }

  submit(id: string, user: ManualCaptchaUser, input: unknown): void {
    safeUserId(user)
    const record = this.requireChallenge(id)
    this.assertCanManage(record, user)
    this.refreshExpiry(record)
    if (record.state === 'expired') throw error(410, 'manual_captcha_expired', ERROR_MESSAGES.expired)
    if (record.state !== 'waiting') throw error(409, 'manual_captcha_not_waiting', ERROR_MESSAGES.notWaiting)
    const proof = parseProof(input, record)
    record.proof = proof
    record.state = 'submitted'
  }

  cancel(id: string, user: ManualCaptchaUser): void {
    safeUserId(user)
    const record = this.requireChallenge(id)
    this.assertCanManage(record, user)
    this.refreshExpiry(record)
    if (record.state === 'cancelled') return
    if (record.state === 'expired') throw error(410, 'manual_captcha_expired', ERROR_MESSAGES.expired)
    if (record.proofTaken) throw error(409, 'manual_captcha_proof_consumed', ERROR_MESSAGES.proofConsumed)
    this.cancelChallenge(record)
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    for (const session of [...this.sessions.values()]) this.closeSession(session)
    const server = this.server
    this.server = null
    this.port = null
    this.startPromise = null
    if (!server?.listening) return
    await new Promise<void>((resolve) => {
      server.close(() => resolve())
      server.closeAllConnections()
    })
  }

  private closeSession(session: BrokerSession) {
    if (session.closed) return
    session.closed = true
    this.sessions.delete(session.token)
    for (const id of session.challengeIds) {
      const record = this.challenges.get(id)
      if (record?.timer) clearTimeout(record.timer)
      if (record) record.proof = undefined
      this.challenges.delete(id)
    }
    session.challengeIds.clear()
    session.pendingChallengeId = null
  }

  private closeChallenge(record: ChallengeRecord) {
    if (record.timer) clearTimeout(record.timer)
    record.timer = undefined
    record.proof = undefined
    const session = this.sessions.get(record.sessionToken)
    if (session?.pendingChallengeId === record.id) session.pendingChallengeId = null
  }

  private expireChallenge(record: ChallengeRecord) {
    if (record.state !== 'waiting' && !(record.state === 'submitted' && !record.proofTaken)) return
    record.state = 'expired'
    this.closeChallenge(record)
  }

  private cancelChallenge(record: ChallengeRecord) {
    record.state = 'cancelled'
    this.closeChallenge(record)
  }

  private refreshExpiry(record: ChallengeRecord) {
    if (performance.now() >= record.expiresAtMonotonic) this.expireChallenge(record)
  }

  private pruneTerminalChallenges() {
    if (this.challenges.size < MAX_CHALLENGES) return
    for (const [id, record] of this.challenges) {
      if (record.state === 'waiting' || (record.state === 'submitted' && !record.proofTaken)) continue
      if (record.timer) clearTimeout(record.timer)
      this.challenges.delete(id)
      this.sessions.get(record.sessionToken)?.challengeIds.delete(id)
      if (this.challenges.size < MAX_CHALLENGES) return
    }
  }

  private requireChallenge(id: string): ChallengeRecord {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id)) {
      throw error(404, 'manual_captcha_not_found', ERROR_MESSAGES.notFound)
    }
    const record = this.challenges.get(id)
    if (!record) throw error(404, 'manual_captcha_not_found', ERROR_MESSAGES.notFound)
    return record
  }

  private assertCanManage(record: ChallengeRecord, user: ManualCaptchaUser) {
    const session = this.sessions.get(record.sessionToken)
    if (!session || session.closed) throw error(404, 'manual_captcha_not_found', ERROR_MESSAGES.notFound)
    if (user.role !== 'admin' && (session.ownerUserId === 0 || session.ownerUserId !== user.id)) {
      throw error(403, 'manual_captcha_forbidden', ERROR_MESSAGES.forbidden)
    }
  }

  private assertSessionCanAccess(record: ChallengeRecord, session: BrokerSession) {
    if (record.sessionToken !== session.token) throw error(404, 'manual_captcha_not_found', ERROR_MESSAGES.notFound)
    if (session.closed || this.sessions.get(session.token) !== session) {
      throw error(401, 'manual_captcha_session_invalid', ERROR_MESSAGES.unauthorized)
    }
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse) {
    try {
      if (!isLoopbackPeer(req)) throw error(403, 'manual_captcha_loopback_only', ERROR_MESSAGES.unauthorized)
      if (typeof req.headers.origin === 'string' || req.headers.origin !== undefined) {
        throw error(403, 'manual_captcha_origin_forbidden', ERROR_MESSAGES.unauthorized)
      }
      const expectedHost = this.port === null ? '' : `${LOOPBACK_HOST}:${this.port}`
      if (typeof req.headers.host !== 'string' || req.headers.host !== expectedHost) {
        throw error(403, 'manual_captcha_host_forbidden', ERROR_MESSAGES.unauthorized)
      }
      const token = bearerToken(req)
      if (!token) throw error(401, 'manual_captcha_session_invalid', ERROR_MESSAGES.unauthorized)
      const session = this.sessions.get(token)
      if (!session || session.closed) throw error(401, 'manual_captcha_session_invalid', ERROR_MESSAGES.unauthorized)

      const url = new URL(req.url || '/', `http://${expectedHost}`)
      if (url.search || url.hash) throw error(404, 'manual_captcha_route_not_found', ERROR_MESSAGES.notFound)
      if (req.method === 'POST' && url.pathname === '/challenge') {
        const challengeInput = parseChallengeRequest(await readJsonBody(req))
        if (session.pendingChallengeId) {
          const pending = this.challenges.get(session.pendingChallengeId)
          if (pending) this.refreshExpiry(pending)
          if (pending && (pending.state === 'waiting' || (pending.state === 'submitted' && !pending.proofTaken))) {
            throw error(409, 'manual_captcha_already_pending', ERROR_MESSAGES.pending)
          }
          session.pendingChallengeId = null
        }
        this.pruneTerminalChallenges()
        if (this.challenges.size >= MAX_CHALLENGES) throw error(503, 'manual_captcha_capacity', ERROR_MESSAGES.capacity)
        const now = Date.now()
        const id = randomUUID()
        const timeoutMs = challengeInput.timeoutSeconds * 1000
        const record: ChallengeRecord = {
          id,
          attemptId: challengeInput.attemptId,
          appid: MANUAL_CAPTCHA_APP_ID,
          accountLabel: challengeInput.accountLabel,
          source: session.source,
          jobId: session.jobId,
          createdAt: new Date(now).toISOString(),
          expiresAt: new Date(now + timeoutMs).toISOString(),
          sessionToken: session.token,
          state: 'waiting',
          expiresAtMonotonic: performance.now() + timeoutMs,
          proofTaken: false,
        }
        record.timer = setTimeout(() => this.expireChallenge(record), timeoutMs)
        record.timer.unref?.()
        this.challenges.set(id, record)
        session.challengeIds.add(id)
        session.pendingChallengeId = id
        respondJson(res, 201, publicChallenge(record))
        return
      }

      const challengeMatch = url.pathname.match(/^\/challenge\/([0-9a-f-]{36})$/i)
      if (challengeMatch && (req.method === 'GET' || req.method === 'DELETE')) {
        const record = this.requireChallenge(challengeMatch[1])
        this.assertSessionCanAccess(record, session)
        if (req.method === 'DELETE') {
          if (record.state === 'waiting' || (record.state === 'submitted' && !record.proofTaken)) {
            this.cancelChallenge(record)
          }
          respondJson(res, 200, { state: record.state })
          return
        }
        this.refreshExpiry(record)
        if (record.state === 'submitted' && record.proof && !record.proofTaken) {
          const proof = record.proof
          record.proof = undefined
          record.proofTaken = true
          const currentSession = this.sessions.get(record.sessionToken)
          if (currentSession?.pendingChallengeId === record.id) currentSession.pendingChallengeId = null
          respondJson(res, 200, { state: 'submitted', proof })
          return
        }
        respondJson(res, 200, { state: record.state })
        return
      }
      throw error(404, 'manual_captcha_route_not_found', ERROR_MESSAGES.notFound)
    } catch (cause) {
      writeError(res, cause)
    }
  }
}
