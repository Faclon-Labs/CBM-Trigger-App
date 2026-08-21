import { Repeat } from 'lucide-react'
import {
  alertTypeFor,
  durationFor,
  isSplit,
  type BaseNotification,
  type Duration,
  type EscalationLevel,
} from '../../services/alertConfig'
import { formatLevelTime } from './format'

type Slot = (Duration & { bySeverity?: { warning: Duration; critical: Duration } }) | EscalationLevel

/**
 * A slot's wait time in a table cell: one value when both severities share
 * it, or "30min · 1hr" (warning · critical, severity-tinted) when split.
 */
export function SlotDuration({ slot }: { slot: Slot }) {
  if (!isSplit(slot)) {
    return <span className="esc-buffer">{formatLevelTime(slot)}</span>
  }
  return (
    <span className="esc-buffer esc-buffer-split">
      <span className="dur-warning">{formatLevelTime(durationFor(slot, 'warning'))}</span>
      <span className="dur-sep" aria-hidden="true">
        ·
      </span>
      <span className="dur-critical">{formatLevelTime(durationFor(slot, 'critical'))}</span>
    </span>
  )
}

/**
 * Repeat marker on a Base cell — shown only for the non-default "alert
 * always" (engine nType alwaysAlert), so the common case stays clean.
 */
export function AlertTypeBadge({ base }: { base: BaseNotification | undefined }) {
  const warning = alertTypeFor(base, 'warning')
  const critical = alertTypeFor(base, 'critical')
  if (warning === 'once' && critical === 'once') return null
  const both = warning === 'always' && critical === 'always'
  return (
    <span
      className="alert-badge"
      data-testid="alert-badge"
      title={both ? 'Alerts always' : `Alerts always (${warning === 'always' ? 'warning' : 'critical'} only)`}
    >
      <Repeat size={11} aria-hidden="true" />
      {!both && <span className="alert-badge-side">{warning === 'always' ? 'W' : 'C'}</span>}
    </span>
  )
}
