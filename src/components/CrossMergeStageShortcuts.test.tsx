import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { CrossMergeStageShortcuts } from './CrossMergeStageShortcuts'
import type { CrossMergeStageSummary } from '../pages/crossMergeStages'

function summary(
  tier: CrossMergeStageSummary['tier'],
  names: Array<[string, string, number]>,
  bounds?: [number, number],
): CrossMergeStageSummary {
  return {
    tier,
    minSid: names.length ? (bounds?.[0] ?? 1) : null,
    maxSid: names.length ? (bounds?.[1] ?? names.reduce((max, [, , count]) => max + count, 0)) : null,
    mountainCount: names.reduce((total, [, , count]) => total + count, 0),
    ranges: names.map(([startName, endName, mountainCount], index) => ({
      minSid: index + 1,
      maxSid: index + mountainCount,
      startName,
      endName,
      mountainCount,
    })),
  }
}

describe('CrossMergeStageShortcuts', () => {
  it('renders all four stages with mountain names and counts without server ids', () => {
    const markup = renderToStaticMarkup(
      <CrossMergeStageShortcuts
        summaries={[
          summary(32, [['蓬莱山', '昆仑山', 4], ['东海山', '东海山', 1]]),
          summary(16, [['九霄山', '九霄山', 1]]),
          summary(8, [['天枢山', '天璇山', 2]]),
          summary(4, [['太虚山', '太虚山', 1]]),
        ]}
        selected={null}
        onSelect={() => undefined}
      />,
    )

    expect(markup).toContain('32合')
    expect(markup).toContain('蓬莱山—东海山')
    expect(markup).not.toContain('昆仑山')
    expect(markup).toContain('1—5山头')
    expect(markup).not.toContain('>5山头</span>')
    expect(markup).toContain('九霄山')
    expect(markup).not.toContain('合区档位')
    expect(markup).not.toContain('→')
    expect(markup).not.toContain('sid')
    expect(markup).not.toContain('minSid')
    expect(markup).not.toContain('#')
  })

  it('shows empty stages as disabled without inventing boundaries', () => {
    const markup = renderToStaticMarkup(
      <CrossMergeStageShortcuts
        summaries={[summary(32, [])]}
        selected={32}
        onSelect={() => undefined}
      />,
    )

    expect(markup).toContain('32合')
    expect(markup).toContain('暂无数据')
    expect(markup).not.toContain('0—0山头')
    expect(markup).not.toContain('0山头')
    expect(markup).toContain('disabled=""')
    expect(markup).toContain('aria-pressed="true"')
    expect(markup).not.toContain('山头 1')
  })

  it('exposes pressed state, list relationship and calls onSelect for available stages', () => {
    const onSelect = vi.fn()
    const selected = summary(16, [['九霄山', '九霄山', 1]])
    const markup = renderToStaticMarkup(
      <CrossMergeStageShortcuts
        summaries={[selected]}
        selected={16}
        onSelect={onSelect}
      />,
    )

    expect(markup).toContain('aria-controls="cross-region-list"')
    expect(markup).toContain('aria-pressed="true"')
    expect(markup).toContain('aria-label="16合，九霄山，1—1山头"')
  })

  it('shows authoritative start and end ids instead of the deduplicated mountain count', () => {
    const markup = renderToStaticMarkup(
      <CrossMergeStageShortcuts
        summaries={[summary(32, [['蓬莱山', '昆仑山', 3]], [10, 30])]}
        selected={null}
        onSelect={() => undefined}
      />,
    )

    expect(markup).toContain('10—30山头')
    expect(markup).not.toContain('3山头')
  })
})
