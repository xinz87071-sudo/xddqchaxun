import { createElement, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

type ReviewDisclosureProps = {
  captureId: string
  children?: ReactNode
}

describe('AdminJiuyouReviewDisclosure', () => {
  it('keeps each capture review collapsed by default with its review body inside the disclosure', async () => {
    const panelModule = await import('./AdminJiuyouPanel')
    const Disclosure = (panelModule as unknown as {
      AdminJiuyouReviewDisclosure?: ComponentType<ReviewDisclosureProps>
    }).AdminJiuyouReviewDisclosure

    expect(Disclosure).toBeTypeOf('function')
    if (!Disclosure) return

    const html = renderToStaticMarkup(createElement(
      Disclosure,
      { captureId: 'capture-1' },
      createElement('div', { 'data-review-body': true }, '审核内容'),
    ))

    expect(html).toContain('<details class="jiuyou-review-details">')
    expect(html).not.toMatch(/<details[^>]*\sopen(?:=|>)/)
    expect(html).toContain('<summary class="jiuyou-review-details__toggle" aria-controls="jiuyou-review-capture-1">')
    expect(html).toContain('展开战区审核')
    expect(html).toContain('收起战区审核')
    expect(html).toContain('id="jiuyou-review-capture-1"')
    expect(html.indexOf('审核内容')).toBeGreaterThan(html.indexOf('<summary'))
    expect(html.indexOf('审核内容')).toBeLessThan(html.indexOf('</details>'))
  })
})
