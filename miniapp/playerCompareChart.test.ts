import { describe, expect, it } from 'vitest'
import { buildRadarModel, compareDecimalValues, decimalRatio, historyDeltaText } from './services/playerCompareChart'

describe('miniapp comparison chart model', () => {
  it('exports precise history differences and distinguishes missing samples from zero', () => {
    expect(historyDeltaText('900719925474099312346', '900719925474099312345', false)).toBe('-1')
    expect(historyDeltaText('123.1', '123', true)).toBe('-0.01 个百分点')
    expect(historyDeltaText('0', '0', true)).toBe('0 个百分点')
    expect(historyDeltaText(null, '0', false)).toBe('—')
  })

  it('compares exact power-sized decimals without rounding through Number', () => {
    expect(compareDecimalValues('9007199254740993', '9007199254740992')).toBe(1)
    expect(decimalRatio('9007199254740993', '9007199254740993')).toBe(1)
    expect(decimalRatio('9007199254740992', '18014398509481984')).toBe(0.5)
  })

  it('keeps unavailable values missing instead of plotting them as zero', () => {
    const model = buildRadarModel([
      { key: 'a', label: '增伤', values: [{ key: 'first', raw: '150', text: '15%' }, { key: 'second', raw: '75', text: '7.5%' }] },
      { key: 'b', label: '减伤', values: [{ key: 'first', raw: null, text: '—' }, { key: 'second', raw: '0', text: '0%' }] },
      { key: 'c', label: '强灵', values: [{ key: 'first', raw: '50', text: '5%' }, { key: 'second', raw: '100', text: '10%' }] },
    ], [
      { key: 'first', name: '甲', color: '#155e63', focused: true },
      { key: 'second', name: '乙', color: '#ad4537', focused: false },
    ], 320, 280)
    expect(model.mode).toBe('radar')
    expect(model.series.map((series: any) => series.points.map((point: any) => point?.ratio ?? null))).toEqual([
      [1, null, 0.5], [0.5, 0, 1],
    ])
    expect(model.rings).toHaveLength(4)
    expect(model.axes).toHaveLength(3)
    expect(model.series[0].points[1]).toBeNull()
  })

  it('uses comparison bars instead of a degenerate radar for one or two attributes', () => {
    for (const rows of [
      [{ key: 'a', label: '增伤', values: [{ key: 'first', raw: '150' }, { key: 'second', raw: '75' }] }],
      [
        { key: 'a', label: '增伤', values: [{ key: 'first', raw: '150' }, { key: 'second', raw: '75' }] },
        { key: 'b', label: '减伤', values: [{ key: 'first', raw: '100' }, { key: 'second', raw: '80' }] },
      ],
    ]) {
      const model = buildRadarModel(rows, [
        { key: 'first', name: '甲', color: '#155e63' },
        { key: 'second', name: '乙', color: '#ad4537' },
      ])
      expect(model.mode).toBe('bars')
      expect(model.axes).toEqual([])
      expect(model.series).toHaveLength(2)
    }
  })

  it('keeps all ten radar labels inside narrow miniapp canvas widths', () => {
    const rows = Array.from({ length: 10 }, (_, index) => ({
      key: `attribute-${index}`, label: `属性${index}`,
      values: [{ key: 'a', raw: String(1200 - index * 13) }, { key: 'b', raw: String(900 - index * 17) }],
    }))
    for (const width of [200, 260, 320, 375]) {
      const model = buildRadarModel(rows, [
        { key: 'a', name: '甲', color: '#155e63' },
        { key: 'b', name: '乙', color: '#ad4537' },
      ], width, 247)
      expect(model.axes).toHaveLength(10)
      expect(model.axes.every((axis: any) => axis.text.x >= 0 && axis.text.x <= width && axis.text.y >= 0 && axis.text.y <= 247)).toBe(true)
    }
  })

  it('uses bars when a group has too many attributes for readable radar labels', () => {
    const rows = Array.from({ length: 13 }, (_, index) => ({
      key: `attribute-${index}`, label: `属性${index}`,
      values: [{ key: 'a', raw: '10' }, { key: 'b', raw: '20' }],
    }))
    const model = buildRadarModel(rows, [{ key: 'a', name: '甲', color: '#155e63' }, { key: 'b', name: '乙', color: '#ad4537' }])
    expect(model.mode).toBe('bars')
    expect(model.axes).toEqual([])
    expect(model.series).toHaveLength(2)
  })

  it('rejects malformed and negative chart values without throwing', () => {
    expect(compareDecimalValues('bad', '10')).toBe(-1)
    expect(decimalRatio('-3', '10')).toBeNull()
  })
})
