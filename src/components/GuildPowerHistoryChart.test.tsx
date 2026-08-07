import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GuildPowerHistoryChart } from './GuildPowerHistoryChart'

describe('GuildPowerHistoryChart', () => {
  it('renders an explicit empty state without mounting Recharts', () => {
    expect(renderToStaticMarkup(<GuildPowerHistoryChart data={[]} />)).toContain('暂无历史')
  })
})
