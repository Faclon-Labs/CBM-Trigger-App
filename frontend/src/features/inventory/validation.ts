import type { CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow, ThresholdPair } from '../../services/cbmParser'
import { isConfiguredBase, isConfiguredLevel, type SensorAlertEntry } from '../../services/alertConfig'

/**
 * Pure policy-validation rules. Single source of truth for KPI counts,
 * derived filters, row warning indicators and drawer badges.
 * The configured-level/base predicates live in services/alertConfig
 * (the trigger sync needs them too) and are re-exported here for the UI.
 */
export { isConfiguredBase, isConfiguredLevel }

export type IssueKind =
  | 'missing-threshold'
  | 'threshold-order'
  | 'missing-escalation'
  | 'escalation-gap'

export interface RowIssue {
  kind: IssueKind
  message: string
}

export interface EffectiveThresholds {
  pair: ThresholdPair
  /** Which bounds come from a manual override (vs device metadata). */
  overridden: { warning: boolean; critical: boolean }
}

/** Effective limit per bound = manual override ?? device metadata. */
export function effectiveThresholds(
  row: DeviceInventoryRow,
  entry: SensorAlertEntry,
  sensor: CbmSensorKey,
): EffectiveThresholds {
  const meta = row.thresholds[sensor]
  const override = entry.thresholdOverride
  return {
    pair: {
      warning: override?.warning ?? meta.warning,
      critical: override?.critical ?? meta.critical,
    },
    overridden: { warning: override?.warning != null, critical: override?.critical != null },
  }
}

/** Device has at least one real escalation level for this sensor. */
export function hasEscalation(entry: SensorAlertEntry): boolean {
  return entry.escalations.some(isConfiguredLevel)
}

export function rowIssues(
  row: DeviceInventoryRow,
  entry: SensorAlertEntry,
  sensor: CbmSensorKey,
): RowIssue[] {
  const issues: RowIssue[] = []
  const { pair } = effectiveThresholds(row, entry, sensor)

  if (pair.warning == null || pair.critical == null) {
    issues.push({
      kind: 'missing-threshold',
      message: 'Warning or critical limit missing (set in device metadata or enter manually)',
    })
  }
  if (pair.warning != null && pair.critical != null && pair.warning > pair.critical) {
    issues.push({
      kind: 'threshold-order',
      message: `Warning limit (${pair.warning}) exceeds critical limit (${pair.critical})`,
    })
  }
  if (entry.enabled && !isConfiguredBase(entry.base)) {
    // Without a base notification no engine trigger is created at all.
    issues.push({
      kind: 'missing-escalation',
      message: 'Alerts are enabled but no base recipients are configured',
    })
  }
  entry.escalations.forEach((level, i) => {
    if (
      !isConfiguredLevel(level) &&
      entry.escalations.slice(i + 1).some(isConfiguredLevel)
    ) {
      issues.push({
        kind: 'escalation-gap',
        message: `Escalation ${i + 1} is empty while a later level is configured`,
      })
    }
  })
  return issues
}
