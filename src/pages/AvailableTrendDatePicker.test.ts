import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const source = fs.readFileSync(fileURLToPath(new URL('./AvailableTrendDatePicker.tsx', import.meta.url)), 'utf8')

describe('AvailableTrendDatePicker month navigation', () => {
  it('uses the calendar-specific lightweight arrow treatment instead of the generic icon button', () => {
    expect(source).toContain('guild-trend-calendar__month-nav')
    expect(source).not.toContain('className="icon-button"')
    expect(source).toContain('hasPreviousMonth')
    expect(source).toContain('hasNextMonth')
  })
})
