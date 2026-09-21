import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { IconButton } from '@faclon-labs/design-sdk/IconButton'
import type { AlertChannel, AlertSeverityScope, BaseNotification } from '../../services/alertConfig'
import type { Contact } from '../../services/contacts'
import { EscalationEditor } from './EscalationEditor'
import { usePolicyDraft } from './escalationDraft'
import type { SeverityBounds } from './validation'

export interface BasePopoverTarget {
  devID: string
  devName: string
  sensorLabel: string
  current: BaseNotification | null
  /** Duration windows (shared + per severity) set by the neighbours. */
  bounds?: SeverityBounds
  /** The POLICY's channel map — shared with every escalation level. */
  channels?: Record<string, AlertChannel>
  /** The POLICY's severity-scope map — same sharing. */
  severities?: Record<string, AlertSeverityScope>
  /** Keys whose channel an escalation level owns (locked here). */
  lockedKeys?: Set<string>
}

interface BasePopoverProps {
  target: BasePopoverTarget | null
  contacts: Contact[]
  onSave: (
    base: BaseNotification,
    channels: Record<string, AlertChannel>,
    severities: Record<string, AlertSeverityScope>,
  ) => void
  onRemove: () => void
  onClose: () => void
}

/**
 * Base Limit editor: the trigger's own notification — recipients +
 * occurrence value, no time condition. Same fixed-panel chrome as the
 * escalation popover.
 */
export function BasePopover(props: BasePopoverProps) {
  if (!props.target) return null
  return <BasePopoverPanel key={props.target.devID} {...props} target={props.target} />
}

function BasePopoverPanel({
  target,
  contacts,
  onSave,
  onRemove,
  onClose,
}: BasePopoverProps & { target: BasePopoverTarget }) {
  const draft = usePolicyDraft({
    mode: 'base',
    base: target.current,
    bounds: target.bounds,
    channels: target.channels,
    severities: target.severities,
  })
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onOutside = (event: MouseEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const save = () => {
    const base = draft.submitBase()
    if (base) onSave(base, draft.channels, draft.severities)
  }

  return createPortal(
    <div
      className="escalation-popover"
      role="dialog"
      aria-label={`Base limit for ${target.devName}`}
      ref={panelRef}
    >
      <div className="escalation-popover-header">
        <div>
          <p className="escalation-popover-title">Base Limit — {target.sensorLabel}</p>
          <p className="escalation-popover-subtitle">{target.devName}</p>
        </div>
        <IconButton
          size="Small"
          emphasis="Subtle"
          icon={<X size={16} />}
          accessibilityLabel="Close"
          onClick={onClose}
        />
      </div>

      <EscalationEditor draft={draft} contacts={contacts} lockedKeys={target.lockedKeys} />

      <div className="escalation-popover-footer">
        {target.current ? (
          <Button
            variant="Secondary"
            color="Negative"
            size="Small"
            label="Remove"
            onClick={onRemove}
          />
        ) : (
          <Button variant="Secondary" size="Small" label="Cancel" onClick={onClose} />
        )}
        <Button size="Small" label="Save" onClick={save} />
      </div>
    </div>,
    document.body,
  )
}
