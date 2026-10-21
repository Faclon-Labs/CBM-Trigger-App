import { Activity, ShieldCheck, PauseCircle, AlertTriangle, AlertOctagon, Hourglass } from 'lucide-react'
import { KpiStrip, type KpiItem } from '../../components/KpiStrip'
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
  tone: KpiItem['tone']
  icon: KpiItem['icon']
}

const METRICS: MetricSpec[] = [
  { key: 'devices', label: 'Devices', scope: 'all', tone: 'blue', icon: Activity },
  { key: 'configured', label: 'Configured', scope: 'sensor', tone: 'green', icon: ShieldCheck },
  { key: 'disabled', label: 'Disabled', scope: 'sensor', tone: 'gray', icon: PauseCircle },
  { key: 'missingEscalation', label: 'Missing escalation', scope: 'sensor', tone: 'amber', icon: AlertTriangle },
  { key: 'thresholdExceptions', label: 'Threshold exceptions', scope: 'sensor', tone: 'red', icon: AlertOctagon },
  { key: 'pending', label: 'Pending changes', scope: 'bulk', tone: 'violet', icon: Hourglass },
]

/** The trigger page's six policy metrics on the shared KPI strip. */
export function SummaryCards({ summary, sensorLabel, pendingCount }: SummaryCardsProps) {
  const items: KpiItem[] = METRICS.map(({ key, label, scope, tone, icon }) => ({
    key,
    label,
    tone,
    icon,
    value: key === 'pending' ? pendingCount : summary[key],
    note: scope === 'all' ? 'All sensors' : scope === 'bulk' ? 'Bulk updates' : sensorLabel,
  }))
  return <KpiStrip items={items} columns={6} testId="summary-cards" />
}
