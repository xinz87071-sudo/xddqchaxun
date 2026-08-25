import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminReleaseNotesPanel } from './AdminReleaseNotesPanel'

describe('AdminReleaseNotesPanel', () => {
  it('renders the current version and user-readable update history', () => {
    const html = renderToStaticMarkup(<AdminReleaseNotesPanel />)
    expect(html).toContain('更新日志')
    expect(html).toContain('当前版本 0.0.8')
    expect(html).toContain('账号库采集在读取九幽基础分组前失败时，明确提示登录材料或游戏 WSS 会话未完成。')
    expect(html).toContain('0.0.1')
  })
})
