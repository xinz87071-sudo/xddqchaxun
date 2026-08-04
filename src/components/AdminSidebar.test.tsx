import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminSidebar } from './AdminSidebar'

describe('AdminSidebar', () => {
  it('renders the administrator workspace navigation with an account entry', () => {
    const html = renderToStaticMarkup(
      <AdminSidebar activeSection="admin-users" onSelect={() => undefined} />,
    )

    expect(html).toContain('管理工作台')
    expect(html).toContain('账号管理')
    expect(html).toContain('aria-current="page"')
    expect(html).toContain('aria-label="折叠管理边栏"')
  })
})
