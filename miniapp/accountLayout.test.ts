import fs from 'node:fs'
import { expect, it } from 'vitest'

const read = (file: string) => fs.readFileSync(new URL(file, import.meta.url), 'utf8')

function rule(css: string, selector: string) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`))?.[1] || ''
}

it('overrides native button sizing on both registration lists and their full-row actions', () => {
  const wxml = read('./pages/register/index.wxml')
  const css = read('./pages/register/index.wxss')
  expect(wxml.match(/class="registration-option(?: registration-option--alliance)?"/g)).toHaveLength(2)
  expect(wxml.match(/class="registration-missing"/g)).toHaveLength(2)
  for (const selector of ['.registration-option', '.registration-missing', '.registration-submit']) {
    expect(rule(css, selector)).toContain('width: 100% !important')
    expect(rule(css, selector)).toContain('box-sizing: border-box')
  }
  expect(rule(css, '.registration-link')).toContain('width: auto !important')
  expect(rule(css, '.registration-link')).toContain('margin: 0 !important')
})

it('keeps the discovery close button at the end of the modal heading', () => {
  const wxml = read('./pages/register/index.wxml')
  const css = read('./pages/register/index.wxss')
  expect(wxml).toContain('class="registration-modal__close" bindtap="closeDiscovery"')
  expect(rule(css, '.registration-modal__heading')).toContain('justify-content: space-between')
  const close = rule(css, '.registration-modal__close')
  expect(close).toContain('width: 64rpx !important')
  expect(close).toContain('margin: 0 !important')
})

it('centers all four visitor action labels independently of their edge icons', () => {
  const wxml = read('./pages/profile/index.wxml')
  const css = read('./pages/profile/index.wxss')
  for (const action of ['openRegister', 'openLogin', 'openBinding', 'openMembership']) {
    expect(wxml).toMatch(new RegExp(`class="[^"]*\\bvisitor-panel__button\\b[^"]*" bindtap="${action}"`))
  }
  const button = rule(css, '.visitor-panel__button')
  expect(button).toContain('position: relative')
  expect(button).toContain('justify-content: center')
  expect(button).toContain('text-align: center')
  expect(css).not.toMatch(/\.visitor-panel__button--[^{}]*\{[^{}]*justify-content:\s*flex-start/)
  expect(rule(css, '.visitor-panel__button-icon')).toMatch(/position: absolute;.*left:/)
  expect(rule(css, '.visitor-panel__button-arrow')).toMatch(/position: absolute;.*right:/)
})
