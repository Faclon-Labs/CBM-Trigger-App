import { CBM_CONFIG, type CbmLevel, type CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import { alertTypeFor, type CbmAlertConfig } from '../../services/alertConfig'
import type { AlertRow, AnalysisWindow, DeviceRef } from './analytics'

/**
 * "Needs attention": every device with incidents in scope, scored 0–100 by
 * how urgently someone should look at it, with the reasons behind the score
 * and up to two suggested next steps. Pure; the page and the test suites
 * call it with the rows computeAnalysis already scoped.
 */

export type AttentionTier = 'act' | 'plan' | 'watch'

export interface AttentionReason {
  key: string
  label: string
  tone: 'critical' | 'warning' | 'accent' | 'violet' | 'neutral' | 'positive'
}

export interface AttentionSensor {
  sensor: CbmSensorKey
  critical: number
  warning: number
}

export interface AttentionRow {
  device: DeviceRef
  score: number
  tier: AttentionTier
  reasons: AttentionReason[]
  sensors: AttentionSensor[]
  critical: number
  warning: number
  maxLevel: number
  lastAt: number
  current: number
  previous: number
  actions: string[]
  /** The sensor that drives the score — where "Open in Trigger Management" lands. */
  primarySensor: CbmSensorKey
}

export const TIER_LABELS: Record<AttentionTier, string> = { act: 'Act now', plan: 'Plan', watch: 'Watch' }

const HOUR_MS = 3_600_000
const DAY_MS = 24 * HOUR_MS
const CHATTER_SPAN_MS = 6 * HOUR_MS
const CHATTER_COUNT = 3
const HIGH_VOLUME_PER_DAY = 5
const VIBRATION: CbmSensorKey[] = ['velocity', 'acceleration'] as CbmSensorKey[]

export function tierFor(score: number): AttentionTier {
  if (score >= 60) return 'act'
  if (score >= 35) return 'plan'
  return 'watch'
}

interface SensorGroup {
  sensor: CbmSensorKey
  rows: AlertRow[]
  critical: number
  warning: number
  maxLevel: number
  firstWarning: number | null
  firstCritical: number | null
  lastAt: number
  unreadUrgent: boolean
  previous: number
}

function groupBySensor(rows: AlertRow[]): SensorGroup[] {
  const groups = new Map<CbmSensorKey, SensorGroup>()
  for (const row of [...rows].sort((a, b) => a.at - b.at)) {
    if (!row.sensor) continue
    let g = groups.get(row.sensor)
    if (!g) {
      g = {
        sensor: row.sensor,
        rows: [],
        critical: 0,
        warning: 0,
        maxLevel: 0,
        firstWarning: null,
        firstCritical: null,
        lastAt: 0,
        unreadUrgent: false,
        previous: 0,
      }
      groups.set(row.sensor, g)
    }
    g.rows.push(row)
    if (row.severity === 'critical') {
      g.critical++
      g.firstCritical ??= row.at
    } else {
      g.warning++
      g.firstWarning ??= row.at
    }
    g.maxLevel = Math.max(g.maxLevel, row.level)
    g.lastAt = Math.max(g.lastAt, row.lastAt)
    if (!row.isRead && (row.severity === 'critical' || row.level > 0)) g.unreadUrgent = true
  }
  return [...groups.values()]
}

/** Three or more incidents inside any six-hour span. */
function isChattering(rows: AlertRow[]): boolean {
  const times = rows.map((r) => r.at).sort((a, b) => a - b)
  for (let i = 0; i + CHATTER_COUNT - 1 < times.length; i++) {
    if (times[i + CHATTER_COUNT - 1] - times[i] <= CHATTER_SPAN_MS) return true
  }
  return false
}

function trendPoints(current: number, previous: number): number {
  if (previous === 0) return current > 0 ? 10 : 0
  if (current >= previous * 2) return 5
  if (current <= previous * 0.5) return -5
  return 0
}

function groupScore(g: SensorGroup, now: number, days: number): number {
  const sev = g.critical > 0 ? 30 : 10
  const esc = Math.min(30, 10 * g.maxLevel)
  const unread = g.unreadUrgent ? 15 : 0
  const worsening = g.firstWarning != null && g.firstCritical != null && g.firstWarning < g.firstCritical ? 15 : 0
  const age = now - g.lastAt
  const recency = age < DAY_MS ? 10 : age < 3 * DAY_MS ? 5 : 0
  const trend = trendPoints(g.rows.length, g.previous)
  const volume = Math.min(10, Math.round(2 * (g.rows.length / days)))
  return sev + esc + unread + worsening + recency + trend + volume
}

function formatLimit(value: number | null | undefined, unit: string): string {
  return value == null ? '—' : `${value} ${unit}`.trim()
}

export interface PriorityInput {
  rows: AlertRow[]
  priorRows: AlertRow[]
  window: AnalysisWindow
  /** Reference time for recency; the window end for a historical range. */
  now: number
  devices: Map<string, DeviceInventoryRow>
  config: CbmAlertConfig | null
}

export function computePriorities({ rows, priorRows, window, now, devices, config }: PriorityInput): AttentionRow[] {
  const days = Math.max((window.end - window.start) / DAY_MS, 1 / 24)
  const byDevice = new Map<string, AlertRow[]>()
  for (const row of rows) {
    if (row.kind !== 'alert') continue
    const list = byDevice.get(row.devID)
    if (list) list.push(row)
    else byDevice.set(row.devID, [row])
  }
  const previousBy = new Map<string, number>()
  const previousByDevice = new Map<string, number>()
  for (const row of priorRows) {
    if (row.kind !== 'alert') continue
    previousBy.set(`${row.devID}|${row.sensor}`, (previousBy.get(`${row.devID}|${row.sensor}`) ?? 0) + 1)
    previousByDevice.set(row.devID, (previousByDevice.get(row.devID) ?? 0) + 1)
  }

  const out: AttentionRow[] = []
  for (const [devID, list] of byDevice) {
    const device = list[0].device
    const inventory = devices.get(devID)
    const groups = groupBySensor(list)
    if (groups.length === 0) continue
    for (const g of groups) g.previous = previousBy.get(`${devID}|${g.sensor}`) ?? 0
    const scored = groups.map((g) => ({ g, score: groupScore(g, now, days) })).sort((a, b) => b.score - a.score)
    const top = scored[0].g
    const corroborate = groups.length >= 2 ? 10 : 0
    const score = Math.max(0, Math.min(100, scored[0].score + corroborate))

    const critical = groups.reduce((n, g) => n + g.critical, 0)
    const warning = groups.reduce((n, g) => n + g.warning, 0)
    const maxLevel = Math.max(...groups.map((g) => g.maxLevel))
    const lastAt = Math.max(...groups.map((g) => g.lastAt))
    const current = list.length
    const previous = previousByDevice.get(devID) ?? 0
    const worsening = groups.filter((g) => g.firstWarning != null && g.firstCritical != null && g.firstWarning < g.firstCritical)
    const unreadUrgent = groups.some((g) => g.unreadUrgent)

    const reasons: AttentionReason[] = []
    if (critical > 0) reasons.push({ key: 'critical', label: `${critical} critical`, tone: 'critical' })
    if (maxLevel > 0) reasons.push({ key: 'escalated', label: `Escalated L${maxLevel}`, tone: 'violet' })
    if (unreadUrgent) reasons.push({ key: 'unread', label: 'Unacknowledged', tone: 'warning' })
    if (worsening.length > 0) reasons.push({ key: 'worsening', label: 'Warning → critical', tone: 'critical' })
    if (corroborate) reasons.push({ key: 'sensors', label: `${groups.length} sensors`, tone: 'neutral' })
    if (now - lastAt < DAY_MS) reasons.push({ key: 'recent', label: 'Last 24 h', tone: 'neutral' })
    if (previous === 0) reasons.push({ key: 'new', label: 'New this period', tone: 'accent' })
    else if (current >= previous * 2) reasons.push({ key: 'rising', label: `${Math.round(current / previous)}× previous`, tone: 'warning' })
    else if (current <= previous * 0.5) reasons.push({ key: 'improving', label: 'Improving', tone: 'positive' })

    // Suggested actions — first matches win, worded as checks, not diagnoses.
    const entryFor = (sensor: CbmSensorKey) => config?.devices[devID]?.[sensor]
    const limitText = (sensor: CbmSensorKey, level: CbmLevel) => {
      const override = entryFor(sensor)?.thresholdOverride?.[level]
      const unit = inventory?.units[sensor] ?? CBM_CONFIG.sensors[sensor].defaultUnit
      return formatLimit(override ?? inventory?.thresholds[sensor]?.[level], unit)
    }
    const has = (sensor: string) => groups.find((g) => g.sensor === sensor)
    const actions: string[] = []
    const add = (text: string) => {
      if (actions.length < 2 && !actions.includes(text)) actions.push(text)
    }
    if (!device.known) add('Device is not in the inventory — map it so its alerts can be managed.')
    if (maxLevel > 0 && unreadUrgent) add('Escalated and still unacknowledged — acknowledge in the platform and assign an owner.')
    if (worsening.length > 0) {
      add(`${CBM_CONFIG.sensors[worsening[0].sensor].label} moved from warning to critical — bring the inspection forward.`)
    }
    const velocity = has('velocity')
    if (velocity && velocity.critical > 0 && (velocity.critical >= 2 || velocity.maxLevel > 0)) {
      add('Repeated critical velocity — check balance, alignment, looseness and mounting.')
    }
    const acceleration = has('acceleration')
    if (acceleration && acceleration.critical > 0) add('Critical acceleration — check bearing condition and lubrication.')
    const temperature = has('temperature')
    const vibrating = groups.some((g) => VIBRATION.includes(g.sensor))
    if (temperature && vibrating) add('Heat and vibration together — inspect the bearing and lubrication first.')
    else if (temperature && temperature.critical > 0) add('High temperature — check lubrication, cooling and load.')
    const noise = has('noise')
    if (noise && noise.critical > 0) add('Noise level critical — do an on-site audible check, then confirm with vibration.')
    for (const g of groups) {
      const entry = entryFor(g.sensor)
      const label = CBM_CONFIG.sensors[g.sensor].label
      if (entry && !entry.enabled) add(`${label} policy is now off though it alerted — confirm that was intended.`)
      const level: CbmLevel = g.critical > 0 ? 'critical' : 'warning'
      if (alertTypeFor(entry?.base, level) === 'once' && isChattering(g.rows)) {
        add(`${label} fires repeatedly — review the ${level} limit (now ${limitText(g.sensor, level)}).`)
      }
      if (g.critical === 0 && g.rows.length / days >= HIGH_VOLUME_PER_DAY) {
        add(`Many ${label.toLowerCase()} warnings, no critical — the warning limit (${limitText(g.sensor, 'warning')}) may sit too close to normal running.`)
      }
    }
    if (previous === 0) add('New this period — check recent maintenance or process changes.')
    if (previous > 0 && current <= previous * 0.5) add('Alerts are falling — verify the fix and close it out.')
    if (actions.length === 0) add(`Review ${CBM_CONFIG.sensors[top.sensor].label.toLowerCase()} trend at the next routine round.`)

    out.push({
      device,
      score,
      tier: tierFor(score),
      reasons,
      sensors: groups
        .map((g) => ({ sensor: g.sensor, critical: g.critical, warning: g.warning }))
        .sort((a, b) => b.critical - a.critical || b.warning - a.warning),
      critical,
      warning,
      maxLevel,
      lastAt,
      current,
      previous,
      actions,
      primarySensor: top.sensor,
    })
  }
  return out.sort(
    (a, b) => b.score - a.score || b.critical - a.critical || b.current - a.current || a.device.devName.localeCompare(b.device.devName),
  )
}
