import { Switch } from '@faclon-labs/design-sdk/Switch'

interface StatusCellProps {
  enabled: boolean
  deviceLabel: string
  onToggle: (enabled: boolean) => void
}

/** Status dot + label + the toggle that drives it. */
export function StatusCell({ enabled, deviceLabel, onToggle }: StatusCellProps) {
  return (
    <td className="col-status">
      <div className="status-cell">
        <span className={`status-text ${enabled ? 'is-enabled' : 'is-disabled'}`}>
          <span className="status-dot" aria-hidden="true" />
          {enabled ? 'Enabled' : 'Disabled'}
        </span>
        <Switch
          size="Small"
          isChecked={enabled}
          accessibilityLabel={`Alerts for ${deviceLabel}`}
          onChange={({ isChecked }: { isChecked: boolean }) => onToggle(isChecked)}
        />
      </div>
    </td>
  )
}
