import { Plus, User } from 'lucide-react'
import type { EscalationLevel } from '../../services/alertConfig'
import { contactNameByEmail, type Contact } from '../../services/contacts'
import { isConfiguredLevel } from './validation'
import { SlotDuration } from './SlotDuration'

interface EscalationCellProps {
  level: number
  escalation: EscalationLevel | undefined
  contacts: Contact[]
  /** Chevron connector towards the next escalation column. */
  hasNext: boolean
  onOpen: () => void
}

/**
 * One escalation level as a small configuration card; padding/empty levels
 * render as a dashed "+ Configure" affordance.
 */
export function EscalationCell({ level, escalation, contacts, hasNext, onOpen }: EscalationCellProps) {
  const configured = escalation != null && isConfiguredLevel(escalation)
  return (
    <td className={`col-escalation${hasNext ? ' has-next' : ''}`}>
      {configured ? (
        <button type="button" className="esc-card" onClick={onOpen}>
          <span className="esc-card-top">
            <span className={`esc-level esc-level-${Math.min(level + 1, 4)}`}>L{level + 1}</span>
            <SlotDuration slot={escalation} />
          </span>
          <span className="esc-recipient">
            <User size={12} aria-hidden="true" />
            <span className="esc-recipient-name">
              {contactNameByEmail(contacts, escalation.recipients[0])}
            </span>
            {escalation.recipients.length > 1 && (
              <span className="esc-more">+{escalation.recipients.length - 1}</span>
            )}
          </span>
        </button>
      ) : (
        <button type="button" className="esc-card esc-empty" onClick={onOpen}>
          <Plus size={14} aria-hidden="true" />
          <span>Configure</span>
          <span className="esc-empty-arrow" aria-hidden="true">
            →
          </span>
        </button>
      )}
    </td>
  )
}
