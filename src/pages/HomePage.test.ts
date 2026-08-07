import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./HomePage.tsx', import.meta.url)), 'utf8')
const styles = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')

describe('HomePage data summary loading state', () => {
  it('keeps a summary slot in the document while local status is loading or unavailable', () => {
    expect(source).toContain('const [summaryLoading, setSummaryLoading] = useState(true)')
    expect(source).toContain('className="home-data-summary home-data-summary--loading"')
    expect(source).toContain("summaryLoading ? '数据摘要加载中' : '数据摘要暂不可用'")
    expect(source).toContain('home-data-summary__skeleton--updated')
  })

  it('reserves the desktop and mobile summary heights before real data arrives', () => {
    expect(styles).toContain('.home-data-summary {\n  display: flex;')
    expect(styles).toContain('min-height: 1.5rem;')
    expect(styles).toContain('min-height: 3.3rem;')
    expect(styles).toContain('background: var(--bg-s3);')
    expect(styles).toContain('.home-data-summary--loading .home-data-summary__skeleton--updated')
  })
})
