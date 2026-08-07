import { useState } from 'react'
import type { EscalationLevel } from '../../services/alertConfig'

export type BufferUnit = 'minutes' | 'hours'

export interface EscalationDraft {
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
  /** Validate and return the escalation, or null (error state set). */
  submit: () => EscalationLevel | null
}

function initialAmount(initial: EscalationLevel | null): { amount: string; unit: BufferUnit } {
  const minutes = initial?.afterMinutes ?? null
  if (minutes != null && minutes >= 60 && minutes % 60 === 0) {
    return { amount: String(minutes / 60), unit: 'hours' }
  }
  return { amount: minutes != null ? String(minutes) : '', unit: 'minutes' }
}

/**
 * Form state for editing one escalation level: breach buffer (minutes or
 * hours, stored as minutes) + recipients. Container-agnostic — the popover,
 * modal and bulk flows all share it. Initializes from `initial` at mount —
 * key the consuming component by edit target.
 */
export function useEscalationDraft(initial: EscalationLevel | null): EscalationDraft {
  const start = initialAmount(initial)
  const [amount, setAmount] = useState(start.amount)
  const [unit, setUnit] = useState<BufferUnit>(start.unit)
  const [recipients, setRecipients] = useState<string[]>(initial?.recipients ?? [])
  const [search, setSearch] = useState('')
  const [error, setError] = useState<string | null>(null)

  return {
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
    submit: () => {
      const value = Number(amount)
      if (!Number.isFinite(value) || value <= 0) {
        setError('Enter a breach duration greater than 0.')
        return null
      }
      if (recipients.length === 0) {
        setError('Select at least one recipient.')
        return null
      }
      setError(null)
      return { afterMinutes: unit === 'hours' ? value * 60 : value, recipients }
    },
  }
}
