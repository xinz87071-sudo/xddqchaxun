import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const css = fs.readFileSync(new URL('./pages/rankings/rankings.wxss', import.meta.url), 'utf8')
const view = fs.readFileSync(new URL('./pages/rankings/rankings.wxml', import.meta.url), 'utf8')

describe('miniapp rankings viewport layout', () => {
  it('bounds native scroll-view and grid containers to the available width', () => {
    expect(css).toContain('grid-template-columns: minmax(0, 1fr)')
    expect(css).toMatch(/\.ranking-alliance-scroll\s*\{[^}]*width: 100%;[^}]*min-width: 0;/)
    expect(css).toMatch(/\.ranking-alliance-options\s*\{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\)/)
    expect(css).toMatch(/\.ranking-alliance-actions\s*\{[^}]*grid-template-columns: repeat\(3, minmax\(0, 1fr\)\)/)
    expect(view).toContain('scroll-x="{{false}}"')
  })
  it('keeps ranking identity and value in one horizontal row like the previous layout', () => {
    expect(css).toMatch(/\.ranking-row\s*\{[^}]*grid-template-columns: 42rpx minmax\(0, 1fr\) minmax\(156rpx, max-content\)/)
    expect(css).toMatch(/\.ranking-row__name\s*\{[^}]*overflow: hidden/)
    expect(css).toMatch(/\.ranking-row__name\s*\{[^}]*white-space: nowrap/)
    expect(css).toMatch(/\.ranking-row \.muted\s*\{[^}]*white-space: nowrap/)
    expect(css).not.toContain('grid-column: 2 / -1')
    expect(css).not.toMatch(/\.ranking-row__value, \.ranking-row__power\s*\{[^}]*width: 100%/)
  })
  it('centers alliance option content inside equal-width cells', () => {
    expect(view).toContain('class="ranking-alliance-option__content">全部联盟</view>')
    expect(view).toContain('class="ranking-alliance-option__content">无联盟</view>')
    expect(view).toContain('class="ranking-alliance-option__content">{{item.name}')
    expect(css).toMatch(/\.ranking-alliance-options \.ranking-filter-option\s*\{[^}]*position: relative/)
    expect(css).toMatch(/\.ranking-alliance-options \.ranking-filter-option\s*\{[^}]*justify-content: center/)
    expect(css).toMatch(/\.ranking-alliance-options checkbox\s*\{[^}]*position: absolute/)
    expect(css).toMatch(/\.ranking-alliance-option__content\s*\{[^}]*text-align: center/)
  })
  it('keeps growth values out of the clipped metrics column and puts paired values on their own line', () => {
    const growth = view.slice(view.indexOf('<block wx:if="{{item.showGrowthPaired'), view.indexOf('<view wx:elif="{{item.showAvgBonus'))
    expect(growth).toContain('class="ranking-growth-total">{{item.primaryMetric}}')
    expect(growth).toContain('item.growthPeriodLabel')
    expect(growth).toContain('item.growthScalarLabel')
    expect(growth).not.toContain('ranking-row__value')
    expect(growth).toContain('class="ranking-growth-pair"')
    expect(growth).toContain('{{item.growthFirstText}}')
    expect(growth).toContain('{{item.growthSecondText}}')
    expect(css).toMatch(/\.ranking-growth-pair\s*\{[^}]*grid-column: 2 \/ span 2;[^}]*repeat\(2, minmax\(0, 1fr\)\)/)
    expect(css).toMatch(/\.ranking-growth-total\s*\{[^}]*word-break: break-all/)
    expect(css).toMatch(/\.ranking-growth-pair > view\s*\{[^}]*flex-wrap: wrap/)
  })
  it('keeps alliance controls crisp without fractional checkbox scaling', () => {
    expect(css).toMatch(/\.ranking-alliance-options checkbox\s*\{[^}]*transform: translateY\(-50%\);/)
    expect(css).not.toContain('scale(.8)')
    expect(css).toMatch(/\.ranking-alliance-options \.ranking-filter-option\s*\{[^}]*font-size: 28rpx/)
    expect(css).toMatch(/\.ranking-alliance-options \.ranking-filter-option\s*\{[^}]*font-weight: 600/)
  })
})
