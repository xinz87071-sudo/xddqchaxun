import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminReleaseNotesPanel } from './AdminReleaseNotesPanel'

describe('AdminReleaseNotesPanel', () => {
  it('renders the current version and user-readable update history', () => {
    const html = renderToStaticMarkup(<AdminReleaseNotesPanel />)
    expect(html).toContain('更新日志')
    expect(html).toContain('当前版本 0.0.3')
    expect(html).toContain('管理员可单个或批量维护妖盟成员人工评级。')
    expect(html).toContain('0.0.1')
  })
})
