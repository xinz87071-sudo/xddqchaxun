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

function homeMarkup(role: string | null) {
  auth.role = role
  return renderToStaticMarkup(<BrowserRouter ssrPath="/"><HomePage /></BrowserRouter>)
}

const FEATURE_TITLES = ['跨服列表', '仙盟问鼎', '以名探道', '本盟数据', '九幽战场', '账号绑定', '属性对比', '添加妖盟', '妖盟趋势']

describe('home entry cards', () => {
  it.each(['member', 'admin', 'user', null])('shows the complete nine-card grid for %s', (role) => {
    const html = featureCards(role)
    expect(html).not.toContain('feature-icon')
    expect(html.match(/class="feature-card /g)).toHaveLength(9)
    expect(html).not.toContain('feature-arrow')
    for (const title of FEATURE_TITLES) expect(html).toContain(`<div class="feature-title">${title}</div>`)
    for (const desc of ['合区范围与妖盟', '战力与属性榜单', '妖盟、道友、区服', '成员战力与属性', '分组与晋级状态', '绑定网站账号', '玩家属性对比', '提交妖盟快照', '成员变化趋势']) {
      expect(html).toContain(`<div class="feature-desc">${desc}</div>`)
    }
  })
  it('marks only membership-protected destinations and keeps add-alliance as an action card', () => {
    const html = featureCards('user')
    expect(html.match(/data-requires-membership="true"/g)).toHaveLength(5)
    expect(html).toContain('data-feature-action="add-guild"')
    expect(html).not.toContain('href="/cross-servers"')
    expect(html).not.toContain('href="/search"')
  })
})

describe('home guest search entry', () => {
  it.each([null, 'user'])('keeps the hero search form visible for %s', (role) => {
    expect(homeMarkup(role)).toContain('class="hero-search anim-fade-up delay-4"')
  })
})
