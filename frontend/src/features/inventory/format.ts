import {
  compactDurationLabel,
  durationFor,
  isSplit,
  type Duration,
  type EscalationLevel,
} from '../../services/alertConfig'

/** {time: 2, timeFormat: "hour"} → "2hr"; {30, "minute"} → "30min". */
export function formatLevelTime(level: Pick<EscalationLevel, 'time' | 'timeFormat'>): string {
  return compactDurationLabel(level)
}

/**
 * A slot's wait time as plain text: "30min" shared, "30min | 1hr" when
 * warning and critical differ. Same syntax the Excel duration cell uses.
 */
export function formatSlotTime(
  slot: Duration & { bySeverity?: { warning: Duration; critical: Duration } },
): string {
  if (!isSplit(slot)) return formatLevelTime(slot)
  return `${formatLevelTime(durationFor(slot, 'warning'))} | ${formatLevelTime(durationFor(slot, 'critical'))}`
}

/**
 * Remaining time for a progress label: "under a minute left", "~5 min left",
 * "~1 hr 35 min left". Minutes round UP so the estimate never reads zero.
 */
export function formatRemaining(ms: number): string {
  if (ms < 60_000) return 'under a minute left'
  const mins = Math.ceil(ms / 60_000)
  if (mins < 60) return `~${mins} min left`
  const hours = Math.floor(mins / 60)
  const rest = mins % 60
  return `~${hours} hr${rest > 0 ? ` ${rest} min` : ''} left`
}

/** Total minutes → the same compact label: 120 → "2hr", 45 → "45min". */
export function formatMinutes(minutes: number): string {
  return minutes > 0 && minutes % 60 === 0 ? `${minutes / 60}hr` : `${minutes}min`
}
