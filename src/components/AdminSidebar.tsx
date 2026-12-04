import {
  ChevronLeft,
  ChevronRight,
  CircleGauge,
  ClipboardList,
  Crown,
  DatabaseZap,
  RefreshCw,
  Settings2,
  Swords,
  Tags,
  UsersRound,
  Waypoints,
  KeyRound,
  PanelsTopLeft,
} from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

const STORAGE_KEY = 'wendingtai:admin-sidebar-collapsed-v1'

const items = [
  { id: 'admin-overview', label: '运营概览', detail: '访问与更新状态', icon: CircleGauge },
  { id: 'admin-users', label: '账号管理', detail: '查询与账号状态', icon: UsersRound },
  { id: 'admin-memberships', label: '会员管理', detail: '妖盟与个人续费', icon: Crown },
  { id: 'admin-alliance-tags', label: '联盟标签', detail: '联盟归属维护', icon: Tags },
  { id: 'admin-alliances', label: '妖盟管理', detail: '采集清单维护', icon: Waypoints },
  { id: 'admin-guild-overviews', label: '妖盟概览', detail: '功能开通与配置', icon: PanelsTopLeft },
  { id: 'admin-cross-accounts', label: '跨服采集账号', detail: '采集账号配置', icon: KeyRound },
  { id: 'admin-latest-power', label: '最新战力下载', detail: '山头范围与战力 CSV', icon: DatabaseZap },
  { id: 'admin-daily-updates', label: '更新概览', detail: '今日数据进度', icon: RefreshCw },
  { id: 'admin-rating-management', label: '评级管理', detail: '当月缺失与范围', icon: ClipboardList },
  { id: 'admin-collection', label: '采集任务', detail: '全量与评级更新', icon: DatabaseZap },
  { id: 'admin-jiuyou', label: '九幽管理', detail: '分组采集与审核', icon: Swords },
  { id: 'admin-guixu', label: '归墟战场管理', detail: '采集与成员表格', icon: Swords },
  { id: 'admin-announcements', label: '网站公告', detail: '发布与下架', icon: ClipboardList },
  { id: 'admin-release-notes', label: '更新日志', detail: '版本与变更记录', icon: ClipboardList },
] as const

export type AdminSectionId = typeof items[number]['id']

interface AdminSidebarProps {
  activeSection: AdminSectionId
  onSelect: (section: AdminSectionId) => void
}

function initialCollapsed() {
  if (typeof window === 'undefined') return false
  return window.localStorage.getItem(STORAGE_KEY) === 'true'
}

export function AdminSidebar({ activeSection, onSelect }: AdminSidebarProps) {
  const [collapsed, setCollapsed] = useState(initialCollapsed)
  const navRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const nav = navRef.current
    if (!nav || nav.scrollWidth <= nav.clientWidth) return

    const activeItem = nav.querySelector<HTMLElement>('[aria-current="page"]')
    if (!activeItem) return

    activeItem.scrollIntoView({
      behavior: 'auto',
      block: 'nearest',
      inline: 'center',
    })
  }, [activeSection])

  function toggleCollapsed() {
    setCollapsed((current) => {
      const next = !current
      window.localStorage.setItem(STORAGE_KEY, String(next))
      return next
    })
  }

  return (
    <aside className={`admin-workspace-sidebar ${collapsed ? 'is-collapsed' : ''}`} aria-label="管理工作台导航">
      <div className="admin-sidebar-brand">
        <span className="admin-sidebar-mark" aria-hidden="true"><Settings2 size={20} /></span>
        <span className="admin-sidebar-brand-copy">
          <strong>管理工作台</strong>
          <small>WENDINGTAI ADMIN</small>
        </span>
        <button
          type="button"
          className="admin-sidebar-toggle"
          onClick={toggleCollapsed}
          aria-label={collapsed ? '展开管理边栏' : '折叠管理边栏'}
          aria-expanded={!collapsed}
        >
          {collapsed ? <ChevronRight size={17} /> : <ChevronLeft size={17} />}
        </button>
      </div>

      <span className="admin-sidebar-label">管理功能</span>
      <nav ref={navRef} className="admin-sidebar-nav">
        {items.map(({ id, label, detail, icon: Icon }) => (
          <button
            type="button"
            key={id}
            className={activeSection === id ? 'is-active' : undefined}
            onClick={() => onSelect(id)}
            aria-current={activeSection === id ? 'page' : undefined}
            title={collapsed ? label : undefined}
          >
            <Icon size={18} aria-hidden="true" />
            <span>
              <strong>{label}</strong>
              <small>{detail}</small>
            </span>
          </button>
        ))}
      </nav>
    </aside>
  )
}
