import { AlertTriangle } from 'lucide-react'
import { Tooltip } from '@faclon-labs/design-sdk/Tooltip'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import type { RowIssue } from './validation'

interface DeviceCellProps {
  row: DeviceInventoryRow
  issues: RowIssue[]
  /** Clicking the device NAME (only) opens the detail drawer. */
  onOpen: () => void
}

const TRUNCATE_AT = 28

/**
 * The row anchor: device name (click → details drawer) with a subtle
 * validation indicator when the policy has problems.
 */
export function DeviceCell({ row, issues, onOpen }: DeviceCellProps) {
  const name = (
    <button type="button" className="device-name" onClick={onOpen}>
      {row.devName}
    </button>
  )
  return (
    <td className="col-device">
      <div className="device-cell">
        <div className="device-cell-text">
          {row.devName.length > TRUNCATE_AT ? (
            <Tooltip bodyText={row.devName} placement="Bottom">
              {name}
            </Tooltip>
          ) : (
            name
          )}
        </div>
        {issues.length > 0 && (
          <Tooltip
            heading="Configuration issues"
            bodyText={issues.map((i) => i.message).join(' · ')}
            placement="Bottom"
          >
            <span className="device-issues" role="img" aria-label={`${issues.length} configuration issues`}>
              <AlertTriangle size={14} />
            </span>
          </Tooltip>
        )}
      </div>
    </td>
  )
}
