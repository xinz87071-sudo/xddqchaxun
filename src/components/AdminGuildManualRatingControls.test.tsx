import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { AdminGuildManualRatingControls } from './AdminGuildManualRatingControls'

describe('AdminGuildManualRatingControls', () => {
  it('renders batch selection commands without quota or source-status text', () => {
    const html = renderToStaticMarkup(
      <AdminGuildManualRatingControls
        selectedCount={2}
        filteredCount={4}
        allFilteredSelected={false}
        rating={3}
        busy={false}
        onSelectFiltered={() => undefined}
        onClear={() => undefined}
        onRatingChange={() => undefined}
        onApply={() => undefined}
      />,
    )

    expect(html).toContain('全选当前筛选结果')
    expect(html).toContain('批量人工评级')
    expect(html).toContain('批量设置')
    expect(html).not.toContain('上限')
    expect(html).not.toContain('超额')
    expect(html).not.toContain('当前使用')
  })
})
