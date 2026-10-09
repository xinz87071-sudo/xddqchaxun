import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const crossCss = fs.readFileSync(new URL('./pages/cross/index.wxss', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const rankingsCss = fs.readFileSync(new URL('./pages/rankings/rankings.wxss', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function rule(css: string, selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const match = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))
  if (!match) throw new Error(`Missing WXSS rule: ${selector}`)
  return match[1]
}

function declaration(css: string, selector: string, property: string) {
  const escaped = property.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return rule(css, selector).match(new RegExp(`(?:^|;)\\s*${escaped}\\s*:\\s*([^;]+)`))?.[1]?.trim()
}

describe('miniapp range layout source regression', () => {
  it('keeps four compact shortcut cells equal, in one bounded row, with button-host resets', () => {
    expect(declaration(crossCss, '.cross-merge-shortcuts', 'display')).toBe('grid')
    expect(declaration(crossCss, '.cross-merge-shortcuts', 'grid-template-columns')).toBe('repeat(4, minmax(0, 1fr))')
    expect(declaration(crossCss, '.cross-merge-shortcuts', 'width')).toBe('100%')
    expect(declaration(crossCss, '.cross-merge-shortcuts', 'min-width')).toBe('0')
    expect(declaration(crossCss, '.cross-merge-shortcuts', 'box-sizing')).toBe('border-box')
    expect(declaration(crossCss, '.cross-merge-shortcuts', 'gap')).toBe('8rpx')

    const button = rule(crossCss, '.cross-merge-shortcut')
    for (const reset of [
      'display: flex !important',
      'width: 100% !important',
      'min-width: 0 !important',
      'max-width: 100%',
      'box-sizing: border-box',
      'margin: 0 !important',
      'padding: 8rpx 2rpx !important',
      'font-family: inherit',
      'font-size: 0',
      'line-height: 1.15 !important',
      'text-align: center',
      'overflow: hidden',
    ]) expect(button).toContain(reset)

    const childText = rule(crossCss, '.cross-merge-shortcut > text')
    for (const reset of ['display: block', 'width: 100%', 'min-width: 0', 'max-width: 100%', 'box-sizing: border-box', 'text-align: center', 'white-space: nowrap']) {
      expect(childText).toContain(reset)
    }
    expect(declaration(crossCss, '.cross-merge-shortcut__range', 'font-size')).toBe('17rpx')
    expect(declaration(crossCss, '.cross-merge-shortcut__range', 'text-overflow')).toBe('clip')
    expect(declaration(crossCss, '.cross-merge-shortcut__names', 'text-overflow')).toBe('ellipsis')
  })

  it('packs both endpoint groups and the divider to the left without changing the track row width', () => {
    for (const [css, inputs, group, divider, track] of [
      [crossCss, '.cross-range-inputs', '.cross-range-input-group', '.cross-range-divider', '.cross-range-track'],
      [rankingsCss, '.ranking-range-inputs', '.ranking-range-input-group', '.ranking-range-divider', '.ranking-range-track'],
    ]) {
      expect(declaration(css, inputs, 'display')).toBe('flex')
      expect(declaration(css, inputs, 'width')).toBe('100%')
      expect(declaration(css, inputs, 'min-width')).toBe('0')
      expect(declaration(css, inputs, 'justify-content')).toBe('flex-start')
      expect(declaration(css, inputs, 'flex-wrap')).toBe('nowrap')
      expect(declaration(css, group, 'flex')).toBe('0 1 auto')
      expect(declaration(css, group, 'max-width')).toBe('calc((100% - 52rpx) / 2)')
      expect(declaration(css, divider, 'flex')).toBe('0 0 28rpx')
      expect(declaration(css, track, 'height')).toBe('64rpx')
      expect(declaration(css, track, 'margin')).toBe('8rpx 0 14rpx')
    }
    expect(rule(rankingsCss, '.ranking-range-input-group')).not.toContain('flex: 1 1 0')
  })
})
