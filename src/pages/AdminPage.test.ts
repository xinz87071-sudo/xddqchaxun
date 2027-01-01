import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const adminPageSource = fs.readFileSync(fileURLToPath(new URL('./AdminPage.tsx', import.meta.url)), 'utf8')

describe('AdminPage', () => {
  it('can stop both bulk jobs, restores controls after reload and keeps polling stopping jobs', () => {
    expect(adminPageSource).toContain('停止战力更新')
    expect(adminPageSource).toContain('停止成员更新')
    expect(adminPageSource).toContain("onStopFullPool('union')")
    expect(adminPageSource).toContain("onStopFullPool('member')")
    expect(adminPageSource).toContain('fetchActiveFullPoolJobs()')
    expect(adminPageSource.match(/job.status === 'running' \|\| job.status === 'stopping'/g)).toHaveLength(2)
    expect(adminPageSource).toContain('已入库数据保留')
  })
  it('does not render retired account-entry and coverage modules', () => {
    expect(adminPageSource).not.toContain('已保存小号账号')
    expect(adminPageSource).not.toContain('新增跨服账号')
    expect(adminPageSource).not.toContain('已录入跨服账号')
    expect(adminPageSource).not.toContain('跨服数据概览')
  })

  it('omits the redundant admin workspace hero banner', () => {
    expect(adminPageSource).not.toContain('admin-workspace-hero')
    expect(adminPageSource).not.toContain('WENDINGTAI ADMIN')
    expect(adminPageSource).not.toContain('站点运营与数据维护')
  })

  it('offers daily pending updates and a separate monthly rating update', () => {
    expect(adminPageSource.match(/更新今日未成功/g)).toHaveLength(2)
    expect(adminPageSource).toContain('成员评级更新')
    expect(adminPageSource).toContain('更新本月待补全')
    expect(adminPageSource).toContain("onRatingUpdate('only-pending-month')")
    expect(adminPageSource).toContain("onRatingUpdate('all-rating')")
    expect(adminPageSource).toContain("onFullUnionUpdate('only-pending-today')")
    expect(adminPageSource).toContain("onFullMemberUpdate('only-pending-today')")
  })

  it('mounts the independent manual game rating backfill panel after the legacy rating updater', () => {
    expect(adminPageSource).toContain("import('../components/AdminManualRatingBackfillPanel')")
    const legacyRatingSection = adminPageSource.indexOf('成员评级更新')
    const manualBackfillPanel = adminPageSource.indexOf('<AdminManualRatingBackfillPanel />')
    expect(legacyRatingSection).toBeGreaterThan(-1)
    expect(manualBackfillPanel).toBeGreaterThan(legacyRatingSection)
    expect(adminPageSource).toContain("onRatingUpdate('only-pending-month')")
    expect(adminPageSource).toContain("onRatingUpdate('all-rating')")
  })

  it('shows the full-member collector account participation and persistence progress', () => {
    expect(adminPageSource).toContain('参与账号')
    expect(adminPageSource).toContain('participatingAccountCount')
    expect(adminPageSource).toContain('participatingAccounts')
    expect(adminPageSource).toContain('已入库')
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
    expect(adminPageSource).toContain("activeSection === 'admin-guild-overviews'")
    expect(adminPageSource).toContain('<AdminGuildOverviewsPanel />')
    expect(adminPageSource).toContain("new URLSearchParams(window.location.search).get('section') === 'admin-guild-overviews'")
    expect(adminPageSource).toContain("activeSection === 'admin-cross-accounts'")
    expect(adminPageSource).toContain("new URLSearchParams(window.location.search).get('section') === 'admin-cross-accounts'")
    expect(adminPageSource).toContain("activeSection === 'admin-rating-management'")
    expect(adminPageSource).toContain('<AdminRatingManagementPanel')
    expect(adminPageSource).toContain("activeSection === 'admin-collection'")
    expect(adminPageSource).toContain("activeSection === 'admin-jiuyou'")
    expect(adminPageSource).toContain('<AdminJiuyouPanel batchEntryTargetId="admin-jiuyou-batch-entry" />')
    expect(adminPageSource).toContain('<div id="admin-jiuyou-batch-entry" />')
    expect(adminPageSource).not.toContain('AdminJiuyouSchedulePanel')
    expect(adminPageSource).toContain("activeSection === 'admin-guixu'")
    expect(adminPageSource).toContain('<AdminGuixuPanel />')
    expect(adminPageSource).toContain('onSelect={setActiveSection}')
  })

  it('keeps only bulk rating updates here and delegates per-account rating work to the shared account pool', () => {
    expect(adminPageSource).toContain('成员评级更新')
    expect(adminPageSource).not.toContain('startRatingAccountCollection')
    expect(adminPageSource).not.toContain('评级账号状态')
    expect(adminPageSource).not.toContain('ratingAccountQuery')
    expect(adminPageSource).not.toContain('ratingAccountStatus')
    expect(adminPageSource).toContain('<AdminCrossAccountPanel />')
  })

  it('routes overview, daily, and collection reads through shared per-section refresh callbacks', () => {
    expect(adminPageSource).toContain('readSingleFlightRef.current.run(section, request)')
    expect(adminPageSource).toContain("refreshSiteStats().catch(() => undefined)")
    expect(adminPageSource).toContain("refreshDailyUpdateStatus().catch(() => undefined)")
    expect(adminPageSource).toContain('refreshCollectionData()')
    expect(adminPageSource).toContain('}, 30_000)')
  })

  it('separates section-scoped load errors from global job feedback', () => {
    expect(adminPageSource).toContain('activateAdminReadSection')
    expect(adminPageSource).toContain('failAdminReadRequest')
    expect(adminPageSource).toContain('succeedAdminReadRequest')
    expect(adminPageSource).toContain('loadError?.section === activeSection')
    expect(adminPageSource).toContain('jobError &&')
    expect(adminPageSource).not.toContain('const [error, setError]')
  })
})
