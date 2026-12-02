import { useState } from 'react'
import { AlertTriangle, Plus, Trash2 } from 'lucide-react'
import { Checkbox } from '@faclon-labs/design-sdk/Checkbox'
import { Switch } from '@faclon-labs/design-sdk/Switch'
import { Tooltip } from '@faclon-labs/design-sdk/Tooltip'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@faclon-labs/design-sdk/Modal'
import { Button } from '@faclon-labs/design-sdk/Button'
import { lockedChannelKeys, type SensorAlertEntry } from '../../services/alertConfig'
import type {
  AlertChannel,
  AlertSeverityScope,
  BaseNotification,
  EscalationLevel,
} from '../../services/alertConfig'
import { contactNameByKey, type Contact } from '../../services/contacts'
import type { ClusterEntry, DerivedCluster } from '../../services/clusterConfig'
import { AlertTypeBadge, RecipientGlyph, SlotDuration } from './SlotDuration'
import { boundsFor, isConfiguredLevel, type PolicySlot } from './validation'
import { BasePopover, type BasePopoverTarget } from './BasePopover'
import { EscalationPopover, type EscalationPopoverTarget } from './EscalationPopover'

interface ClusterTableProps {
  /** Derived clusters for the CURRENT sensor (and current filters). */
  clusters: DerivedCluster[]
  /** Multi-select for the bulk bar (copy/paste/enable…), keyed by group key. */
  selected: Set<string>
  onToggleSelect: (key: string) => void
  /** Select/deselect every visible cluster. */
  onToggleAll: () => void
  allSelected: boolean
  someSelected: boolean
  /** Stored keys with a policy but no matching group anymore. */
  orphanedKeys: string[]
  contacts: Contact[]
  sensorLabel: string
  unit: string
  escalationColumns: number
  getClusterEntry: (key: string) => ClusterEntry | null
  /** Sync issues per cluster key (quota, engine rejects…). */
  clusterIssues: Record<string, string[]>
  onToggleCluster: (cluster: DerivedCluster, enabled: boolean) => void
  onSetBase: (
    cluster: DerivedCluster,
    base: BaseNotification | null,
    channels?: Record<string, AlertChannel>,
    severities?: Record<string, AlertSeverityScope>,
  ) => void
  onSetEscalation: (
    cluster: DerivedCluster,
    level: number,
    escalation: EscalationLevel | null,
    channels?: Record<string, AlertChannel>,
    severities?: Record<string, AlertSeverityScope>,
  ) => void
  /** Remove a cluster's policy (sync then deletes its platform objects). */
  onDeleteEntry: (key: string, name: string) => void
  /** Clicking a cluster NAME opens the members drawer. */
  onOpenMembers: (cluster: DerivedCluster) => void
}

const DEFAULT_POLICY: SensorAlertEntry = { enabled: false, escalations: [] }

/**
 * Cluster configuration table: one row per auto-formed device group
 * (Area × Asset Type × Sensor × limits). Configuring a row creates ONE
 * IOsense cluster + one alert definition per severity on the next sync —
 * no per-device triggers. Policy cells reuse the device popovers; the
 * limits are read-only here because they define the group itself.
 */
export function ClusterTable({
  clusters,
  selected,
  onToggleSelect,
  onToggleAll,
  allSelected,
  someSelected,
  orphanedKeys,
  contacts,
  sensorLabel,
  unit,
  escalationColumns,
  getClusterEntry,
  clusterIssues,
  onToggleCluster,
  onSetBase,
  onSetEscalation,
  onDeleteEntry,
  onOpenMembers,
}: ClusterTableProps) {
  const [baseTarget, setBaseTarget] = useState<
    (BasePopoverTarget & { cluster: DerivedCluster }) | null
  >(null)
  const [levelTarget, setLevelTarget] = useState<
    (EscalationPopoverTarget & { cluster: DerivedCluster }) | null
  >(null)
  const [confirmDelete, setConfirmDelete] = useState<{ key: string; name: string } | null>(null)

  const policyOf = (key: string): SensorAlertEntry => getClusterEntry(key)?.policy ?? DEFAULT_POLICY

  const clusterBounds = (policy: SensorAlertEntry, slot: PolicySlot) => boundsFor([policy], slot)

  const openBase = (cluster: DerivedCluster) => {
    const policy = policyOf(cluster.key)
    setLevelTarget(null)
    setBaseTarget({
      devID: cluster.key,
      devName: `${cluster.name} (${cluster.rows.length} devices)`,
      sensorLabel,
      current: policy.base ?? null,
      bounds: clusterBounds(policy, 'base'),
      channels: policy.channels,
      severities: policy.severities,
      lockedKeys: lockedChannelKeys(policy, 'base'),
      cluster,
    })
  }

  const openLevel = (cluster: DerivedCluster, level: number) => {
    const policy = policyOf(cluster.key)
    const current = policy.escalations[level]
    setBaseTarget(null)
    setLevelTarget({
      devID: cluster.key,
      devName: `${cluster.name} (${cluster.rows.length} devices)`,
      sensorLabel,
      level,
      current: current && isConfiguredLevel(current) ? current : null,
      bounds: clusterBounds(policy, level),
      channels: policy.channels,
      severities: policy.severities,
      lockedKeys: lockedChannelKeys(policy, level),
      cluster,
    })
  }

  const slotCard = (
    value: BaseNotification | EscalationLevel | null,
    kind: 'base' | number,
    onOpen: () => void,
    channels?: Record<string, AlertChannel>,
  ) => {
    if (!value) {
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
            className={kind === 'base' ? 'esc-level' : `esc-level esc-level-${Math.min(kind + 1, 4)}`}
          >
            {kind === 'base' ? 'Base' : `L${kind + 1}`}
          </span>
          <SlotDuration slot={value} />
          {kind === 'base' && <AlertTypeBadge base={value as BaseNotification} />}
        </span>
        <span className="esc-recipient">
          <RecipientGlyph recipients={value.recipients} channels={channels} contacts={contacts} />
          <span className="esc-recipient-name">
            {contactNameByKey(contacts, value.recipients[0])}
          </span>
          {value.recipients.length > 1 && (
            <span className="esc-more">+{value.recipients.length - 1}</span>
          )}
        </span>
      </button>
    )
  }

  const limitText = (value: number | null) =>
    value == null ? (
      <span className="limit-none">—</span>
    ) : (
      <>
        <strong>{value}</strong> <span className="limit-unit">{unit}</span>
      </>
    )

  return (
    <div className="inventory-table-scroll">
      <table className="inventory-table" data-testid="cluster-table">
        <thead>
          <tr>
            <th rowSpan={2} className="col-select">
              <Checkbox
                aria-label="Select all clusters"
                checked={allSelected}
                isIndeterminate={someSelected && !allSelected}
                onChange={onToggleAll}
              />
            </th>
            <th rowSpan={2} className="col-device">
              Cluster
            </th>
            <th colSpan={2} className="col-limits-group">
              {sensorLabel} Limits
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
            <th rowSpan={2} className="col-cluster-actions" aria-label="Actions" />
          </tr>
          <tr>
            <th className="col-limit-sub">Warning</th>
            <th className="col-limit-sub">Critical</th>
            {Array.from({ length: escalationColumns }, (_, i) => (
              <th key={i} className="col-escalation">
                Level {i + 1}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {clusters.map((cluster) => {
            const entry = getClusterEntry(cluster.key)
            const policy = entry?.policy ?? DEFAULT_POLICY
            const issues = clusterIssues[cluster.key] ?? []
            const isSelected = selected.has(cluster.key)
            return (
              <tr
                key={cluster.key}
                data-testid="cluster-row"
                className={isSelected ? 'row-selected' : undefined}
              >
                <td className="col-select">
                  <Checkbox
                    aria-label={`Select cluster ${cluster.name}`}
                    checked={isSelected}
                    onChange={() => onToggleSelect(cluster.key)}
                  />
                </td>
                <td className="col-device">
                  <div className="group-cell">
                    <span className="device-cell-text">
                      <button
                        type="button"
                        className="device-name"
                        onClick={() => onOpenMembers(cluster)}
                      >
                        {cluster.name}
                      </button>
                      {issues.length > 0 && (
                        <Tooltip
                          heading="Cluster sync issues"
                          bodyText={issues.join(' · ')}
                          placement="Bottom"
                        >
                          <span
                            className="device-issues"
                            role="img"
                            aria-label={`${issues.length} cluster sync issues`}
                          >
                            <AlertTriangle size={14} />
                          </span>
                        </Tooltip>
                      )}
                    </span>
                    <span className="group-count">
                      {cluster.rows.length} device{cluster.rows.length === 1 ? '' : 's'}
                      {entry ? ` · ${entry.shortName}` : ''}
                    </span>
                  </div>
                </td>
                <td className="col-limit-sub">{limitText(cluster.limits.warning)}</td>
                <td className="col-limit-sub">{limitText(cluster.limits.critical)}</td>
                <td className="col-status">
                  <div className="status-cell">
                    <span
                      className={`status-text ${policy.enabled ? 'is-enabled' : 'is-disabled'}`}
                    >
                      <span className="status-dot" aria-hidden="true" />
                      {policy.enabled ? 'Enabled' : 'Disabled'}
                    </span>
                    <Switch
                      size="Small"
                      isChecked={policy.enabled}
                      accessibilityLabel={`Alerts for cluster ${cluster.name}`}
                      onChange={({ isChecked }: { isChecked: boolean }) =>
                        onToggleCluster(cluster, isChecked)
                      }
                    />
                  </div>
                </td>
                <td className="col-base">
                  {slotCard(
                    policy.base ?? null,
                    'base',
                    () => openBase(cluster),
                    policy.channels,
                  )}
                </td>
                {Array.from({ length: escalationColumns }, (_, level) => {
                  const value = policy.escalations[level]
                  return (
                    <td key={level} className="col-escalation">
                      {slotCard(
                        value && isConfiguredLevel(value) ? value : null,
                        level,
                        () => openLevel(cluster, level),
                        policy.channels,
                      )}
                    </td>
                  )
                })}
                <td className="col-cluster-actions">
                  {entry && (
                    <Tooltip bodyText="Remove this cluster's alerts" placement="Bottom">
                      <button
                        type="button"
                        className="cluster-delete"
                        aria-label={`Remove alerts for cluster ${cluster.name}`}
                        onClick={() => setConfirmDelete({ key: cluster.key, name: cluster.name })}
                      >
                        <Trash2 size={14} />
                      </button>
                    </Tooltip>
                  )}
                </td>
              </tr>
            )
          })}
          {orphanedKeys.map((key) => (
            <tr key={key} className="cluster-orphan" data-testid="cluster-orphan">
              <td colSpan={6 + escalationColumns}>
                <span className="cluster-orphan-text">
                  <AlertTriangle size={14} aria-hidden="true" /> "{key.split('|')[0]}{' '}
                  {key.split('|')[1]}" — its devices changed limits or area, so this cluster no
                  longer matches any group. Its platform alerts are removed; delete the leftover
                  policy or restore the devices' limits.
                </span>
              </td>
              <td className="col-cluster-actions">
                <button
                  type="button"
                  className="cluster-delete"
                  aria-label={`Delete leftover policy ${key}`}
                  onClick={() => setConfirmDelete({ key, name: key })}
                >
                  <Trash2 size={14} />
                </button>
              </td>
            </tr>
          ))}
          {clusters.length === 0 && orphanedKeys.length === 0 && (
            <tr>
              <td colSpan={7 + escalationColumns}>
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
          if (baseTarget) onSetBase(baseTarget.cluster, base, channels, severities)
          setBaseTarget(null)
        }}
        onRemove={() => {
          if (baseTarget) onSetBase(baseTarget.cluster, null)
          setBaseTarget(null)
        }}
      />

      <EscalationPopover
        target={levelTarget}
        contacts={contacts}
        onClose={() => setLevelTarget(null)}
        onSave={(escalation, channels, severities) => {
          if (levelTarget)
            onSetEscalation(levelTarget.cluster, levelTarget.level, escalation, channels, severities)
          setLevelTarget(null)
        }}
        onRemove={() => {
          if (levelTarget) onSetEscalation(levelTarget.cluster, levelTarget.level, null)
          setLevelTarget(null)
        }}
      />

      {confirmDelete && (
        <Modal
          isOpen
          size="Small"
          onClose={() => setConfirmDelete(null)}
          header={
            <ModalHeader title="Remove cluster alerts?" onClose={() => setConfirmDelete(null)} />
          }
          footer={
            <ModalFooter
              primaryAction={
                <Button
                  color="Negative"
                  label="Remove"
                  onClick={() => {
                    onDeleteEntry(confirmDelete.key, confirmDelete.name)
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
            bodyText={`This deletes the IOsense cluster and its alert definitions for "${confirmDelete.name}". Member devices fall back to their own per-device policies on the next sync.`}
          />
        </Modal>
      )}
    </div>
  )
}
