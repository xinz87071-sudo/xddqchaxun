import { createElement, isValidElement, type ComponentType, type ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { AdminJiuyouConfirmCaptureButton } from './AdminJiuyouPanel'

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

  it('renders one usable confirm button in the header outside the collapsed body', async () => {
    const panelModule = await import('./AdminJiuyouPanel')
    const Disclosure = (panelModule as unknown as {
      AdminJiuyouReviewDisclosure?: ComponentType<ReviewDisclosureProps>
    }).AdminJiuyouReviewDisclosure
    expect(Disclosure).toBeTypeOf('function')
    if (!Disclosure) return

    const onConfirm = vi.fn()
    const button = AdminJiuyouConfirmCaptureButton({
      capture: { status: 'pending_review', publishedAt: null },
      busy: false,
      onConfirm,
    })
    const markup = renderToStaticMarkup(createElement('article', null,
      createElement('header', null, button),
      createElement(Disclosure, { captureId: 'capture-2' }, createElement('div', null, '审核详情')),
    ))
    const buttonPosition = markup.indexOf('确认审核')
    const headerEnd = markup.indexOf('</header>')
    const detailsStart = markup.indexOf('<details class="jiuyou-review-details">')

    expect(buttonPosition).toBeGreaterThan(-1)
    expect(buttonPosition).toBeLessThan(headerEnd)
    expect(headerEnd).toBeLessThan(detailsStart)
    expect(markup.match(/确认审核/g)).toHaveLength(1)
    expect(markup).not.toMatch(/<details[^>]*\sopen(?:=|>)/)

    expect(isValidElement<{ onClick?: () => void }>(button)).toBe(true)
    if (isValidElement<{ onClick?: () => void }>(button)) button.props.onClick?.()
    expect(onConfirm).toHaveBeenCalledTimes(1)
  })

  it('preserves confirmed and published disabled conditions', () => {
    const onConfirm = vi.fn()
    expect(AdminJiuyouConfirmCaptureButton({
      capture: { status: 'confirmed', publishedAt: null }, busy: false, onConfirm,
    }).props.disabled).toBe(true)
    expect(AdminJiuyouConfirmCaptureButton({
      capture: { status: 'pending_review', publishedAt: '2026-10-11T00:00:00Z' }, busy: false, onConfirm,
    }).props.disabled).toBe(true)
    expect(AdminJiuyouConfirmCaptureButton({
      capture: { status: 'pending_review', publishedAt: null }, busy: true, onConfirm,
    }).props.disabled).toBe(true)
  })
})
