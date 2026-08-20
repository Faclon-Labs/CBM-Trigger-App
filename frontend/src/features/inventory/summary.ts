import type { CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import type { SensorAlertEntry } from '../../services/alertConfig'
import { isConfiguredBase, rowIssues } from './validation'

/**
 * KPI numbers for the summary cards. Scoped to the selected sensor and
 * computed over ALL rows (filters slice the table, not the overview).
 */
export interface InventorySummary {
  devices: number
  configured: number
  disabled: number
  missingEscalation: number
  thresholdExceptions: number
}

export function computeSummary(
  rows: DeviceInventoryRow[],
  getEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry,
  sensor: CbmSensorKey,
): InventorySummary {
  const summary: InventorySummary = {
    devices: rows.length,
    configured: 0,
    disabled: 0,
    missingEscalation: 0,
    thresholdExceptions: 0,
  }
  for (const row of rows) {
    const entry = getEntry(row.devID, sensor)
    // Configured = a trigger-creating policy (base notification present).
    const configured = isConfiguredBase(entry.base)
    if (configured) summary.configured++
    if (configured && !entry.enabled) summary.disabled++
    const issues = rowIssues(row, entry, sensor)
    if (issues.some((i) => i.kind === 'missing-escalation')) summary.missingEscalation++
    if (issues.some((i) => i.kind === 'missing-threshold' || i.kind === 'threshold-order')) {
      summary.thresholdExceptions++
    }
  }
  return summary
}
