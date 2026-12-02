import { useState } from 'react'
import { Modal, ModalHeader, ModalBody } from '@faclon-labs/design-sdk/Modal'
import { Button } from '@faclon-labs/design-sdk/Button'
import { SelectInput } from '@faclon-labs/design-sdk/SelectInput'
import { ActionListItem } from '@faclon-labs/design-sdk/ActionListItem'
import type {
  AlertChannel,
  AlertSeverityScope,
  BaseNotification,
  EscalationLevel,
} from '../../services/alertConfig'
import type { Contact } from '../../services/contacts'
import { EscalationEditor } from './EscalationEditor'
import { usePolicyDraft } from './escalationDraft'
import type { SeverityBounds } from './validation'

/** Which notification a bulk apply writes: the base or one 0-based level. */
export type ApplySlot = 'base' | number

const SLOT_OPTIONS: { slot: ApplySlot; label: string }[] = [
  { slot: 'base', label: 'Base' },
  { slot: 0, label: '1st Escalation' },
  { slot: 1, label: '2nd Escalation' },
  { slot: 2, label: '3rd Escalation' },
]

interface BulkEscalationModalProps {
  isOpen: boolean
  count: number
  sensorLabel: string
  /** What a selected row is — "device" (default) or "cluster". */
  noun?: string
  contacts: Contact[]
  /** Ordering window for a slot across ALL selected devices. */
  boundsForSlot: (slot: ApplySlot) => SeverityBounds
  onApply: (
    target: ApplySlot,
    value: BaseNotification | EscalationLevel,
    channels: Record<string, AlertChannel>,
    severities: Record<string, AlertSeverityScope>,
  ) => void
  onClose: () => void
}

/**
 * Bulk notification config: pick WHICH slot to configure (Base / 1st / 2nd
 * / 3rd escalation), fill in the one editor, apply. Only that slot changes
 * on the selected devices — other levels, status and thresholds stay.
 */
export function BulkEscalationModal(props: BulkEscalationModalProps) {
  if (!props.isOpen) return null
  return <BulkEscalationModalInner {...props} />
}

function BulkEscalationModalInner({
  count,
  sensorLabel,
  noun = 'device',
  contacts,
  boundsForSlot,
  onApply,
  onClose,
}: BulkEscalationModalProps) {
  const [slot, setSlot] = useState<ApplySlot>('base')

  return (
    <Modal
      isOpen
      size="Medium"
      onClose={onClose}
      header={
        <ModalHeader
          title={`Apply Escalation — ${sensorLabel}`}
          subtitle={`Configures the selected notification on ${count} ${noun}${count === 1 ? '' : 's'}; other levels and status are unchanged.`}
          onClose={onClose}
        />
      }
      footer={null}
    >
      <ModalBody>
        <div className="bulk-escalation">
          <div className="bulk-slot-picker" data-testid="bulk-slot-picker">
            <SelectInput
              label="Notification"
              value={SLOT_OPTIONS.find((o) => o.slot === slot)?.label ?? 'Base'}
            >
              {SLOT_OPTIONS.map(({ slot: value, label }) => (
                <ActionListItem
                  key={String(value)}
                  selectionType="Single"
                  title={label}
                  isSelected={slot === value}
                  onClick={() => setSlot(value)}
                />
              ))}
            </SelectInput>
          </div>
          <SlotDraft
            key={String(slot)}
            slot={slot}
            contacts={contacts}
            bounds={boundsForSlot(slot)}
            onApply={onApply}
            onCancel={onClose}
          />
        </div>
      </ModalBody>
    </Modal>
  )
}

function SlotDraft({
  slot,
  contacts,
  bounds,
  onApply,
  onCancel,
}: {
  slot: ApplySlot
  contacts: Contact[]
  bounds: SeverityBounds
  onApply: (
    target: ApplySlot,
    value: BaseNotification | EscalationLevel,
    channels: Record<string, AlertChannel>,
    severities: Record<string, AlertSeverityScope>,
  ) => void
  onCancel: () => void
}) {
  const draft = usePolicyDraft(
    slot === 'base'
      ? { mode: 'base', base: null, bounds }
      : { mode: 'level', level: null, bounds },
  )

  return (
    <div className="bulk-level-draft">
      <EscalationEditor draft={draft} contacts={contacts} />
      <div className="bulk-level-actions">
        <span className="bulk-level-spacer" />
        <Button variant="Secondary" size="Small" label="Cancel" onClick={onCancel} />
        <Button
          size="Small"
          label="Apply"
          onClick={() => {
            const value = slot === 'base' ? draft.submitBase() : draft.submitLevel()
            if (value) onApply(slot, value, draft.channels, draft.severities)
          }}
        />
      </div>
    </div>
  )
}
