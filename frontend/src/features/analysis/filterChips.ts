import { CBM_CONFIG } from '../../config/cbm'
import type { AnalysisFilters, EscalationFilter, ReadFilter } from './analytics'

export const READ_LABELS: Record<ReadFilter, string> = { all: 'All', unread: 'Unacknowledged', read: 'Acknowledged' }
export const ESCALATION_LABELS: Record<EscalationFilter, string> = { all: 'All', escalated: 'Escalated', base: 'Not escalated' }

export interface FilterChip {
  key: string
  label: string
  onDismiss: () => void
}

/** The removable chips for every active filter, in display order. */
export function filterChips(
  filters: AnalysisFilters,
  setFilters: React.Dispatch<React.SetStateAction<AnalysisFilters>>,
): FilterChip[] {
  const chips: FilterChip[] = []
  for (const area of filters.areas) {
    chips.push({
      key: `area:${area}`,
      label: `Area: ${area}`,
      onDismiss: () => setFilters((f) => ({ ...f, areas: f.areas.filter((a) => a !== area) })),
    })
  }
  if (filters.assetType) {
    chips.push({ key: 'assetType', label: `Asset: ${filters.assetType}`, onDismiss: () => setFilters((f) => ({ ...f, assetType: null })) })
  }
  if (filters.sensor) {
    chips.push({
      key: 'sensor',
      label: `Sensor: ${CBM_CONFIG.sensors[filters.sensor].label}`,
      onDismiss: () => setFilters((f) => ({ ...f, sensor: null })),
    })
  }
  if (filters.severity) {
    chips.push({
      key: 'severity',
      label: `Severity: ${CBM_CONFIG.severity[filters.severity].label}`,
      onDismiss: () => setFilters((f) => ({ ...f, severity: null })),
    })
  }
  if (filters.read !== 'all') {
    chips.push({ key: 'read', label: READ_LABELS[filters.read], onDismiss: () => setFilters((f) => ({ ...f, read: 'all' })) })
  }
  if (filters.escalation !== 'all') {
    chips.push({
      key: 'escalation',
      label: `Escalation: ${ESCALATION_LABELS[filters.escalation]}`,
      onDismiss: () => setFilters((f) => ({ ...f, escalation: 'all' })),
    })
  }
  if (filters.search.trim()) {
    chips.push({
      key: 'search',
      label: `Search: “${filters.search.trim()}”`,
      onDismiss: () => setFilters((f) => ({ ...f, search: '' })),
    })
  }
  return chips
}

