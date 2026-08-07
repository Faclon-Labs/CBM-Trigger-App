import { useMemo, useState } from 'react'
import { CBM_CONFIG, type CbmSensorKey } from '../config/cbm'
import type { DeviceInventoryRow } from '../services/cbmParser'
import type { SensorAlertEntry } from '../services/alertConfig'
import { hasEscalation, rowIssues } from '../features/inventory/validation'

export type ConfigStatusFilter = 'all' | 'configured' | 'unconfigured'
export type EscalationStatusFilter = 'all' | 'complete' | 'missing'

export interface InventoryFilters {
  areas: string[]
  /** Asset type value or null = All. */
  assetType: string | null
  /** View mode: which sensor's policy the table shows. */
  sensor: CbmSensorKey
  /** Live text in the search box (filters as you type). */
  search: string
  /** Committed search chips (Enter); ALL terms must match (AND). */
  searchTerms: string[]
  /** Devices with / without a configured escalation policy. */
  configStatus: ConfigStatusFilter
  /** complete = escalation chain with no gaps; missing = enabled but none. */
  escalationStatus: EscalationStatusFilter
  enabledOnly: boolean
}

const EMPTY_FILTERS: InventoryFilters = {
  areas: [],
  assetType: null,
  sensor: CBM_CONFIG.sensorOrder[0],
  search: '',
  searchTerms: [],
  configStatus: 'all',
  escalationStatus: 'all',
  enabledOnly: false,
}

export const UNKNOWN_BUCKET = 'Unknown'

/** All areas a row belongs to (via its parent asset); Unknown when none. */
function rowAreas(row: DeviceInventoryRow): string[] {
  return row.areas.length > 0 ? row.areas : [UNKNOWN_BUCKET]
}

function matchesSearch(row: DeviceInventoryRow, term: string): boolean {
  if (row.devName.toLowerCase().includes(term)) return true
  if (row.devID.toLowerCase().includes(term)) return true
  if (rowAreas(row).some((a) => a.toLowerCase().includes(term))) return true
  if ((row.assetType ?? UNKNOWN_BUCKET).toLowerCase().includes(term)) return true
  return (row.raw.sensors ?? []).some((s) => s.sensorName?.toLowerCase().includes(term))
}

/** `assetAreaOptions` — the Area list from asset metadata ("Filter 1"). */
export function useInventoryFilters(
  rows: DeviceInventoryRow[],
  assetAreaOptions: string[],
  getEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry,
) {
  const [filters, setFilters] = useState<InventoryFilters>(EMPTY_FILTERS)

  const areaOptions = useMemo(() => {
    const options = [...assetAreaOptions]
    if (rows.some((r) => r.areas.length === 0)) {
      options.push(UNKNOWN_BUCKET)
    }
    return options
  }, [assetAreaOptions, rows])

  const assetTypeOptions = useMemo(() => {
    const options: string[] = CBM_CONFIG.assetTypeRules.map((r) => r.type)
    if (rows.some((r) => r.assetType === null)) {
      options.push(UNKNOWN_BUCKET)
    }
    return options
  }, [rows])

  const filtered = useMemo(() => {
    // Committed chips + the live input, AND-combined: each successive term
    // narrows the previous result set.
    const terms = [...filters.searchTerms, filters.search]
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
    return rows.filter((row) => {
      if (filters.areas.length > 0 && !rowAreas(row).some((a) => filters.areas.includes(a)))
        return false
      if (filters.assetType && (row.assetType ?? UNKNOWN_BUCKET) !== filters.assetType)
        return false
      if (terms.some((term) => !matchesSearch(row, term))) return false

      if (
        filters.configStatus !== 'all' ||
        filters.escalationStatus !== 'all' ||
        filters.enabledOnly
      ) {
        const entry = getEntry(row.devID, filters.sensor)
        if (!matchesConfig(row, entry, filters)) return false
      }
      return true
    })
  }, [rows, filters, getEntry])

  const activeCount =
    filters.areas.length +
    filters.searchTerms.length +
    (filters.assetType ? 1 : 0) +
    (filters.search.trim() ? 1 : 0) +
    (filters.configStatus !== 'all' ? 1 : 0) +
    (filters.escalationStatus !== 'all' ? 1 : 0) +
    (filters.enabledOnly ? 1 : 0)

  return {
    filters,
    setFilters,
    clearFilters: () => setFilters((f) => ({ ...EMPTY_FILTERS, sensor: f.sensor })),
    filtered,
    areaOptions,
    assetTypeOptions,
    activeCount,
  }
}

function matchesConfig(
  row: DeviceInventoryRow,
  entry: SensorAlertEntry,
  filters: InventoryFilters,
): boolean {
  if (filters.enabledOnly && !entry.enabled) return false

  const configured = hasEscalation(entry)
  if (filters.configStatus === 'configured' && !configured) return false
  if (filters.configStatus === 'unconfigured' && configured) return false

  if (filters.escalationStatus === 'complete') {
    if (!configured) return false
    if (rowIssues(row, entry, filters.sensor).some((i) => i.kind === 'escalation-gap')) return false
  }
  if (filters.escalationStatus === 'missing') {
    if (!(entry.enabled && !configured)) return false
  }
  return true
}
