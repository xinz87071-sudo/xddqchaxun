import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RatingAccountDialog } from './RatingAccountDialog'

describe('RatingAccountDialog', () => {
  it('submits credentials for administrator review without exposing internal collection details', () => {
    const html = renderToStaticMarkup(
      <RatingAccountDialog
        regionId={411}
        unionId="3114326072"
        regionName="阳华1-夸父12"
        onClose={() => undefined}
        onConfigured={() => undefined}
      />,
    )

    expect(html).toContain('什么时候需要配置？')
    expect(html).toContain('同一数据范围内可登录的游戏小号')
    expect(html).toContain('等待管理员审核')
    expect(html).toContain('提交后将进入审核')
    expect(html).toContain('账号不会在网页或小程序公开显示')
    expect(html).toContain('411 · 阳华1-夸父12')
    expect(html).toContain('placeholder="游戏账号"')
    expect(html).toContain('placeholder="游戏密码"')
    expect(html).toContain('提交审核')
    expect(html).not.toContain('刷新登录材料')
    expect(html).not.toContain('采集失败')
    expect(html).not.toContain('账号池')
  })
})
