import { useState } from 'react'
import {
  DEFAULT_BASE_TIME,
  DEFAULT_BASE_TIME_FORMAT,
  occFromDuration,
  type BaseNotification,
  type EscalationLevel,
} from '../../services/alertConfig'

export type BufferUnit = 'minutes' | 'hours'
export type PolicyDraftMode = 'level' | 'base'

export interface PolicyDraft {
  mode: PolicyDraftMode
  /** Breach duration — the ONLY condition input; occ derives from it. */
  amount: string
  unit: BufferUnit
  recipients: string[]
  search: string
  error: string | null
  setAmount: (v: string) => void
  setUnit: (u: BufferUnit) => void
  addRecipient: (email: string) => void
  removeRecipient: (email: string) => void
  setSearch: (v: string) => void
  /** Derived engine occurrence value for the current input (display). */
  derivedOcc: number | null
  /** Validate and return the escalation level, or null (error state set). */
  submitLevel: () => EscalationLevel | null
  /** Validate and return the base notification, or null (error state set). */
  submitBase: () => BaseNotification | null
}

type PolicyDraftInitial =
  | { mode: 'level'; level: EscalationLevel | null }
  | { mode: 'base'; base: BaseNotification | null }

function initialFields(initial: PolicyDraftInitial): {
  amount: string
  unit: BufferUnit
  recipients: string[]
} {
  if (initial.mode === 'level') {
    const level = initial.level
    return {
      amount: level ? String(level.time) : '',
      unit: level?.timeFormat === 'hour' ? 'hours' : 'minutes',
      recipients: level?.recipients ?? [],
    }
  }
  const base = initial.base
  return {
    // New base prefills the default duration (30 minutes).
    amount: String(base?.time ?? DEFAULT_BASE_TIME),
    unit: (base?.timeFormat ?? DEFAULT_BASE_TIME_FORMAT) === 'hour' ? 'hours' : 'minutes',
    recipients: base?.recipients ?? [],
  }
}

/**
 * Form state for one trigger notification (base or escalation level): a
 * breach duration (time + unit) + recipients. The engine's occurrence value
 * is DERIVED (durationSeconds / 10s poll) and never edited directly.
 * Container-agnostic — popovers, modal and bulk flows all share it.
 * Initializes from `initial` at mount — key the consuming component.
 */
export function usePolicyDraft(initial: PolicyDraftInitial): PolicyDraft {
  const start = initialFields(initial)
  const [amount, setAmount] = useState(start.amount)
  const [unit, setUnit] = useState<BufferUnit>(start.unit)
  const [recipients, setRecipients] = useState<string[]>(start.recipients)
  const [search, setSearch] = useState('')
  const [error, setError] = useState<string | null>(null)

  const timeFormat = unit === 'hours' ? ('hour' as const) : ('minute' as const)
  const amountValue = Number(amount)
  const validTime = Number.isFinite(amountValue) && amountValue > 0

  const submitCondition = (): { time: number; occValue: number } | null => {
    if (!validTime) {
      setError('Enter a breach duration greater than 0.')
      return null
    }
    if (recipients.length === 0) {
      setError('Select at least one recipient.')
      return null
    }
    setError(null)
    return { time: amountValue, occValue: occFromDuration(amountValue, timeFormat) }
  }

  return {
    mode: initial.mode,
    amount,
    unit,
    recipients,
    search,
    error,
    setAmount,
    setUnit,
    addRecipient: (email) => setRecipients((r) => (r.includes(email) ? r : [...r, email])),
    removeRecipient: (email) => setRecipients((r) => r.filter((e) => e !== email)),
    setSearch,
    derivedOcc: validTime ? occFromDuration(amountValue, timeFormat) : null,
    submitLevel: () => {
      const condition = submitCondition()
      return condition ? { ...condition, timeFormat, recipients } : null
    },
    submitBase: () => {
      const condition = submitCondition()
      return condition ? { ...condition, timeFormat, recipients } : null
    },
  }
}
