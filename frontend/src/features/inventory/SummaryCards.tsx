import type { LucideIcon } from 'lucide-react'
import { Activity, ShieldCheck, PauseCircle, AlertTriangle, AlertOctagon, Hourglass } from 'lucide-react'
import { Card } from '@faclon-labs/design-sdk/Card'
import { CardBody } from '@faclon-labs/design-sdk/CardBody'
import type { InventorySummary } from './summary'

interface SummaryCardsProps {
  summary: InventorySummary
  sensorLabel: string
  /** Devices with edits not yet persisted (clears when the save lands). */
  pendingCount: number
}

interface MetricSpec {
  key: keyof InventorySummary | 'pending'
  label: string
  scope: 'all' | 'sensor' | 'bulk'
  tone: 'blue' | 'green' | 'gray' | 'amber' | 'red' | 'violet'
  icon: LucideIcon
}

const METRICS: MetricSpec[] = [
  { key: 'devices', label: 'Devices', scope: 'all', tone: 'blue', icon: Activity },
  { key: 'configured', label: 'Configured', scope: 'sensor', tone: 'green', icon: ShieldCheck },
  { key: 'disabled', label: 'Disabled', scope: 'sensor', tone: 'gray', icon: PauseCircle },
  { key: 'missingEscalation', label: 'Missing escalation', scope: 'sensor', tone: 'amber', icon: AlertTriangle },
  { key: 'thresholdExceptions', label: 'Threshold exceptions', scope: 'sensor', tone: 'red', icon: AlertOctagon },
  { key: 'pending', label: 'Pending changes', scope: 'bulk', tone: 'violet', icon: Hourglass },
]

/**
 * Metric tiles: one design-sdk Card per number, tinted by tone — colored
 * value + label left, icon medallion right, accent rail along the top.
 */
export function SummaryCards({ summary, sensorLabel, pendingCount }: SummaryCardsProps) {
  return (
    <div className="kpi-strip" data-testid="summary-cards">
      {METRICS.map(({ key, label, scope, tone, icon: Icon }) => {
        const value = key === 'pending' ? pendingCount : summary[key]
        return (
          <Card key={key}>
            <CardBody>
              <div className={`kpi-metric kpi-metric-${tone}`}>
                <div className="kpi-metric-text">
                  <span className={`kpi-number kpi-number-${tone}`}>{value}</span>
                  <span className="kpi-metric-label">{label}</span>
                  <span className="kpi-metric-scope">
                    {scope === 'all' ? 'All sensors' : scope === 'bulk' ? 'Bulk updates' : sensorLabel}
                  </span>
                </div>
                <span className={`kpi-icon kpi-icon-${tone}`} aria-hidden="true">
                  <Icon size={18} />
                </span>
              </div>
            </CardBody>
          </Card>
        )
      })}
    </div>
  )
}
