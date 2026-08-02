import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { RatingAccountDialog } from './RatingAccountDialog'

describe('RatingAccountDialog', () => {
  it('explains when credentials are needed and identifies the target region', () => {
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
    expect(html).toContain('同一跨服内任意小号')
    expect(html).toContain('411 · 阳华1-夸父12')
    expect(html).toContain('placeholder="游戏账号"')
    expect(html).toContain('placeholder="游戏密码"')
    expect(html).toContain('保存并更新评级')
    expect(html).not.toContain('密码加密存储')
  })
})
