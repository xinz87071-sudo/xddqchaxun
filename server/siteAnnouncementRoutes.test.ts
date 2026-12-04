import { createServer } from 'node:http'
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { SiteAnnouncementList } from '../shared/siteAnnouncements.ts'
import { createSiteAnnouncementMiddleware } from './siteAnnouncementRoutes.ts'
import { createMiddlewareRunner } from './http/middleware.ts'
import { sendJson } from './http/response.ts'

it('publishes in order, exposes only active notices to anonymous visitors, and persists changes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'wendingtai-notices-'))
  const file = join(dir, 'announcements.json')
  const authenticate = vi.fn((req: import('node:http').IncomingMessage) => (
    req.headers.cookie === 'test=admin' ? { role: 'admin' } : { role: 'user' }
  ))
  const changed = vi.fn()
  const makeMiddleware = () => createSiteAnnouncementMiddleware({
    file, authenticate, changed,
    async writeAtomic(file, value) {
      await writeFile(`${file}.tmp`, JSON.stringify(value), 'utf8')
      await rename(`${file}.tmp`, file)
    },
  })
  let run = createMiddlewareRunner([makeMiddleware()], sendJson)
  const server = createServer((req, res) => run(req, res))
  try {
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('missing test port')
    const url = `http://127.0.0.1:${address.port}`
    const publicPath = '/api/announcements'
    const adminPath = '/api/admin/announcements'
    const admin = { cookie: 'test=admin', 'content-type': 'application/json' }
    const post = (title: string, headers = admin) => fetch(url + adminPath, {
      method: 'POST', headers, body: JSON.stringify({ title, body: '正文\n第二行' }),
    })
    const initial = await fetch(url + publicPath)
    expect(initial.headers.get('cache-control')).toBe('no-store')
    expect(await initial.json()).toEqual({ announcements: [] })
    expect(authenticate).not.toHaveBeenCalled()
    expect((await fetch(url + adminPath)).status).toBe(403)
    expect((await post('禁止发布', { ...admin, cookie: 'test=user' })).status).toBe(403)
    expect((await post(' ')).status).toBe(400)
    for (const title of ['第一条', '第二条']) expect((await post(title)).status).toBe(201)
    run = createMiddlewareRunner([makeMiddleware()], sendJson)
    const { announcements } = await (await fetch(url + publicPath)).json() as SiteAnnouncementList
    expect(announcements.map(item => item.title)).toEqual(['第一条', '第二条'])
    expect(announcements[0].body).toBe('正文\n第二行')
    const oldPath = `${adminPath}/${announcements[0].id}`
    expect((await fetch(url + oldPath, { method: 'DELETE' })).status).toBe(403)
    expect((await fetch(url + oldPath, { method: 'DELETE', headers: admin })).status).toBe(200)
    expect((await (await fetch(url + publicPath)).json() as SiteAnnouncementList).announcements).toEqual([announcements[1]])
    expect((await (await fetch(url + adminPath, { headers: admin })).json() as SiteAnnouncementList).announcements).toEqual([announcements[1]])
    expect(JSON.parse(await readFile(file, 'utf8'))).toEqual([announcements[1]])
    expect(changed).toHaveBeenCalledTimes(3)
  } finally {
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})
