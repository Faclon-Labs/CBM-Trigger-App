import { useState } from 'react'
import { Modal, ModalHeader, ModalBody } from '@faclon-labs/design-sdk/Modal'
import { Button } from '@faclon-labs/design-sdk/Button'
import { PillToggle } from './PillToggle'
import type { BaseNotification, EscalationLevel } from '../../services/alertConfig'
import type { Contact } from '../../services/contacts'
import { EscalationEditor } from './EscalationEditor'
import { usePolicyDraft } from './escalationDraft'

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
  contacts: Contact[]
  onApply: (target: ApplySlot, value: BaseNotification | EscalationLevel) => void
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
  contacts,
  onApply,
  onClose,
}: BulkEscalationModalProps) {
  const [slot, setSlot] = useState<ApplySlot>('base')

  return (
    <Modal
      isOpen
      size="Small"
      onClose={onClose}
      header={
        <ModalHeader
          title={`Apply Escalation — ${sensorLabel}`}
          subtitle={`Configures the selected notification on ${count} device${count === 1 ? '' : 's'}; other levels and status are unchanged.`}
          onClose={onClose}
        />
      }
      footer={null}
    >
      <ModalBody>
        <div className="bulk-escalation">
          <div className="bulk-slot-picker" data-testid="bulk-slot-picker">
            <PillToggle
              options={SLOT_OPTIONS.map(({ slot: value, label }) => ({
                value: String(value),
                label,
              }))}
              value={String(slot)}
              onChange={(value) => setSlot(value === 'base' ? 'base' : Number(value))}
            />
          </div>
          <SlotDraft
            key={String(slot)}
            slot={slot}
            contacts={contacts}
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
  onApply,
  onCancel,
}: {
  slot: ApplySlot
  contacts: Contact[]
  onApply: (target: ApplySlot, value: BaseNotification | EscalationLevel) => void
  onCancel: () => void
}) {
  const draft = usePolicyDraft(
    slot === 'base' ? { mode: 'base', base: null } : { mode: 'level', level: null },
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
            if (value) onApply(slot, value)
          }}
        />
      </div>
    </div>
  )
}
