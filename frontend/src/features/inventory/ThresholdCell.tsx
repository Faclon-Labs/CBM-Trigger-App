import { Tooltip } from '@faclon-labs/design-sdk/Tooltip'
import type { CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import type { SensorAlertEntry } from '../../services/alertConfig'
import { effectiveThresholds } from './validation'

interface ThresholdCellsProps {
  row: DeviceInventoryRow
  entry: SensorAlertEntry
  sensor: CbmSensorKey
  unit: string | undefined
  /** Opens the manual threshold editor panel. */
  onOpen: () => void
}

function LimitCell({
  kind,
  value,
  unit,
  invalid,
  overridden,
  tooltip,
  onOpen,
}: {
  kind: 'warning' | 'critical'
  value: number | null
  unit: string | undefined
  invalid: boolean
  overridden: boolean
  tooltip: string
  onOpen: () => void
}) {
  return (
    <td className={`limit-cell limit-cell-${kind}${invalid ? ' limit-invalid' : ''}`}>
      {/* Keyed by content: when the source flips (auto ⇄ manual) the tooltip
          remounts closed instead of lingering with stale hover state. */}
      <Tooltip key={tooltip} bodyText={tooltip} placement="Bottom">
        {/* Blur before opening the panel or the focus-driven tooltip
            lingers over the table while the editor is open. */}
        <button
          type="button"
          className="limit-edit"
          onClick={(e) => {
            e.currentTarget.blur()
            onOpen()
          }}
        >
          {value == null ? (
            <span className="threshold-unset">–</span>
          ) : (
            <span className={`limit-value${overridden ? ' limit-override' : ''}`}>
              {value}
              {unit ? <span className="threshold-unit"> {unit}</span> : null}
            </span>
          )}
        </button>
      </Tooltip>
    </td>
  )
}

/**
 * Warning + Critical value cells. Effective limit = manual override (dashed
 * box) ?? device metadata (plain). Clicking a cell opens the editor panel.
 */
export function ThresholdCells({ row, entry, sensor, unit, onOpen }: ThresholdCellsProps) {
  const { pair, overridden } = effectiveThresholds(row, entry, sensor)
  const invalid = pair.warning != null && pair.critical != null && pair.warning > pair.critical
  const tooltipFor = (isOverride: boolean) =>
    invalid
      ? `Warning limit (${pair.warning}) exceeds critical limit (${pair.critical})`
      : isOverride
        ? 'Manual override — click to edit'
        : 'From device metadata — click to enter a manual value'
  return (
    <>
      <LimitCell
        kind="warning"
        value={pair.warning}
        unit={unit}
        invalid={invalid}
        overridden={overridden.warning}
        tooltip={tooltipFor(overridden.warning)}
        onOpen={onOpen}
      />
      <LimitCell
        kind="critical"
        value={pair.critical}
        unit={unit}
        invalid={invalid}
        overridden={overridden.critical}
        tooltip={tooltipFor(overridden.critical)}
        onOpen={onOpen}
      />
    </>
  )
}
