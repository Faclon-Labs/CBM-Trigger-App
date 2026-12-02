import { Switch } from '@faclon-labs/design-sdk/Switch'

interface StatusCellProps {
  enabled: boolean
  deviceLabel: string
  onToggle: (enabled: boolean) => void
  /** Cluster name when this sensor's policy is cluster-managed (locks the cell). */
  lockedBy?: string | null
}

/** Status dot + label + the toggle that drives it. */
export function StatusCell({ enabled, deviceLabel, onToggle, lockedBy }: StatusCellProps) {
  return (
    <td className="col-status">
      <div
        className={`status-cell${lockedBy ? ' is-cluster-managed' : ''}`}
        title={lockedBy ? `Managed by cluster "${lockedBy}" — configure in Cluster view` : undefined}
      >
        <span className={`status-text ${enabled ? 'is-enabled' : 'is-disabled'}`}>
          <span className="status-dot" aria-hidden="true" />
          {enabled ? 'Enabled' : 'Disabled'}
        </span>
        <Switch
          size="Small"
          isChecked={enabled}
          isDisabled={Boolean(lockedBy)}
          accessibilityLabel={`Alerts for ${deviceLabel}`}
          onChange={({ isChecked }: { isChecked: boolean }) => {
            if (!lockedBy) onToggle(isChecked)
          }}
        />
      </div>
    </td>
  )
}
