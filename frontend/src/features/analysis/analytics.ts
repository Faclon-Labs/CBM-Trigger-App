import { CBM_CONFIG, CBM_LEVELS, type CbmLevel, type CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import { isConfiguredBase, type CbmAlertConfig } from '../../services/alertConfig'
import { bucketKeys, type ClassifiedEvent } from '../../services/eventLog'
import { UNKNOWN_BUCKET } from '../../hooks/useInventoryFilters'
import { computePriorities } from './priority'

/**
 * Pure aggregation behind the Alert Analysis page: fired events (already
 * classified, then folded into incidents) × the device inventory × the
 * alert config → every tile, chart dataset and list. No React, no fetching — the test suites drive it
 * directly through window.__cbmAnalytics.
 */

export interface AnalysisWindow {
  /** Epoch ms, inclusive start / exclusive end. */
  start: number
  end: number
}

export type ReadFilter = 'all' | 'unread' | 'read'
export type EscalationFilter = 'all' | 'escalated' | 'base'

export interface AnalysisFilters {
  areas: string[]
  assetType: string | null
  sensor: CbmSensorKey | null
  severity: CbmLevel | null
  read: ReadFilter
  escalation: EscalationFilter
  /** Free text matched against device name / id, areas, asset and sensor. */
  search: string
}

export const EMPTY_ANALYSIS_FILTERS: AnalysisFilters = {
  areas: [],
  assetType: null,
  sensor: null,
  severity: null,
  read: 'all',
  escalation: 'all',
  search: '',
}

/** A stored filter object reduced to the current keys (drops anything unknown). */
export function normalizeFilters(raw: Partial<AnalysisFilters> | null | undefined): AnalysisFilters {
  const out = { ...EMPTY_ANALYSIS_FILTERS }
  if (!raw) return out
  for (const key of Object.keys(EMPTY_ANALYSIS_FILTERS) as (keyof AnalysisFilters)[]) {
    if (raw[key] !== undefined) (out as Record<string, unknown>)[key] = raw[key]
  }
  return out
}

/** Number of filter dimensions in use (chips, not individual values). */
export function countActiveFilters(filters: AnalysisFilters): number {
  return (
    filters.areas.length +
    (filters.assetType ? 1 : 0) +
    (filters.sensor ? 1 : 0) +
    (filters.severity ? 1 : 0) +
    (filters.read !== 'all' ? 1 : 0) +
    (filters.escalation !== 'all' ? 1 : 0) +
    (filters.search.trim() ? 1 : 0)
  )
}

export interface Metric {
  value: number
  /** Same measure over the previous window of equal length. */
  previous: number
}

export interface DeviceRef {
  devID: string
  devName: string
  /** First area — the one the heat table attributes the device to. */
  area: string
  /** Every area the device belongs to (filters match any of them). */
  areas: string[]
  assetType: string
  assetName: string
  /** False for devIDs the inventory does not know. */
  known: boolean
}

export interface OffenderRow extends DeviceRef {
  critical: number
  warning: number
  escalated: number
  total: number
  perDay: number
  previousTotal: number
}

export interface DeterioratingRow extends DeviceRef {
  sensor: CbmSensorKey
  warningAt: number
  criticalAt: number
}

export interface SeriesBucket {
  key: string
  label: string
}

export interface HeatCell {
  warning: number
  critical: number
}

/**
 * One breach: a base alert plus the escalations the engine sent for it.
 * `level` is the highest escalation reached (0 = never escalated), `isRead`
 * is true only when every notification of the chain is read, and the
 * remaining event fields are the base alert's.
 */
export interface Incident extends ClassifiedEvent {
  /** Notifications in the chain (base + escalations). */
  notifications: number
  /** Event ids of every notification in the chain. */
  ids: string[]
  /** Time of the latest notification in the chain. */
  lastAt: number
  /** Every notification of the chain in send order (base first). */
  chain: { id: string; level: number; at: number; isRead: boolean }[]
}

export interface AlertRow extends Incident {
  device: DeviceRef
}

export interface AnalysisResult {
  total: Metric
  warning: Metric
  critical: Metric
  escalated: Metric
  unread: number
  other: number
  unknownDevices: number
  /** Incidents in the window before any filter (the "of N" in the filter row). */
  windowTotal: number
  devicesInAlert: { critical: number; warningOnly: number; previous: number }
  assetsAffected: Metric
  areasAffected: Metric
  coverage: { monitored: number; total: number }
  topOffenders: OffenderRow[]
  deteriorating: DeterioratingRow[]
  heat: {
    areas: string[]
    sensors: CbmSensorKey[]
    cells: Record<string, Partial<Record<CbmSensorKey, HeatCell>>>
    /** True when at least one in-scope device in the area carries the sensor's channel. */
    availability: Record<string, Partial<Record<CbmSensorKey, boolean>>>
    totals: Record<string, number>
  }
  series: { granularity: 'day' | 'hour'; buckets: SeriesBucket[]; warning: number[]; critical: number[] }
  hourOfDay: number[]
  bySensor: Record<CbmSensorKey, number>
  byAssetType: Record<string, number>
  healthy: DeviceRef[]
  unmonitored: DeviceRef[]
  /** Incidents in scope, newest first. */
  rows: AlertRow[]
  /** Incidents in scope for the previous window of equal length. */
  priorRows: AlertRow[]
}

const DAY_MS = 86_400_000
const HOUR_MS = 3_600_000
/** Windows up to this length chart hourly instead of daily. */
const HOURLY_MAX_MS = 36 * HOUR_MS

function toDeviceRef(row: DeviceInventoryRow): DeviceRef {
  return {
    devID: row.devID,
    devName: row.devName,
    area: row.area ?? UNKNOWN_BUCKET,
    areas: row.areas.length > 0 ? row.areas : [UNKNOWN_BUCKET],
    assetType: row.assetType ?? UNKNOWN_BUCKET,
    assetName: row.parentAssetName ?? UNKNOWN_BUCKET,
    known: true,
  }
}

const unknownDevice = (devID: string): DeviceRef => ({
  devID,
  devName: devID || UNKNOWN_BUCKET,
  area: UNKNOWN_BUCKET,
  areas: [UNKNOWN_BUCKET],
  assetType: UNKNOWN_BUCKET,
  assetName: UNKNOWN_BUCKET,
  known: false,
})

/** A device is monitored when any sensor policy is enabled with a base. */
export function isMonitored(
  config: CbmAlertConfig | null,
  devID: string,
  clusterMonitored?: Set<string>,
): boolean {
  // Cluster members alert through the cluster's definition; their own
  // per-device policy is retired, so membership alone means monitored.
  if (clusterMonitored?.has(devID)) return true
  const sensors = config?.devices[devID]
  if (!sensors) return false
  return Object.values(sensors).some((entry) => entry?.enabled && isConfiguredBase(entry.base))
}

/** Whether the device carries a live channel for the sensor (D35/D37/… ids). */
export function hasSensorChannel(row: DeviceInventoryRow, sensor: CbmSensorKey): boolean {
  const ids = CBM_CONFIG.sensors[sensor].sensorIds
  return (row.raw.sensors ?? []).some((s) => ids.includes(s.sensorId))
}

function rowPassesFilters(ref: DeviceRef, filters: AnalysisFilters): boolean {
  // Any of the device's areas qualifies — the same rule as Trigger Management.
  if (filters.areas.length > 0 && !filters.areas.some((area) => ref.areas.includes(area))) return false
  if (filters.assetType && ref.assetType !== filters.assetType) return false
  return true
}

function incidentPassesFilters(incident: Incident, filters: AnalysisFilters): boolean {
  if (filters.sensor && incident.sensor !== filters.sensor) return false
  if (filters.severity && incident.severity !== filters.severity) return false
  if (filters.read === 'unread' && incident.isRead) return false
  if (filters.read === 'read' && !incident.isRead) return false
  if (filters.escalation === 'escalated' && incident.level === 0) return false
  if (filters.escalation === 'base' && incident.level > 0) return false
  return true
}

/**
 * Folds escalation notifications into the breach they belong to: each
 * escalation joins the latest earlier base alert of the same device, sensor
 * and severity. An escalation whose base is outside the loaded range stands
 * as its own incident. Non-alert events pass through one-to-one.
 */
export function buildIncidents(events: ClassifiedEvent[]): Incident[] {
  const ordered = [...events].sort((a, b) => a.at - b.at)
  const open = new Map<string, Incident>()
  const out: Incident[] = []
  const link = (event: ClassifiedEvent) => ({ id: event.id, level: event.level, at: event.at, isRead: event.isRead })
  for (const event of ordered) {
    if (event.kind !== 'alert') {
      out.push({ ...event, notifications: 1, ids: [event.id], lastAt: event.at, chain: [link(event)] })
      continue
    }
    const key = `${event.devID}|${event.sensor}|${event.severity}`
    const base = event.level > 0 ? open.get(key) : undefined
    if (base) {
      base.level = Math.max(base.level, event.level)
      base.notifications++
      base.ids.push(event.id)
      base.chain.push(link(event))
      base.lastAt = event.at
      base.isRead = base.isRead && event.isRead
      continue
    }
    const incident: Incident = { ...event, notifications: 1, ids: [event.id], lastAt: event.at, chain: [link(event)] }
    out.push(incident)
    if (event.level === 0) open.set(key, incident)
  }
  return out
}

const bucketLabel = (key: string, granularity: 'day' | 'hour'): string => {
  if (granularity === 'hour') return `${key.slice(11, 13)}:00`
  const [, month, day] = key.split('-')
  const monthName = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][Number(month) - 1]
  return `${Number(day)} ${monthName ?? month}`
}

/** Every bucket key the window spans, zero-filled by the caller. */
export function windowBuckets(window: AnalysisWindow, timezone: string): { granularity: 'day' | 'hour'; buckets: SeriesBucket[] } {
  const granularity: 'day' | 'hour' = window.end - window.start <= HOURLY_MAX_MS ? 'hour' : 'day'
  const step = granularity === 'hour' ? HOUR_MS : DAY_MS
  const keys: string[] = []
  // Step from the start and keep distinct keys; sampling at a fixed stride
  // survives DST shifts because the key comes from the zone-aware formatter.
  for (let ms = window.start; ms < window.end + step; ms += step) {
    const k = bucketKeys(Math.min(ms, window.end - 1), timezone)
    const key = granularity === 'hour' ? k.hourKey : k.dateKey
    if (keys[keys.length - 1] !== key) keys.push(key)
    if (ms >= window.end) break
  }
  return { granularity, buckets: keys.map((key) => ({ key, label: bucketLabel(key, granularity) })) }
}

/** Long label of a bucket key for headers: "Tue, 14 Oct" or "14 Oct, 15:00–16:00". */
export function bucketKeyTitle(key: string): string {
  const [y, m, d] = key.slice(0, 10).split('-').map(Number)
  const date = new Date(y, (m ?? 1) - 1, d ?? 1)
  if (key.includes('T')) {
    const hour = Number(key.slice(11, 13))
    const next = String((hour + 1) % 24).padStart(2, '0')
    return `${date.toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}, ${key.slice(11, 13)}:00–${next}:00`
  }
  return date.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

export function computeAnalysis(
  events: ClassifiedEvent[],
  devices: DeviceInventoryRow[],
  config: CbmAlertConfig | null,
  window: AnalysisWindow,
  filters: AnalysisFilters,
  timezone: string,
  clusterMonitored?: Set<string>,
): AnalysisResult {
  const refs = new Map<string, DeviceRef>()
  for (const row of devices) refs.set(row.devID, toDeviceRef(row))
  const inventoryRows = devices.filter((row) => rowPassesFilters(refs.get(row.devID)!, filters))
  const inventoryRefs = inventoryRows.map((row) => refs.get(row.devID)!)
  const span = window.end - window.start
  const previous: AnalysisWindow = { start: window.start - span, end: window.start }
  const { granularity, buckets } = windowBuckets(window, timezone)
  const bucketKeyOf = (event: ClassifiedEvent) => (granularity === 'hour' ? event.hourKey : event.dateKey)
  const term = filters.search.trim().toLowerCase()
  const matchesSearch = (row: AlertRow): boolean =>
    term === '' ||
    row.device.devName.toLowerCase().includes(term) ||
    row.devID.toLowerCase().includes(term) ||
    row.device.areas.some((area) => area.toLowerCase().includes(term)) ||
    row.device.assetName.toLowerCase().includes(term) ||
    (row.sensor != null && CBM_CONFIG.sensors[row.sensor].label.toLowerCase().includes(term))

  // Scope: device filters → devIDs; incident filters → incidents. An
  // unknown device belongs to no area or asset type, so those filters
  // exclude it.
  const scoped = (incident: Incident): AlertRow | null => {
    if (!incidentPassesFilters(incident, filters)) return null
    const known = refs.get(incident.devID)
    let row: AlertRow | null
    if (known) row = rowPassesFilters(known, filters) ? { ...incident, device: known } : null
    else if (filters.areas.length > 0 || filters.assetType) row = null
    else row = { ...incident, device: unknownDevice(incident.devID) }
    return row && matchesSearch(row) ? row : null
  }
  const current: AlertRow[] = []
  const prior: AlertRow[] = []
  // Devices that fired on ANY sensor this window, under the device filters
  // only — a sensor or severity filter must not turn an alerting device "healthy".
  const alertedAny = new Set<string>()
  let windowTotal = 0
  for (const incident of buildIncidents(events)) {
    const inWindow = incident.at >= window.start && incident.at < window.end
    if (inWindow && incident.kind === 'alert') {
      windowTotal++
      const known = refs.get(incident.devID)
      if (known && rowPassesFilters(known, filters)) alertedAny.add(incident.devID)
    }
    const row = scoped(incident)
    if (!row) continue
    if (inWindow) current.push(row)
    else if (incident.at >= previous.start && incident.at < previous.end) prior.push(row)
  }
  current.sort((a, b) => b.at - a.at)

  const alerts = current.filter((e) => e.kind === 'alert')
  const priorAlerts = prior.filter((e) => e.kind === 'alert')
  const count = (list: AlertRow[], pick: (e: AlertRow) => boolean) => list.filter(pick).length
  const metric = (pick: (e: AlertRow) => boolean): Metric => ({
    value: count(alerts, pick),
    previous: count(priorAlerts, pick),
  })
  const distinct = (list: AlertRow[], pick: (e: AlertRow) => string | null) =>
    new Set(list.map(pick).filter((v): v is string => v != null && v !== UNKNOWN_BUCKET)).size

  // Devices in alert, by worst severity seen.
  const worst = new Map<string, CbmLevel>()
  for (const e of alerts) {
    if (!refs.has(e.devID)) continue
    const prev = worst.get(e.devID)
    if (e.severity === 'critical' || !prev) worst.set(e.devID, e.severity ?? 'warning')
  }
  let criticalDevices = 0
  for (const level of worst.values()) if (level === 'critical') criticalDevices++

  // Top offenders, by total alerts (ties: more critical first).
  const offenders = new Map<string, OffenderRow>()
  for (const e of alerts) {
    const ref = e.device
    let row = offenders.get(ref.devID)
    if (!row) {
      row = { ...ref, critical: 0, warning: 0, escalated: 0, total: 0, perDay: 0, previousTotal: 0 }
      offenders.set(ref.devID, row)
    }
    row.total++
    if (e.severity === 'critical') row.critical++
    else row.warning++
    if (e.level > 0) row.escalated++
  }
  for (const e of priorAlerts) {
    const row = offenders.get(e.devID)
    if (row) row.previousTotal++
  }
  const days = Math.max(span / DAY_MS, 1 / 24)
  const topOffenders = [...offenders.values()]
    .map((row) => ({ ...row, perDay: Math.round((row.total / days) * 10) / 10 }))
    .sort((a, b) => b.total - a.total || b.critical - a.critical || a.devName.localeCompare(b.devName))
    .slice(0, 25)

  // Deteriorating: first warning before the first critical, per device+sensor.
  const firstSeen = new Map<string, { warning?: number; critical?: number; ref: DeviceRef; sensor: CbmSensorKey }>()
  for (const e of [...alerts].sort((a, b) => a.at - b.at)) {
    if (!e.sensor || !e.severity || !refs.has(e.devID)) continue
    const key = `${e.devID}|${e.sensor}`
    const seen = firstSeen.get(key) ?? { ref: e.device, sensor: e.sensor }
    if (seen[e.severity] == null) seen[e.severity] = e.at
    firstSeen.set(key, seen)
  }
  const deteriorating: DeterioratingRow[] = []
  for (const seen of firstSeen.values()) {
    if (seen.warning != null && seen.critical != null && seen.warning < seen.critical) {
      deteriorating.push({ ...seen.ref, sensor: seen.sensor, warningAt: seen.warning, criticalAt: seen.critical })
    }
  }
  deteriorating.sort((a, b) => b.criticalAt - a.criticalAt)

  // Area × sensor heat: every area with an in-scope device gets a row, so a
  // quiet area reads as zeros; a sensor nobody in the area carries is
  // "unavailable" rather than zero.
  const heatCells: AnalysisResult['heat']['cells'] = {}
  const availability: AnalysisResult['heat']['availability'] = {}
  for (const row of inventoryRows) {
    const area = refs.get(row.devID)!.area
    heatCells[area] ??= {}
    const byArea = (availability[area] ??= {})
    for (const sensor of CBM_CONFIG.sensorOrder) {
      if (hasSensorChannel(row, sensor)) byArea[sensor] = true
    }
  }
  for (const e of alerts) {
    if (!e.sensor) continue
    const area = e.device.area
    const byArea = (heatCells[area] ??= {})
    const cell = (byArea[e.sensor] ??= { warning: 0, critical: 0 })
    if (e.severity === 'critical') cell.critical++
    else cell.warning++
    ;(availability[area] ??= {})[e.sensor] = true
  }
  const heatTotals: Record<string, number> = {}
  for (const area of Object.keys(heatCells)) {
    heatTotals[area] = Object.values(heatCells[area] ?? {}).reduce((n, c) => n + c.warning + c.critical, 0)
  }
  const heatAreas = Object.keys(heatCells).sort(
    (a, b) => heatTotals[b] - heatTotals[a] || (a === UNKNOWN_BUCKET ? 1 : b === UNKNOWN_BUCKET ? -1 : a.localeCompare(b)),
  )

  // Time series, zero-filled across the window.
  const bucketIndex = new Map(buckets.map((b, i) => [b.key, i]))
  const seriesWarning = buckets.map(() => 0)
  const seriesCritical = buckets.map(() => 0)
  const hourOfDay = Array.from({ length: 24 }, () => 0)
  for (const e of alerts) {
    const i = bucketIndex.get(bucketKeyOf(e))
    if (i != null) (e.severity === 'critical' ? seriesCritical : seriesWarning)[i]++
  }
  for (const e of alerts) hourOfDay[e.hour]++

  const bySensor = Object.fromEntries(CBM_CONFIG.sensorOrder.map((s) => [s, 0])) as Record<CbmSensorKey, number>
  const byAssetType: Record<string, number> = {}
  for (const e of alerts) {
    if (e.sensor) bySensor[e.sensor]++
    byAssetType[e.device.assetType] = (byAssetType[e.device.assetType] ?? 0) + 1
  }

  const healthy: DeviceRef[] = []
  const unmonitored: DeviceRef[] = []
  let monitored = 0
  for (const ref of inventoryRefs) {
    if (isMonitored(config, ref.devID, clusterMonitored)) {
      monitored++
      if (!alertedAny.has(ref.devID)) healthy.push(ref)
    } else {
      unmonitored.push(ref)
    }
  }

  return {
    total: metric(() => true),
    warning: metric((e) => e.severity === 'warning'),
    critical: metric((e) => e.severity === 'critical'),
    escalated: metric((e) => e.level > 0),
    unread: count(alerts, (e) => !e.isRead),
    other: current.length - alerts.length,
    unknownDevices: distinct(alerts.filter((e) => !refs.has(e.devID)), (e) => e.devID || '?'),
    windowTotal,
    devicesInAlert: {
      critical: criticalDevices,
      warningOnly: worst.size - criticalDevices,
      previous: distinct(priorAlerts.filter((e) => refs.has(e.devID)), (e) => e.devID),
    },
    assetsAffected: {
      value: distinct(alerts, (e) => e.device.assetName),
      previous: distinct(priorAlerts, (e) => e.device.assetName),
    },
    areasAffected: {
      value: distinct(alerts, (e) => e.device.area),
      previous: distinct(priorAlerts, (e) => e.device.area),
    },
    coverage: { monitored, total: inventoryRefs.length },
    topOffenders,
    deteriorating,
    heat: { areas: heatAreas, sensors: [...CBM_CONFIG.sensorOrder], cells: heatCells, availability, totals: heatTotals },
    series: { granularity, buckets, warning: seriesWarning, critical: seriesCritical },
    hourOfDay,
    bySensor,
    byAssetType,
    healthy,
    unmonitored,
    rows: current,
    priorRows: priorAlerts,
  }
}

/** Severities in display order, for legends and tables. */
export const SEVERITY_ORDER: readonly CbmLevel[] = CBM_LEVELS

/** Development-only window handle used by the test suites; not in production builds. */
export function exposeAnalyticsForDev(): void {
  if (!import.meta.env.DEV) return
  ;(window as unknown as { __cbmAnalytics?: unknown }).__cbmAnalytics = { computeAnalysis, windowBuckets, buildIncidents, computePriorities }
}
