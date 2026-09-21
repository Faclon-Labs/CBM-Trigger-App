import { CBM_CONFIG, type CbmLevel, type CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import {
  alertTypeFor,
  channelFor,
  severityScopeFor,
  durationFor,
  isConfiguredBase,
  isConfiguredLevel,
  type AlertChannel,
  type AlertSeverityScope,
  type BaseNotification,
  type EscalationLevel,
  type SensorAlertEntry,
} from '../../services/alertConfig'
import { effectiveThresholds } from './validation'

/**
 * Grouped view model: devices clustered by Area + Asset Type + Sensor +
 * effective limits — "Boiler Electrical Velocity 4.5/11.2". One group row
 * configures one policy for one recipient set across every member device.
 *
 * Consensus is per COLUMN, not per whole policy: a cluster whose members
 * all run enabled but hold different escalation levels reads "Enabled"
 * with Mixed level cells — and writing one column overwrites that column
 * on every member, so it stops reading Mixed immediately after.
 */
export interface DeviceGroup {
  key: string
  /** Display name, e.g. "Boiler Electrical Velocity 4.5/11.2". */
  name: string
  rows: DeviceInventoryRow[]
  /** Each member's current policy, aligned with `rows`. */
  entries: SensorAlertEntry[]
  /** true / false when every member agrees, null when they differ. */
  enabled: boolean | null
  /** Base Limit column. */
  base: GroupSlot<BaseNotification>
  /** Escalation columns, index = 0-based level (as deep as any member goes). */
  levels: GroupSlot<EscalationLevel>[]
}

/** One column of a cluster row: the shared value, or "members differ". */
export interface GroupSlot<T> {
  /** The value every member holds; null when they all hold none. */
  value: T | null
  /** Members hold different values here → the cell shows "Mixed". */
  mixed: boolean
}

/**
 * Comparison identity for one notification slot. Recipients are sorted and
 * lower-cased so equal recipient sets compare equal whatever their order,
 * and unconfigured/padding entries all collapse onto "none".
 *
 * Each recipient carries its channel: the same people notified by mail on one
 * device and by SMS on another are NOT the same policy, and collapsing them
 * into one group row would let a save silently rewrite the other's channel.
 */
function slotSignature(
  value: BaseNotification | EscalationLevel | null | undefined,
  channels?: Record<string, AlertChannel>,
  severities?: Record<string, AlertSeverityScope>,
): string {
  if (value == null) return 'none'
  const duration = (severity: CbmLevel) => {
    const d = durationFor(value, severity)
    return [d.time, d.timeFormat, d.occValue]
  }
  return JSON.stringify({
    // Per severity: a split slot differs from a shared one even when the
    // warning half matches, and the base's alert type is part of the slot.
    warning: duration('warning'),
    critical: duration('critical'),
    alertType: [alertTypeFor(value as BaseNotification, 'warning'), alertTypeFor(value as BaseNotification, 'critical')],
    recipients: [...value.recipients]
      .map((r) => `${r.toLowerCase()}:${channelFor(r, channels)}:${severityScopeFor(r, severities)}`)
      .sort(),
  })
}

function consensus<T>(
  values: (T | null)[],
  channels: (Record<string, AlertChannel> | undefined)[],
  severities: (Record<string, AlertSeverityScope> | undefined)[],
): GroupSlot<T> {
  const signature = (index: number) =>
    slotSignature(values[index] as never, channels[index], severities[index])
  const first = signature(0)
  const mixed = values.some((_, i) => signature(i) !== first)
  return { value: mixed ? null : (values[0] ?? null), mixed }
}

/** A padding/empty level reads as "not configured", never as a value. */
function levelAt(entry: SensorAlertEntry, index: number): EscalationLevel | null {
  const level = entry.escalations[index]
  return level && isConfiguredLevel(level) ? level : null
}

export function computeDeviceGroups(
  rows: DeviceInventoryRow[],
  getEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry,
  sensor: CbmSensorKey,
): DeviceGroup[] {
  const label = CBM_CONFIG.sensors[sensor].label
  const buckets = new Map<string, { name: string; rows: DeviceInventoryRow[] }>()

  for (const row of rows) {
    const entry = getEntry(row.devID, sensor)
    const { pair } = effectiveThresholds(row, entry, sensor)
    const area = row.area ?? 'Unknown'
    const assetType = row.assetType ?? 'Unknown'
    const limits = `${pair.warning ?? '—'}/${pair.critical ?? '—'}`
    const key = `${area}|${assetType}|${sensor}|${limits}`
    const bucket = buckets.get(key)
    if (bucket) bucket.rows.push(row)
    else buckets.set(key, { name: `${area} ${assetType} ${label} ${limits}`, rows: [row] })
  }

  return [...buckets.entries()]
    .map(([key, { name, rows: members }]) => {
      const entries = members.map((r) => getEntry(r.devID, sensor))
      const enabled = entries.every((e) => e.enabled)
        ? true
        : entries.every((e) => !e.enabled)
          ? false
          : null
      const entryChannels = entries.map((e) => e.channels)
      const entrySeverities = entries.map((e) => e.severities)
      const base = consensus(
        entries.map((e) => (isConfiguredBase(e.base) ? (e.base as BaseNotification) : null)),
        entryChannels,
        entrySeverities,
      )
      const depth = Math.max(0, ...entries.map((e) => e.escalations.length))
      const levels = Array.from({ length: depth }, (_, i) =>
        consensus(
          entries.map((e) => levelAt(e, i)),
          entryChannels,
          entrySeverities,
        ),
      )
      return { key, name, rows: members, entries, enabled, base, levels }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}
