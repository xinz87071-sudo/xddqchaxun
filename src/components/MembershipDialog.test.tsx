import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { MEMBERSHIP_WECHAT, MembershipDialog } from './MembershipDialog'

describe('MembershipDialog', () => {
  it('describes guild-wide access and provides a usable contact action', () => {
    const html = renderToStaticMarkup(<MembershipDialog active={false} onClose={() => undefined} />)

    expect(html).toContain('全盟已验证成员账号均可解锁全部功能')
    expect(html).toContain('跨服分布与全站搜索')
    expect(html).toContain('首次添加客服，赠送')
    expect(html).toContain('7 日会员')
    expect(html).toContain(MEMBERSHIP_WECHAT)
    expect(html).toContain('复制微信号')
    expect(html).toContain('aria-modal="true"')
  })

  it('shows the active membership state', () => {
    const html = renderToStaticMarkup(<MembershipDialog active onClose={() => undefined} />)
    expect(html).toContain('当前账号所在妖盟已开通会员')
  })
})
