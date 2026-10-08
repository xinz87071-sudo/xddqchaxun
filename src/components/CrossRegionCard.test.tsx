import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BrowserRouter } from '../router'
import { CrossRegionCard } from './CrossRegionCard'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'

const region: OwnedCrossRegion = {
  id: 905,
  sourceRegionIds: [777, 778],
  label: '蓬莱山·昆仑山',
  minSid: 801,
  maxSid: 832,
  size: 32,
  bandLabel: '32合区',
  collectedAt: null,
  alliances: [
    {
      id: '1001',
      name: '星河盟',
      unionId: '1001',
      sourceRegionId: 777,
      totalPower: '123456789012',
      rank: 1,
      memberCount: 12345,
      allianceTag: { name: '主盟', color: '#e44c56' },
    },
    {
      id: '1002',
      name: '云海盟',
      unionId: '1002',
      sourceRegionId: 778,
      totalPower: '987654321',
      rank: 4,
      memberCount: 234,
      allianceTag: null,
    },
  ],
}

describe('CrossRegionCard', () => {
  it('renders the merge title, mountain bounds, alliance details and source-identity links', () => {
    const markup = renderToStaticMarkup(
      <BrowserRouter ssrPath="/">
        <CrossRegionCard region={region} />
      </BrowserRouter>,
    )

    expect(markup).toContain('<h2>蓬莱山·昆仑山</h2>')
    expect(markup).toContain('(801–832 山头)')
    expect(markup).toContain('32合区')
    expect(markup).toContain('aria-label="蓬莱山·昆仑山 妖盟列表"')
    expect(markup).toContain('aria-label="查看妖盟 星河盟 详情"')
    expect(markup).toContain('aria-label="查看妖盟 云海盟 详情"')
    expect(markup).toContain('class="distribution-rank top">1</span>')
    expect(markup).toContain('class="distribution-rank ">4</span>')
    expect(markup).toContain('主盟')
    expect(markup).toContain('--tag-color:#e44c56')
    expect(markup).toContain('#1001')
    expect(markup).toContain('#1002')
    expect(markup).toContain('12,345 人')
    expect(markup).toContain('234 人')
    expect(markup).toContain('1234.56亿')
    expect(markup).toContain('9.87亿')
    expect(markup).toContain('href="/guild/cross/777/1001"')
    expect(markup).toContain('href="/guild/cross/778/1002"')
    expect(markup).not.toContain('href="/guild/cross/905/')
  })
})
