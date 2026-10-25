import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { BrowserRouter } from '../router'

const auth = vi.hoisted(() => ({ role: 'member' as string | null }))
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ user: auth.role ? {
  id: 1, role: auth.role, alliance_id: 0, role_name: '测试道友', alliance_name: '',
} : null }) }))
import { HomePage } from './HomePage'

function featureCards(role: string | null) {
  auth.role = role
  const html = renderToStaticMarkup(<BrowserRouter ssrPath="/"><HomePage /></BrowserRouter>)
  return html.match(/<section class="feature-grid">([\s\S]*?)<\/section>/)![1]
}

describe('home entry cards without decorative yellow badges', () => {
  it.each(['member', 'admin'])('keeps all four entry cards, titles, descriptions, arrows and routes for %s', (role) => {
    const html = featureCards(role)
    expect(html).not.toContain('feature-icon')
    expect(html.match(/class="feature-card /g)).toHaveLength(4)
    expect(html.match(/class="feature-arrow"/g)).toHaveLength(4)
    for (const path of ['/cross-servers', '/rankings', '/search', '/guild/self']) expect(html).toContain(`href="${path}"`)
    for (const title of ['跨服列表', '仙盟问鼎', '以名探道', '本盟数据']) expect(html).toContain(`<div class="feature-title">${title}</div>`)
    expect(html).toContain('每个合区从哪山到哪山，下属妖盟一览')
    expect(html).toContain('战力 · 等级 · 增减五维榜')
    expect(html).toContain('妖盟 / 道友 / 区服瞬寻')
    expect(html).toContain('成员战力与六维属性')
  })
  it('preserves the existing public/non-member card visibility', () => {
    for (const role of [null, 'user']) {
      const html = featureCards(role)
      expect(html.match(/class="feature-card /g)).toHaveLength(2)
      expect(html).not.toContain('feature-icon')
      expect(html).not.toContain('href="/cross-servers"'); expect(html).not.toContain('href="/search"')
      expect(html).toContain('href="/rankings"'); expect(html).toContain('href="/guild/self"')
    }
  })
})
