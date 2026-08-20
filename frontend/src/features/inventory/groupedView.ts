import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import type { SensorAlertEntry } from '../../services/alertConfig'
import { effectiveThresholds } from './validation'

/**
 * Grouped view model: devices clustered by Area + Asset Type + Sensor +
 * effective limits — "Boiler Electrical Velocity 4.5/11.2". One group row
 * configures one policy for one recipient set across every member device.
 */
export interface DeviceGroup {
  key: string
  /** Display name, e.g. "Boiler Electrical Velocity 4.5/11.2". */
  name: string
  rows: DeviceInventoryRow[]
  /**
   * The policy every member shares (status + base + escalations), or null
   * when members differ → the row shows "Mixed" and saving overwrites all.
   */
  shared: SensorAlertEntry | null
}

/** Policy identity for shared-detection (audit fields excluded). */
function policySignature(entry: SensorAlertEntry): string {
  return JSON.stringify({
    enabled: entry.enabled,
    base: entry.base ?? null,
    escalations: entry.escalations,
  })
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
      const signatures = members.map((r) => policySignature(getEntry(r.devID, sensor)))
      const shared = signatures.every((s) => s === signatures[0])
        ? getEntry(members[0].devID, sensor)
        : null
      return { key, name, rows: members, shared }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}
