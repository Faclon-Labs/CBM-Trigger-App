import { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  CheckCircle2,
  Copy,
  Download,
  MoreHorizontal,
  PauseCircle,
  SlidersHorizontal,
  Workflow,
} from 'lucide-react'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@faclon-labs/design-sdk/Modal'
import { Button } from '@faclon-labs/design-sdk/Button'
import { TextInput } from '@faclon-labs/design-sdk/TextInput'
import { LinkButton } from '@faclon-labs/design-sdk/LinkButton'
import { DropdownMenu, ActionListItem } from '@faclon-labs/design-sdk/DropdownMenu'
import type { ThresholdOverride } from '../../services/alertConfig'

export interface BulkClipboardInfo {
  sensorLabel: string
  mode: 'escalations' | 'full'
  levels: number
}

interface BulkActionBarProps {
  count: number
  sensorLabel: string
  /** What a selected row is — "device" (default) or "cluster". */
  noun?: string
  clipboard: BulkClipboardInfo | null
  /** Copy is available only with exactly one row selected. */
  canCopy: boolean
  onEnable: () => void
  onDisable: () => void
  /** Absent → the Apply Thresholds button is hidden (cluster limits are
   *  part of the group identity, not a policy field). */
  onApplyThresholds?: (override: ThresholdOverride) => void
  onApplyEscalation: () => void
  onCopyConfiguration: () => void
  onDeleteEscalation: () => void
  /** Clears the base notification — and, with it, the escalation chain. */
  onDeleteBase: () => void
  /** Absent → the Export button is hidden. */
  onExportSelected?: () => void
  onPaste: () => void
  onClear: () => void
}

/**
 * Full-width action bar docked at the bottom while devices are selected.
 * Destructive and clipboard actions confirm with the affected count.
 */
export function BulkActionBar({
  count,
  sensorLabel,
  noun = 'device',
  clipboard,
  canCopy,
  onEnable,
  onDisable,
  onApplyThresholds,
  onApplyEscalation,
  onCopyConfiguration,
  onDeleteEscalation,
  onDeleteBase,
  onExportSelected,
  onPaste,
  onClear,
}: BulkActionBarProps) {
  const [confirm, setConfirm] = useState<'delete' | 'delete-base' | 'paste' | null>(null)
  const [thresholdsOpen, setThresholdsOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [morePos, setMorePos] = useState<{ right: number; bottom: number } | null>(null)
  const moreRef = useRef<HTMLSpanElement>(null)

  if (count === 0) return null

  const toggleMore = () => {
    if (!moreOpen) {
      const rect = moreRef.current?.getBoundingClientRect()
      // Right-anchored: the menu grows LEFTWARD from the trigger so wide
      // items ("Delete Escalations") can never run off the screen edge.
      if (rect) {
        setMorePos({
          right: Math.max(12, window.innerWidth - rect.right),
          bottom: window.innerHeight - rect.top + 6,
        })
      }
    }
    setMoreOpen((open) => !open)
  }

  return (
    <>
      <div className="bulk-action-bar" role="toolbar" aria-label="Bulk actions">
        <div className="bulk-bar-left">
          <span className="bulk-count">
            {count} {noun}{count === 1 ? '' : 's'} selected
          </span>
          <LinkButton type="Action" size="Small" label="Clear selection" onClick={onClear} />
        </div>
        <div className="bulk-bar-actions">
          <Button
            variant="Secondary"
            size="Small"
            label="Enable"
            leadingIcon={<CheckCircle2 size={15} />}
            onClick={onEnable}
          />
          <Button
            variant="Secondary"
            size="Small"
            label="Disable"
            leadingIcon={<PauseCircle size={15} />}
            onClick={onDisable}
          />
          {onApplyThresholds && (
            <Button
              variant="Secondary"
              size="Small"
              label="Apply Thresholds"
              leadingIcon={<SlidersHorizontal size={15} />}
              onClick={() => setThresholdsOpen(true)}
            />
          )}
          <Button
            variant="Secondary"
            size="Small"
            label="Apply Escalation"
            leadingIcon={<Workflow size={15} />}
            onClick={onApplyEscalation}
          />
          <Button
            variant="Secondary"
            size="Small"
            label="Copy Configuration"
            leadingIcon={<Copy size={15} />}
            isDisabled={!canCopy}
            onClick={onCopyConfiguration}
          />
          {onExportSelected && (
            <Button
              variant="Secondary"
              size="Small"
              label="Export Selected"
              leadingIcon={<Download size={15} />}
              onClick={onExportSelected}
            />
          )}
          <span ref={moreRef}>
            <Button
              variant="Gray"
              size="Small"
              label="More"
              leadingIcon={<MoreHorizontal size={15} />}
              onClick={toggleMore}
            />
          </span>
        </div>
      </div>

      {moreOpen &&
        morePos &&
        createPortal(
          <div
            className="bulk-more-menu"
            style={{ right: morePos.right, bottom: morePos.bottom }}
            onClick={() => setMoreOpen(false)}
          >
            <DropdownMenu>
              {clipboard && (
                <ActionListItem
                  title={`Paste ${clipboard.mode === 'full' ? 'policy' : 'escalations'} (${clipboard.sensorLabel}, ${clipboard.levels} level${clipboard.levels === 1 ? '' : 's'})`}
                  onClick={() => setConfirm('paste')}
                />
              )}
              <ActionListItem
                title="Delete Escalations"
                isDestructive
                onClick={() => setConfirm('delete')}
              />
              <ActionListItem
                title="Delete Base Limit"
                isDestructive
                onClick={() => setConfirm('delete-base')}
              />
            </DropdownMenu>
          </div>,
          document.body,
        )}

      {thresholdsOpen && onApplyThresholds && (
        <BulkThresholdsModal
          count={count}
          sensorLabel={sensorLabel}
          onApply={(override) => {
            onApplyThresholds(override)
            setThresholdsOpen(false)
          }}
          onClose={() => setThresholdsOpen(false)}
        />
      )}

      {confirm === 'delete' && (
        <Modal
          isOpen
          size="Small"
          onClose={() => setConfirm(null)}
          header={<ModalHeader title="Delete escalations?" onClose={() => setConfirm(null)} />}
          footer={
            <ModalFooter
              primaryAction={
                <Button
                  color="Negative"
                  label="Delete"
                  onClick={() => {
                    onDeleteEscalation()
                    setConfirm(null)
                  }}
                />
              }
              secondaryAction={
                <Button variant="Secondary" label="Cancel" onClick={() => setConfirm(null)} />
              }
            />
          }
        >
          <ModalBody
            bodyText={`This removes every ${sensorLabel} escalation level from ${count} selected ${noun}${count === 1 ? '' : 's'}. Status stays unchanged.`}
          />
        </Modal>
      )}

      {confirm === 'delete-base' && (
        <Modal
          isOpen
          size="Small"
          onClose={() => setConfirm(null)}
          header={<ModalHeader title="Delete base limit?" onClose={() => setConfirm(null)} />}
          footer={
            <ModalFooter
              primaryAction={
                <Button
                  color="Negative"
                  label="Delete"
                  onClick={() => {
                    onDeleteBase()
                    setConfirm(null)
                  }}
                />
              }
              secondaryAction={
                <Button variant="Secondary" label="Cancel" onClick={() => setConfirm(null)} />
              }
            />
          }
        >
          <ModalBody
            bodyText={`This removes the ${sensorLabel} base notification from ${count} selected ${noun}${count === 1 ? '' : 's'}. Their escalation levels go with it — the alert cannot run without a base.`}
          />
        </Modal>
      )}

      {confirm === 'paste' && clipboard && (
        <Modal
          isOpen
          size="Small"
          onClose={() => setConfirm(null)}
          header={
            <ModalHeader title="Paste copied configuration?" onClose={() => setConfirm(null)} />
          }
          footer={
            <ModalFooter
              primaryAction={
                <Button
                  label="Paste"
                  onClick={() => {
                    onPaste()
                    setConfirm(null)
                  }}
                />
              }
              secondaryAction={
                <Button variant="Secondary" label="Cancel" onClick={() => setConfirm(null)} />
              }
            />
          }
        >
          <ModalBody
            bodyText={`Applies the copied ${clipboard.sensorLabel} ${
              clipboard.mode === 'full' ? 'policy (status + escalations)' : 'escalation chain'
            } (${clipboard.levels} level${clipboard.levels === 1 ? '' : 's'}) to ${count} selected ${noun}${count === 1 ? '' : 's'}, replacing their current ${clipboard.mode === 'full' ? 'policy' : 'escalations'}.`}
          />
        </Modal>
      )}
    </>
  )
}

function BulkThresholdsModal({
  count,
  sensorLabel,
  onApply,
  onClose,
}: {
  count: number
  sensorLabel: string
  onApply: (override: ThresholdOverride) => void
  onClose: () => void
}) {
  const [warning, setWarning] = useState('')
  const [critical, setCritical] = useState('')
  const [error, setError] = useState<string | null>(null)

  const apply = () => {
    const parse = (value: string): number | null | undefined => {
      const trimmed = value.trim()
      if (trimmed === '') return null
      const n = Number(trimmed)
      return Number.isFinite(n) && n > 0 ? n : undefined
    }
    const w = parse(warning)
    const c = parse(critical)
    if (w === undefined || c === undefined) {
      setError('Enter positive numbers (leave a field blank to keep it automatic).')
      return
    }
    if (w == null && c == null) {
      setError('Enter at least one limit.')
      return
    }
    if (w != null && c != null && w > c) {
      setError(`Warning limit (${w}) cannot exceed critical limit (${c}).`)
      return
    }
    const override: ThresholdOverride = {}
    if (w != null) override.warning = w
    if (c != null) override.critical = c
    onApply(override)
  }

  return (
    <Modal
      isOpen
      size="Small"
      onClose={onClose}
      header={
        <ModalHeader
          title={`Apply ${sensorLabel} Thresholds`}
          subtitle={`Sets a manual override on ${count} selected device${count === 1 ? '' : 's'} — shown in a dashed box. Blank fields keep the automatic metadata value.`}
          onClose={onClose}
        />
      }
      footer={
        <ModalFooter
          primaryAction={<Button label={`Apply to ${count}`} onClick={apply} />}
          secondaryAction={<Button variant="Secondary" label="Cancel" onClick={onClose} />}
        />
      }
    >
      <ModalBody>
        <div className="threshold-panel-fields">
          <TextInput
            label="Warning Limit"
            type="number"
            placeholder="e.g. 7.1"
            value={warning}
            onChange={({ value }: { name: string; value: string }) => setWarning(value)}
          />
          <TextInput
            label="Critical Limit"
            type="number"
            placeholder="e.g. 11.2"
            value={critical}
            onChange={({ value }: { name: string; value: string }) => setCritical(value)}
          />
        </div>
        {error && <p className="escalation-error">{error}</p>}
      </ModalBody>
    </Modal>
  )
}
