import fs from 'node:fs'
import path from 'node:path'

export interface AuditEntry {
  event: string
  success: boolean
  requestId?: string
  ip?: string
  route?: string
  userId?: number
  username?: string
  role?: string
  detail?: Record<string, unknown>
}

const SENSITIVE_KEY = /(password|token|cookie|authorization|secret|credential)/i

function safeValue(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[truncated]'
  if (typeof value === 'string') return value.slice(0, 300)
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return value
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => safeValue(item, depth + 1))
  if (typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>)
      .filter(([key]) => !SENSITIVE_KEY.test(key))
      .slice(0, 30)
      .map(([key, item]) => [key, safeValue(item, depth + 1)]))
  }
  return String(value).slice(0, 300)
}

export class AuditLogger {
  private readonly root: string
  private readonly retentionDays: number
  private lastCleanupDay = ''

  constructor(root: string, retentionDays = 90) {
    this.root = root
    this.retentionDays = Math.max(7, Math.min(3650, retentionDays))
  }

  log(entry: AuditEntry) {
    try {
      const now = new Date()
      const day = now.toISOString().slice(0, 10)
      fs.mkdirSync(this.root, { recursive: true })
      const line = JSON.stringify({
        timestamp: now.toISOString(),
        ...entry,
        detail: safeValue(entry.detail || {}),
      })
      fs.appendFileSync(path.join(this.root, `security-audit-${day}.jsonl`), `${line}\n`, {
        encoding: 'utf8',
        mode: 0o600,
      })
      if (this.lastCleanupDay !== day) {
        this.lastCleanupDay = day
        this.cleanup(now)
      }
    } catch (error) {
      console.error('[security-audit]', error)
    }
  }

  private cleanup(now: Date) {
    const cutoff = now.getTime() - this.retentionDays * 86_400_000
    for (const file of fs.readdirSync(this.root)) {
      const match = file.match(/^security-audit-(\d{4}-\d{2}-\d{2})\.jsonl$/)
      if (match && new Date(`${match[1]}T00:00:00Z`).getTime() < cutoff) {
        fs.rmSync(path.join(this.root, file), { force: true })
      }
    }
  }

  status() {
    if (!fs.existsSync(this.root)) return { directory: this.root, files: 0, latest: null }
    const files = fs.readdirSync(this.root)
      .filter((file) => /^security-audit-\d{4}-\d{2}-\d{2}\.jsonl$/.test(file))
      .sort()
    return { directory: this.root, files: files.length, latest: files.at(-1) || null }
  }
}

interface AlertSnapshot {
  counters: Record<string, number>
  lastAlertAt: string | null
  webhookConfigured: boolean
}

export class SecurityMonitor {
  private readonly webhookUrl: string
  private readonly counters = new Map<string, number>()
  private readonly cooldowns = new Map<string, number>()
  private readonly failedLoginTimes: number[] = []
  private lastAlertAt: string | null = null

  constructor(webhookUrl = '') {
    this.webhookUrl = webhookUrl.trim()
  }

  record(event: 'login_failed' | 'rate_limited' | 'server_error', detail: Record<string, unknown>) {
    this.counters.set(event, (this.counters.get(event) || 0) + 1)
    const now = Date.now()
    if (event === 'login_failed') {
      this.failedLoginTimes.push(now)
      while (this.failedLoginTimes[0] && this.failedLoginTimes[0] < now - 600_000) {
        this.failedLoginTimes.shift()
      }
      if (this.failedLoginTimes.length >= 5) this.notify('repeated_login_failures', detail, now)
    } else {
      this.notify(event, detail, now)
    }
  }

  private notify(type: string, detail: Record<string, unknown>, now: number) {
    if (!this.webhookUrl) return
    const last = this.cooldowns.get(type) || 0
    if (last > now - 300_000) return
    this.cooldowns.set(type, now)
    this.lastAlertAt = new Date(now).toISOString()
    void fetch(this.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ service: 'wendingtai', type, timestamp: this.lastAlertAt, detail: safeValue(detail) }),
      signal: AbortSignal.timeout(5_000),
    }).catch((error) => console.error('[security-alert]', error))
  }

  status(): AlertSnapshot {
    return {
      counters: Object.fromEntries(this.counters),
      lastAlertAt: this.lastAlertAt,
      webhookConfigured: Boolean(this.webhookUrl),
    }
  }
}

