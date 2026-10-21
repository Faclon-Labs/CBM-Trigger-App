import { useEffect, useState } from 'react'
import { Drawer, DrawerHeader, DrawerBody, DrawerFooter } from '@faclon-labs/design-sdk/Drawer'
import { Badge } from '@faclon-labs/design-sdk/Badge'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Divider } from '@faclon-labs/design-sdk/Divider'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import {
  alertTypeFor,
  durationFor,
  durationLabel,
  isConfiguredBase,
  isConfiguredLevel,
  type CbmAlertConfig,
} from '../../services/alertConfig'
import { UNKNOWN_BUCKET } from '../../hooks/useInventoryFilters'
import type { AlertRow } from './analytics'
import { formatDateTime, formatDurationMs } from './format'

export interface AlertHistory {
  /** Alerts of the same device + sensor inside the window (unfiltered). */
  count: number
  first: number | null
  last: number | null
}

interface AlertDrawerProps {
  row: AlertRow | null
  device: DeviceInventoryRow | null
  config: CbmAlertConfig | null
  history: AlertHistory | null
  ackConfigured: boolean
  onAcknowledge: (ids: string[]) => Promise<void>
  onOpenDevice: (devID: string, sensor: CbmSensorKey) => void
  /** Shows every incident of the device in the detail card. */
  onShowDevice: (devID: string) => void
  onClose: () => void
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="alert-detail-row">
      <dt className="alert-detail-key">{label}</dt>
      <dd className="alert-detail-val">{children}</dd>
    </div>
  )
}

/**
 * Right-hand detail panel for one incident (a base alert and the
 * escalations sent for it): the event as logged, its notification
 * timeline, the device it belongs to, the device's CURRENT limits and
 * policy for that sensor — base, alert type and every escalation level
 * (the platform does not record the limit at firing time) — and how often
 * the same device + sensor fired in the window.
 *
 * Class names avoid an `ad-` prefix: ad-blocker filter lists hide generic
 * selectors such as `.ad-row` and `.ad-list`.
 */
export function AlertDrawer({ row, device, config, history, ackConfigured, onAcknowledge, onOpenDevice, onShowDevice, onClose }: AlertDrawerProps) {
  // Keep the last row through the exit animation so the panel never slides out empty.
  const [shown, setShown] = useState<AlertRow | null>(row)
  useEffect(() => {
    if (row) setShown(row)
  }, [row])
  const [acking, setAcking] = useState(false)

  const sensor = shown?.sensor ?? null
  const severity = shown?.severity ?? 'warning'
  const sensorLabel = sensor ? CBM_CONFIG.sensors[sensor].label : '—'
  const entry = sensor && shown ? config?.devices[shown.devID]?.[sensor] : undefined
  const limits = sensor && device ? device.thresholds[sensor] : null
  const unit = sensor && device ? (device.units[sensor] ?? CBM_CONFIG.sensors[sensor].defaultUnit) : ''
  const effective = (level: 'warning' | 'critical') => {
    const override = entry?.thresholdOverride?.[level]
    const value = override ?? limits?.[level]
    return value == null ? '—' : `${value} ${unit}${override != null ? ' (manual)' : ''}`
  }
  const channels =
    sensor && device
      ? (device.raw.sensors ?? [])
          .filter((s) => CBM_CONFIG.sensors[sensor].sensorIds.includes(s.sensorId))
          .map((s) => `${s.sensorName || s.sensorId} (${s.sensorId})`)
      : []

  const acknowledge = async () => {
    if (!shown) return
    setAcking(true)
    try {
      await onAcknowledge(shown.ids)
    } finally {
      setAcking(false)
    }
  }

  return (
    <Drawer
      isOpen={row !== null}
      onDismiss={onClose}
      onUnmount={() => setShown(null)}
      accessibilityLabel="Alert details"
      testID="alert-drawer"
    >
      {shown && (
        <>
          <DrawerHeader
            title={shown.device.devName}
            subtitle={`${sensorLabel} · ${formatDateTime(shown.at)}`}
            titleSuffix={
              shown.severity ? (
                <Badge
                  size="Small"
                  color={CBM_CONFIG.severity[shown.severity].badgeColor === 'Negative' ? 'Negative' : 'Notice'}
                  label={CBM_CONFIG.severity[shown.severity].label}
                />
              ) : (
                <Badge size="Small" color="Neutral" label="Other" />
              )
            }
          />
          <DrawerBody>
            <div className="drawer-content alert-drawer" data-testid="alert-drawer-body">
              <section className="drawer-section">
                <h3 className="drawer-section-title">Alert</h3>
                <p className="alert-detail-message" data-testid="alert-drawer-message">
                  {shown.message || '—'}
                </p>
                <dl className="alert-detail-list">
                  <Row label="Fired">{formatDateTime(shown.at)}</Row>
                  <Row label="Sensor">{sensorLabel}</Row>
                  <Row label="Escalation">{shown.level > 0 ? `Reached level ${shown.level}` : 'Not escalated'}</Row>
                  <Row label="Duration">
                    {formatDurationMs(shown.durationMs)}
                    <span className="alert-detail-hint">How long the value stayed above the limit before the alert fired.</span>
                  </Row>
                  <Row label="Acknowledged">
                    <span className={`ack-state${shown.isRead ? ' is-read' : ''}`}>
                      <span className="ack-dot" aria-hidden="true" />
                      {shown.isRead ? 'Yes' : 'No'}
                    </span>
                    <span className="alert-detail-hint">The platform records only read or unread — not who acknowledged, or when.</span>
                  </Row>
                  <Row label="Event id">
                    <code className="alert-detail-code">{shown.ids.join(', ')}</code>
                  </Row>
                </dl>
              </section>

              <Divider variant="Subtle" />

              <section className="drawer-section">
                <h3 className="drawer-section-title">Notification timeline</h3>
                <p className="drawer-section-hint">
                  {shown.notifications === 1
                    ? 'One notification — the alert was not escalated.'
                    : `${shown.notifications} notifications over ${formatDurationMs(shown.lastAt - shown.at)}.`}
                </p>
                <ol className="alert-detail-timeline" data-testid="alert-drawer-timeline">
                  {shown.chain.map((step) => (
                    <li key={step.id} className={`alert-detail-step${step.level > 0 ? ' is-escalation' : ''}`}>
                      <span className="alert-detail-step-dot" aria-hidden="true" />
                      <span className="alert-detail-step-label">{step.level > 0 ? `Escalation ${step.level}` : 'Base alert'}</span>
                      <span className="alert-detail-step-time">{formatDateTime(step.at)}</span>
                      <span className={`ack-state${step.isRead ? ' is-read' : ''}`}>
                        <span className="ack-dot" aria-hidden="true" />
                        {step.isRead ? 'Read' : 'Unread'}
                      </span>
                    </li>
                  ))}
                </ol>
              </section>

              <Divider variant="Subtle" />

              <section className="drawer-section">
                <h3 className="drawer-section-title">Device</h3>
                <dl className="alert-detail-list">
                  <Row label="Device id">
                    <code className="alert-detail-code">{shown.devID || '—'}</code>
                  </Row>
                  <Row label="Area">{device ? (device.areas.length > 0 ? device.areas.join(', ') : UNKNOWN_BUCKET) : shown.device.area}</Row>
                  <Row label="Asset">{shown.device.assetName}</Row>
                  <Row label="Asset type">{shown.device.assetType}</Row>
                  {channels.length > 0 && <Row label="Channels">{channels.join(', ')}</Row>}
                  {!device && <Row label="Inventory">Not in the device list (unknown device)</Row>}
                </dl>
              </section>

              {sensor && (
                <>
                  <Divider variant="Subtle" />
                  <section className="drawer-section">
                    <h3 className="drawer-section-title">Limits and policy</h3>
                    <p className="drawer-section-hint">Current values — the platform does not record the limit in force when the alert fired.</p>
                    <dl className="alert-detail-list" data-testid="alert-drawer-limits">
                      <Row label="Warning limit">{effective('warning')}</Row>
                      <Row label="Critical limit">{effective('critical')}</Row>
                      <Row label="Policy">
                        {entry ? (
                          <Badge size="Small" color={entry.enabled ? 'Positive' : 'Neutral'} label={entry.enabled ? 'Enabled' : 'Disabled'} />
                        ) : (
                          'No policy configured'
                        )}
                      </Row>
                      {entry && isConfiguredBase(entry.base) && entry.base && (
                        <>
                          <Row label="Base alert">
                            after {durationLabel(durationFor(entry.base, severity))} above the limit
                            <span className="alert-detail-hint">
                              {entry.base.recipients.length} recipient{entry.base.recipients.length === 1 ? '' : 's'}
                            </span>
                          </Row>
                          <Row label="Alert type">
                            {alertTypeFor(entry.base, severity) === 'always' ? 'Repeats while above the limit' : 'Once per limit crossing'}
                          </Row>
                        </>
                      )}
                      {entry?.escalations.filter(isConfiguredLevel).map((level, i) => (
                        <Row key={i} label={`Escalation ${i + 1}`}>
                          after {durationLabel(durationFor(level, severity))}
                          <span className="alert-detail-hint">
                            {level.recipients.length} recipient{level.recipients.length === 1 ? '' : 's'}
                            {shown.level > i ? ' · reached by this incident' : ''}
                          </span>
                        </Row>
                      ))}
                    </dl>
                  </section>
                </>
              )}

              {history && (
                <>
                  <Divider variant="Subtle" />
                  <section className="drawer-section">
                    <h3 className="drawer-section-title">In this window</h3>
                    <dl className="alert-detail-list" data-testid="alert-drawer-history">
                      <Row label={`${sensorLabel} notifications`}>{history.count}</Row>
                      {history.first != null && <Row label="First">{formatDateTime(history.first)}</Row>}
                      {history.last != null && <Row label="Latest">{formatDateTime(history.last)}</Row>}
                    </dl>
                  </section>
                </>
              )}
            </div>
          </DrawerBody>
          <DrawerFooter>
            {ackConfigured && !shown.isRead && (
              <Button size="Small" variant="Secondary" label="Acknowledge" isLoading={acking} onClick={acknowledge} />
            )}
            <Button
              size="Small"
              variant="Secondary"
              label="All alerts for this device"
              data-testid="drawer-device-alerts"
              onClick={() => {
                onClose()
                onShowDevice(shown.devID)
              }}
            />
            {sensor && device && (
              <Button
                size="Small"
                variant="Secondary"
                label="Open in Trigger Management"
                onClick={() => {
                  onClose()
                  onOpenDevice(shown.devID, sensor)
                }}
              />
            )}
          </DrawerFooter>
        </>
      )}
    </Drawer>
  )
}
