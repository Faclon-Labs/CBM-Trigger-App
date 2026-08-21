import { Plus, User } from 'lucide-react'
import { isConfiguredBase, type BaseNotification } from '../../services/alertConfig'
import { contactNameByEmail, type Contact } from '../../services/contacts'
import { AlertTypeBadge, SlotDuration } from './SlotDuration'

interface BaseCellProps {
  base: BaseNotification | undefined
  contacts: Contact[]
  onOpen: () => void
}

/**
 * Base Limit column cell: the trigger's own notification (recipients +
 * occurrence value). Without it no engine trigger is created — the empty
 * state is the same dashed "+ Configure" affordance as escalation levels.
 */
export function BaseCell({ base, contacts, onOpen }: BaseCellProps) {
  const configured = isConfiguredBase(base)
  return (
    <td className="col-base">
      {configured && base ? (
        <button type="button" className="esc-card base-card" onClick={onOpen}>
          <span className="esc-card-top">
            <span className="esc-level">Base</span>
            <SlotDuration slot={base} />
            <AlertTypeBadge base={base} />
          </span>
          <span className="esc-recipient">
            <User size={12} aria-hidden="true" />
            <span className="esc-recipient-name">
              {contactNameByEmail(contacts, base.recipients[0])}
            </span>
            {base.recipients.length > 1 && (
              <span className="esc-more">+{base.recipients.length - 1}</span>
            )}
          </span>
        </button>
      ) : (
        <button type="button" className="esc-card esc-empty" onClick={onOpen}>
          <Plus size={14} aria-hidden="true" />
          <span>Configure</span>
        </button>
      )}
    </td>
  )
}
