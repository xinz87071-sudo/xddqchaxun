import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MountainRangeFilter } from './MountainRangeFilter'
import {
  commitMountainRangeDraft,
  mountainLabel,
  updateMountainRange,
} from './mountainRange'

const source = fs.readFileSync(
  fileURLToPath(new URL('./MountainRangeFilter.tsx', import.meta.url)),
  'utf8',
)
const crossServerSource = fs.readFileSync(
  fileURLToPath(new URL('../pages/CrossServersPage.tsx', import.meta.url)),
  'utf8',
)

describe('MountainRangeFilter', () => {
  it('clamps each endpoint without allowing the handles to cross', () => {
    const catalog = { minSid: 1, maxSid: 100, names: [] }

    expect(updateMountainRange({ minSid: 20, maxSid: 80 }, catalog, 'min', 90)).toEqual({
      minSid: 80,
      maxSid: 80,
    })
    expect(updateMountainRange({ minSid: 20, maxSid: 80 }, catalog, 'max', 10)).toEqual({
      minSid: 20,
      maxSid: 20,
    })
    expect(updateMountainRange({ minSid: 20, maxSid: 80 }, catalog, 'min', -5)).toEqual({
      minSid: 1,
      maxSid: 80,
    })
  })

  it('keeps a cleared or invalid draft from changing the committed range', () => {
    const catalog = { minSid: 1, maxSid: 100, names: [] }
    const current = { minSid: 20, maxSid: 80 }

    expect(commitMountainRangeDraft(current, catalog, 'min', '')).toEqual({
      value: current,
      draft: '20',
      changed: false,
    })
    expect(commitMountainRangeDraft(current, catalog, 'max', 'not-a-number')).toEqual({
      value: current,
      draft: '80',
      changed: false,
    })
  })

  it('commits complete numeric drafts with the existing bounds and integer rules', () => {
    const catalog = { minSid: 1, maxSid: 100, names: [] }
    const current = { minSid: 20, maxSid: 80 }

    expect(commitMountainRangeDraft(current, catalog, 'min', '2.9')).toEqual({
      value: { minSid: 2, maxSid: 80 },
      draft: '2',
      changed: true,
    })
    expect(commitMountainRangeDraft(current, catalog, 'min', '90')).toEqual({
      value: { minSid: 80, maxSid: 80 },
      draft: '80',
      changed: true,
    })
    expect(commitMountainRangeDraft(current, catalog, 'max', '10')).toEqual({
      value: { minSid: 20, maxSid: 20 },
      draft: '20',
      changed: true,
    })
    expect(commitMountainRangeDraft(current, catalog, 'min', '20')).toEqual({
      value: current,
      draft: '20',
      changed: false,
    })
  })

  it('uses catalog names and a stable fallback label', () => {
    expect(mountainLabel(1, ['蓬莱'])).toBe('蓬莱山')
    expect(mountainLabel(2, ['蓬莱'])).toBe('山头 2')
  })

  it('owns the shared slider controls while the cross-server page consumes it', () => {
    expect(source).toContain('type="range"')
    expect(source).toContain('aria-label="起始山头"')
    expect(source).toContain('aria-label="结束山头"')
    expect(source).toContain('onReset')
    expect(source).toContain('aria-label="起始山头编号"')
    expect(source).toContain('aria-label="结束山头编号"')
    expect(source).toContain('event.currentTarget.blur()')
    expect(source).toContain('skipMinBlurRef')
    expect(source).toContain('skipMaxBlurRef')
    expect(crossServerSource).toContain("import { MountainRangeFilter }")
  })

  it('renders an optional heading without changing the default reset control', () => {
    const markup = renderToStaticMarkup(
      <MountainRangeFilter
        heading="所在山头范围"
        catalog={{ minSid: 1, maxSid: 1035, names: ['蓬莱'] }}
        value={{ minSid: 1, maxSid: 32 }}
        onChange={() => undefined}
        onReset={() => undefined}
      />,
    )

    expect(markup).toContain('所在山头范围')
    expect(markup).toContain('>全部</button>')
  })
})
