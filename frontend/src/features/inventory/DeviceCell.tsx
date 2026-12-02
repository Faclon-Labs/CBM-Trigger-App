import { AlertTriangle } from 'lucide-react'
import { Tooltip } from '@faclon-labs/design-sdk/Tooltip'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import type { RowIssue } from './validation'

interface DeviceCellProps {
  row: DeviceInventoryRow
  issues: RowIssue[]
  /** Clicking the device NAME (only) opens the detail drawer. */
  onOpen: () => void
  /** Owning cluster's name when this sensor is cluster-managed. */
  clusterName?: string | null
}

const TRUNCATE_AT = 28

/**
 * The row anchor: device name (click → details drawer) with a subtle
 * validation indicator when the policy has problems.
 */
export function DeviceCell({ row, issues, onOpen, clusterName }: DeviceCellProps) {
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
          {clusterName && (
            <Tooltip
              bodyText={`${clusterName} — alerts come from the cluster, not this device`}
              placement="Bottom"
            >
              <span className="device-cluster-badge" data-testid="cluster-badge">
                in cluster
              </span>
            </Tooltip>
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
