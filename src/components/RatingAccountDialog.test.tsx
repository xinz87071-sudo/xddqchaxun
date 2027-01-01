import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RatingAccountDialog } from './RatingAccountDialog'

describe('RatingAccountDialog', () => {
  it('explains that submitted credentials join the collection pool without exposing internal details', () => {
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
    expect(html).toContain('直接加入跨服采集账号池')
    expect(html).toContain('获得有效登录材料后')
    expect(html).not.toContain('等待管理员审核')
    expect(html).not.toContain('提交后将进入审核')
    expect(html).not.toContain('审核通过')
    expect(html).toContain('账号不会在网页或小程序公开显示')
    expect(html).toContain('411 · 阳华1-夸父12')
    expect(html).toContain('请填写游戏登录账号和游戏密码，不是本网站的用户名和密码')
    expect(html).toContain('placeholder="游戏登录账号（不是网站用户名）"')
    expect(html).toContain('placeholder="游戏密码"')
    expect(html).toContain('autoComplete="off"')
    expect(html).toContain('加入采集账号池')
    expect(html).not.toContain('提交审核')
    expect(html).not.toContain('刷新登录材料')
    expect(html).not.toContain('采集失败')
    expect(html).toContain('账号池')
  })
})
