import { Plus } from 'lucide-react'
import type { AlertChannel, EscalationLevel } from '../../services/alertConfig'
import { contactNameByKey, type Contact } from '../../services/contacts'
import { isConfiguredLevel } from './validation'
import { RecipientGlyph, SlotDuration } from './SlotDuration'

interface EscalationCellProps {
  level: number
  escalation: EscalationLevel | undefined
  contacts: Contact[]
  /** Policy channel map — drives the recipient glyph. */
  channels?: Record<string, AlertChannel>
  /** Chevron connector towards the next escalation column. */
  hasNext: boolean
  onOpen: () => void
  /** Cluster name when this sensor's policy is cluster-managed (locks the cell). */
  lockedBy?: string | null
}

/**
 * One escalation level as a small configuration card; padding/empty levels
 * render as a dashed "+ Configure" affordance.
 */
export function EscalationCell({
  level,
  escalation,
  contacts,
  channels,
  hasNext,
  onOpen,
  lockedBy,
}: EscalationCellProps) {
  const configured = escalation != null && isConfiguredLevel(escalation)
  const lockProps = lockedBy
    ? {
        disabled: true,
        title: `Managed by cluster "${lockedBy}" — configure in Cluster view`,
      }
    : {}
  return (
    <td
      className={`col-escalation${hasNext ? ' has-next' : ''}${lockedBy ? ' is-cluster-managed' : ''}`}
    >
      {configured ? (
        <button type="button" className="esc-card" onClick={onOpen} {...lockProps}>
          <span className="esc-card-top">
            <span className={`esc-level esc-level-${Math.min(level + 1, 4)}`}>L{level + 1}</span>
            <SlotDuration slot={escalation} />
          </span>
          <span className="esc-recipient">
            <RecipientGlyph
              recipients={escalation.recipients}
              channels={channels}
              contacts={contacts}
            />
            <span className="esc-recipient-name">
              {contactNameByKey(contacts, escalation.recipients[0])}
            </span>
            {escalation.recipients.length > 1 && (
              <span className="esc-more">+{escalation.recipients.length - 1}</span>
            )}
          </span>
        </button>
      ) : (
        <button type="button" className="esc-card esc-empty" onClick={onOpen} {...lockProps}>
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
