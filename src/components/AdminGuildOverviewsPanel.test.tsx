import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminGuildOverviewsPanel } from './AdminGuildOverviewsPanel'

describe('AdminGuildOverviewsPanel', () => {
  it('provides a standalone per-guild enable control without exposing account credentials', () => {
    const html = renderToStaticMarkup(<AdminGuildOverviewsPanel />)

    expect(html).toContain('妖盟概览开通管理')
    expect(html).toContain('已有妖盟（可选）')
    expect(html).toContain('跨服编号')
    expect(html).toContain('妖盟 ID（union_id）')
    expect(html).toContain('开启妖盟概览')
    expect(html).toContain('活动查询与评级、采集共用账号池')
    expect(html).toContain('关闭仅影响概览访问')
    expect(html).not.toContain('type="password"')
    expect(html).not.toContain('评级账号状态')
  })
})
