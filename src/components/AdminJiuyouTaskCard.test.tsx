import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AdminJiuyouTaskCard } from './AdminJiuyouTaskCard'

it('shows basic metadata, real independent progress and JSON refresh without exposing JSON', () => {
  const html = renderToStaticMarkup(<AdminJiuyouTaskCard scopeLabel="第 1 战区 · 上半区" account={{
    accountId: 'a', mountainName: '蓬莱山', maskedAccount: '13****89', scopeKey: null,
    status: 'ready', disabled: false, primaryScopes: [], serverRange: '100001–100099',
    hasLoginMaterial: true, loginMaterialCapturedAt: '2026-10-23T12:00:00Z',
  }} result={{ index: 1, label: '上次任务账号', status: 'running', progress: 42 }}
    onRefresh={() => {}} onStart={() => {}} busy={false}><span>编辑控件</span></AdminJiuyouTaskCard>)
  expect(html).toContain('蓬莱山')
  expect(html).toContain('13****89')
  expect(html).toContain('刷新 JSON')
  expect(html).toContain('采集区块')
  expect(html).toContain('value="42"')
  expect(html).toContain('编辑控件')
})

it('only offers a package download after a successful archive and preserves failed progress', () => {
  const render = (status: 'success' | 'failed') => renderToStaticMarkup(<AdminJiuyouTaskCard
    scopeLabel="第 1 战区 · 决赛" busy={false} onRefresh={() => {}} onStart={() => {}}
    jobId="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
    result={{ index: 2, label: '甲', status, progress: 68, exportRelativePath: '2026-10/week4/fixture.json', partial: true }} />)
  expect(render('success')).toContain('/exports/2')
  expect(render('success')).toContain('部分数据缺失')
  expect(render('failed')).not.toContain('/exports/2')
  expect(render('failed')).toContain('value="68"')
})
