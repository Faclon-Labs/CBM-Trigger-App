import { useState } from 'react'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@faclon-labs/design-sdk/Modal'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Switch } from '@faclon-labs/design-sdk/Switch'
import { Checkbox } from '@faclon-labs/design-sdk/Checkbox'
import { SelectInput } from '@faclon-labs/design-sdk/SelectInput'
import { ActionListItem } from '@faclon-labs/design-sdk/ActionListItem'
import {
  AREA_FILTER_KEY_OPTIONS,
  type CbmUiSettings,
} from '../../services/uiSettings'

interface SettingsModalProps {
  isOpen: boolean
  settings: CbmUiSettings
  /** Configured cluster policies that a grouping change would rebuild. */
  configuredClusterCount: number
  onSave: (next: CbmUiSettings) => void
  onClose: () => void
}

const TIMING_LABELS: Record<CbmUiSettings['escalationTiming'], string> = {
  baseRepeats: 'Base repeats (recommended)',
  pollOccurrences: 'Poll occurrences (legacy)',
}

const POLL_OPTIONS = [10, 30]

/**
 * The gear modal: display settings (Asset Type dimension, Area
 * composition) and the engine-facing advanced values that used to be
 * code-level only. Draft state is local — nothing applies until Save.
 * Grouping changes (asset type / area keys) rebuild cluster groups, so a
 * confirm step warns when configured cluster policies exist.
 */
export function SettingsModal(props: SettingsModalProps) {
  if (!props.isOpen) return null
  return <SettingsModalInner {...props} />
}

function SettingsModalInner({
  settings,
  configuredClusterCount,
  onSave,
  onClose,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<CbmUiSettings>({ ...settings })
  const [confirming, setConfirming] = useState(false)

  const groupingChanged =
    draft.assetTypeEnabled !== settings.assetTypeEnabled ||
    JSON.stringify(draft.areaFilterKeys) !== JSON.stringify(settings.areaFilterKeys)
  const needsConfirm = groupingChanged && configuredClusterCount > 0

  const toggleAreaKey = (key: string) =>
    setDraft((d) => ({
      ...d,
      // Keys keep their fixed compose order (Filter 1 → 2 → 3) whatever
      // the click order.
      areaFilterKeys: AREA_FILTER_KEY_OPTIONS.filter((k) =>
        d.areaFilterKeys.includes(k) ? k !== key : k === key,
      ),
    }))

  const save = () => {
    if (needsConfirm && !confirming) {
      setConfirming(true)
      return
    }
    onSave(draft)
    onClose()
  }

  return (
    <Modal
      isOpen
      size="Small"
      onClose={onClose}
      accessibilityLabel="App settings"
      header={
        <ModalHeader
          title="Settings"
          subtitle="Saved to this account — every user of the app shares them."
          onClose={onClose}
        />
      }
      footer={
        <ModalFooter
          primaryAction={
            <Button
              label={confirming ? `Rebuild ${configuredClusterCount} cluster${configuredClusterCount === 1 ? '' : 's'} & Save` : 'Save'}
              color={confirming ? 'Negative' : undefined}
              onClick={save}
            />
          }
          secondaryAction={<Button variant="Secondary" label="Cancel" onClick={onClose} />}
        />
      }
    >
      <ModalBody>
        <div className="settings-form" data-testid="settings-form">
          <section className="settings-section">
            <h3 className="settings-section-title">Display</h3>

            <label className="settings-row">
              <div className="settings-row-text">
                <span className="settings-row-label">Asset Type dimension</span>
                <span className="settings-row-hint">
                  Off merges Electrical and Mechanical everywhere — table, filters, charts
                  and cluster grouping.
                </span>
              </div>
              <Switch
                size="Small"
                isChecked={draft.assetTypeEnabled}
                accessibilityLabel="Asset Type dimension"
                onChange={({ isChecked }: { isChecked: boolean }) =>
                  setDraft((d) => ({ ...d, assetTypeEnabled: isChecked }))
                }
              />
            </label>

            <div className="settings-row settings-row-column">
              <div className="settings-row-text">
                <span className="settings-row-label">Area composition</span>
                <span className="settings-row-hint">
                  Combine master-asset filters into the Area label — Filter 1 "SBU2" +
                  Filter 2 "TG Area" shows as "SBU2 TG Area". None selected = automatic
                  (first filter with distinct values).
                </span>
              </div>
              <div className="settings-area-keys" data-testid="area-keys">
                {AREA_FILTER_KEY_OPTIONS.map((key) => (
                  <label key={key} className="settings-area-key">
                    <Checkbox
                      aria-label={`Compose area from ${key}`}
                      checked={draft.areaFilterKeys.includes(key)}
                      onChange={() => toggleAreaKey(key)}
                    />
                    <span>{key}</span>
                  </label>
                ))}
              </div>
            </div>
          </section>

          <section className="settings-section">
            <h3 className="settings-section-title">Alerts (advanced)</h3>
            <p className="settings-section-hint">
              These change how every trigger document is composed — saving re-syncs all of
              them.
            </p>

            <div className="settings-row">
              <span className="settings-row-label">Escalation timing</span>
              <SelectInput label="" value={TIMING_LABELS[draft.escalationTiming]}>
                {(Object.keys(TIMING_LABELS) as CbmUiSettings['escalationTiming'][]).map(
                  (value) => (
                    <ActionListItem
                      key={value}
                      selectionType="Single"
                      title={TIMING_LABELS[value]}
                      isSelected={draft.escalationTiming === value}
                      onClick={() => setDraft((d) => ({ ...d, escalationTiming: value }))}
                    />
                  ),
                )}
              </SelectInput>
            </div>

            <div className="settings-row">
              <span className="settings-row-label">Data poll rate</span>
              <SelectInput label="" value={`${draft.pollIntervalSeconds} seconds`}>
                {POLL_OPTIONS.map((seconds) => (
                  <ActionListItem
                    key={seconds}
                    selectionType="Single"
                    title={`${seconds} seconds`}
                    isSelected={draft.pollIntervalSeconds === seconds}
                    onClick={() => setDraft((d) => ({ ...d, pollIntervalSeconds: seconds }))}
                  />
                ))}
              </SelectInput>
            </div>

            <label className="settings-row">
              <div className="settings-row-text">
                <span className="settings-row-label">Engine-safe text</span>
                <span className="settings-row-hint">
                  Replaces characters the trigger engine rejects (/, °, ²) in alert text.
                </span>
              </div>
              <Switch
                size="Small"
                isChecked={draft.sanitizeTriggerText}
                accessibilityLabel="Engine-safe text"
                onChange={({ isChecked }: { isChecked: boolean }) =>
                  setDraft((d) => ({ ...d, sanitizeTriggerText: isChecked }))
                }
              />
            </label>
          </section>

          {confirming && (
            <p className="settings-warning" data-testid="settings-warning">
              Changing the grouping rebuilds the auto-formed clusters.{' '}
              {configuredClusterCount} configured cluster
              {configuredClusterCount === 1 ? ' policy moves' : ' policies move'} to the new
              groups; their platform alerts are deleted and re-created on the next sync.
              Where two clusters merge into one, the first policy (alphabetical) is kept.
            </p>
          )}
        </div>
      </ModalBody>
    </Modal>
  )
}
