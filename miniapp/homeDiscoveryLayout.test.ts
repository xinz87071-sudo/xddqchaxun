import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const wxml = fs.readFileSync(new URL('./pages/index/index.wxml', import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const wxss = fs.readFileSync(new URL('./pages/index/index.wxss', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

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

describe('miniapp home guild discovery layout source regression', () => {
  it('uses the website search and keeps the permission-gated add entry in the two-column grid', () => {
    expect(wxml).toContain('class="hero-site-name">问鼎台')
    expect(wxml).toContain('bindconfirm="submitHomeSearch"')
    expect(wxml).not.toContain('hero-poster')
    expect(wxml).toMatch(/<button wx:if="\{\{canAddGuild\}\}" class="feature-card"[^>]*bindtap="openDiscovery"/)
    expect(declaration(wxss, '.feature-grid', 'grid-template-columns')).toBe('repeat(2, minmax(0, 1fr))')
    const labels = ['跨服列表', '仙盟问鼎', '以名探道', '本盟数据', '九幽战场', '账号绑定', '属性对比', '合盟规划', '添加妖盟', '妖盟趋势']
    const grid = wxml.slice(wxml.indexOf('class="feature-grid"'), wxml.indexOf('class="home-top"'))
    expect([...grid.matchAll(/class="feature-title">([^<]+)/g)].map(match => match[1])).toEqual(labels)
  })

  it('bounds the dialog and input inside the padded backdrop for narrow viewports', () => {
    expect(declaration(wxss, '.home-discovery-backdrop', 'padding')).toBe('40rpx')
    expect(declaration(wxss, '.home-discovery-backdrop', 'box-sizing')).toBe('border-box')
    expect(declaration(wxss, '.home-discovery-dialog', 'width')).toBe('100%')
    expect(declaration(wxss, '.home-discovery-dialog', 'max-width')).toBe('660rpx')
    expect(declaration(wxss, '.home-discovery-dialog', 'margin')).toBe('0')
    expect(declaration(wxss, '.home-discovery-dialog', 'padding')).toBe('32rpx')
    expect(declaration(wxss, '.home-discovery-dialog', 'box-sizing')).toBe('border-box')
    expect(declaration(wxss, '.home-discovery-dialog', 'border-radius')).toBe('24rpx')
    for (const viewportWidth of [320, 375, 430]) {
      const rpxToPixels = viewportWidth / 750
      const boundedDialogRpx = Math.min(660, 750 - 2 * 40)
      const dialogAndGuttersPixels = (boundedDialogRpx + 2 * 40) * rpxToPixels
      expect(dialogAndGuttersPixels).toBeLessThanOrEqual(viewportWidth)
    }

    expect(wxml).toContain('maxlength="21" placeholder="输入妖盟 ID"')
    expect(wxml).toContain("disabled=\"{{discoveryBusy || (discoveryJob && discoveryJob.status === 'success')}}\"")
    expect(declaration(wxss, '.home-discovery-input', 'width')).toBe('100%')
    expect(declaration(wxss, '.home-discovery-input', 'min-width')).toBe('0')
    expect(declaration(wxss, '.home-discovery-input', 'height')).toBe('84rpx !important')
    expect(declaration(wxss, '.home-discovery-input', 'box-sizing')).toBe('border-box')
  })

  it('anchors an accessible close control in the heading corner and keeps it available during polling', () => {
    expect(wxml).toContain('<text class="home-discovery-title">添加妖盟</text>')
    expect(wxml).toContain('class="home-discovery-close" aria-label="关闭" bindtap="closeDiscovery">×</button>')
    expect(wxml).not.toContain('class="home-discovery-close" aria-label="关闭" disabled=')
    expect(declaration(wxss, '.home-discovery-heading', 'justify-content')).toBe('space-between')
    expect(declaration(wxss, '.home-discovery-close', 'font-size')).toBe('38rpx !important')
    const close = rule(wxss, '.home-discovery-close')
    for (const reset of [
      'display: flex !important',
      'flex: 0 0 64rpx !important',
      'width: 64rpx !important',
      'min-width: 64rpx !important',
      'height: 64rpx !important',
      'min-height: 64rpx !important',
      'margin: 0 !important',
      'padding: 0 !important',
      'line-height: 1 !important',
    ]) expect(close).toContain(reset)
  })

  it('preserves truthful progress, completion, retry, and submit branches with a full-width compact footer button', () => {
    expect(wxml).toContain('<view class="home-discovery-actions">')
    expect(wxml).toContain('wx:if="{{discoveryJob && discoveryJob.status === \'success\'}}" class="button-primary home-discovery-action-button" bindtap="closeDiscovery">完成</button>')
    expect(wxml).toContain("wx:elif=\"{{!discoveryBusy && discoveryJob && (discoveryJob.status === 'queued' || discoveryJob.status === 'running')}}\" class=\"button-primary home-discovery-action-button\" bindtap=\"resumeDiscovery\">查看进度</button>")
    expect(wxml).toContain('wx:else class="button-primary home-discovery-action-button" disabled="{{discoveryBusy}}" bindtap="submitDiscovery">{{discoveryBusy ? (discoveryJob ? \'查询中…\' : \'添加中…\') : \'确认添加\'}}</button>')
    expect(wxml).toContain('class="home-discovery-status">{{discoveryJob ? (discoveryStatusText || \'正在查询进度…\') : \'正在提交添加请求…\'}}</view>')
    const button = rule(wxss, '.home-discovery-action-button')
    expect(declaration(wxss, '.home-discovery-action-button', 'font-size')).toBe('27rpx !important')
    for (const reset of [
      'width: 100% !important',
      'min-width: 0 !important',
      'height: 80rpx !important',
      'min-height: 80rpx !important',
      'margin: 0 !important',
      'padding: 0 24rpx !important',
      'line-height: 80rpx !important',
      'background: var(--primary) !important',
      'font-size: 27rpx',
      'font-weight: 600',
    ]) expect(button).toContain(reset)
  })
})
