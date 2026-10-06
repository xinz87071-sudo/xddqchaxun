import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./HomePage.tsx', import.meta.url)), 'utf8')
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
    expect(source).toContain('className="btn btn-ghost" onClick={() => setDiscoveryOpen(true)}')
    expect(source).toContain('>\n              添加妖盟\n            </button>')
    expect(source).toContain('context="home"')
    expect(source).not.toContain('to="/register"')
    expect(source).toContain('onRestart={onHomeRestart}')
  })

  it('refreshes both homepage local data surfaces and keeps a retryable add-success notice', () => {
    expect(source).toContain('fetchLocalStatus()')
    expect(source).toContain("fetchLocalRankings({ board: 'alliance_power' })")
    expect(source).toContain("setSummaryNotice('妖盟已添加')")
    expect(source).toContain('妖盟已添加，页面更新失败，请重试')
    expect(source).toContain('重试刷新')
    expect(source).toContain('summaryRequestId.current')
  })
})
