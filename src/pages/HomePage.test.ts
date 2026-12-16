import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./HomePage.tsx', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')
const styles = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8').replace(/\r\n/g, '\n')

describe('HomePage data summary loading state', () => {
  it('keeps a summary slot in the document while local status is loading or unavailable', () => {
    expect(source).toContain('const [summaryLoading, setSummaryLoading] = useState(true)')
    expect(source).toContain('className="home-data-summary home-data-summary--loading"')
    expect(source).toContain("summaryLoading ? '数据摘要加载中' : '数据摘要暂不可用'")
    expect(source).toContain('home-data-summary__skeleton--updated')
  })

  it('shows the filing number on its own footer line without the old tool-site wording', () => {
    expect(source).toContain('<div className="home-foot-copy">© 2026 寻道战力查询</div>')
    expect(source).toContain('<div className="home-foot-record">粤ICP备2026118072号</div>')
    expect(source).not.toContain('游戏爱好者自建工具站')
  })

  it('reserves the desktop and mobile summary heights before real data arrives', () => {
    expect(styles).toContain('.home-data-summary {\n  display: flex;')
    expect(styles).toContain('min-height: 1.5rem;')
    expect(styles).toContain('min-height: 3.3rem;')
    expect(styles).toContain('background: var(--bg-s3);')
    expect(styles).toContain('.home-data-summary--loading .home-data-summary__skeleton--updated')
  })
})

describe('HomePage alliance discovery entry', () => {
  it('keeps the add-alliance action outside authentication and membership gates', () => {
    expect(source).toContain("action: 'add-guild'")
    expect(source).toContain('data-feature-action={f.action}')
    expect(source).toContain("if (feature.action === 'add-guild')")
    expect(source).toContain('context="home"')
    expect(source).not.toContain('to="/register"')
    expect(source).toContain('onRestart={onHomeRestart}')
  })

  it('refreshes both homepage local data surfaces and keeps a retryable add-success notice', () => {
    expect(source).toContain('fetchHomeSummary()')
    expect(source).toContain('Promise.all([statusRequest, rankingRequest])')
    expect(source).toContain("fetchLocalRankings({ board: 'alliance_power', preview: true })")
    expect(source).toContain('const statusRequest = fetchHomeSummary()')
    expect(source).toContain('const rankingRequest = fetchLocalRankings')
    expect(source).toContain('setRankingLoading(false)')
    expect(source).toContain("setSummaryNotice(succeeded ? '妖盟已添加' : '妖盟已添加，页面更新失败，请重试')")
    expect(source).toContain('妖盟已添加，页面更新失败，请重试')
    expect(source).toContain('重试刷新')
    expect(source).toContain('summaryRequestId.current')
  })
})

describe('HomePage membership entry behavior', () => {
  it('renders every feature for ordinary users and delegates membership cards to the shared dialog', () => {
    expect(source).toContain("const [membershipOpen, setMembershipOpen] = useState(false)")
    expect(source).toContain('data-requires-membership={f.premiumOnly || undefined}')
    expect(source).toContain('setMembershipOpen(true)')
    expect(source).toContain('<MembershipDialog')
    expect(source).toContain('active={premiumAllowed}')
    expect(source).toContain('onClose={() => setMembershipOpen(false)}')
    expect(source).not.toContain('FEATURES.filter((f) => !f.premiumOnly || premiumAllowed)')
  })
})

describe('HomePage guest search behavior', () => {
  it('opens the shared membership dialog instead of navigating for guests', () => {
    expect(source).toContain("if (!dataAccess) {\n      setMembershipOpen(true)\n      return\n    }")
  })
})

describe('HomePage feature card alignment', () => {
  it('centers the title and short description inside each grid card', () => {
    expect(styles).toContain('  text-align: center;\n  font: inherit;\n  cursor: pointer;')
    expect(styles).toContain('.feature-card > div {\n  width: 100%;')
  })
})

describe('HomePage hero search alignment', () => {
  it('centers the hero content and gives the search action a stable touch target', () => {
    expect(styles).toContain('.hero-inner {\n  position: relative;')
    expect(styles).toContain('  margin: 0 auto;\n  text-align: center;')
    expect(styles).toContain('  margin: 0 auto 1.15rem;\n  max-width: 520px;')
    expect(styles).toContain('  min-width: 5.5rem;\n  min-height: 3.25rem;')
    expect(styles).toContain('  background: var(--primary);')
  })
})

describe('HomePage site name typography', () => {
  it('uses the bundled display font only for the site name', () => {
    expect(styles).toContain(".hero-site-name {\n  margin: 0 0 1.2rem;\n  font-family: 'STXingkai'")
    expect(styles).toContain('  font-weight: 400;\n  letter-spacing: 0.12em;\n  line-height: 1.08;')
  })
})

describe('HomePage search control theme', () => {
  it('uses a neutral input border and the same teal action color in both themes', () => {
    expect(styles).toContain('  border: 1px solid var(--border);\n  background: rgba(10, 12, 18, 0.72);')
    expect(styles).toContain("html[data-theme='light'] .hero-search input {\n  color: var(--fg);\n  border-color: var(--border);")
    expect(styles).toContain('  background: #246b63;')
    expect(styles).toContain("html[data-theme='light'] .hero-search-btn {\n  color: #ffffff;\n  background: #246b63;")
  })
})

describe('HomePage recent search shortcuts', () => {
  it('keeps up to three local recent searches with remove and clear actions', () => {
    expect(source).toContain("const RECENT_SEARCHES_KEY = 'wendingtai.home.recent-searches'")
    expect(source).toContain('localStorage.getItem(RECENT_SEARCHES_KEY)')
    expect(source).toContain('setItem(RECENT_SEARCHES_KEY')
    expect(source).toContain('hero-recent-searches')
    expect(source).toContain('删除最近搜索')
    expect(source).toContain('清空')
    expect(styles).toContain('.hero-recent-searches {')
    expect(styles).toContain('.hero-recent-item {')
  })

  it('lets the hero size itself instead of reserving a large empty panel', () => {
    expect(styles).toContain('.hero {\n  position: relative;')
    expect(styles).toContain('  min-height: 0;')
    expect(styles).toContain('.hero-xian {\n  min-height: 0;')
  })

  it('anchors the recent label left and clear action right', () => {
    expect(styles).toContain('  grid-template-columns: auto minmax(0, 1fr) auto;')
    expect(styles).toContain('.hero-recent-label {')
    expect(styles).toContain('  justify-self: start;')
    expect(styles).toContain('.hero-recent-clear {')
    expect(styles).toContain('  justify-self: end;')
  })
})

describe('HomePage hero simplification', () => {
  it('removes the shortcut button row and the large hero card frame', () => {
    expect(source).not.toContain('className="hero-cta')
    expect(source).not.toContain('<HeroBackdrop />')
    expect(source).not.toContain('className="hero-badge')
    expect(source).not.toContain('className="hero-lead')
    expect(source).not.toContain('className="hero-title-sub')
    expect(source).toContain('className="hero-site-name')
    expect(styles).toContain('.hero {\n  position: relative;\n  border: 0;')
  })
})
