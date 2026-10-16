import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminSidebar } from './AdminSidebar'

const sidebarSource = fs.readFileSync(fileURLToPath(new URL('./AdminSidebar.tsx', import.meta.url)), 'utf8')

describe('AdminSidebar', () => {
  it('renders the administrator workspace navigation with an account entry', () => {
    const html = renderToStaticMarkup(
      <AdminSidebar activeSection="admin-users" onSelect={() => undefined} />,
    )

    expect(html).toContain('管理工作台')
    expect(html).toContain('账号管理')
    expect(html).toContain('妖盟管理')
    expect(html).toContain('妖盟概览')
    expect(html).toContain('跨服采集账号')
    expect(html).toContain('评级管理')
    expect(html).toContain('归墟战场管理')
    expect(html).not.toContain('跨服账号池')
    expect(html).toContain('更新日志')
    expect(html).toContain('aria-current="page"')
    expect(html).toContain('aria-label="折叠管理边栏"')
  })

  it('keeps the selected management entry visible in the mobile scroller', () => {
    expect(sidebarSource).toContain("nav.querySelector<HTMLElement>('[aria-current=\"page\"]')")
    expect(sidebarSource).toContain('activeItem.scrollIntoView({')
    expect(sidebarSource).toContain('[activeSection]')
  })
})
