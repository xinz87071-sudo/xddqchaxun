import { useEffect, useRef, useState } from 'react'
import type { SiteAnnouncement, SiteAnnouncementList } from '../../shared/siteAnnouncements'
import './SiteAnnouncements.css'

const STORAGE_KEY = 'wendingtai:read-announcements:v1'
const dateFormat = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short' })

function readIds(): Set<string> {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')
    if (Array.isArray(value)) return new Set(value.filter((id): id is string => typeof id === 'string'))
  } catch { /* Storage may be blocked or cleared. */ }
  return new Set()
}

export function AnnouncementEntries({ announcements }: { announcements: SiteAnnouncement[] }) {
  return announcements.map(item => (
    <article className="site-announcement-entry" key={item.id}>
      <h3>{item.title}</h3>
      <time dateTime={item.publishedAt}>{dateFormat.format(new Date(item.publishedAt))}</time>
      <p>{item.body}</p>
    </article>
  ))
}

export function SiteAnnouncements() {
  const [displayed, setDisplayed] = useState<SiteAnnouncement[]>([])
  const dialog = useRef<HTMLDialogElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    const controller = new AbortController()
    void (async () => {
      try {
        const response = await fetch('/api/announcements', { credentials: 'omit', signal: controller.signal })
        if (!response.ok) return
        const { announcements } = await response.json() as SiteAnnouncementList
        if (controller.signal.aborted || !Array.isArray(announcements)) return
        const read = readIds()
        if (announcements.some(item => !read.has(item.id))) setDisplayed(announcements)
      } catch { /* Announcements never block entry into the site. */ }
    })()
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (displayed.length && dialog.current && !dialog.current.open) {
      dialog.current.showModal()
      heading.current?.focus()
    }
  }, [displayed])

  function dismiss(markRead: boolean) {
    if (markRead) {
      try {
        const read = readIds()
        for (const item of displayed) read.add(item.id)
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...read]))
      } catch { /* Dismiss is still available when storage is blocked. */ }
    }
    setDisplayed([])
  }

  if (!displayed.length) return null
  return (
    <dialog className="site-announcement-dialog" ref={dialog} aria-labelledby="site-announcement-heading"
      onCancel={event => { event.preventDefault(); dismiss(false) }}>
      <div className="site-announcement-layout">
        <header>
          <h2 ref={heading} tabIndex={-1} id="site-announcement-heading">网站公告</h2>
          {displayed.length > 1 && <small>共 {displayed.length} 条 · 从旧到新</small>}
        </header>
        <div className="site-announcement-scroll" tabIndex={0} role="region" aria-label="公告正文">
          <AnnouncementEntries announcements={displayed} />
        </div>
        <footer><button type="button" className="btn" onClick={() => dismiss(true)}>我知道了</button></footer>
      </div>
    </dialog>
  )
}
