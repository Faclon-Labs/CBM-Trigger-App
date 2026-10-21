import type { Metric } from './analytics'

/** "12 Oct 2026, 14:05" in the browser locale. */
export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/** "12 Oct, 14:05" — day and time, for events days apart. */
export function formatDayTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}

/** "10:24 AM" — the clock time of a load, for the "Last updated" line. */
export function formatTime(ms: number): string {
  return new Date(ms).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
}

/** Milliseconds → "45s", "12 min", "1.5 hr"; null when unknown. */
export function formatDurationMs(ms: number | null): string {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—'
  if (ms < 60_000) return `${Math.round(ms / 1000)}s`
  const minutes = ms / 60_000
  if (minutes < 60) return `${Math.round(minutes)} min`
  const hours = minutes / 60
  return `${Math.round(hours * 10) / 10} hr`
}

export interface DeltaDisplay {
  /** Direction glyph; colour follows `tone` (more alerts = unfavourable). */
  arrow: '↑' | '↓' | '—'
  text: string
  /** 'up' = more alerts than before (unfavourable), 'down' = fewer. */
  tone: 'up' | 'down' | 'flat'
}

/**
 * "12% vs previous 7 days" — relative when the previous window had alerts,
 * absolute ("+6") when it had none, so a change from zero never divides.
 */
export function deltaDisplay(metric: Metric, periodLabel: string): DeltaDisplay {
  const diff = metric.value - metric.previous
  if (diff === 0) return { arrow: '—', text: `no change vs ${periodLabel}`, tone: 'flat' }
  const magnitude =
    metric.previous > 0 ? `${Math.round((Math.abs(diff) / metric.previous) * 100)}%` : `${diff > 0 ? '+' : '−'}${Math.abs(diff)}`
  return { arrow: diff > 0 ? '↑' : '↓', text: `${magnitude} vs ${periodLabel}`, tone: diff > 0 ? 'up' : 'down' }
}

/** Hours → "7 days" / "24 hours" for notes and file names. */
export function windowLabel(ms: number): string {
  const hours = Math.round(ms / 3_600_000)
  if (hours % 24 === 0 && hours >= 48) return `${hours / 24} days`
  if (hours === 24) return '24 hours'
  return `${hours} hours`
}

/** Thousands separator for counts in notes and tooltips. */
export function formatCount(n: number): string {
  return n.toLocaleString('en-US')
}
