import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const css = fs.readFileSync(fileURLToPath(new URL('../index.css', import.meta.url)), 'utf8')

describe('rankings density styles', () => {
  it('places alliance filters before attribute modes on both clients', () => {
    const web = fs.readFileSync(fileURLToPath(new URL('../pages/RankingsPage.tsx', import.meta.url)), 'utf8')
    const mini = fs.readFileSync(fileURLToPath(new URL('../../miniapp/pages/rankings/rankings.wxml', import.meta.url)), 'utf8')
    expect(web.indexOf('className="ranking-primary-filters"')).toBeLessThan(web.indexOf('<span>属性</span>'))
    expect(mini.indexOf('class="ranking-primary-filters"')).toBeLessThan(mini.indexOf('>属性</text>'))
  })
  it('scrolls alliance options separately from the confirmation actions', () => {
    const panel = css.match(/\.distribution-filter-panel\.ranking-alliance-filter-panel\s*\{([^}]+)\}/)?.[1]
    expect(panel).toContain('grid-template-rows: minmax(0, 1fr) auto')
    expect(panel).toContain('overflow: hidden')
    expect(css.match(/\.ranking-alliance-options\s*\{([^}]+)\}/)?.[1]).toContain('overflow-y: auto')
    const mini = fs.readFileSync(fileURLToPath(new URL('../../miniapp/pages/rankings/rankings.wxml', import.meta.url)), 'utf8')
    expect(mini).toContain('<scroll-view scroll-y scroll-x="{{false}}" class="ranking-alliance-scroll">')
    expect(mini.indexOf('</scroll-view>')).toBeLessThan(mini.indexOf('class="ranking-alliance-actions"'))
  })
  it('keeps alliance range and count summaries on one line in narrow cells', () => {
    const web = fs.readFileSync(fileURLToPath(new URL('../pages/RankingsPage.tsx', import.meta.url)), 'utf8')
    expect(web).toContain('className="ranking-alliance-option__content"')
    expect(css).toMatch(/\.ranking-alliance-filter-panel \.ranking-alliance-option\s*\{[^}]*position: relative/)
    expect(css).toMatch(/\.ranking-alliance-filter-panel \.ranking-alliance-option input\s*\{[^}]*position: absolute/)
    expect(css).toMatch(/\.ranking-alliance-option__content\s*\{[^}]*min-width: 0/)
    expect(css).toMatch(/\.ranking-alliance-option small\s*\{[^}]*white-space: nowrap/)
    expect(css).not.toMatch(/\.ranking-alliance-option small\s*\{[^}]*display: block;[^}]*white-space: normal/)
  })
  it('uses roomier, larger ranking rows without changing other lists', () => {
    expect(css).toContain('.main-rankings .list-row')
    expect(css).toContain('min-height: 78px')
    expect(css).toContain('.main-rankings .ranking-power')
  })
})
