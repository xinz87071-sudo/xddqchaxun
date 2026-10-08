import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { OwnedCrossRegionsResponse } from '../localData/client'
import { CROSS_SEARCH_PAGE_SIZE } from '../localData/searchScopes'
import { CrossRegionCard } from './CrossRegionCard'

interface SearchCrossResultsProps {
  data: OwnedCrossRegionsResponse | null
  loading: boolean
  error: string | null
  offset: number
  onPageChange: (offset: number) => void
  onRetry: () => void
}

export function SearchCrossResults({ data, loading, error, offset, onPageChange, onRetry }: SearchCrossResultsProps) {
  return (
    <section className="section search-result-section search-cross-results" aria-label="跨服搜索结果">
      <h2>{data ? `跨服 (${data.total})` : loading ? '跨服（查询中…）' : '跨服'}</h2>
      {loading && <div className="empty" role="status">搜索跨服中…</div>}
      {error && (
        <div className="search-message error" role="alert">
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={onRetry}>重试</button>
        </div>
      )}
      {(data?.projection?.refreshing || data?.projection?.refreshFailed) && (
        <p className="distribution-update-note" role="status">
          {data.projection.refreshFailed ? '后台更新暂未成功。' : '跨服数据正在后台更新。'}
          当前展示最近完整快照（{new Date(data.projection.builtAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}）。
        </p>
      )}
      {data && (
        <div className="distribution-list">
          {data.rows.map((region) => <CrossRegionCard key={region.id} region={region} />)}
        </div>
      )}
      {data && !loading && !error && !data.rows.length && <div className="empty">未找到匹配跨服</div>}
      {data && data.total > CROSS_SEARCH_PAGE_SIZE && (
        <nav className="member-search-pagination" aria-label="跨服结果分页">
          <button type="button" className="member-search-icon" title="跨服上一页" aria-label="跨服上一页"
            disabled={loading || !offset} onClick={() => onPageChange(Math.max(0, offset - CROSS_SEARCH_PAGE_SIZE))}>
            <ChevronLeft size={18} />
          </button>
          <span>{Math.floor(offset / CROSS_SEARCH_PAGE_SIZE) + 1} / {Math.ceil(data.total / CROSS_SEARCH_PAGE_SIZE)}</span>
          <button type="button" className="member-search-icon" title="跨服下一页" aria-label="跨服下一页"
            disabled={loading || offset + CROSS_SEARCH_PAGE_SIZE >= data.total} onClick={() => onPageChange(offset + CROSS_SEARCH_PAGE_SIZE)}>
            <ChevronRight size={18} />
          </button>
        </nav>
      )}
    </section>
  )
}
