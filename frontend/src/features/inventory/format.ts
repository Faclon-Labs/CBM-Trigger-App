import {
  durationFor,
  isSplit,
  type Duration,
  type EscalationLevel,
} from '../../services/alertConfig'

/** {time: 2, timeFormat: "hour"} → "2hr"; {30, "minute"} → "30min". */
export function formatLevelTime(level: Pick<EscalationLevel, 'time' | 'timeFormat'>): string {
  return `${level.time}${level.timeFormat === 'hour' ? 'hr' : 'min'}`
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

/** Total minutes → the same compact label: 120 → "2hr", 45 → "45min". */
export function formatMinutes(minutes: number): string {
  return minutes > 0 && minutes % 60 === 0 ? `${minutes / 60}hr` : `${minutes}min`
}
