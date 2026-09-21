import { useState } from 'react'
import { Check, Download, FileUp, TriangleAlert } from 'lucide-react'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@faclon-labs/design-sdk/Modal'
import { Button } from '@faclon-labs/design-sdk/Button'
import { UploadCta } from '@faclon-labs/design-sdk/UploadCta'
import { Spinner } from '@faclon-labs/design-sdk/Spinner'
import { ProgressBar } from '@faclon-labs/design-sdk/ProgressBar'
import { Badge } from '@faclon-labs/design-sdk/Badge'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import type { CbmAlertConfig } from '../../services/alertConfig'
import type { BulkEntry } from '../../hooks/useAlertConfig'
import { buildTemplate, parseUpload, type UploadResult } from '../../services/excel'
import { contactNameByKey, type Contact } from '../../services/contacts'
import { formatSlotTime } from './format'

interface ImportWizardModalProps {
  isOpen: boolean
  onClose: () => void
  /** The rows currently visible in the table — the template mirrors them. */
  rows: DeviceInventoryRow[]
  isFiltered: boolean
  config: CbmAlertConfig
  sensor: CbmSensorKey
  contacts: Contact[]
  /** Escalation columns visible in the table (template mirrors them). */
  minLevels: number
  onApply: (entries: (BulkEntry & { hasExplicitBase?: boolean })[]) => void
}

type WizardPhase = 'upload' | 'review' | 'done'
type StepStatus = 'done' | 'active' | 'pending'

/**
 * Guided vertical bulk-configuration workflow:
 * ① Download Template → ② Upload File → ③ Validate → ④ Review → ⑤ Apply.
 * Nothing is written before explicit confirmation; validation summarizes
 * like a PR check before changes can be applied.
 */
export function ImportWizardModal({
  isOpen,
  onClose,
  rows,
  isFiltered,
  config,
  sensor,
  contacts,
  minLevels,
  onApply,
}: ImportWizardModalProps) {
  const [phase, setPhase] = useState<WizardPhase>('upload')
  const [downloaded, setDownloaded] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<UploadResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [appliedCount, setAppliedCount] = useState(0)

  const sensorLabel = CBM_CONFIG.sensors[sensor].label
  const rowByID = new Map(rows.map((r) => [r.devID, r]))

  const close = () => {
    setPhase('upload')
    setDownloaded(false)
    setResult(null)
    setError(null)
    setAppliedCount(0)
    onClose()
  }

  const download = async () => {
    setBusy(true)
    setError(null)
    try {
      await buildTemplate(rows, config, sensor, minLevels)
      setDownloaded(true)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setBusy(false)
    }
  }

  const upload = async (files: FileList) => {
    const file = files[0]
    if (!file) return
    setBusy(true)
    setError(null)
    try {
      const parsed = await parseUpload(file, rows, contacts)
      setResult(parsed)
      // Any flagged row keeps the wizard on the upload step: fix the file
      // and upload it again — nothing is ever applied partially.
      setPhase(parsed.skipped.length > 0 ? 'upload' : 'review')
    } catch (cause) {
      setError(`Could not read the file: ${cause instanceof Error ? cause.message : cause}`)
    } finally {
      setBusy(false)
    }
  }

  const apply = () => {
    if (!result) return
    onApply(
      result.rows.map(({ devID, sensor: s, entry, hasExplicitBase }) => ({
        devID,
        sensor: s,
        entry,
        hasExplicitBase,
      })),
    )
    setAppliedCount(result.rows.length)
    setPhase('done')
  }

  if (!isOpen) return null

  // A parsed result while still on the upload phase means the file was
  // rejected — validation is the active step and nothing downstream runs.
  const blocked = phase === 'upload' && result != null && result.skipped.length > 0
  const statuses: Record<string, StepStatus> =
    phase === 'upload'
      ? {
          download: downloaded ? 'done' : 'active',
          upload: blocked ? 'done' : downloaded ? 'active' : 'pending',
          validate: blocked ? 'active' : 'pending',
          review: 'pending',
          apply: 'pending',
        }
      : phase === 'review'
        ? { download: 'done', upload: 'done', validate: 'done', review: 'active', apply: 'pending' }
        : { download: 'done', upload: 'done', validate: 'done', review: 'done', apply: 'done' }

  return (
    <Modal
      isOpen
      size="Medium"
      onClose={close}
      header={
        <ModalHeader
          title="Bulk configuration"
          subtitle={`${sensorLabel} · ${rows.length} device${rows.length === 1 ? '' : 's'}${isFiltered ? ' (filtered)' : ''} — the template mirrors the sensor and filters selected in the table`}
          onClose={close}
        />
      }
      footer={
        <ModalFooter
          primaryAction={
            phase === 'review' ? (
              <Button
                label={`Apply ${result?.rows.length ?? 0} device${(result?.rows.length ?? 0) === 1 ? '' : 's'}`}
                isDisabled={!result || result.rows.length === 0}
                onClick={apply}
              />
            ) : phase === 'done' ? (
              <Button label="Done" onClick={close} />
            ) : (
              <Button variant="Secondary" label="Cancel" onClick={close} />
            )
          }
          secondaryAction={
            phase === 'review' ? (
              <Button variant="Secondary" label="Back" onClick={() => setPhase('upload')} />
            ) : undefined
          }
        />
      }
    >
      <ModalBody>
        <div className="wizard wizard-stepper">
          <WizardStep
            number={1}
            status={statuses.download}
            title="Download Template"
            description={`${sensorLabel} template for the ${rows.length} visible device${rows.length === 1 ? '' : 's'} — device, sensor and limit columns are locked.`}
          >
            {phase === 'upload' && (
              <Button
                variant="Secondary"
                size="Small"
                label={`Download cbm-alerts-${sensor}.xlsx`}
                leadingIcon={<Download size={15} />}
                isLoading={busy && !result}
                onClick={download}
              />
            )}
          </WizardStep>

          <WizardStep
            number={2}
            status={statuses.upload}
            title="Upload File"
            description="Durations like “30min” or “2hr”; recipients as semicolon-separated emails — each one must be an account contact. Recipient Channels (“vijay@x.io=sms”) and Recipient Severities (“vijay@x.io=critical”) are optional; blank means email and both severities."
          >
            {phase === 'upload' && (
              <>
                <div className="wizard-dropzone">
                  <FileUp size={20} aria-hidden="true" />
                  <UploadCta
                    accept=".xlsx,.xls,.csv"
                    bodyText="Drag and Drop File here or"
                    linkText="click to choose"
                    onFilesSelect={upload}
                  />
                </div>
                {busy && <Spinner label="Validating…" />}
                {error && <p className="bulk-error">{error}</p>}
              </>
            )}
          </WizardStep>

          <WizardStep
            number={3}
            status={statuses.validate}
            title="Validate Configuration"
            description="Rows are matched by device name; sensors, durations and every recipient address are checked against the account."
          >
            {result && (phase === 'review' || blocked) && (
              <div className="wizard-validation" data-testid="bulk-summary">
                {blocked ? (
                  <p className="wizard-validation-line is-blocked">
                    <TriangleAlert size={14} aria-hidden="true" /> Fix {result.skipped.length} row
                    {result.skipped.length === 1 ? '' : 's'} in the file and upload it again —
                    nothing is applied until every row is valid
                  </p>
                ) : (
                  <p className="wizard-validation-line">
                    <Check size={14} aria-hidden="true" /> Validation complete
                  </p>
                )}
                <div className="wizard-review-head">
                  <Badge
                    size="Small"
                    color={result.rows.length > 0 ? 'Positive' : 'Neutral'}
                    label={`${result.rows.length} valid`}
                  />
                  {result.skipped.length > 0 && (
                    <Badge
                      size="Small"
                      color="Negative"
                      label={`${result.skipped.length} to fix`}
                    />
                  )}
                  {result.thresholdDiffs.length > 0 && (
                    <Badge
                      size="Small"
                      color="Information"
                      label={`${result.thresholdDiffs.length} threshold diffs`}
                    />
                  )}
                </div>
                <ul className="wizard-summary-list">
                  {result.thresholdDiffs.length > 0 && (
                    <li>
                      Threshold changes detected (
                      {result.thresholdDiffs
                        .slice(0, 3)
                        .map((d) => d.devName)
                        .join(', ')}
                      {result.thresholdDiffs.length > 3 ? ', …' : ''}) — <em>not applied</em>:
                      thresholds are read from device metadata.
                    </li>
                  )}
                  {result.skipped.map((reason) => (
                    <li key={reason} className="bulk-skipped">
                      {reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </WizardStep>

          <WizardStep
            number={4}
            status={statuses.review}
            title="Review Changes"
            description="Exactly what will be written — nothing applies until you confirm."
          >
            {phase === 'review' && result && result.rows.length > 0 && (
              <div className="wizard-preview">
                <table className="wizard-preview-table">
                  <thead>
                    <tr>
                      <th>Device</th>
                      <th>Status</th>
                      <th>Base</th>
                      <th>Escalations</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.slice(0, 8).map(({ devID, entry }) => (
                      <tr key={devID}>
                        <td>{rowByID.get(devID)?.devName ?? devID}</td>
                        <td>{entry.enabled ? 'Enabled' : 'Disabled'}</td>
                        <td>
                          {entry.base
                            ? `${formatSlotTime(entry.base)} → ${entry.base.recipients
                                .map((r) => contactNameByKey(contacts, r))
                                .join(', ')}`
                            : '—'}
                        </td>
                        <td>
                          {entry.escalations.length === 0
                            ? '—'
                            : entry.escalations
                                .map(
                                  (esc, i) =>
                                    `L${i + 1} ${formatSlotTime(esc)} → ${esc.recipients
                                      .map((r) => contactNameByKey(contacts, r))
                                      .join(', ')}`,
                                )
                                .join(' · ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {result.rows.length > 8 && (
                  <p className="bulk-step-hint">…and {result.rows.length - 8} more.</p>
                )}
              </div>
            )}
          </WizardStep>

          <WizardStep
            number={5}
            status={statuses.apply}
            title="Apply Changes"
            description="Saved to the platform automatically after applying."
            isLast
          >
            {phase === 'done' && (
              <div className="wizard-done" data-testid="wizard-done">
                <ProgressBar label="Configuration applied" value={100} intent="Positive" />
                <p className="bulk-step-hint">
                  {appliedCount} device{appliedCount === 1 ? '' : 's'} updated for {sensorLabel}.
                  Watch the save indicator in the page header.
                </p>
              </div>
            )}
          </WizardStep>
        </div>
      </ModalBody>
    </Modal>
  )
}

function WizardStep({
  number,
  status,
  title,
  description,
  isLast = false,
  children,
}: {
  number: number
  status: StepStatus
  title: string
  description: string
  isLast?: boolean
  children?: React.ReactNode
}) {
  return (
    <div className={`wizard-step-row is-${status}${isLast ? ' is-last' : ''}`}>
      <span className="wizard-step-marker" aria-hidden="true">
        {status === 'done' ? <Check size={13} /> : number}
      </span>
      <div className="wizard-step-body">
        <p className="wizard-step-title">{title}</p>
        <p className="wizard-step-desc">{description}</p>
        {children && <div className="wizard-step-content">{children}</div>}
      </div>
    </div>
  )
}
