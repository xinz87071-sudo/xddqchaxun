import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminGuixuPanel, GuixuJobCard } from './AdminGuixuPanel'
import type { GuixuJob } from '../localData/guixu'

const fixture: GuixuJob = {
  id: 'fixture', type: 'guixu-collection', source: 'pool', status: 'success',
  createdAt: '2026-10-07T00:00:00Z', updatedAt: '2026-10-07T00:00:00Z',
  message: '16 妖盟采集完成', stage: 'done', progress: { current: 16, total: 16, percent: 100 },
  groupId: '3108900003068', allianceCount: 16, collectedAllianceCount: 16,
  memberCount: 1036, optionalFailedCount: 2, workbookReady: true,
  allianceSummaries: [{ rank: 1, unionId: '1', name: '<归墟盟>', memberCount: 65, totalPower: '900719925474099312345' }],
}

describe('guixu admin view', () => {
  it('shows a failed business task without pretending WSS authentication failed or remains online', () => {
    const html = renderToStaticMarkup(<GuixuJobCard job={{ ...fixture, status: 'error', loginDiagnostics: {
      version: 1, stages: {
        wss_login: { status: 'passed', code: 0, at: '2026-10-15T00:00:00Z' },
        business: { status: 'rejected', code: 9999, at: '2026-10-15T00:00:01Z' },
      }, lastFailure: { phase: 'business', status: 'rejected', code: 9999, at: '2026-10-15T00:00:01Z' },
    } }} onDownload={() => {}} />)
    expect(html).toContain('分阶段登录诊断')
    expect(html).toContain('不代表此刻仍在线')
    expect(html).toContain('返回码 9999')
    expect(html).toContain('游戏 WSS 认证')
  })
  it('shows the two collection sources, starts disabled while loading, and omits legacy review features', () => {
    const html = renderToStaticMarkup(<AdminGuixuPanel />)
    expect(html).toContain('归墟战场管理')
    expect(html).toContain('账号池')
    expect(html).toContain('本地 MuMu')
    expect(html).toContain('disabled=""')
    expect(html).not.toContain('发布')
    expect(html).not.toContain('密码')
  })

  it('renders summaries and optional gaps without calling an incomplete group successful', () => {
    const completed = renderToStaticMarkup(<GuixuJobCard job={fixture} onDownload={() => {}} />)
    expect(completed).toContain('已完成')
    expect(completed).toContain('16/16')
    expect(completed).toContain('复活数据缺失')
    expect(completed).toContain('&lt;归墟盟&gt;')
    expect(completed).not.toContain('disabled=""')
    const partial = renderToStaticMarkup(<GuixuJobCard job={{ ...fixture, status: 'partial', collectedAllianceCount: 15 }} onDownload={() => {}} />)
    expect(partial).toContain('未完整')
    expect(partial).toContain('15/16')
    expect(partial).toContain('disabled=""')
  })

  it('shows a determinate progress bar for a running job and disables download', () => {
    const html = renderToStaticMarkup(<GuixuJobCard job={{ ...fixture, status: 'running', stage: 'members', progress: { current: 8, total: 16, percent: 50 }, workbookReady: false }} onDownload={() => {}} />)
    expect(html).toContain('采集妖盟成员')
    expect(html).toContain('aria-label="归墟采集进度"')
    expect(html).toContain('value="50"')
    expect(html).toContain('disabled=""')
  })
})
