import { useState } from 'react'
import { Plus } from 'lucide-react'
import { Switch } from '@faclon-labs/design-sdk/Switch'
import { lockedChannelKeys } from '../../services/alertConfig'
import type {
  AlertChannel,
  AlertSeverityScope,
  BaseNotification,
  EscalationLevel,
} from '../../services/alertConfig'
import { contactNameByKey, type Contact } from '../../services/contacts'
import { AlertTypeBadge, RecipientGlyph, SlotDuration } from './SlotDuration'
import type { DeviceGroup, GroupSlot } from './groupedView'
import { boundsFor, type PolicySlot } from './validation'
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
    channels?: Record<string, AlertChannel>,
    severities?: Record<string, AlertSeverityScope>,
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

  /** One saved value hits every member, so it must fit all their neighbours. */
  const groupBounds = (group: DeviceGroup, slot: PolicySlot) => boundsFor(group.entries, slot)

  const openBase = (group: DeviceGroup) => {
    setLevelTarget(null)
    setBaseTarget({
      devID: group.key,
      devName: `${group.name} (${group.rows.length} devices)`,
      sensorLabel,
      // Mixed opens empty; a slot every member agrees on prefills.
      current: group.base.value,
      bounds: groupBounds(group, 'base'),
      // A group write overwrites every member, so the first member's map is
      // the representative seed.
      channels: group.entries[0]?.channels,
      severities: group.entries[0]?.severities,
      lockedKeys: lockedChannelKeys(group.entries[0], 'base'),
      group,
    })
  }

  const openLevel = (group: DeviceGroup, level: number) => {
    setBaseTarget(null)
    setLevelTarget({
      devID: group.key,
      devName: `${group.name} (${group.rows.length} devices)`,
      sensorLabel,
      level,
      current: group.levels[level]?.value ?? null,
      bounds: groupBounds(group, level),
      channels: group.entries[0]?.channels,
      severities: group.entries[0]?.severities,
      lockedKeys: lockedChannelKeys(group.entries[0], level),
      group,
    })
  }

  /**
   * Card cell for ONE column of a cluster row: the shared value, the Mixed
   * marker (only when THIS column differs across members) or "+ Configure".
   */
  const slotCard = (
    slot: GroupSlot<BaseNotification | EscalationLevel> | undefined,
    kind: 'base' | number,
    onOpen: () => void,
    channels?: Record<string, AlertChannel>,
  ) => {
    if (slot?.mixed) {
      return (
        <button type="button" className="esc-card esc-mixed" onClick={onOpen}>
          Mixed
        </button>
      )
    }
    const slotValue = slot?.value ?? null
    if (!slotValue) {
      return (
        <button type="button" className="esc-card esc-empty" onClick={onOpen}>
          <Plus size={14} aria-hidden="true" />
          <span>Configure</span>
        </button>
      )
    }
    return (
      <button
        type="button"
        className={`esc-card${kind === 'base' ? ' base-card' : ''}`}
        onClick={onOpen}
      >
        <span className="esc-card-top">
          <span
            className={
              kind === 'base' ? 'esc-level' : `esc-level esc-level-${Math.min(kind + 1, 4)}`
            }
          >
            {kind === 'base' ? 'Base' : `L${kind + 1}`}
          </span>
          <SlotDuration slot={slotValue} />
          {kind === 'base' && <AlertTypeBadge base={slotValue as BaseNotification} />}
        </span>
        <span className="esc-recipient">
          <RecipientGlyph
            recipients={slotValue.recipients}
            channels={channels}
            contacts={contacts}
          />
          <span className="esc-recipient-name">
            {contactNameByKey(contacts, slotValue.recipients[0])}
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
            <th className="col-device">Cluster</th>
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
            const allEnabled = group.enabled === true
            const mixedStatus = group.enabled === null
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
                      className={`status-text ${
                        mixedStatus ? 'is-mixed' : allEnabled ? 'is-enabled' : 'is-disabled'
                      }`}
                    >
                      <span className="status-dot" aria-hidden="true" />
                      {mixedStatus ? 'Mixed' : allEnabled ? 'Enabled' : 'Disabled'}
                    </span>
                    <Switch
                      size="Small"
                      isChecked={allEnabled}
                      accessibilityLabel={`Alerts for cluster ${group.name}`}
                      onChange={({ isChecked }: { isChecked: boolean }) =>
                        onToggleGroup(group, isChecked)
                      }
                    />
                  </div>
                </td>
                <td className="col-base">
                  {slotCard(group.base, 'base', () => openBase(group), group.entries[0]?.channels)}
                </td>
                {Array.from({ length: escalationColumns }, (_, level) => (
                  <td key={level} className="col-escalation">
                    {slotCard(group.levels[level], level, () => openLevel(group, level), group.entries[0]?.channels)}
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
        onSave={(base, channels, severities) => {
          if (baseTarget) onPatchGroup(baseTarget.group, 'base', base, channels, severities)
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
        onSave={(escalation, channels, severities) => {
          if (levelTarget)
            onPatchGroup(levelTarget.group, levelTarget.level, escalation, channels, severities)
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
