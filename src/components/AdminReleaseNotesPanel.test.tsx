import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminReleaseNotesPanel } from './AdminReleaseNotesPanel'

describe('AdminReleaseNotesPanel', () => {
  it('renders the current version and user-readable update history', () => {
    const html = renderToStaticMarkup(<AdminReleaseNotesPanel />)
    expect(html).toContain('更新日志')
    expect(html).toContain('当前版本 0.0.6')
    expect(html).toContain('九幽 WSS 连接被本机或游戏服务关闭时，明确显示为网络连接失败，不再笼统显示运行异常。')
    expect(html).toContain('0.0.1')
  })
})
