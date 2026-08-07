import { useState } from 'react'
import { X } from 'lucide-react'
import { Modal, ModalHeader, ModalBody } from '@faclon-labs/design-sdk/Modal'
import { Button } from '@faclon-labs/design-sdk/Button'
import { IconButton } from '@faclon-labs/design-sdk/IconButton'
import { Divider } from '@faclon-labs/design-sdk/Divider'
import type { EscalationLevel } from '../../services/alertConfig'
import { contactNameByEmail, type Contact } from '../../services/contacts'
import { EscalationEditor } from './EscalationEditor'
import { useEscalationDraft } from './escalationDraft'
import { formatBuffer } from './format'

interface BulkEscalationModalProps {
  isOpen: boolean
  count: number
  sensorLabel: string
  contacts: Contact[]
  onApply: (levels: EscalationLevel[]) => void
  onClose: () => void
}

/**
 * Builds an escalation chain level by level, then applies it to every
 * selected device (replacing their current chain; status is preserved).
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
  const [levels, setLevels] = useState<EscalationLevel[]>([])
  const [error, setError] = useState<string | null>(null)

  return (
    <Modal
      isOpen
      size="Small"
      onClose={onClose}
      header={
        <ModalHeader
          title={`Apply Escalation — ${sensorLabel}`}
          subtitle={`Replaces the escalation chain on ${count} selected device${count === 1 ? '' : 's'}; status is not changed.`}
          onClose={onClose}
        />
      }
      footer={null}
    >
      <ModalBody>
        <div className="bulk-escalation">
          {levels.length > 0 && (
            <div className="bulk-chain" data-testid="bulk-chain">
              {levels.map((level, i) => (
                <div key={i} className="bulk-chain-level">
                  <span className="esc-level">Level {i + 1}</span>
                  <span className="esc-buffer">{formatBuffer(level.afterMinutes)}</span>
                  <span className="bulk-chain-recipients">
                    {level.recipients.map((r) => contactNameByEmail(contacts, r)).join(', ')}
                  </span>
                  <IconButton
                    size="Small"
                    emphasis="Subtle"
                    icon={<X size={14} />}
                    accessibilityLabel={`Remove level ${i + 1}`}
                    onClick={() => setLevels((l) => l.filter((_, idx) => idx !== i))}
                  />
                </div>
              ))}
              <Divider variant="Subtle" />
            </div>
          )}

          <LevelDraft
            key={levels.length}
            levelNumber={levels.length + 1}
            contacts={contacts}
            onAdd={(level) => {
              setLevels((l) => [...l, level])
              setError(null)
            }}
            onApply={(pendingLevel) => {
              const chain = pendingLevel ? [...levels, pendingLevel] : levels
              if (chain.length === 0) {
                setError('Configure at least one escalation level.')
                return
              }
              onApply(chain)
            }}
            onCancel={onClose}
          />
          {error && <p className="escalation-error">{error}</p>}
        </div>
      </ModalBody>
    </Modal>
  )
}

function LevelDraft({
  levelNumber,
  contacts,
  onAdd,
  onApply,
  onCancel,
}: {
  levelNumber: number
  contacts: Contact[]
  onAdd: (level: EscalationLevel) => void
  onApply: (pending: EscalationLevel | null) => void
  onCancel: () => void
}) {
  const draft = useEscalationDraft(null)
  const hasContent = draft.amount.trim() !== '' || draft.recipients.length > 0

  return (
    <div className="bulk-level-draft">
      <p className="bulk-step-title">Level {levelNumber}</p>
      <EscalationEditor draft={draft} contacts={contacts} />
      <div className="bulk-level-actions">
        <Button
          variant="Secondary"
          size="Small"
          label="Add another level"
          onClick={() => {
            const level = draft.submit()
            if (level) onAdd(level)
          }}
        />
        <span className="bulk-level-spacer" />
        <Button variant="Secondary" size="Small" label="Cancel" onClick={onCancel} />
        <Button
          size="Small"
          label="Apply"
          onClick={() => {
            if (hasContent) {
              const level = draft.submit()
              if (!level) return
              onApply(level)
            } else {
              onApply(null)
            }
          }}
        />
      </div>
    </div>
  )
}
