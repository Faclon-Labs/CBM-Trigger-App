import { useState } from 'react'
import {
  DEFAULT_BASE_TIME,
  DEFAULT_BASE_TIME_FORMAT,
  durationFor,
  occFromDuration,
  type AlertChannel,
  type AlertSeverityScope,
  type AlertType,
  type BaseNotification,
  type Duration,
  type EscalationLevel,
  type EscalationTimeFormat,
} from '../../services/alertConfig'
import { escalationTiming } from '../../services/appSettings'
import { formatMinutes } from './format'
import type { SeverityBounds, SlotBounds } from './validation'

export type BufferUnit = 'minutes' | 'hours'
export type PolicyDraftMode = 'level' | 'base'

/** One duration field: the shared one, or one side of a split slot. */
export interface DurationDraft {
  amount: string
  unit: BufferUnit
  setAmount: (v: string) => void
  setUnit: (u: BufferUnit) => void
  /**
   * Live ordering complaint for THIS field (base < 1st < 2nd < 3rd within
   * its severity chain), rendered under the input; also blocks submit.
   */
  error: string | null
  /** Derived engine occurrence value for the current input (display). */
  derivedOcc: number | null
  /**
   * 'baseRepeats' timing only: how many base repeats this duration works out
   * to, for the editor hint. null when the slot is the base, when no base is
   * known, or when the value is not a whole multiple (the error covers that).
   */
  baseMultiple: number | null
  /** The base duration this field divides by, for the hint's wording. */
  baseMinutes: number | null
}

export interface PolicyDraft {
  mode: PolicyDraftMode
  /** Warning and critical wait different amounts. */
  split: boolean
  setSplit: (v: boolean) => void
  /** The shared duration field; the WARNING field while split. */
  warning: DurationDraft
  /** The CRITICAL field — only rendered/validated while split. */
  critical: DurationDraft
  /** Engine nType. Base mode only; the warning side while split. */
  alertType: AlertType
  setAlertType: (t: AlertType) => void
  /** Critical side's nType — only meaningful while split. */
  criticalAlertType: AlertType
  setCriticalAlertType: (t: AlertType) => void
  recipients: string[]
  /**
   * Delivery channel per recipient — POLICY-scoped, so this map is seeded
   * from the whole entry (not just this slot) and written back to it whole.
   * That is what keeps one person on one channel across base and levels.
   */
  channels: Record<string, AlertChannel>
  setChannel: (key: string, channel: AlertChannel) => void
  /** Severity scope per recipient — POLICY-scoped like `channels`. */
  severities: Record<string, AlertSeverityScope>
  setSeverity: (key: string, scope: AlertSeverityScope) => void
  search: string
  error: string | null
  /** `channel` seeds a first-time key; ignored once the key has a choice. */
  addRecipient: (key: string, channel?: AlertChannel) => void
  removeRecipient: (key: string) => void
  setSearch: (v: string) => void
  /** Validate and return the escalation level, or null (error state set). */
  submitLevel: () => EscalationLevel | null
  /** Validate and return the base notification, or null (error state set). */
  submitBase: () => BaseNotification | null
}

type PolicyDraftInitial = {
  bounds?: SeverityBounds
  /** The POLICY's channel map (entry.channels), not this slot's. */
  channels?: Record<string, AlertChannel>
  /** The POLICY's severity-scope map (entry.severities). */
  severities?: Record<string, AlertSeverityScope>
} & (
  | { mode: 'level'; level: EscalationLevel | null }
  | { mode: 'base'; base: BaseNotification | null }
)

interface FieldState {
  amount: string
  unit: BufferUnit
}

const asField = (duration: Duration | undefined, fallback: FieldState): FieldState =>
  duration ? { amount: String(duration.time), unit: duration.timeFormat === 'hour' ? 'hours' : 'minutes' } : fallback

function initialFields(initial: PolicyDraftInitial): {
  warning: FieldState
  critical: FieldState
  split: boolean
  recipients: string[]
  alertType: AlertType
  criticalAlertType: AlertType
} {
  const slot = initial.mode === 'level' ? initial.level : initial.base
  // A new base prefills the default duration (30 minutes); a new level starts empty.
  const empty: FieldState =
    initial.mode === 'base'
      ? { amount: String(DEFAULT_BASE_TIME), unit: DEFAULT_BASE_TIME_FORMAT === 'hour' ? 'hours' : 'minutes' }
      : { amount: '', unit: 'minutes' }
  const shared = asField(slot ?? undefined, empty)
  const split = slot?.bySeverity != null
  const base = initial.mode === 'base' ? initial.base : null
  return {
    warning: split ? asField(durationFor(slot!, 'warning'), shared) : shared,
    critical: split ? asField(durationFor(slot!, 'critical'), shared) : shared,
    split,
    recipients: slot?.recipients ?? [],
    alertType: base?.bySeverity?.warning.alertType ?? base?.alertType ?? 'once',
    criticalAlertType: base?.bySeverity?.critical.alertType ?? base?.alertType ?? 'once',
  }
}

/** Ordering message for one field against its chain's bounds. */
function boundsError(minutes: number | null, bounds: SlotBounds): string | null {
  const impossible =
    bounds.min != null && bounds.max != null && bounds.min.minutes >= bounds.max.minutes
  if (impossible) {
    return `No duration fits every selected device — it must be longer than ${bounds.min!.label} (${formatMinutes(bounds.min!.minutes)}) and shorter than ${bounds.max!.label} (${formatMinutes(bounds.max!.minutes)}).`
  }
  if (minutes == null) return null
  if (bounds.min != null && minutes <= bounds.min.minutes) {
    return `Must be longer than ${bounds.min.label} (${formatMinutes(bounds.min.minutes)}).`
  }
  if (bounds.max != null && minutes >= bounds.max.minutes) {
    return `Must be shorter than ${bounds.max.label} (${formatMinutes(bounds.max.minutes)}).`
  }
  return multipleError(minutes, bounds)
}

/**
 * Divisibility, only under the 'baseRepeats' timing: the engine counts base
 * repeats, so an escalation must be a WHOLE multiple of its base (and a base
 * must divide every level already built on it). Under 'pollOccurrences' any
 * duration is valid, so the check is mode-gated rather than unconditional.
 */
function multipleError(minutes: number, bounds: SlotBounds): string | null {
  if (escalationTiming() !== 'baseRepeats') return null

  // Editing a LEVEL: must be a whole multiple of every device's base.
  for (const base of bounds.multipleOf ?? []) {
    if (base <= 0 || minutes % base === 0) continue
    const ratio = minutes / base
    const lower = Math.floor(ratio) * base
    const upper = Math.ceil(ratio) * base
    const suggestion =
      lower > 0 ? `${formatMinutes(lower)} or ${formatMinutes(upper)}` : formatMinutes(upper)
    return `${formatMinutes(minutes)} is ${round2(ratio)} × the ${formatMinutes(base)} base limit — the engine counts whole base repeats. Try ${suggestion}.`
  }

  // Editing the BASE: must divide every escalation already configured on it.
  for (const level of bounds.divisorOf ?? []) {
    if (minutes <= 0 || level % minutes === 0) continue
    return `A ${formatMinutes(minutes)} base does not divide the ${formatMinutes(level)} escalation below it (${round2(level / minutes)} repeats) — change that level first, or pick a base that divides it.`
  }
  return null
}

/** 1.5 → "1.5", 2.6666 → "2.67" (ratios in the divisibility message). */
function round2(value: number): number {
  return Math.round(value * 100) / 100
}

/**
 * Form state for one trigger notification (base or escalation level): a
 * breach duration (time + unit) + recipients, plus — for the base — the
 * engine's alert type. The occurrence value is DERIVED (durationSeconds /
 * poll rate) and never edited directly.
 *
 * A slot can be SPLIT so warning and critical wait different amounts; each
 * side then validates against its OWN severity chain, while a shared
 * duration must satisfy both. Container-agnostic — popovers, modal and bulk
 * flows all share it. Initializes from `initial` at mount — key the
 * consuming component.
 */
export function usePolicyDraft(initial: PolicyDraftInitial): PolicyDraft {
  const start = initialFields(initial)
  const [split, setSplit] = useState(start.split)
  const [warning, setWarning] = useState<FieldState>(start.warning)
  const [critical, setCritical] = useState<FieldState>(start.critical)
  const [recipients, setRecipients] = useState<string[]>(start.recipients)
  const [channels, setChannels] = useState<Record<string, AlertChannel>>(initial.channels ?? {})
  const [severities, setSeverities] = useState<Record<string, AlertSeverityScope>>(
    initial.severities ?? {},
  )
  const [alertType, setAlertType] = useState<AlertType>(start.alertType)
  const [criticalAlertType, setCriticalAlertType] = useState<AlertType>(start.criticalAlertType)
  const [search, setSearch] = useState('')
  const [error, setError] = useState<string | null>(null)

  const bounds = initial.bounds
  const minutesOf = (field: FieldState): number | null => {
    const value = Number(field.amount)
    if (!Number.isFinite(value) || value <= 0) return null
    return field.unit === 'hours' ? value * 60 : value
  }
  const conditionOf = (field: FieldState): Duration | null => {
    const value = Number(field.amount)
    if (!Number.isFinite(value) || value <= 0) return null
    const timeFormat: EscalationTimeFormat = field.unit === 'hours' ? 'hour' : 'minute'
    return { time: value, timeFormat, occValue: occFromDuration(value, timeFormat) }
  }

  // An unsplit field must satisfy BOTH severity chains, so it validates
  // against `shared`; a split slot validates each side against its own.
  const warningBounds = (split ? bounds?.warning : bounds?.shared) ?? {}
  const criticalBounds = bounds?.critical ?? {}
  const warningError = boundsError(minutesOf(warning), warningBounds)
  const criticalError = split ? boundsError(minutesOf(critical), criticalBounds) : null

  const field = (
    state: FieldState,
    set: (next: FieldState) => void,
    fieldError: string | null,
    fieldBounds: SlotBounds,
  ): DurationDraft => ({
    amount: state.amount,
    unit: state.unit,
    setAmount: (amount) => set({ ...state, amount }),
    setUnit: (unit) => set({ ...state, unit }),
    error: fieldError,
    derivedOcc: conditionOf(state)?.occValue ?? null,
    baseMinutes: fieldBounds.multipleOf?.[0] ?? null,
    baseMultiple: (() => {
      if (escalationTiming() !== 'baseRepeats') return null
      const base = fieldBounds.multipleOf?.[0]
      const minutes = minutesOf(state)
      if (base == null || base <= 0 || minutes == null) return null
      const count = minutes / base
      return Number.isInteger(count) ? count : null
    })(),
  })

  /** Shared gate for both submit paths: durations, ordering, recipients. */
  const submitConditions = (): { warning: Duration; critical: Duration } | null => {
    const warningCondition = conditionOf(warning)
    const criticalCondition = split ? conditionOf(critical) : warningCondition
    if (!warningCondition || !criticalCondition) {
      setError('Enter a breach duration greater than 0.')
      return null
    }
    if (warningError || criticalError) {
      // Already shown under the offending field — don't repeat it at the foot.
      setError(null)
      return null
    }
    if (recipients.length === 0) {
      setError('Select at least one recipient.')
      return null
    }
    setError(null)
    return { warning: warningCondition, critical: criticalCondition }
  }

  return {
    mode: initial.mode,
    split,
    setSplit,
    warning: field(warning, setWarning, warningError, warningBounds),
    critical: field(critical, setCritical, criticalError, criticalBounds),
    alertType,
    setAlertType,
    criticalAlertType,
    setCriticalAlertType,
    recipients,
    channels,
    setChannel: (key, channel) => setChannels((c) => ({ ...c, [key]: channel })),
    // No seeding on addRecipient: an absent entry already means 'both'.
    severities,
    setSeverity: (key, scope) => setSeverities((c) => ({ ...c, [key]: scope })),
    search,
    error,
    addRecipient: (key, channel) => {
      setRecipients((r) => (r.includes(key) ? r : [...r, key]))
      // Only seeds an unset key: re-checking someone keeps the channel they
      // already had, and a key already owned by another slot is untouched.
      setChannels((c) => (c[key] ? c : { ...c, [key]: channel ?? 'email' }))
    },
    removeRecipient: (key) => setRecipients((r) => r.filter((e) => e !== key)),
    setSearch,
    submitLevel: () => {
      const conditions = submitConditions()
      if (!conditions) return null
      // Top-level mirrors the warning value so plain readers still work.
      return {
        ...conditions.warning,
        recipients,
        ...(split ? { bySeverity: { warning: conditions.warning, critical: conditions.critical } } : {}),
      }
    },
    submitBase: () => {
      const conditions = submitConditions()
      if (!conditions) return null
      if (!split) {
        return {
          ...conditions.warning,
          recipients,
          // 'once' is the engine default — only store the exception.
          ...(alertType === 'always' ? { alertType } : {}),
        }
      }
      return {
        ...conditions.warning,
        recipients,
        ...(alertType === 'always' ? { alertType } : {}),
        bySeverity: {
          warning: { ...conditions.warning, ...(alertType === 'always' ? { alertType } : {}) },
          critical: {
            ...conditions.critical,
            ...(criticalAlertType === 'always' ? { alertType: criticalAlertType } : {}),
          },
        },
      }
    },
  }
}
