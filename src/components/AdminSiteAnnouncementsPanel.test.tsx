// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { AdminSiteAnnouncementsPanel } from './AdminSiteAnnouncementsPanel'

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), delete: vi.fn() }))
vi.mock('../api/client', () => ({ api }))

it('publishes an additional announcement and withdraws only the selected announcement', async () => {
  const first = { id: 'first', title: '第一条', body: '原内容', publishedAt: '2026-12-01T02:00:00Z' }
  const second = { id: 'second', title: '第二条', body: '新内容', publishedAt: '2026-12-04T02:00:00Z' }
  api.get.mockResolvedValue({ data: { announcements: [first] } })
  api.post.mockResolvedValue({ data: { announcements: [first, second] } })
  api.delete.mockResolvedValue({ data: { announcements: [second] } })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValue(true)
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const titles = () => [...host.querySelectorAll('article h3')].map(el => el.textContent)
  try {
    await act(async () => root.render(<AdminSiteAnnouncementsPanel />))
    expect(titles()).toEqual(['第一条'])
    await act(async () => {
      for (const [tag, value] of [['input', second.title], ['textarea', second.body]] as const) {
        const control = host.querySelector(tag)!
        Object.getOwnPropertyDescriptor(Object.getPrototypeOf(control), 'value')?.set?.call(control, value)
        control.dispatchEvent(new Event('input', { bubbles: true }))
      }
    })
    await act(async () => host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(api.post).toHaveBeenCalledWith('/admin/announcements', { title: second.title, body: second.body })
    expect(titles()).toEqual(['第一条', '第二条'])
    const withdraw = host.querySelector<HTMLButtonElement>('button[aria-label="下架公告：第一条"]')!
    await act(async () => withdraw.click())
    expect(api.delete).not.toHaveBeenCalled()
    await act(async () => withdraw.click())
    expect(api.delete).toHaveBeenCalledWith('/admin/announcements/first')
    expect(titles()).toEqual(['第二条'])
  } finally {
    await act(async () => root.unmount())
    host.remove()
    confirm.mockRestore()
    vi.unstubAllGlobals()
  }
})
