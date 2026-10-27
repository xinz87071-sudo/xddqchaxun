import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { BrandLockup } from './Logo'

describe('BrandLockup', () => {
  it('can hide the visual brand name while preserving the logo mark', () => {
    const compactWithoutName = renderToStaticMarkup(<BrandLockup compact showName={false} />)
    expect(compactWithoutName).not.toContain('class="brand-name"')
    expect(compactWithoutName).toContain('class="logo-mark')
  })

  it('keeps the brand name visible by default', () => {
    expect(renderToStaticMarkup(<BrandLockup compact />)).toContain('class="brand-name"')
  })
})
