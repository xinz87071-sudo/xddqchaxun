import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminDailyUpdatePanel } from './AdminDailyUpdatePanel'

describe('AdminDailyUpdatePanel', () => {
  it('lists incomplete alliances and their collected reasons below the daily metrics', () => {
    const html = renderToStaticMarkup(
      <AdminDailyUpdatePanel
        onRefresh={async () => undefined}
        status={{
          day: '2026-08-25',
          generatedAt: '2026-08-25T08:00:00+08:00',
          alliances: { updated: 2099, total: 2100, remaining: 1, percent: 100, lastUpdatedAt: '2026-08-25 02:02:00' },
          members: { updated: 121586, total: 121639, remaining: 53, percent: 100, lastUpdatedAt: '2026-08-25 03:14:00' },
          ratings: { updated: 0, total: 121586, remaining: 121586, percent: 0, lastUpdatedAt: '2026-08-25 03:14:00' },
          failures: [
            {
              scope: 'alliance-power',
              regionId: 1,
              regionName: '蓬莱山',
              unionId: '100',
              allianceName: '玄天盟',
              missingCount: 1,
              reason: '采集失败：请求超时',
              lastUpdatedAt: '2026-08-24 02:00:00',
            },
            {
              scope: 'member-data',
              regionId: 1,
              regionName: '蓬莱山',
              unionId: '100',
              allianceName: '玄天盟',
              missingCount: 3,
              reason: '成员清单采集失败：成员详情返回错误',
              lastUpdatedAt: null,
            },
          ],
        }}
      />,
    )

    expect(html).toContain('未完成采集')
    expect(html).toContain('妖盟总战力')
    expect(html).toContain('个人属性完整度')
    expect(html).toContain('战力、境界、小世界与神脊均已写入')
    expect(html).toContain('成员评级（当月）')
    expect(html).toContain('本月有效评级，合区升档后需重新采集')
    expect(html).toContain('本月未返回 121,586')
    expect(html).toContain('蓬莱山 · 玄天盟')
    expect(html).toContain('采集失败：请求超时')
    expect(html).toContain('3 名成员未完成')
  })
})
