import { useEffect, useState, type FormEvent } from 'react'
import { ANNOUNCEMENT_BODY_LIMIT, ANNOUNCEMENT_TITLE_LIMIT, type SiteAnnouncement, type SiteAnnouncementList } from '../../shared/siteAnnouncements'
import { api } from '../api/client'
import { AnnouncementEntries } from './SiteAnnouncements'

const path = '/admin/announcements'

function errorMessage(reason: unknown, fallback: string) {
  return (reason as { response?: { data?: { message?: string } } })?.response?.data?.message || fallback
}

export function AdminSiteAnnouncementsPanel() {
  const [announcements, setAnnouncements] = useState<SiteAnnouncement[]>([])
  const [title, setTitle] = useState('')
  const [body, setBody] = useState('')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [loadAttempt, setLoadAttempt] = useState(0)
  const [loaded, setLoaded] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    void api.get<SiteAnnouncementList>(path, { signal: controller.signal }).then(({ data }) => {
      if (controller.signal.aborted) return
      setAnnouncements(data.announcements)
      setLoaded(true)
    }).catch(reason => {
      if (!controller.signal.aborted) setError(errorMessage(reason, '无法读取公告，请重试'))
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [loadAttempt])

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !loaded || !title.trim() || !body.trim()) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const { data } = await api.post<SiteAnnouncementList>(path, { title: title.trim(), body: body.trim() })
      setAnnouncements(data.announcements)
      setTitle('')
      setBody('')
      setMessage('公告已发布')
    } catch (reason) {
      setError(errorMessage(reason, '发布失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  async function withdraw(item: SiteAnnouncement) {
    if (busy || !window.confirm(`下架「${item.title}」？访客将不再看到这条公告。`)) return
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const { data } = await api.delete<SiteAnnouncementList>(`${path}/${encodeURIComponent(item.id)}`)
      setAnnouncements(data.announcements)
      setMessage('公告已下架')
    } catch (reason) {
      setError(errorMessage(reason, '下架失败，请重试'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="section" aria-labelledby="admin-site-announcement-title">
      <h2 id="admin-site-announcement-title">网站公告</h2>
      <p>公告发布后，未读访客打开网站时会看到弹窗。多条公告按发布顺序从旧到新显示。</p>
      {error && <p role="alert">{error}</p>}
      {message && <p role="status">{message}</p>}
      {loading && <p role="status">正在读取公告…</p>}
      {!loading && !loaded && <button type="button" className="btn btn-ghost" onClick={() => {
        setError('')
        setLoading(true)
        setLoadAttempt(attempt => attempt + 1)
      }}>重试</button>}
      {loaded && <>
        <form className="site-announcement-admin-form" onSubmit={event => void publish(event)}>
          <label>标题<input required maxLength={ANNOUNCEMENT_TITLE_LIMIT} value={title} disabled={busy} onChange={event => setTitle(event.target.value)} /></label>
          <label>正文<textarea required rows={5} maxLength={ANNOUNCEMENT_BODY_LIMIT} value={body} disabled={busy} onChange={event => setBody(event.target.value)} /></label>
          <button className="btn" type="submit" disabled={busy || !title.trim() || !body.trim()}>发布公告</button>
        </form>
        <h3>已发布公告（{announcements.length} 条）</h3>
        {announcements.length === 0 && <p>暂无已发布公告。</p>}
        <div className="site-announcement-admin-list">
          {announcements.map(item => <div key={item.id}>
            <AnnouncementEntries announcements={[item]} />
            <button className="btn btn-ghost" type="button" aria-label={`下架公告：${item.title}`} disabled={busy} onClick={() => void withdraw(item)}>下架</button>
          </div>)}
        </div>
      </>}
    </section>
  )
}
