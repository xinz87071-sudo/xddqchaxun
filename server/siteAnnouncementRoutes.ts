import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { ANNOUNCEMENT_BODY_LIMIT, ANNOUNCEMENT_TITLE_LIMIT, type SiteAnnouncement } from '../shared/siteAnnouncements.ts'
import type { HttpMiddleware } from './http/middleware.ts'
import { sendJson } from './http/response.ts'
import { parseJsonBody, readLimitedBody, RequestSecurityError } from './security.ts'

const PUBLIC_PATH = '/api/announcements'
const ADMIN_PATH = '/api/admin/announcements'
const WITHDRAW_PATH = /^\/api\/admin\/announcements\/([0-9a-f-]{36})$/
const MAX_ACTIVE_ANNOUNCEMENTS = 50

type Actor = { role: string; id?: number; username?: string }
interface Options {
  file: string
  authenticate: (request: IncomingMessage) => Actor | null
  writeAtomic: (file: string, announcements: SiteAnnouncement[]) => Promise<void>
  changed: (request: IncomingMessage, actor: Actor, action: 'publish' | 'withdraw', id: string) => void
}

export function createSiteAnnouncementMiddleware(options: Options): HttpMiddleware {
  async function read(): Promise<SiteAnnouncement[]> {
    try {
      const value: unknown = JSON.parse(await readFile(options.file, 'utf8'))
      if (!Array.isArray(value)) throw new Error('Invalid site announcement store')
      return value
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  // Serialize read-modify-write within the app. Readers always see a whole file.
  let pending = Promise.resolve()
  function mutate<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(operation)
    pending = result.then(() => undefined, () => undefined)
    return result
  }

  return async (req, res, next) => {
    const pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    const publicRead = pathname === PUBLIC_PATH
    const adminList = pathname === ADMIN_PATH
    const withdraw = pathname.match(WITHDRAW_PATH)
    if (!publicRead && !adminList && !withdraw) return next()

    try {
      const method = req.method || 'GET'
      const allowed = publicRead ? ['GET'] : adminList ? ['GET', 'POST'] : ['DELETE']
      if (!allowed.includes(method)) {
        res.setHeader('Allow', allowed.join(', '))
        return sendJson(res, 405, { error: 'method_not_allowed', message: '不支持该请求方式' })
      }
      if (publicRead) return sendJson(res, 200, { announcements: await read() })

      const actor = options.authenticate(req)
      if (actor?.role !== 'admin') {
        return sendJson(res, 403, { error: 'admin_required', message: '需要管理员权限' })
      }
      if (method === 'GET') return sendJson(res, 200, { announcements: await read() })

      if (withdraw) {
        const id = withdraw[1]
        const announcements = await mutate(async () => {
          const current = await read()
          const next = current.filter(item => item.id !== id)
          if (next.length === current.length) throw new RequestSecurityError(404, 'announcement_not_found', '该公告已下架或不存在')
          await options.writeAtomic(options.file, next)
          return next
        })
        options.changed(req, actor, 'withdraw', id)
        return sendJson(res, 200, { announcements })
      }

      const input = parseJsonBody(await readLimitedBody(req, 64 * 1024))
      const title = typeof input.title === 'string' ? input.title.trim() : ''
      const body = typeof input.body === 'string' ? input.body.trim() : ''
      if (!title || !body || title.length > ANNOUNCEMENT_TITLE_LIMIT || body.length > ANNOUNCEMENT_BODY_LIMIT) {
        return sendJson(res, 400, { error: 'invalid_announcement', message: `请填写标题和正文（标题最多 ${ANNOUNCEMENT_TITLE_LIMIT} 字，正文最多 ${ANNOUNCEMENT_BODY_LIMIT} 字）` })
      }
      const id = randomUUID()
      const announcements = await mutate(async () => {
        const current = await read()
        if (current.length >= MAX_ACTIVE_ANNOUNCEMENTS) {
          throw new RequestSecurityError(409, 'announcement_limit', `同时最多发布 ${MAX_ACTIVE_ANNOUNCEMENTS} 条公告，请先下架旧公告`)
        }
        const next = [...current, { id, title, body, publishedAt: new Date().toISOString() }]
        await options.writeAtomic(options.file, next)
        return next
      })
      options.changed(req, actor, 'publish', id)
      return sendJson(res, 201, { announcements })
    } catch (error) {
      if (error instanceof RequestSecurityError) {
        return sendJson(res, error.status, { error: error.code, message: error.message })
      }
      console.error('[site-announcements]', error)
      return sendJson(res, 503, { error: 'announcements_unavailable', message: '公告暂时不可用，请稍后重试' })
    }
  }
}
