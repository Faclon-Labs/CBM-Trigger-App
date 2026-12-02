import { useEffect, useMemo, useState } from 'react'
import { CBM_CONFIG, type CbmSensorKey } from '../config/cbm'
import type { DeviceInventoryRow } from '../services/cbmParser'
import type { SensorAlertEntry } from '../services/alertConfig'
import { effectiveThresholds, hasEscalation, rowIssues } from '../features/inventory/validation'

export type ConfigStatusFilter = 'all' | 'configured' | 'unconfigured'
export type EscalationStatusFilter = 'all' | 'complete' | 'missing'

/** Distinct effective limit values; null = rows with no limit set. */
export type LimitValue = number | null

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
  /** Excel-style limit-column value filters (effective = override ?? meta). */
  warningLimits: LimitValue[]
  criticalLimits: LimitValue[]
}

const EMPTY_FILTERS: InventoryFilters = {
  areas: [],
  assetType: null,
  sensor: CBM_CONFIG.sensorOrder[0],
  search: '',
  searchTerms: [],
  configStatus: 'all',
  escalationStatus: 'all',
  warningLimits: [],
  criticalLimits: [],
}

export const UNKNOWN_BUCKET = 'Unknown'

/** All areas a row belongs to (via its parent asset); Unknown when none. */
function rowAreas(row: DeviceInventoryRow): string[] {
  return row.areas.length > 0 ? row.areas : [UNKNOWN_BUCKET]
}

function matchesSearch(row: DeviceInventoryRow, term: string, withAssetType: boolean): boolean {
  if (row.devName.toLowerCase().includes(term)) return true
  if (row.devID.toLowerCase().includes(term)) return true
  if (rowAreas(row).some((a) => a.toLowerCase().includes(term))) return true
  if (withAssetType && (row.assetType ?? UNKNOWN_BUCKET).toLowerCase().includes(term)) return true
  return (row.raw.sensors ?? []).some((s) => s.sensorName?.toLowerCase().includes(term))
}

/** `assetAreaOptions` — the Area list from asset metadata ("Filter 1"). */
export function useInventoryFilters(
  rows: DeviceInventoryRow[],
  assetAreaOptions: string[],
  getEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry,
  /** Settings: false hides the Electrical/Mechanical dimension. */
  assetTypeEnabled = true,
) {
  const [filters, setFilters] = useState<InventoryFilters>(EMPTY_FILTERS)

  // Limit values are sensor-specific — switching sensors resets them.
  useEffect(() => {
    setFilters((f) =>
      f.warningLimits.length > 0 || f.criticalLimits.length > 0
        ? { ...f, warningLimits: [], criticalLimits: [] }
        : f,
    )
  }, [filters.sensor])

  /**
   * One row-matching predicate shared by the table and the dropdown option
   * lists. `ignoreBound` drops that column's own value filter so its
   * dropdown offers every value reachable under the OTHER active filters —
   * Excel-style cascading (a warning selection narrows the critical list).
   */
  const rowMatches = useMemo(() => {
    const terms = [...filters.searchTerms, filters.search]
      .map((t) => t.trim().toLowerCase())
      .filter(Boolean)
    return (row: DeviceInventoryRow, ignoreBound?: 'warning' | 'critical'): boolean => {
      if (filters.areas.length > 0 && !rowAreas(row).some((a) => filters.areas.includes(a)))
        return false
      if (
        assetTypeEnabled &&
        filters.assetType &&
        (row.assetType ?? UNKNOWN_BUCKET) !== filters.assetType
      )
        return false
      if (terms.some((term) => !matchesSearch(row, term, assetTypeEnabled))) return false

      const warningActive = ignoreBound !== 'warning' && filters.warningLimits.length > 0
      const criticalActive = ignoreBound !== 'critical' && filters.criticalLimits.length > 0
      if (
        filters.configStatus !== 'all' ||
        filters.escalationStatus !== 'all' ||
        warningActive ||
        criticalActive
      ) {
        const entry = getEntry(row.devID, filters.sensor)
        if (!matchesConfig(row, entry, filters)) return false
        if (warningActive || criticalActive) {
          const { pair } = effectiveThresholds(row, entry, filters.sensor)
          if (warningActive && !filters.warningLimits.includes(pair.warning)) return false
          if (criticalActive && !filters.criticalLimits.includes(pair.critical)) return false
        }
      }
      return true
    }
  }, [filters, getEntry, assetTypeEnabled])

  /** Distinct effective values per bound, cascaded by the other filters. */
  const limitOptions = useMemo(() => {
    const collect = (bound: 'warning' | 'critical'): LimitValue[] => {
      const values = new Set<LimitValue>()
      for (const row of rows) {
        if (!rowMatches(row, bound)) continue
        const entry = getEntry(row.devID, filters.sensor)
        values.add(effectiveThresholds(row, entry, filters.sensor).pair[bound])
      }
      return [...values].sort((a, b) => (a == null ? 1 : b == null ? -1 : a - b))
    }
    return { warning: collect('warning'), critical: collect('critical') }
  }, [rows, rowMatches, getEntry, filters.sensor])

  const areaOptions = useMemo(() => {
    const options = [...assetAreaOptions]
    if (rows.some((r) => r.areas.length === 0)) {
      options.push(UNKNOWN_BUCKET)
    }
    return options
  }, [assetAreaOptions, rows])

  const assetTypeOptions = useMemo(() => {
    if (!assetTypeEnabled) return []
    const options: string[] = CBM_CONFIG.assetTypeRules.map((r) => r.type)
    if (rows.some((r) => r.assetType === null)) {
      options.push(UNKNOWN_BUCKET)
    }
    return options
  }, [rows, assetTypeEnabled])

  const filtered = useMemo(() => rows.filter((row) => rowMatches(row)), [rows, rowMatches])

  const activeCount =
    filters.areas.length +
    filters.searchTerms.length +
    (assetTypeEnabled && filters.assetType ? 1 : 0) +
    (filters.search.trim() ? 1 : 0) +
    (filters.configStatus !== 'all' ? 1 : 0) +
    (filters.escalationStatus !== 'all' ? 1 : 0) +
    (filters.warningLimits.length > 0 ? 1 : 0) +
    (filters.criticalLimits.length > 0 ? 1 : 0)

  return {
    filters,
    setFilters,
    clearFilters: () => setFilters((f) => ({ ...EMPTY_FILTERS, sensor: f.sensor })),
    /** Show exactly one device on one sensor (cross-page deep link). */
    focusDevice: (devID: string, sensor: CbmSensorKey) =>
      setFilters({ ...EMPTY_FILTERS, sensor, searchTerms: [devID] }),
    filtered,
    areaOptions,
    assetTypeOptions,
    limitOptions,
    activeCount,
  }
}

function matchesConfig(
  row: DeviceInventoryRow,
  entry: SensorAlertEntry,
  filters: InventoryFilters,
): boolean {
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
