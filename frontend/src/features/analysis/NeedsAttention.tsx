import { ArrowDownRight, ArrowUpRight, ListChecks, Minus, Siren } from 'lucide-react'
import { Badge } from '@faclon-labs/design-sdk/Badge'
import { Button } from '@faclon-labs/design-sdk/Button'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import { AnalysisCard } from './AnalysisCard'
import type { PointAnchor } from './HcChart'
import { TIER_LABELS, type AttentionRow, type AttentionTier } from './priority'
import { formatCount, formatDayTime } from './format'

interface NeedsAttentionProps {
  rows: AttentionRow[]
  loading?: boolean
  onViewAlerts: (devID: string, anchor: PointAnchor) => void
  onOpenDevice: (devID: string, sensor: CbmSensorKey) => void
}

const TIER_BADGE: Record<AttentionTier, 'Negative' | 'Notice' | 'Neutral'> = { act: 'Negative', plan: 'Notice', watch: 'Neutral' }

function Trend({ current, previous }: { current: number; previous: number }) {
  if (previous === 0) return <span className="trend-cell is-up">New</span>
  const diff = current - previous
  if (diff === 0)
    return (
      <span className="trend-cell is-flat">
        <Minus size={12} aria-hidden="true" /> Same
      </span>
    )
  const pct = Math.round((Math.abs(diff) / previous) * 100)
  return (
    <span className={`trend-cell ${diff > 0 ? 'is-up' : 'is-down'}`} title={`${previous} in the previous period`}>
      {diff > 0 ? <ArrowUpRight size={12} aria-hidden="true" /> : <ArrowDownRight size={12} aria-hidden="true" />}
      {pct}%
    </span>
  )
}

/**
 * Devices ranked by how urgently they need someone: tier, the reasons
 * behind it, the sensors involved and a suggested next step. "View alerts"
 * pins the incident card to the row; the arrow opens the device's policy.
 * The table keeps a fixed height and scrolls its rows under a pinned header.
 */
export function NeedsAttention({ rows, loading, onViewAlerts, onOpenDevice }: NeedsAttentionProps) {
  const tiers = { act: 0, plan: 0, watch: 0 }
  for (const row of rows) tiers[row.tier]++

  return (
    <AnalysisCard
      icon={Siren}
      tone="critical"
      title="Needs attention"
      note={
        <span data-testid="attention-summary">
          {rows.length === 0
            ? 'No device alerted in this window'
            : `${formatCount(rows.length)} device${rows.length === 1 ? '' : 's'} in alert · ranked by severity, escalation, acknowledgement, trend and recency`}
        </span>
      }
      className="span-12 attention-card"
      testId="needs-attention"
      actions={
        rows.length > 0 ? (
          <ul className="tier-legend" aria-label="Priority tiers">
            {(Object.keys(tiers) as AttentionTier[]).map((tier) => (
              <li key={tier} className={`tier-legend-item is-${tier}`} data-testid={`tier-count-${tier}`}>
                <span className="tier-legend-dot" aria-hidden="true" />
                {TIER_LABELS[tier]} <strong>{tiers[tier]}</strong>
              </li>
            ))}
          </ul>
        ) : undefined
      }
    >
      {loading ? (
        <div className="tile-skeleton attention-skeleton" aria-hidden="true" />
      ) : rows.length === 0 ? (
        <div className="attention-empty">
          <ListChecks size={18} aria-hidden="true" />
          Nothing to act on — no device fired an alert under the current filters.
        </div>
      ) : (
        <div className="an-table-scroll attention-scroll" data-testid="attention-scroll">
            <table className="an-table attention-table" data-testid="attention-table">
              <thead>
                <tr>
                  <th scope="col" className="col-left">Device</th>
                  <th scope="col">Priority</th>
                  <th scope="col" className="col-left">Why</th>
                  <th scope="col" className="col-left">Sensors</th>
                  <th scope="col" className="col-critical">Critical</th>
                  <th scope="col" className="col-warning">Warning</th>
                  <th scope="col">Max esc.</th>
                  <th scope="col">Last alert</th>
                  <th scope="col">Trend</th>
                  <th scope="col" className="col-left">Suggested action</th>
                  <th scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.device.devID} data-testid="attention-row" data-tier={row.tier}>
                    <td className="col-left attention-device">
                      <span className="attention-device-name" title={row.device.devName}>
                        {row.device.devName}
                      </span>
                      <span className="attention-device-meta">
                        {row.device.area} · {row.device.assetType}
                      </span>
                    </td>
                    <td>
                      <span className="attention-priority">
                        <Badge size="Small" color={TIER_BADGE[row.tier]} label={TIER_LABELS[row.tier]} />
                        <span className="attention-score" title="Priority score out of 100">
                          {row.score}
                        </span>
                      </span>
                    </td>
                    <td className="col-left">
                      <span className="reason-list">
                        {row.reasons.slice(0, 4).map((reason) => (
                          <span key={reason.key} className={`reason-chip is-${reason.tone}`}>
                            {reason.label}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td className="col-left">
                      <span className="reason-list">
                        {row.sensors.map((s) => (
                          <span key={s.sensor} className="sensor-chip" title={`${s.critical} critical · ${s.warning} warning`}>
                            <span className={`sensor-dot sensor-${s.sensor}`} aria-hidden="true" />
                            {CBM_CONFIG.sensors[s.sensor].label}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td className="col-critical num">{row.critical}</td>
                    <td className="col-warning num">{row.warning}</td>
                    <td>{row.maxLevel > 0 ? <span className="esc-pill">L{row.maxLevel}</span> : <span className="muted">—</span>}</td>
                    <td className="num muted">{formatDayTime(row.lastAt)}</td>
                    <td>
                      <Trend current={row.current} previous={row.previous} />
                    </td>
                    <td className="col-left attention-action" data-testid="attention-action">
                      {row.actions.map((action) => (
                        <span key={action} className="attention-action-line">
                          {action}
                        </span>
                      ))}
                    </td>
                    <td>
                      <span className="attention-buttons">
                        <Button
                          size="Small"
                          variant="Secondary"
                          label="View alerts"
                          data-testid="attention-view"
                          onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
                            const r = event.currentTarget.getBoundingClientRect()
                            onViewAlerts(row.device.devID, { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height })
                          }}
                        />
                        {row.device.known && (
                          <button
                            type="button"
                            className="icon-button"
                            aria-label={`Open ${row.device.devName} in Trigger Management`}
                            title="Open in Trigger Management"
                            data-testid="attention-open"
                            onClick={() => onOpenDevice(row.device.devID, row.primarySensor)}
                          >
                            <ArrowUpRight size={15} />
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
        </div>
      )}
    </AnalysisCard>
  )
}
