import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminReleaseNotesPanel } from './AdminReleaseNotesPanel'

describe('AdminReleaseNotesPanel', () => {
  it('renders the current version and user-readable update history', () => {
    const html = renderToStaticMarkup(<AdminReleaseNotesPanel />)
    expect(html).toContain('更新日志')
    expect(html).toContain('当前版本 0.0.2')
    expect(html).toContain('九幽管理页支持当前 MuMu 登录态采集。')
    expect(html).toContain('0.0.1')
  })
})
