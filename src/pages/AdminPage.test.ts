import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const adminPageSource = fs.readFileSync(fileURLToPath(new URL('./AdminPage.tsx', import.meta.url)), 'utf8')

describe('AdminPage', () => {
  it('does not render retired account-entry and coverage modules', () => {
    expect(adminPageSource).not.toContain('已保存小号账号')
    expect(adminPageSource).not.toContain('新增跨服账号')
    expect(adminPageSource).not.toContain('已录入跨服账号')
    expect(adminPageSource).not.toContain('跨服数据概览')
  })

  it('offers daily pending updates and a separate monthly rating update', () => {
    expect(adminPageSource.match(/更新今日未成功/g)).toHaveLength(2)
    expect(adminPageSource).toContain('成员评级更新')
    expect(adminPageSource).toContain('更新本月未成功')
    expect(adminPageSource).toContain("onRatingUpdate('only-pending-month')")
    expect(adminPageSource).toContain("onRatingUpdate('all-rating')")
    expect(adminPageSource).toContain("onFullUnionUpdate('only-pending-today')")
    expect(adminPageSource).toContain("onFullMemberUpdate('only-pending-today')")
  })

  it('shows real site activity and account totals to administrators', () => {
    expect(adminPageSource).toContain('fetchAdminSiteStats')
    expect(adminPageSource).toContain('今日点击')
    expect(adminPageSource).toContain('今日浏览')
    expect(adminPageSource).toContain('今日注册')
    expect(adminPageSource).toContain('用户总数')
    expect(adminPageSource).toContain('会员用户')
    expect(adminPageSource).toContain('有效会话')
  })

  it('renders only the management panel selected in the full-height sidebar', () => {
    expect(adminPageSource).toContain('activeSection')
    expect(adminPageSource).toContain("activeSection === 'admin-users'")
    expect(adminPageSource).toContain("activeSection === 'admin-memberships'")
    expect(adminPageSource).toContain("activeSection === 'admin-alliances'")
    expect(adminPageSource).toContain("activeSection === 'admin-cross-accounts'")
    expect(adminPageSource).toContain("activeSection === 'admin-collection'")
    expect(adminPageSource).toContain("activeSection === 'admin-jiuyou'")
    expect(adminPageSource).toContain('<AdminJiuyouPanel />')
    expect(adminPageSource).toContain('onSelect={setActiveSection}')
  })

  it('keeps rating collection review and retry controls in the administrator view', () => {
    expect(adminPageSource).toContain('startRatingAccountCollection')
    expect(adminPageSource).toContain('待审核与待复核账号由管理员确认后处理')
    expect(adminPageSource).toContain('ratingAccountQuery')
    expect(adminPageSource).toContain('ratingAccountStatus')
    expect(adminPageSource).toContain('跨服、编号或服段')
    expect(adminPageSource).toContain("failed ? '重新采集'")
    expect(adminPageSource).toContain('风控结束后重新采集')
  })
})
