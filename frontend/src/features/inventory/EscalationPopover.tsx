import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { IconButton } from '@faclon-labs/design-sdk/IconButton'
import type { AlertChannel, AlertSeverityScope, EscalationLevel } from '../../services/alertConfig'
import type { Contact } from '../../services/contacts'
import { EscalationEditor } from './EscalationEditor'
import { usePolicyDraft } from './escalationDraft'
import type { SeverityBounds } from './validation'

export interface EscalationPopoverTarget {
  devID: string
  devName: string
  sensorLabel: string
  /** 0-based escalation level being edited. */
  level: number
  current: EscalationLevel | null
  /** Duration windows (shared + per severity) set by the neighbours. */
  bounds?: SeverityBounds
  /** The POLICY's channel map — shared with the base and every level. */
  channels?: Record<string, AlertChannel>
  /** The POLICY's severity-scope map — same sharing. */
  severities?: Record<string, AlertSeverityScope>
  /** Keys whose channel an earlier slot owns (locked here). */
  lockedKeys?: Set<string>
}

interface EscalationPopoverProps {
  target: EscalationPopoverTarget | null
  contacts: Contact[]
  onSave: (
    escalation: EscalationLevel,
    channels: Record<string, AlertChannel>,
    severities: Record<string, AlertSeverityScope>,
  ) => void
  onRemove: () => void
  onClose: () => void
}

/**
 * Inline escalation editor: a fixed panel, right side and vertically
 * centered — it always opens in the same place regardless of which cell
 * was clicked. Portal keeps it above the sticky/scroll containers.
 */
export function EscalationPopover(props: EscalationPopoverProps) {
  if (!props.target) return null
  return (
    <EscalationPopoverPanel
      key={`${props.target.devID}:${props.target.level}`}
      {...props}
      target={props.target}
    />
  )
}

function EscalationPopoverPanel({
  target,
  contacts,
  onSave,
  onRemove,
  onClose,
}: EscalationPopoverProps & { target: EscalationPopoverTarget }) {
  const draft = usePolicyDraft({
    mode: 'level',
    level: target.current,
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
    const escalation = draft.submitLevel()
    if (escalation) onSave(escalation, draft.channels, draft.severities)
  }

  return createPortal(
    <div
      className="escalation-popover"
      role="dialog"
      aria-label={`Escalation ${target.level + 1} for ${target.devName}`}
      ref={panelRef}
    >
      <div className="escalation-popover-header">
        <div>
          <p className="escalation-popover-title">
            Escalation {target.level + 1} — {target.sensorLabel}
          </p>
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
          <Button variant="Secondary" color="Negative" size="Small" label="Remove level" onClick={onRemove} />
        ) : (
          <Button variant="Secondary" size="Small" label="Cancel" onClick={onClose} />
        )}
        <Button size="Small" label="Save" onClick={save} />
      </div>
    </div>,
    document.body,
  )
}
