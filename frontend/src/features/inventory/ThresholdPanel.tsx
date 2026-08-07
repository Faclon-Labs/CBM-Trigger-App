import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { IconButton } from '@faclon-labs/design-sdk/IconButton'
import { TextInput } from '@faclon-labs/design-sdk/TextInput'
import type { ThresholdOverride } from '../../services/alertConfig'
import type { ThresholdPair } from '../../services/cbmParser'

export interface ThresholdPanelTarget {
  devID: string
  devName: string
  sensorLabel: string
  unit: string | undefined
  /** Auto values from device metadata. */
  meta: ThresholdPair
  /** Current manual override (if any). */
  override: ThresholdOverride | undefined
}

interface ThresholdPanelProps {
  target: ThresholdPanelTarget | null
  /** null clears the override (back to auto). */
  onSave: (override: ThresholdOverride | null) => void
  onClose: () => void
}

/**
 * Manual threshold editor: fixed right-center panel. Values equal to the
 * device-metadata (auto) value are NOT stored as overrides — only bounds
 * that actually differ become manual.
 */
export function ThresholdPanel(props: ThresholdPanelProps) {
  if (!props.target) return null
  return <ThresholdPanelInner key={props.target.devID} {...props} target={props.target} />
}

function ThresholdPanelInner({
  target,
  onSave,
  onClose,
}: ThresholdPanelProps & { target: ThresholdPanelTarget }) {
  const effective = {
    warning: target.override?.warning ?? target.meta.warning,
    critical: target.override?.critical ?? target.meta.critical,
  }
  const [warning, setWarning] = useState(effective.warning != null ? String(effective.warning) : '')
  const [critical, setCritical] = useState(
    effective.critical != null ? String(effective.critical) : '',
  )
  const [error, setError] = useState<string | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onOutside = (event: MouseEvent) => {
      if (!panelRef.current?.contains(event.target as Node)) onClose()
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('mousedown', onOutside)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onOutside)
      document.removeEventListener('keydown', onKey)
    }
  }, [onClose])

  const save = () => {
    const parse = (value: string): number | null | undefined => {
      const trimmed = value.trim()
      if (trimmed === '') return null
      const n = Number(trimmed)
      return Number.isFinite(n) && n > 0 ? n : undefined
    }
    const w = parse(warning)
    const c = parse(critical)
    if (w === undefined || c === undefined) {
      setError('Enter positive numbers (or leave blank for the auto value).')
      return
    }
    const effW = w ?? target.meta.warning
    const effC = c ?? target.meta.critical
    if (effW != null && effC != null && effW > effC) {
      setError(`Warning limit (${effW}) cannot exceed critical limit (${effC}).`)
      return
    }
    // Only bounds that differ from the auto value become manual overrides.
    const override: ThresholdOverride = {}
    if (w != null && w !== target.meta.warning) override.warning = w
    if (c != null && c !== target.meta.critical) override.critical = c
    onSave(override.warning != null || override.critical != null ? override : null)
  }

  return createPortal(
    <div
      className="escalation-popover threshold-panel"
      role="dialog"
      aria-label={`Thresholds for ${target.devName}`}
      ref={panelRef}
    >
      <div className="escalation-popover-header">
        <div>
          <p className="escalation-popover-title">{target.sensorLabel} Thresholds</p>
          <p className="escalation-popover-subtitle">{target.devName}</p>
        </div>
        <IconButton
          size="Small"
          emphasis="Subtle"
          icon={<X size={16} />}
          accessibilityLabel="Close"
          onClick={onClose}
        />
      </div>

      <div className="threshold-panel-fields">
        <TextInput
          label={`Warning Limit${target.unit ? ` (${target.unit})` : ''}`}
          type="number"
          placeholder={target.meta.warning != null ? String(target.meta.warning) : '—'}
          value={warning}
          onChange={({ value }: { name: string; value: string }) => setWarning(value)}
          helpText={`Auto: ${target.meta.warning ?? '—'}`}
        />
        <TextInput
          label={`Critical Limit${target.unit ? ` (${target.unit})` : ''}`}
          type="number"
          placeholder={target.meta.critical != null ? String(target.meta.critical) : '—'}
          value={critical}
          onChange={({ value }: { name: string; value: string }) => setCritical(value)}
          helpText={`Auto: ${target.meta.critical ?? '—'}`}
        />
      </div>
      <p className="threshold-panel-hint">
        Values differing from the auto-fetched metadata are stored as manual overrides and shown
        in a dashed box.
      </p>

      {error && <p className="escalation-error">{error}</p>}

      <div className="escalation-popover-footer">
        {target.override && (
          <Button
            variant="Secondary"
            size="Small"
            label="Use auto values"
            onClick={() => onSave(null)}
          />
        )}
        <Button variant="Secondary" size="Small" label="Cancel" onClick={onClose} />
        <Button size="Small" label="Save" onClick={save} />
      </div>
    </div>,
    document.body,
  )
}
