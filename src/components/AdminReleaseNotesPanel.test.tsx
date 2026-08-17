import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminReleaseNotesPanel } from './AdminReleaseNotesPanel'

describe('AdminReleaseNotesPanel', () => {
  it('renders the current version and user-readable update history', () => {
    const html = renderToStaticMarkup(<AdminReleaseNotesPanel />)
    expect(html).toContain('更新日志')
    expect(html).toContain('当前版本 0.0.5')
    expect(html).toContain('跨服账号池统一显示评级账号、登录 JSON 状态和采集操作。')
    expect(html).toContain('0.0.1')
  })
})
