import { memo, type CSSProperties } from 'react'
import { Link } from '../router'
import type { OwnedCrossRegion } from '../localData/ownedCrossRegions'
import { ownedAlliancePath } from '../pages/crossServersViewModel'
import { PowerText } from './PowerText'
import { formatNumber } from '../utils/format'

export const CrossRegionCard = memo(function CrossRegionCard({ region }: { region: OwnedCrossRegion }) {
  return (
    <article className="distribution-region">
      <header className="distribution-region-heading">
        <h2>{region.label}</h2>
        <span className="distribution-region-range">
          ({region.minSid}–{region.maxSid} 山头)
        </span>
        <span className="distribution-band">{region.bandLabel}</span>
      </header>
      <div className="distribution-table-wrap">
        <div className="distribution-table" role="list" aria-label={`${region.label} 妖盟列表`}>
          {region.alliances.map((alliance) => (
            <Link
              key={alliance.id}
              to={ownedAlliancePath(alliance)}
              className="distribution-alliance-row"
              role="listitem"
              aria-label={`查看妖盟 ${alliance.name} 详情`}
            >
              <span className={`distribution-rank ${alliance.rank != null && alliance.rank <= 3 ? 'top' : ''}`}>
                {alliance.rank ?? '—'}
              </span>
              <span className="distribution-alliance-name">
                <strong>{alliance.name}</strong>
                {alliance.allianceTag && (
                  <span
                    className="distribution-alliance-tag"
                    style={{ '--tag-color': alliance.allianceTag.color } as CSSProperties}
                  >
                    {alliance.allianceTag.name}
                  </span>
                )}
              </span>
              <span className="distribution-union-id">#{alliance.unionId}</span>
              <span className="distribution-server">
                {alliance.memberCount ? `${formatNumber(alliance.memberCount)} 人` : '—'}
              </span>
              <PowerText value={alliance.totalPower} className="distribution-power" />
            </Link>
          ))}
        </div>
      </div>
    </article>
  )
})
