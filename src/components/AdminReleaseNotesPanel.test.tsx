import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminReleaseNotesPanel } from './AdminReleaseNotesPanel'

describe('AdminReleaseNotesPanel', () => {
  it('renders the current version and user-readable update history', () => {
    const html = renderToStaticMarkup(<AdminReleaseNotesPanel />)
    expect(html).toContain('更新日志')
    expect(html).toContain('当前版本 0.0.4')
    expect(html).toContain('游戏评级名额改为使用游戏采集的 gradeList 数据。')
    expect(html).toContain('0.0.1')
  })
})
