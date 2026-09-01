import type { CbmLevel, CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow, ThresholdPair } from '../../services/cbmParser'
import {
  isConfiguredBase,
  isConfiguredLevel,
  minutesFor,
  type SensorAlertEntry,
} from '../../services/alertConfig'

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

/** One neighbouring slot that constrains the duration being edited. */
export interface DurationBound {
  minutes: number
  /** Slot name for the message ("Base limit", "Escalation 2"). */
  label: string
}

/** The slot's duration must sit strictly between these neighbours. */
export interface SlotBounds {
  min?: DurationBound
  max?: DurationBound
  /**
   * Divisibility, for the 'baseRepeats' escalation timing: the engine counts
   * BASE REPEATS, so a level's duration must be a whole multiple of its base.
   * Arrays because a bulk/cluster edit writes one value to several devices,
   * and it has to work for every one of their bases.
   *
   * - editing a LEVEL → `multipleOf` holds each device's base minutes.
   * - editing the BASE → `divisorOf` holds each configured level's minutes,
   *   since lowering the base can break a level that already depends on it.
   */
  multipleOf?: number[]
  divisorOf?: number[]
}

/** Notification slot: the base, or a 0-based escalation level. */
export type PolicySlot = 'base' | number

export function slotLabel(slot: PolicySlot): string {
  return slot === 'base' ? 'Base limit' : `Escalation ${slot + 1}`
}

/**
 * Ordering bounds for one slot IN ONE SEVERITY'S CHAIN: base < escalation 1
 * < escalation 2 < … Only CONFIGURED neighbours constrain (empty/padding
 * levels are skipped) and the nearest one on each side wins.
 *
 * Severity matters because a slot can be SPLIT (warning and critical wait
 * different amounts) — each chain is then ordered independently. A shared
 * duration must satisfy both chains: merge the two calls with mergeBounds.
 */
export function slotBounds(
  entry: Pick<SensorAlertEntry, 'base' | 'escalations'>,
  slot: PolicySlot,
  severity: CbmLevel = 'warning',
): SlotBounds {
  const index = slot === 'base' ? -1 : slot
  const chain: { index: number; minutes: number }[] = []
  if (isConfiguredBase(entry.base) && entry.base) {
    chain.push({ index: -1, minutes: minutesFor(entry.base, severity) })
  }
  entry.escalations.forEach((level, i) => {
    if (isConfiguredLevel(level)) chain.push({ index: i, minutes: minutesFor(level, severity) })
  })

  const lower = chain.filter((c) => c.index < index).pop()
  const upper = chain.find((c) => c.index > index)
  const bound = (c: { index: number; minutes: number }): DurationBound => ({
    minutes: c.minutes,
    label: slotLabel(c.index === -1 ? 'base' : c.index),
  })
  // The base's minutes are needed by EVERY level, not just the one directly
  // above it — `min` only ever carries the nearest neighbour, so divisibility
  // travels separately.
  const baseMinutes = chain.find((c) => c.index === -1)?.minutes
  const levelMinutes = chain.filter((c) => c.index >= 0).map((c) => c.minutes)
  return {
    min: lower && bound(lower),
    max: upper && bound(upper),
    ...(slot === 'base'
      ? levelMinutes.length > 0
        ? { divisorOf: levelMinutes }
        : {}
      : baseMinutes != null
        ? { multipleOf: [baseMinutes] }
        : {}),
  }
}

/**
 * Every bound one editor needs: `shared` for an unsplit duration (must fit
 * BOTH chains) and one per severity for a split slot. Pass one entry for a
 * per-device edit, or every member's entry for a cluster / bulk edit — the
 * bounds are then the strictest across all of them.
 */
export interface SeverityBounds {
  shared: SlotBounds
  warning: SlotBounds
  critical: SlotBounds
}

export function boundsFor(
  entries: Pick<SensorAlertEntry, 'base' | 'escalations'>[],
  slot: PolicySlot,
): SeverityBounds {
  const perSeverity = (severity: CbmLevel) =>
    mergeBounds(entries.map((entry) => slotBounds(entry, slot, severity)))
  const warning = perSeverity('warning')
  const critical = perSeverity('critical')
  return { shared: mergeBounds([warning, critical]), warning, critical }
}

/**
 * Strictest bounds across several devices — a bulk/group edit writes the
 * same duration everywhere, so it must satisfy every member.
 */
export function mergeBounds(list: SlotBounds[]): SlotBounds {
  const merged: SlotBounds = {}
  // min/max collapse to the strictest single value, but divisibility CANNOT:
  // bases of 30 and 45 minutes are two separate constraints, and keeping only
  // one would silently accept a duration that breaks the other device.
  const multipleOf = new Set<number>()
  const divisorOf = new Set<number>()
  for (const b of list) {
    if (b.min && (merged.min == null || b.min.minutes > merged.min.minutes)) merged.min = b.min
    if (b.max && (merged.max == null || b.max.minutes < merged.max.minutes)) merged.max = b.max
    for (const m of b.multipleOf ?? []) multipleOf.add(m)
    for (const d of b.divisorOf ?? []) divisorOf.add(d)
  }
  if (multipleOf.size > 0) merged.multipleOf = [...multipleOf].sort((a, b) => a - b)
  if (divisorOf.size > 0) merged.divisorOf = [...divisorOf].sort((a, b) => a - b)
  return merged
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
