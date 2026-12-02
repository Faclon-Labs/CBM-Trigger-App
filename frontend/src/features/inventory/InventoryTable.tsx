import { useState } from 'react'
import { ArrowUpDown, ArrowUp, ArrowDown, Filter } from 'lucide-react'
import { ActionListItem } from '@faclon-labs/design-sdk/ActionListItem'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@faclon-labs/design-sdk/Modal'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Checkbox } from '@faclon-labs/design-sdk/Checkbox'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import { lockedChannelKeys } from '../../services/alertConfig'
import type {
  AlertChannel,
  AlertSeverityScope,
  BaseNotification,
  CbmAlertConfig,
  EscalationLevel,
  SensorAlertEntry,
  ThresholdOverride,
} from '../../services/alertConfig'
import type { Contact } from '../../services/contacts'
import type { InventoryFilters, LimitValue } from '../../hooks/useInventoryFilters'
import { UNKNOWN_BUCKET } from '../../hooks/useInventoryFilters'
import type { RowSelection } from '../../hooks/useRowSelection'
import { HeaderFilter } from './HeaderFilter'
import { DeviceCell } from './DeviceCell'
import { ThresholdCells } from './ThresholdCell'
import { StatusCell } from './StatusCell'
import { EscalationCell } from './EscalationCell'
import { BaseCell } from './BaseCell'
import { EscalationPopover, type EscalationPopoverTarget } from './EscalationPopover'
import { BasePopover, type BasePopoverTarget } from './BasePopover'
import { ThresholdPanel, type ThresholdPanelTarget } from './ThresholdPanel'
import { boundsFor, isConfiguredLevel, rowIssues } from './validation'

export type SortDir = 'asc' | 'desc'

interface InventoryTableProps {
  rows: DeviceInventoryRow[]
  filters: InventoryFilters
  /** Distinct effective limit values for the current sensor (dropdowns). */
  limitOptions: { warning: LimitValue[]; critical: LimitValue[] }
  /** Toggle one value in a limit column's Excel-style filter. */
  onToggleLimitFilter: (bound: 'warning' | 'critical', value: LimitValue) => void
  onClearLimitFilter: (bound: 'warning' | 'critical') => void
  selection: RowSelection
  /** Select-all reflects the CURRENT PAGE rows. */
  pageAllSelected: boolean
  pageIndeterminate: boolean
  onTogglePage: () => void
  sortDir: SortDir
  onToggleSort: () => void
  contacts: Contact[]
  alertConfig: CbmAlertConfig
  /** The policy to DISPLAY (cluster-managed members show the cluster's). */
  getAlertEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry
  /** The device's OWN entry — thresholds/overrides are device-owned. */
  getDeviceEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry
  onToggleEnabled: (devID: string, sensor: CbmSensorKey, enabled: boolean) => void
  /** Base notification (recipients + occurrence value); null removes it. */
  onSetBase: (
    devID: string,
    sensor: CbmSensorKey,
    base: BaseNotification | null,
    channels?: Record<string, AlertChannel>,
    severities?: Record<string, AlertSeverityScope>,
  ) => void
  onSetEscalation: (
    devID: string,
    sensor: CbmSensorKey,
    level: number,
    escalation: EscalationLevel | null,
    channels?: Record<string, AlertChannel>,
    severities?: Record<string, AlertSeverityScope>,
  ) => void
  onSetThresholdOverride: (
    devID: string,
    sensor: CbmSensorKey,
    override: ThresholdOverride | null,
  ) => void
  /** Truncate every device's escalation chain for a sensor to keepLevels. */
  onTruncateEscalations: (sensor: CbmSensorKey, keepLevels: number) => void
  /** Clicking a device NAME opens the detail drawer. */
  onRowClick: (row: DeviceInventoryRow) => void
  /** Owning cluster's name for the CURRENT sensor; null = not clustered.
   *  A clustered row shows the badge and its policy cells lock. */
  clusterNameFor?: (devID: string) => string | null
  /** Settings: false removes the Asset Type column. */
  assetTypeEnabled?: boolean
  /** Escalation column count (page-owned so Excel templates match). */
  escalationColumns: number
  onAddColumn: () => void
  onRemoveColumn: () => void
  /** Reset the added-blank columns (after a confirmed truncate). */
  onColumnsReset: () => void
}

/**
 * The policy configuration table. One sensor at a time (toolbar-selected);
 * per row: device, area, asset type, effective limits (manual override in a
 * dashed box), status, escalation level nodes, row actions.
 */
export function InventoryTable({
  rows,
  filters,
  limitOptions,
  onToggleLimitFilter,
  onClearLimitFilter,
  selection,
  pageAllSelected,
  pageIndeterminate,
  onTogglePage,
  sortDir,
  onToggleSort,
  contacts,
  alertConfig,
  getAlertEntry,
  getDeviceEntry,
  onToggleEnabled,
  onSetBase,
  onSetEscalation,
  onSetThresholdOverride,
  onTruncateEscalations,
  onRowClick,
  clusterNameFor,
  assetTypeEnabled = true,
  escalationColumns,
  onAddColumn,
  onRemoveColumn,
  onColumnsReset,
}: InventoryTableProps) {
  const sensorConfig = CBM_CONFIG.sensors[filters.sensor]
  const [popoverTarget, setPopoverTarget] = useState<EscalationPopoverTarget | null>(null)
  const [baseTarget, setBaseTarget] = useState<BasePopoverTarget | null>(null)
  const [thresholdTarget, setThresholdTarget] = useState<ThresholdPanelTarget | null>(null)
  const [confirmDelete, setConfirmDelete] = useState<{ level: number; affected: number } | null>(
    null,
  )

  const openBase = (row: DeviceInventoryRow) => {
    const entry = getAlertEntry(row.devID, filters.sensor)
    setThresholdTarget(null)
    setPopoverTarget(null)
    setBaseTarget({
      devID: row.devID,
      devName: row.devName,
      sensorLabel: sensorConfig.label,
      current: entry.base ?? null,
      bounds: boundsFor([entry], 'base'),
      channels: entry.channels,
      severities: entry.severities,
      lockedKeys: lockedChannelKeys(entry, 'base'),
    })
  }

  const openEscalation = (row: DeviceInventoryRow, level: number) => {
    const entry = getAlertEntry(row.devID, filters.sensor)
    const current = entry.escalations[level]
    setThresholdTarget(null)
    setBaseTarget(null)
    setPopoverTarget({
      devID: row.devID,
      devName: row.devName,
      sensorLabel: sensorConfig.label,
      level,
      // Padding entries edit like an unconfigured level.
      current: current && isConfiguredLevel(current) ? current : null,
      bounds: boundsFor([entry], level),
      channels: entry.channels,
      severities: entry.severities,
      lockedKeys: lockedChannelKeys(entry, level),
    })
  }

  const openThresholds = (row: DeviceInventoryRow) => {
    const entry = getDeviceEntry(row.devID, filters.sensor)
    setPopoverTarget(null)
    setThresholdTarget({
      devID: row.devID,
      devName: row.devName,
      sensorLabel: sensorConfig.label,
      unit: row.units[filters.sensor],
      meta: row.thresholds[filters.sensor],
      override: entry.thresholdOverride,
    })
  }

  const deleteLastColumn = () => {
    const level = escalationColumns - 1
    // Count across ALL configured devices, not only the filtered rows.
    const affected = Object.values(alertConfig.devices).filter(
      (device) => (device[filters.sensor]?.escalations?.length ?? 0) > level,
    ).length
    if (affected > 0) {
      setConfirmDelete({ level, affected })
    } else {
      onRemoveColumn()
    }
  }

  const SortIcon = sortDir === 'asc' ? ArrowUp : sortDir === 'desc' ? ArrowDown : ArrowUpDown

  /** Excel-style value filter for one limit column's sub-header. */
  const limitHeader = (bound: 'warning' | 'critical', label: string) => {
    const selected = bound === 'warning' ? filters.warningLimits : filters.criticalLimits
    const options = limitOptions[bound]
    const unit = sensorConfig.defaultUnit
    return (
      <th className="col-limit-sub" data-testid={`limit-header-${bound}`}>
        <span className="header-with-filter">
          {label}
          <HeaderFilter
            icon={<Filter size={12} />}
            isActive={selected.length > 0}
            menuLabel={`Filter ${label.toLowerCase()} limits`}
          >
            {options.map((value) => (
              <ActionListItem
                key={value ?? 'none'}
                selectionType="Multiple"
                title={value == null ? 'No limit' : `${value} ${unit}`}
                isSelected={selected.includes(value)}
                onClick={() => onToggleLimitFilter(bound, value)}
              />
            ))}
            {selected.length > 0 && (
              <ActionListItem title="Clear filter" onClick={() => onClearLimitFilter(bound)} />
            )}
          </HeaderFilter>
        </span>
      </th>
    )
  }

  return (
    <div className="inventory-table-scroll">
      <table className="inventory-table" data-testid="inventory-table">
        <thead>
          <tr>
            <th rowSpan={2} className="col-select">
              <Checkbox
                aria-label="Select all devices on this page"
                checked={pageAllSelected}
                isIndeterminate={pageIndeterminate}
                onChange={onTogglePage}
              />
            </th>
            <th rowSpan={2} className="col-device">
              <button type="button" className="sort-header" onClick={onToggleSort}>
                Device
                <SortIcon size={13} aria-hidden="true" />
              </button>
            </th>
            <th rowSpan={2} className="col-area">
              Area
            </th>
            {assetTypeEnabled && (
              <th rowSpan={2} className="col-asset-type">
                Asset Type
              </th>
            )}
            <th colSpan={2} className="col-limits-group">
              {sensorConfig.label} Limits
            </th>
            <th rowSpan={2} className="col-status">
              Status
            </th>
            <th rowSpan={2} className="col-base">
              Base Limit
            </th>
            <th colSpan={escalationColumns} className="col-escalation-group">
              Escalation Levels
            </th>
          </tr>
          <tr>
            {limitHeader('warning', 'Warning')}
            {limitHeader('critical', 'Critical')}
            {Array.from({ length: escalationColumns }, (_, i) => (
              <th key={i} className="col-escalation">
                <span className="header-with-filter">
                  Level {i + 1}
                  {i === escalationColumns - 1 && (
                    <HeaderFilter closeOnSelect>
                      <ActionListItem title="Add Escalation" onClick={onAddColumn} />
                      {/* Escalation 1 can never be deleted — the action only
                          exists once a 2nd+ column is present. */}
                      {escalationColumns > 1 && (
                        <ActionListItem title="Delete" isDestructive onClick={deleteLastColumn} />
                      )}
                    </HeaderFilter>
                  )}
                </span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => {
            const lockedBy = clusterNameFor?.(row.devID) ?? null
            const entry = getAlertEntry(row.devID, filters.sensor)
            // A cluster-managed row keeps its validation icon quiet — the
            // cluster policy, not this device's, is what alerts now.
            const issues = lockedBy ? [] : rowIssues(row, entry, filters.sensor)
            const isSelected = selection.selected.has(row.devID)
            return (
              <tr key={row.devID} className={isSelected ? 'row-selected' : undefined}>
                <td className="col-select">
                  <Checkbox
                    aria-label={`Select ${row.devName}`}
                    checked={isSelected}
                    onChange={() => selection.toggle(row.devID)}
                  />
                </td>
                <DeviceCell
                  row={row}
                  issues={issues}
                  onOpen={() => onRowClick(row)}
                  clusterName={lockedBy}
                />
                <td className="col-area">
                  {row.areas.length > 0 ? row.areas.join(', ') : UNKNOWN_BUCKET}
                </td>
                {assetTypeEnabled && (
                  <td className="col-asset-type">{row.assetType ?? UNKNOWN_BUCKET}</td>
                )}
                <ThresholdCells
                  row={row}
                  entry={getDeviceEntry(row.devID, filters.sensor)}
                  sensor={filters.sensor}
                  unit={row.units[filters.sensor]}
                  onOpen={() => openThresholds(row)}
                />
                <StatusCell
                  enabled={entry.enabled}
                  deviceLabel={`${row.devName} ${sensorConfig.label}`}
                  onToggle={(enabled) => onToggleEnabled(row.devID, filters.sensor, enabled)}
                  lockedBy={lockedBy}
                />
                <BaseCell
                  base={entry.base}
                  contacts={contacts}
                  channels={entry.channels}
                  onOpen={() => openBase(row)}
                  lockedBy={lockedBy}
                />
                {Array.from({ length: escalationColumns }, (_, level) => (
                  <EscalationCell
                    key={level}
                    level={level}
                    escalation={entry.escalations[level]}
                    contacts={contacts}
                    channels={entry.channels}
                    hasNext={level < escalationColumns - 1}
                    onOpen={() => openEscalation(row, level)}
                    lockedBy={lockedBy}
                  />
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>

      <BasePopover
        target={baseTarget}
        contacts={contacts}
        onClose={() => setBaseTarget(null)}
        onSave={(base, channels, severities) => {
          if (baseTarget) onSetBase(baseTarget.devID, filters.sensor, base, channels, severities)
          setBaseTarget(null)
        }}
        onRemove={() => {
          if (baseTarget) onSetBase(baseTarget.devID, filters.sensor, null)
          setBaseTarget(null)
        }}
      />

      <EscalationPopover
        target={popoverTarget}
        contacts={contacts}
        onClose={() => setPopoverTarget(null)}
        onSave={(escalation, channels, severities) => {
          if (popoverTarget) {
            onSetEscalation(
              popoverTarget.devID,
              filters.sensor,
              popoverTarget.level,
              escalation,
              channels,
              severities,
            )
          }
          setPopoverTarget(null)
        }}
        onRemove={() => {
          if (popoverTarget) {
            onSetEscalation(popoverTarget.devID, filters.sensor, popoverTarget.level, null)
          }
          setPopoverTarget(null)
        }}
      />

      <ThresholdPanel
        target={thresholdTarget}
        onClose={() => setThresholdTarget(null)}
        onSave={(override) => {
          if (thresholdTarget) {
            onSetThresholdOverride(thresholdTarget.devID, filters.sensor, override)
          }
          setThresholdTarget(null)
        }}
      />

      {confirmDelete && (
        <Modal
          isOpen
          size="Small"
          onClose={() => setConfirmDelete(null)}
          header={
            <ModalHeader
              title={`Delete Escalation ${confirmDelete.level + 1}?`}
              onClose={() => setConfirmDelete(null)}
            />
          }
          footer={
            <ModalFooter
              primaryAction={
                <Button
                  color="Negative"
                  label="Delete"
                  onClick={() => {
                    onTruncateEscalations(filters.sensor, confirmDelete.level)
                    onColumnsReset()
                    setConfirmDelete(null)
                  }}
                />
              }
              secondaryAction={
                <Button variant="Secondary" label="Cancel" onClick={() => setConfirmDelete(null)} />
              }
            />
          }
        >
          <ModalBody
            bodyText={`This removes escalation ${confirmDelete.level + 1} for ${sensorConfig.label} from ${confirmDelete.affected} device${confirmDelete.affected === 1 ? '' : 's'}.`}
          />
        </Modal>
      )}
    </div>
  )
}
