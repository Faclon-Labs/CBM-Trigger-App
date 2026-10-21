import { useState } from 'react'
import { CheckCheck, CircleCheck, List, MonitorCheck, MonitorOff, TriangleAlert } from 'lucide-react'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import { AnalysisCard, LinkButton, type CardTone } from './AnalysisCard'
import type { AnalysisResult, DeviceRef } from './analytics'
import type { PointAnchor } from './HcChart'
import { formatCount, formatDayTime } from './format'

interface AssetHealthProps {
  result: AnalysisResult
  onOpenDevice: (devID: string, sensor: CbmSensorKey) => void
  /** Pins the incident card for the device to the clicked control. */
  onViewAlerts: (devID: string, anchor: PointAnchor) => void
}

const PREVIEW = 8

function DeviceNames({
  devices,
  tone,
  testId,
  onOpen,
}: {
  devices: DeviceRef[]
  tone: CardTone
  testId: string
  onOpen?: (device: DeviceRef) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const shown = expanded ? devices : devices.slice(0, PREVIEW)
  return (
    <>
      <ul className={`health-list${expanded ? ' is-expanded' : ''}`} data-testid={testId}>
        {shown.map((device) => (
          <li key={device.devID} className="health-row" title={`${device.areas.join(', ')} · ${device.assetType}`}>
            <span className={`health-dot tone-${tone}`} aria-hidden="true" />
            {onOpen ? (
              <button type="button" className="health-row-button" onClick={() => onOpen(device)} title="Review in Trigger Management">
                {device.devName}
              </button>
            ) : (
              <span className="health-row-button" style={{ cursor: 'default' }}>
                {device.devName}
              </span>
            )}
          </li>
        ))}
      </ul>
      {devices.length > PREVIEW && (
        <LinkButton className="health-more" onClick={() => setExpanded((v) => !v)} expanded={expanded} testId={`${testId}-toggle`}>
          {expanded ? 'Show fewer' : `+${formatCount(devices.length - PREVIEW)} more`}
        </LinkButton>
      )}
    </>
  )
}

function Count({ value, unit = 'devices' }: { value: number; unit?: string }) {
  return (
    <p className="health-count">
      <span className="health-count-value">{formatCount(value)}</span>
      <span className="health-count-unit">{value === 1 ? unit.replace(/s$/, '') : unit}</span>
    </p>
  )
}

/** Deteriorating assets, healthy monitored devices, and blind spots. */
export function AssetHealth({ result, onOpenDevice, onViewAlerts }: AssetHealthProps) {
  const firstSensor = CBM_CONFIG.sensorOrder[0]
  const [allDeteriorating, setAllDeteriorating] = useState(false)
  const deteriorating = allDeteriorating ? result.deteriorating : result.deteriorating.slice(0, PREVIEW)
  return (
    <div className="health-group" data-testid="asset-health">
      <AnalysisCard icon={TriangleAlert} tone="critical" title="Deteriorating" testId="deteriorating-card">
        <Count value={result.deteriorating.length} />
        <p className="health-sub">Moved from warning to critical in this window</p>
        {result.deteriorating.length === 0 ? (
          <div className="health-empty">
            <span className="health-empty-icon">
              <CircleCheck size={20} />
            </span>
            <span className="health-empty-ok">
              <CheckCheck size={14} /> No device moved from warning to critical
            </span>
          </div>
        ) : (
          <>
            <ul className="health-list" data-testid="deteriorating-list">
              {deteriorating.map((row) => (
                <li key={`${row.devID}|${row.sensor}`} className="health-row">
                  <span className="health-dot tone-critical" aria-hidden="true" />
                  <span className="health-row-main">
                    <span className="health-row-name">
                      <button
                        type="button"
                        className="health-row-button"
                        onClick={() => onOpenDevice(row.devID, row.sensor)}
                        title="Open in Trigger Management"
                      >
                        {row.devName}
                      </button>
                      <button
                        type="button"
                        className="icon-button"
                        onClick={(event) => {
                          const r = event.currentTarget.getBoundingClientRect()
                          onViewAlerts(row.devID, { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height })
                        }}
                        aria-label={`View alerts for ${row.devName}`}
                        title="View alerts"
                        data-testid="deteriorating-view"
                      >
                        <List size={13} />
                      </button>
                    </span>
                    <span className="health-row-meta">
                      {CBM_CONFIG.sensors[row.sensor].label} · warning {formatDayTime(row.warningAt)} → critical {formatDayTime(row.criticalAt)}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
            {result.deteriorating.length > PREVIEW && (
              <LinkButton className="health-more" onClick={() => setAllDeteriorating((v) => !v)} expanded={allDeteriorating}>
                {allDeteriorating ? 'Show fewer' : `+${result.deteriorating.length - PREVIEW} more`}
              </LinkButton>
            )}
          </>
        )}
      </AnalysisCard>

      <AnalysisCard icon={CircleCheck} tone="green" title="Healthy" testId="healthy-card">
        <Count value={result.healthy.length} />
        <p className="health-sub">Monitored, no alerts on any sensor in this window</p>
        {result.healthy.length === 0 ? (
          <p className="tile-empty">Every monitored device in scope fired at least once.</p>
        ) : (
          <DeviceNames devices={result.healthy} tone="green" testId="healthy-list" />
        )}
      </AnalysisCard>

      <AnalysisCard icon={MonitorOff} tone="gray" title="Unmonitored" testId="unmonitored-card">
        <Count value={result.unmonitored.length} />
        <p className="health-sub">No enabled monitoring policy · click a device to review it</p>
        {result.unmonitored.length === 0 ? (
          <div className="health-empty">
            <span className="health-empty-icon">
              <MonitorCheck size={20} />
            </span>
            <span className="health-empty-ok">
              <CheckCheck size={14} /> All devices in scope are being monitored
            </span>
          </div>
        ) : (
          <DeviceNames
            devices={result.unmonitored}
            tone="gray"
            testId="unmonitored-list"
            onOpen={(device) => onOpenDevice(device.devID, firstSensor)}
          />
        )}
      </AnalysisCard>
    </div>
  )
}
