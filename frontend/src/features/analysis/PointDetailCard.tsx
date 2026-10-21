import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight, ChevronRight, X } from 'lucide-react'
import { Badge } from '@faclon-labs/design-sdk/Badge'
import { Button } from '@faclon-labs/design-sdk/Button'
import { IconButton } from '@faclon-labs/design-sdk/IconButton'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import type { AlertRow, DeviceRef } from './analytics'
import type { PointAnchor } from './HcChart'
import type { Selection } from './selections'
import { formatCount, formatDayTime, formatDurationMs } from './format'

interface PointDetailCardProps {
  selection: Selection | null
  anchor: PointAnchor | null
  onClose: () => void
  onOpenAlert: (row: AlertRow) => void
  onOpenDevice: (devID: string, sensor: CbmSensorKey) => void
}

const CARD_WIDTH = 380
const GAP = 12
const EDGE = 12
const LINE_LIMIT = 40

interface DeviceGroup {
  device: DeviceRef
  rows: AlertRow[]
  critical: number
}

function groupByDevice(rows: AlertRow[]): DeviceGroup[] {
  const groups = new Map<string, DeviceGroup>()
  for (const row of rows) {
    let g = groups.get(row.devID)
    if (!g) {
      g = { device: row.device, rows: [], critical: 0 }
      groups.set(row.devID, g)
    }
    g.rows.push(row)
    if (row.severity === 'critical') g.critical++
  }
  for (const g of groups.values()) g.rows.sort((a, b) => b.at - a.at)
  return [...groups.values()].sort(
    (a, b) => b.critical - a.critical || b.rows.length - a.rows.length || a.device.devName.localeCompare(b.device.devName),
  )
}

function mostFrequentSensor(rows: AlertRow[]): CbmSensorKey | null {
  const counts = new Map<CbmSensorKey, number>()
  for (const row of rows) if (row.sensor) counts.set(row.sensor, (counts.get(row.sensor) ?? 0) + 1)
  let best: CbmSensorKey | null = null
  for (const [sensor, n] of counts) if (best == null || n > (counts.get(best) ?? 0)) best = sensor
  return best
}

/**
 * Details pinned beside a clicked chart mark: every incident behind it,
 * grouped by device — severity, sensor, how long the value stayed above the
 * limit before firing, escalation reached and time. Portal-fixed so chart
 * cards never clip it; closes on ✕, Escape, an outside click or a scroll.
 */
export function PointDetailCard({ selection, anchor, onClose, onOpenAlert, onOpenDevice }: PointDetailCardProps) {
  if (!selection || !anchor) return null
  return (
    <PointDetailPanel
      key={selection.key}
      selection={selection}
      anchor={anchor}
      onClose={onClose}
      onOpenAlert={onOpenAlert}
      onOpenDevice={onOpenDevice}
    />
  )
}

function PointDetailPanel({
  selection,
  anchor,
  onClose,
  onOpenAlert,
  onOpenDevice,
}: PointDetailCardProps & { selection: Selection; anchor: PointAnchor }) {
  const panel = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [place, setPlace] = useState<{ left: number; top: number; side: 'left' | 'right' | 'below'; arrow: number } | null>(null)

  const groups = useMemo(() => groupByDevice(selection.rows), [selection.rows])
  const critical = selection.rows.filter((r) => r.severity === 'critical').length
  const warning = selection.rows.length - critical
  const single = groups.length === 1 ? groups[0] : null
  const singleSensor = single ? mostFrequentSensor(single.rows) : null

  useLayoutEffect(() => {
    const el = panel.current
    if (!el) return
    const vw = window.innerWidth
    const vh = window.innerHeight
    const height = el.offsetHeight
    const width = Math.min(CARD_WIDTH, vw - 2 * EDGE)
    const centerY = anchor.top + anchor.height / 2
    let side: 'left' | 'right' | 'below' = 'right'
    let left = anchor.right + GAP
    if (left + width > vw - EDGE) {
      side = 'left'
      left = anchor.left - GAP - width
    }
    if (left < EDGE) {
      side = 'below'
      left = Math.min(Math.max(EDGE, anchor.left + anchor.width / 2 - width / 2), vw - width - EDGE)
    }
    let top = side === 'below' ? anchor.bottom + GAP : centerY - height / 2
    top = Math.min(Math.max(EDGE, top), Math.max(EDGE, vh - height - EDGE))
    const arrow = side === 'below' ? anchor.left + anchor.width / 2 - left : centerY - top
    setPlace({ left, top, side, arrow })
  }, [anchor, expanded])

  useEffect(() => {
    const inside = (target: EventTarget | null) => target instanceof Node && panel.current?.contains(target)
    const onDown = (event: MouseEvent) => {
      if (!inside(event.target)) onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    const onScroll = (event: Event) => {
      if (!inside(event.target)) onClose()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    document.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onClose)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
      document.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onClose)
    }
  }, [onClose])

  // Focus for Escape / screen readers; the body class hides the chart hover
  // tooltips while the card is up (see analysis.css).
  useEffect(() => {
    panel.current?.focus({ preventScroll: true })
    document.body.classList.add('has-point-card')
    return () => document.body.classList.remove('has-point-card')
  }, [])

  let budget = expanded ? Infinity : LINE_LIMIT
  const hidden = Math.max(0, selection.rows.length - LINE_LIMIT)

  return createPortal(
    <div
      ref={panel}
      className={`point-card is-${place?.side ?? 'right'}`}
      role="dialog"
      aria-label={`${selection.title} — ${selection.rows.length} incidents`}
      tabIndex={-1}
      data-testid="point-card"
      style={{
        width: Math.min(CARD_WIDTH, window.innerWidth - 2 * EDGE),
        left: place?.left ?? -9999,
        top: place?.top ?? -9999,
        visibility: place ? 'visible' : 'hidden',
      }}
    >
      <span className="point-card-arrow" style={place?.side === 'below' ? { left: place.arrow } : { top: place?.arrow ?? 0 }} aria-hidden="true" />
      <header className="point-card-head">
        <div className="point-card-heading">
          <p className="point-card-title" data-testid="point-card-title">
            {selection.title}
          </p>
          <p className="point-card-context">
            {selection.context ? `${selection.context} · ` : ''}
            <span data-testid="point-card-count">{formatCount(selection.rows.length)}</span> incident{selection.rows.length === 1 ? '' : 's'}
            {groups.length > 1 ? ` · ${groups.length} devices` : ''}
          </p>
        </div>
        <IconButton size="Small" emphasis="Subtle" icon={<X size={16} />} accessibilityLabel="Close details" onClick={onClose} />
      </header>

      <div className="point-card-summary">
        <Badge size="Small" color="Negative" label={`${formatCount(critical)} Critical`} />
        <Badge size="Small" color="Notice" label={`${formatCount(warning)} Warning`} />
        {selection.rows.some((r) => r.level > 0) && (
          <Badge size="Small" color="Neutral" label={`${selection.rows.filter((r) => r.level > 0).length} escalated`} />
        )}
      </div>

      <div className="point-card-body" data-testid="point-card-body">
        {selection.rows.length === 0 ? (
          <p className="tile-empty">No incidents here.</p>
        ) : (
          groups.map((group) => {
            if (budget <= 0) return null
            const lines = group.rows.slice(0, budget)
            budget -= lines.length
            return (
              <section key={group.device.devID} className="point-card-device" data-testid="point-card-device">
                <div className="point-card-device-head">
                  <span className="point-card-device-name" title={group.device.devName}>
                    {group.device.devName}
                  </span>
                  <span className="point-card-device-meta">
                    {group.device.area} · {formatCount(group.rows.length)}
                  </span>
                </div>
                <ul className="point-card-lines">
                  {lines.map((row) => (
                    <li key={row.id}>
                      <button
                        type="button"
                        className="point-card-line"
                        data-testid="point-card-line"
                        data-severity={row.severity ?? 'other'}
                        onClick={() => onOpenAlert(row)}
                        title="Open alert details"
                      >
                        <span className={`sev-pill is-${row.severity ?? 'other'}`}>
                          {row.severity ? CBM_CONFIG.severity[row.severity].label : 'Other'}
                        </span>
                        <span className="point-card-sensor">{row.sensor ? CBM_CONFIG.sensors[row.sensor].label : '—'}</span>
                        <span className="point-card-duration" title="Time above the limit before the alert fired">
                          {row.durationMs != null ? `${formatDurationMs(row.durationMs)} above limit` : 'Duration —'}
                        </span>
                        {row.level > 0 && <span className="esc-pill">Esc L{row.level}</span>}
                        <span className="point-card-time">{formatDayTime(row.at)}</span>
                        <ChevronRight size={14} className="point-card-chevron" aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )
          })
        )}
        {hidden > 0 && (
          <button type="button" className="an-link point-card-more" onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
            {expanded ? 'Show fewer' : `+${formatCount(hidden)} more incidents`}
          </button>
        )}
      </div>

      {single && single.device.known && singleSensor && (
        <footer className="point-card-foot">
          <Button
            size="Small"
            variant="Secondary"
            label="Open in Trigger Management"
            leadingIcon={<ArrowUpRight size={14} />}
            onClick={() => {
              onClose()
              onOpenDevice(single.device.devID, singleSensor)
            }}
          />
        </footer>
      )}
    </div>,
    document.body,
  )
}
