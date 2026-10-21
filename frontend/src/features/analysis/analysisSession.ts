import { EMPTY_ANALYSIS_FILTERS, normalizeFilters, type AnalysisFilters } from './analytics'

export type AnalysisPreset = '24h' | '7d' | '30d' | 'custom'

export interface AnalysisDateRange {
  start: Date
  end: Date
}

/**
 * The page's investigation context, kept for the session so a jump into
 * Trigger Management and back (which remounts the page) lands on the same
 * window and filters. `now` is re-anchored once it is older than a few
 * minutes so a rolling preset does not go stale.
 */
export interface AnalysisSession {
  preset: AnalysisPreset
  custom: AnalysisDateRange | null
  filters: AnalysisFilters
  now: number
}

const NOW_MAX_AGE_MS = 5 * 60_000

let session: AnalysisSession = {
  preset: '7d',
  custom: null,
  filters: EMPTY_ANALYSIS_FILTERS,
  now: 0,
}

export function readAnalysisSession(): AnalysisSession {
  const now = Date.now()
  if (session.now === 0 || now - session.now > NOW_MAX_AGE_MS) session = { ...session, now }
  session = { ...session, filters: normalizeFilters(session.filters) }
  return session
}

export function writeAnalysisSession(next: Partial<AnalysisSession>): void {
  session = { ...session, ...next }
}

/** Tests and a hard reset use this; nothing in the UI does. */
export function resetAnalysisSession(): void {
  session = { preset: '7d', custom: null, filters: EMPTY_ANALYSIS_FILTERS, now: 0 }
}
