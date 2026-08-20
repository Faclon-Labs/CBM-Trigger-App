import { useState } from 'react'
import { Plus, User } from 'lucide-react'
import { Switch } from '@faclon-labs/design-sdk/Switch'
import { isConfiguredBase, isConfiguredLevel } from '../../services/alertConfig'
import type { BaseNotification, EscalationLevel } from '../../services/alertConfig'
import { contactNameByEmail, type Contact } from '../../services/contacts'
import { formatLevelTime } from './format'
import type { DeviceGroup } from './groupedView'
import { BasePopover, type BasePopoverTarget } from './BasePopover'
import { EscalationPopover, type EscalationPopoverTarget } from './EscalationPopover'

interface GroupedTableProps {
  groups: DeviceGroup[]
  contacts: Contact[]
  sensorLabel: string
  escalationColumns: number
  /** Patch one slot (base / level i) on EVERY device of the group. */
  onPatchGroup: (
    group: DeviceGroup,
    target: 'base' | number,
    value: BaseNotification | EscalationLevel | null,
  ) => void
  onToggleGroup: (group: DeviceGroup, enabled: boolean) => void
}

/**
 * Grouped configuration table: one row per device cluster ("Boiler
 * Electrical Velocity 4.5/11.2"). Editing a cell applies to ALL member
 * devices; cells show "Mixed" while members still differ.
 */
export function GroupedTable({
  groups,
  contacts,
  sensorLabel,
  escalationColumns,
  onPatchGroup,
  onToggleGroup,
}: GroupedTableProps) {
  const [baseTarget, setBaseTarget] = useState<(BasePopoverTarget & { group: DeviceGroup }) | null>(
    null,
  )
  const [levelTarget, setLevelTarget] = useState<
    (EscalationPopoverTarget & { group: DeviceGroup }) | null
  >(null)

  const openBase = (group: DeviceGroup) => {
    setLevelTarget(null)
    setBaseTarget({
      devID: group.key,
      devName: `${group.name} (${group.rows.length} devices)`,
      sensorLabel,
      current: group.shared?.base ?? null,
      group,
    })
  }

  const openLevel = (group: DeviceGroup, level: number) => {
    setBaseTarget(null)
    const current = group.shared?.escalations[level]
    setLevelTarget({
      devID: group.key,
      devName: `${group.name} (${group.rows.length} devices)`,
      sensorLabel,
      level,
      current: current && isConfiguredLevel(current) ? current : null,
      group,
    })
  }

  /** Card cell for a group slot: value, Mixed marker, or "+ Configure". */
  const slotCard = (
    group: DeviceGroup,
    kind: 'base' | number,
    onOpen: () => void,
  ) => {
    if (group.shared === null) {
      return (
        <button type="button" className="esc-card esc-mixed" onClick={onOpen}>
          Mixed
        </button>
      )
    }
    const slotValue =
      kind === 'base' ? group.shared.base : group.shared.escalations[kind]
    const configured =
      kind === 'base'
        ? isConfiguredBase(group.shared.base)
        : slotValue != null && isConfiguredLevel(slotValue as EscalationLevel)
    if (!configured || !slotValue) {
      return (
        <button type="button" className="esc-card esc-empty" onClick={onOpen}>
          <Plus size={14} aria-hidden="true" />
          <span>Configure</span>
        </button>
      )
    }
    return (
      <button type="button" className="esc-card" onClick={onOpen}>
        <span className="esc-card-top">
          <span className="esc-level">{kind === 'base' ? 'Base' : `L${kind + 1}`}</span>
          <span className="esc-buffer">{formatLevelTime(slotValue)}</span>
        </span>
        <span className="esc-recipient">
          <User size={12} aria-hidden="true" />
          <span className="esc-recipient-name">
            {contactNameByEmail(contacts, slotValue.recipients[0])}
          </span>
          {slotValue.recipients.length > 1 && (
            <span className="esc-more">+{slotValue.recipients.length - 1}</span>
          )}
        </span>
      </button>
    )
  }

  return (
    <div className="inventory-table-scroll">
      <table className="inventory-table" data-testid="grouped-table">
        <thead>
          <tr>
            <th className="col-device">Group</th>
            <th className="col-status">Status</th>
            <th className="col-base">Base Limit</th>
            {Array.from({ length: escalationColumns }, (_, i) => (
              <th key={i} className="col-escalation">
                Level {i + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {groups.map((group) => {
            const allEnabled = group.shared?.enabled === true
            const mixedStatus = group.shared === null
            return (
              <tr key={group.key}>
                <td className="col-device">
                  <div className="group-cell">
                    <span className="group-name">{group.name}</span>
                    <span className="group-count">
                      {group.rows.length} device{group.rows.length === 1 ? '' : 's'}
                    </span>
                  </div>
                </td>
                <td className="col-status">
                  <div className="status-cell">
                    <span
                      className={`status-text ${allEnabled ? 'is-enabled' : 'is-disabled'}`}
                    >
                      <span className="status-dot" aria-hidden="true" />
                      {mixedStatus ? 'Mixed' : allEnabled ? 'Enabled' : 'Disabled'}
                    </span>
                    <Switch
                      size="Small"
                      isChecked={allEnabled}
                      accessibilityLabel={`Alerts for group ${group.name}`}
                      onChange={({ isChecked }: { isChecked: boolean }) =>
                        onToggleGroup(group, isChecked)
                      }
                    />
                  </div>
                </td>
                <td className="col-base">{slotCard(group, 'base', () => openBase(group))}</td>
                {Array.from({ length: escalationColumns }, (_, level) => (
                  <td key={level} className="col-escalation">
                    {slotCard(group, level, () => openLevel(group, level))}
                  </td>
                ))}
              </tr>
            )
          })}
          {groups.length === 0 && (
            <tr>
              <td colSpan={3 + escalationColumns}>
                <p className="recipient-empty">No devices match the current filters.</p>
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <BasePopover
        target={baseTarget}
        contacts={contacts}
        onClose={() => setBaseTarget(null)}
        onSave={(base) => {
          if (baseTarget) onPatchGroup(baseTarget.group, 'base', base)
          setBaseTarget(null)
        }}
        onRemove={() => {
          if (baseTarget) onPatchGroup(baseTarget.group, 'base', null)
          setBaseTarget(null)
        }}
      />

      <EscalationPopover
        target={levelTarget}
        contacts={contacts}
        onClose={() => setLevelTarget(null)}
        onSave={(escalation) => {
          if (levelTarget) onPatchGroup(levelTarget.group, levelTarget.level, escalation)
          setLevelTarget(null)
        }}
        onRemove={() => {
          if (levelTarget) onPatchGroup(levelTarget.group, levelTarget.level, null)
          setLevelTarget(null)
        }}
      />
    </div>
  )
}
