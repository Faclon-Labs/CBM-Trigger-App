import { Drawer, DrawerHeader, DrawerBody, DrawerFooter } from '@faclon-labs/design-sdk/Drawer'
import { Badge } from '@faclon-labs/design-sdk/Badge'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Divider } from '@faclon-labs/design-sdk/Divider'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import { channelFor, type AlertChannel, type SensorAlertEntry } from '../../services/alertConfig'
import { contactByKey, contactNameByKey, type Contact } from '../../services/contacts'
import { Mail, MessageSquare } from 'lucide-react'
import { UNKNOWN_BUCKET } from '../../hooks/useInventoryFilters'
import { getUiSettingsSnapshot } from '../../services/uiSettings'
import { hasEscalation, isConfiguredBase, isConfiguredLevel, rowIssues } from './validation'
import { AlertTypeBadge, SlotDuration } from './SlotDuration'

interface DeviceDrawerProps {
  row: DeviceInventoryRow | null
  /** The sensor currently selected in the table (copy actions target it). */
  sensor: CbmSensorKey
  contacts: Contact[]
  getEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry
  onCopy: (mode: 'escalations' | 'full') => void
  onClose: () => void
}

function formatTimestamp(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString([], {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

/**
 * Right-hand detail panel for one device: all sensors' limits, escalation
 * policies, sensor channels and audit stamp — plus policy copy actions.
 */
export function DeviceDrawer({ row, sensor, contacts, getEntry, onCopy, onClose }: DeviceDrawerProps) {
  const sensorLabel = CBM_CONFIG.sensors[sensor].label
  const entryForCopy = row ? getEntry(row.devID, sensor) : null
  const canCopy =
    entryForCopy != null && (isConfiguredBase(entryForCopy.base) || hasEscalation(entryForCopy))

  return (
    <Drawer isOpen={row !== null} onDismiss={onClose} accessibilityLabel="Device details">
      {row && (
        <>
          <DrawerHeader
            title={row.devName}
            subtitle={`Area: ${row.areas.length > 0 ? row.areas.join(', ') : UNKNOWN_BUCKET}${
              getUiSettingsSnapshot().assetTypeEnabled
                ? ` · Asset: ${row.assetType ?? UNKNOWN_BUCKET}`
                : ''
            }`}
          />
          <DrawerBody>
            <div className="drawer-content">
              <section className="drawer-section">
                <h3 className="drawer-section-title">Thresholds</h3>
                <p className="drawer-section-hint">Read from device metadata.</p>
                <div className="drawer-thresholds">
                  {CBM_CONFIG.sensorOrder.map((key) => {
                    const pair = row.thresholds[key]
                    const unit = row.units[key]
                    const invalid =
                      pair.warning != null && pair.critical != null && pair.warning > pair.critical
                    return (
                      <div key={key} className={`drawer-threshold-row${invalid ? ' is-invalid' : ''}`}>
                        <span className="drawer-threshold-sensor">{CBM_CONFIG.sensors[key].label}</span>
                        <span className="drawer-threshold-values">
                          <span>
                            <span className="threshold-key">Warning</span>{' '}
                            {pair.warning ?? '–'} {pair.warning != null ? unit : ''}
                          </span>
                          <span>
                            <span className="threshold-key">Critical</span>{' '}
                            {pair.critical ?? '–'} {pair.critical != null ? unit : ''}
                          </span>
                        </span>
                      </div>
                    )
                  })}
                </div>
              </section>

              <Divider variant="Subtle" />

              <section className="drawer-section">
                <h3 className="drawer-section-title">Escalation policies</h3>
                {CBM_CONFIG.sensorOrder.map((key) => {
                  const entry = getEntry(row.devID, key)
                  const configured = entry.escalations.filter(isConfiguredLevel)
                  const baseConfigured = isConfiguredBase(entry.base)
                  if (!entry.enabled && configured.length === 0 && !baseConfigured) return null
                  const issues = rowIssues(row, entry, key)
                  return (
                    <div key={key} className="drawer-policy">
                      <div className="drawer-policy-head">
                        <span className="drawer-policy-sensor">{CBM_CONFIG.sensors[key].label}</span>
                        <Badge
                          size="Small"
                          color={entry.enabled ? 'Positive' : 'Neutral'}
                          label={entry.enabled ? 'Enabled' : 'Disabled'}
                        />
                        {issues.length > 0 && (
                          <Badge size="Small" color="Notice" label={`${issues.length} issue${issues.length === 1 ? '' : 's'}`} />
                        )}
                      </div>
                      {baseConfigured && entry.base && (
                        <div className="drawer-chain-level drawer-chain-base">
                          <span className="esc-level">Base</span>
                          <SlotDuration slot={entry.base} />
                          <AlertTypeBadge base={entry.base} />
                          <span className="drawer-chain-recipients">
                            <RecipientNames
                              recipients={entry.base.recipients}
                              channels={entry.channels}
                              contacts={contacts}
                            />
                          </span>
                        </div>
                      )}
                      {configured.length === 0 ? (
                        <p className="drawer-policy-empty">No escalation levels configured.</p>
                      ) : (
                        <ol className="drawer-chain">
                          {entry.escalations.map((level, i) =>
                            isConfiguredLevel(level) ? (
                              <li key={i} className="drawer-chain-level">
                                <span className="esc-level">Level {i + 1}</span>
                                <SlotDuration slot={level} />
                                <span className="drawer-chain-recipients">
                                  <RecipientNames
                                    recipients={level.recipients}
                                    channels={entry.channels}
                                    contacts={contacts}
                                  />
                                </span>
                              </li>
                            ) : null,
                          )}
                        </ol>
                      )}
                      {entry.lastModified && (
                        <p className="drawer-modified">
                          Modified {formatTimestamp(entry.lastModified.at)}
                        </p>
                      )}
                    </div>
                  )
                })}
                {CBM_CONFIG.sensorOrder.every((key) => {
                  const entry = getEntry(row.devID, key)
                  return (
                    !entry.enabled &&
                    !isConfiguredBase(entry.base) &&
                    entry.escalations.filter(isConfiguredLevel).length === 0
                  )
                }) && <p className="drawer-policy-empty">No alert policies configured yet.</p>}
              </section>

              <Divider variant="Subtle" />

              <section className="drawer-section">
                <h3 className="drawer-section-title">Sensor details</h3>
                <div className="drawer-kv">
                  <span>Device type</span>
                  <span>{row.devTypeName || row.devTypeID}</span>
                </div>
                {(() => {
                  // Only the channels the trigger evaluation actually uses.
                  const onDevice = new Set((row.raw.sensors ?? []).map((s) => s.sensorId))
                  const triggerChannels = CBM_CONFIG.sensorOrder
                    .map((key) => ({
                      key,
                      label: CBM_CONFIG.sensors[key].label,
                      ids: CBM_CONFIG.sensors[key].sensorIds.filter((id) => onDevice.has(id)),
                    }))
                    .filter((s) => s.ids.length > 0)
                  return triggerChannels.length > 0 ? (
                    triggerChannels.map((s) => (
                      <div key={s.key} className="drawer-kv">
                        <span>{s.label}</span>
                        <span>{s.ids.join(', ')}</span>
                      </div>
                    ))
                  ) : (
                    <p className="drawer-policy-empty">
                      No trigger channels found on this device's sensor list.
                    </p>
                  )
                })()}
              </section>
            </div>
          </DrawerBody>
          <DrawerFooter>
            <Button
              variant="Secondary"
              size="Small"
              label={`Copy ${sensorLabel} Escalations`}
              isDisabled={!canCopy}
              onClick={() => onCopy('escalations')}
            />
            <Button
              variant="Secondary"
              size="Small"
              label="Copy Complete Policy"
              isDisabled={!canCopy}
              onClick={() => onCopy('full')}
            />
          </DrawerFooter>
        </>
      )}
    </Drawer>
  )
}

/**
 * Recipient list with a per-person channel glyph. The drawer is the only
 * surface wide enough for one icon each — the table cells only show the
 * first recipient, so they use an aggregate glyph instead.
 */
function RecipientNames({
  recipients,
  channels,
  contacts,
}: {
  recipients: string[]
  channels: Record<string, AlertChannel> | undefined
  contacts: Contact[]
}) {
  return (
    <>
      {recipients.map((key, i) => {
        const contact = contactByKey(contacts, key)
        const channel = channelFor(
          key,
          channels,
          contact && { email: contact.email, mobile: contact.mobile },
        )
        return (
          <span key={key} className="drawer-recipient">
            {i > 0 && <span className="drawer-recipient-sep">, </span>}
            {contactNameByKey(contacts, key)}
            {channel !== 'sms' && <Mail size={11} aria-label="Email" />}
            {channel !== 'email' && <MessageSquare size={11} aria-label="SMS" />}
          </span>
        )
      })}
    </>
  )
}
