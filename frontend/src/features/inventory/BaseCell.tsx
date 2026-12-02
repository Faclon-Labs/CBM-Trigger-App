import { Plus } from 'lucide-react'
import {
  isConfiguredBase,
  type AlertChannel,
  type BaseNotification,
} from '../../services/alertConfig'
import { contactNameByKey, type Contact } from '../../services/contacts'
import { AlertTypeBadge, RecipientGlyph, SlotDuration } from './SlotDuration'

interface BaseCellProps {
  base: BaseNotification | undefined
  contacts: Contact[]
  /** Policy channel map — drives the recipient glyph. */
  channels?: Record<string, AlertChannel>
  onOpen: () => void
  /** Cluster name when this sensor's policy is cluster-managed (locks the cell). */
  lockedBy?: string | null
}

/**
 * Base Limit column cell: the trigger's own notification (recipients +
 * occurrence value). Without it no engine trigger is created — the empty
 * state is the same dashed "+ Configure" affordance as escalation levels.
 */
export function BaseCell({ base, contacts, channels, onOpen, lockedBy }: BaseCellProps) {
  const lockProps = lockedBy
    ? {
        disabled: true,
        title: `Managed by cluster "${lockedBy}" — configure in Cluster view`,
      }
    : {}
  const configured = isConfiguredBase(base)
  return (
    <td className={`col-base${lockedBy ? ' is-cluster-managed' : ''}`}>
      {configured && base ? (
        <button type="button" className="esc-card base-card" onClick={onOpen} {...lockProps}>
          <span className="esc-card-top">
            <span className="esc-level">Base</span>
            <SlotDuration slot={base} />
            <AlertTypeBadge base={base} />
          </span>
          <span className="esc-recipient">
            <RecipientGlyph recipients={base.recipients} channels={channels} contacts={contacts} />
            <span className="esc-recipient-name">
              {contactNameByKey(contacts, base.recipients[0])}
            </span>
            {base.recipients.length > 1 && (
              <span className="esc-more">+{base.recipients.length - 1}</span>
            )}
          </span>
        </button>
      ) : (
        <button type="button" className="esc-card esc-empty" onClick={onOpen} {...lockProps}>
          <Plus size={14} aria-hidden="true" />
          <span>Configure</span>
        </button>
      )}
    </td>
  )
}
