import type { EscalationLevel } from '../../services/alertConfig'

/** {time: 2, timeFormat: "hour"} → "2hr"; {30, "minute"} → "30min". */
export function formatLevelTime(level: Pick<EscalationLevel, 'time' | 'timeFormat'>): string {
  return `${level.time}${level.timeFormat === 'hour' ? 'hr' : 'min'}`
}
