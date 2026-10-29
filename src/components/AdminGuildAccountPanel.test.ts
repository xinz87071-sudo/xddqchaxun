import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  filterCrossAccounts,
  formatAccountHomeMountain,
  formatManualRatingScope,
  getPlayerSubmittedAt,
  isPlayerSubmittedAccount,
} from './adminGuildAccountViewModel'
import type { SafeCrossAccount } from '../localData/types'

const source = fs.readFileSync(fileURLToPath(new URL('./AdminGuildAccountPanel.tsx', import.meta.url)), 'utf8')
const jiuyouCaptureSource = fs.readFileSync(fileURLToPath(new URL('./adminGuildAccountJiuyou.ts', import.meta.url)), 'utf8')

describe('AdminGuildAccountPanel', () => {
  type FixtureAccount = SafeCrossAccount & { playerSubmittedAt?: string | null }
  const accounts: FixtureAccount[] = [
    {
      id: 'rating-001',
      label: '蓬莱评级账号',
      crossServerName: '蓬莱跨服',
      ratingAccount: true,
      playerSubmittedAt: '2026-09-20T08:30:00Z',
      tokenStatus: 'valid',
      hasToken: true,
      hasLoginMaterial: true,
      homeMountainSid: 1,
      homeMountainName: '蓬莱山',
      manualRatingScope: { minSid: 1, maxSid: 32, updatedAt: '2026-09-20T00:00:00Z' },
      createdAt: '2026-09-20T00:00:00Z',
    },
    {
      id: 'rating-129',
      label: '昆仑评级账号',
      ratingAccount: true,
      tokenStatus: 'valid',
      hasToken: true,
      hasLoginMaterial: true,
      homeMountainSid: 129,
      homeMountainName: '昆仑山',
      createdAt: '2026-09-20T00:00:00Z',
    },
    {
      id: 'unknown-account',
      label: '待定位账号',
      playerSubmittedAt: '2026-09-21T08:30:00Z',
      tokenStatus: 'pending',
      hasToken: false,
      hasLoginMaterial: false,
      homeMountainSid: null,
      homeMountainName: null,
      createdAt: '2026-09-20T00:00:00Z',
    },
  ]

  it('searches by padded mountain number or name and filters by home mountain range', () => {
    expect(filterCrossAccounts(accounts, {
      query: '001',
      status: 'all',
      range: { minSid: 1, maxSid: 1035 },
      catalogRange: { minSid: 1, maxSid: 1035 },
    }).map((account) => account.id)).toEqual(['rating-001'])
    expect(filterCrossAccounts(accounts, {
      query: '昆仑',
      status: 'all',
      range: { minSid: 1, maxSid: 1035 },
      catalogRange: { minSid: 1, maxSid: 1035 },
    }).map((account) => account.id)).toEqual(['rating-129'])
    expect(filterCrossAccounts(accounts, {
      query: '',
      status: 'all',
      range: { minSid: 100, maxSid: 160 },
      catalogRange: { minSid: 1, maxSid: 1035 },
    }).map((account) => account.id)).toEqual(['rating-129'])
  })

  it('formats known, unknown and unconfigured mountain scope labels', () => {
    expect(formatAccountHomeMountain(accounts[0])).toBe('001 蓬莱山')
    expect(formatAccountHomeMountain(accounts[2])).toBe('未知')
    expect(formatManualRatingScope(accounts[0].manualRatingScope)).toBe('001–032 山头')
    expect(formatManualRatingScope(accounts[1].manualRatingScope)).toBe('未配置')
  })

  it('filters player-submitted accounts and sorts the newest submission first', () => {
    expect(filterCrossAccounts(accounts, {
      query: '',
      status: 'player-submitted',
      range: { minSid: 1, maxSid: 1035 },
      catalogRange: { minSid: 1, maxSid: 1035 },
    }).map((account) => account.id)).toEqual(['unknown-account', 'rating-001'])
    expect(isPlayerSubmittedAccount(accounts[0])).toBe(true)
    expect(getPlayerSubmittedAt(accounts[0])).toBe('2026-09-20T08:30:00Z')
    expect(isPlayerSubmittedAccount(accounts[1])).toBe(false)
  })

  it('supports catalog selection with account and password while retaining manual entry', () => {
    expect(source).toContain('fetchAdminCrossRegionOptions')
    expect(source).toContain('saveCatalogCrossRegionCredential')
    expect(source).toContain('选择已有跨服')
    expect(source).toContain('筛选跨服')
    expect(source).toContain('region.mountainRange')
    expect(source).toContain('跨服、山头或服段')
    expect(source).toContain('手动录入')
    expect(source).toContain("accountImportMode === 'manual'")
    expect(source).toContain('admin-account-catalog-error')
    expect(source).toContain('暂无可用跨服')
    expect(source).toContain('采集编号：')
    expect(source).toContain('{account.id}')
  })

  it('keeps rating accounts and all login-material states in the shared account pool', () => {
    expect(source).toContain('当前 MuMu 获取 JSON')
    expect(source).toContain('登录 JSON 采集')
    expect(source).toContain('最近任务失败原因')
    expect(source).toContain('评级账号')
    expect(source).toContain('材料已获取（含 WSS 未验证）')
    expect(source).toContain('最近 WSS 认证通过')
    expect(source).toContain('分阶段登录诊断')
    expect(source).toContain('玩家提交')
    expect(source).toContain('玩家提交时间')
  })

  it('keeps home-mountain filtering separate from persisted manual rating scope editing', () => {
    expect(source).toContain('heading="所在山头范围"')
    expect(source).toContain('accountMountainRange')
    expect(source).toContain('所在山头：')
    expect(source).toContain('跨服目录参考范围：')
    expect(source).toContain('updateCrossAccountManualRatingScope')
    expect(source).toContain('clearCrossAccountManualRatingScope')
    expect(source).toContain('findAdminCrossRegionMountainRange')
    expect(source).not.toContain('updateCrossAccountSettings(account.id')
  })

  it('lets each account edit and save a manual mountain range', () => {
    expect(source).toContain('findAdminCrossRegionMountainRange')
    expect(source).toContain('手动补评级范围')
    expect(source).toContain('起始山头')
    expect(source).toContain('结束山头')
    expect(source).toContain('type="number"')
    expect(source).toContain('scopeDrafts[account.id]')
    expect(source).toContain('updateCrossAccountManualRatingScope(account.id, range)')
    expect(source).toContain('mountainCatalogMaxSid')
    expect(source).not.toContain('sameManualRatingScope')
    expect(source).not.toContain('ACCOUNT_MOUNTAIN_FALLBACK_MAX')
  })

  it('saves dirty manual ranges first and always starts collection with the current range', () => {
    expect(source).toContain('startCrossAccountManualRatingCollection')
    expect(source).toContain("'manual-rating'")
    expect(source).toContain('saveCurrentManualRatingRangeAndStart')
    expect(source).toContain('startCrossAccountManualRatingCollection(account.id, range)')
    expect(source).toContain('本次手动补评级范围：')
    expect(source).toContain('保存范围并采集')
    expect(source).toContain('刷新 JSON 并采集范围')
    expect(source).toContain('请先填写有效的山头范围')
    expect(source).toContain('completeMissingMountainRanges')
    expect(source).toContain('persistedMemberRatingCount')
  })

  it('starts and polls a separate fail-closed current-JSON Jiuyou group job per account', () => {
    expect(source).toContain('requestCurrentJsonJiuyouGroupCapture(account,')
    expect(source).toContain('startRequest: startCrossAccountJiuyouGroupCapture')
    expect(source).toContain('fetchJob: fetchJiuyouCaptureJob')
    expect(source).toContain('const [activeJiuyouGroupJob, setActiveJiuyouGroupJob]')
    expect(source).toContain('createJiuyouGroupAccountJobPoller({')
    expect(source).toContain('<CrossAccountJiuyouGroupCaptureControl')
    expect(source).toContain('account.canUseExistingLoginJson !== true')
    expect(source).toContain('disabled={account.canUseExistingLoginJson !== true || busy}')
    expect(source).toContain('当前 JSON 采集九幽分组')
    expect(source).toContain('九幽分组采集成功')
    expect(source).toContain('九幽分组采集失败')
    expect(source).toContain('groupCount: jobStatus.groupCount')
    expect(source).toContain('poller.dispose()')
    expect(source).toContain('Boolean(activeAccountJob || activeJiuyouGroupJob || startingJiuyouGroupAccountId)')
    expect(jiuyouCaptureSource).toContain('account.canUseExistingLoginJson !== true || options.busy')
    expect(jiuyouCaptureSource).toContain('当前已有 JSON 采集九幽分组、积分排名与妖盟战力')
    expect(jiuyouCaptureSource).toContain('会话失效时仅重新登录一次，渠道要求验证码时自动处理；验证码处理失败、超时或取消即停止')
    expect(jiuyouCaptureSource).toContain('const job = await options.fetchJob(options.jobId)')
    expect(jiuyouCaptureSource).toContain("job.status === 'success' || job.status === 'duplicate'")
    expect(jiuyouCaptureSource).toContain('timer = schedule(poll, 2000)')
    expect(jiuyouCaptureSource).toContain('if (timer !== undefined) cancel(timer)')
  })
})
