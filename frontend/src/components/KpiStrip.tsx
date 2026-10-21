import type { LucideIcon } from 'lucide-react'
import { Card } from '@faclon-labs/design-sdk/Card'
import { CardBody } from '@faclon-labs/design-sdk/CardBody'
import './kpi.css'

export type KpiTone = 'blue' | 'green' | 'gray' | 'amber' | 'red' | 'violet'

export interface KpiItem {
  key: string
  label: string
  value: string | number
  tone: KpiTone
  icon: LucideIcon
  /** Small line under the label: scope, comparison, ratio… */
  note?: string
  /** Colours the note: 'up' = more than before, 'down' = fewer. */
  noteTone?: 'up' | 'down' | 'flat'
}

interface KpiStripProps {
  items: KpiItem[]
  /** Track count at full width; halves on tablet, quarters on phone. */
  columns?: 4 | 6
  testId?: string
}

/**
 * Metric tiles: one design-sdk Card per number, tinted by tone — coloured
 * value + label left, icon medallion right, accent rail along the top.
 */
export function KpiStrip({ items, columns = 6, testId }: KpiStripProps) {
  return (
    <div className={`kpi-strip kpi-strip-${columns}`} data-testid={testId}>
      {items.map(({ key, label, value, tone, icon: Icon, note, noteTone }) => (
        <Card key={key}>
          <CardBody>
            <div className={`kpi-metric kpi-metric-${tone}`} data-testid={`kpi-${key}`}>
              <div className="kpi-metric-text">
                <span className={`kpi-number kpi-number-${tone}`} data-testid={`kpi-${key}-value`}>
                  {value}
                </span>
                <span className="kpi-metric-label">{label}</span>
                {note && (
                  <span className={`kpi-metric-scope${noteTone ? ` kpi-note-${noteTone}` : ''}`}>{note}</span>
                )}
              </div>
              <span className={`kpi-icon kpi-icon-${tone}`} aria-hidden="true">
                <Icon size={18} />
              </span>
            </div>
          </CardBody>
        </Card>
      ))}
    </div>
  )
}
