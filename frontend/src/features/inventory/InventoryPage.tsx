import { useEffect, useMemo, useState } from 'react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Divider } from '@faclon-labs/design-sdk/Divider'
import { useDeviceInventory } from '../../hooks/useDeviceInventory'
import { useInventoryFilters } from '../../hooks/useInventoryFilters'
import { useAlertConfig } from '../../hooks/useAlertConfig'
import { useRowSelection } from '../../hooks/useRowSelection'
import { fetchContacts, type Contact } from '../../services/contacts'
import { fetchContactGroups, mergeContacts } from '../../services/contactGroups'
import { exportSelected, type LimitChange } from '../../services/excel'
import { setSyncContext } from '../../services/triggerSync'
import {
  patchEntrySlot,
  type AlertChannel,
  type AlertSeverityScope,
  type BaseNotification,
  type EscalationLevel,
  type SensorAlertEntry,
  type ThresholdOverride,
} from '../../services/alertConfig'
import type { DeviceInventoryRow } from '../../services/cbmParser'
import { CBM_CONFIG, type CbmSensorKey } from '../../config/cbm'
import { EmptyState, NoDevicesConfiguredIllustration, NoSearchResultIllustration } from '@faclon-labs/design-sdk/EmptyState'
import { useToast } from '@faclon-labs/design-sdk/Toast'
import { PageHeader } from './PageHeader'
import { SummaryCards } from './SummaryCards'
import { computeSummary } from './summary'
import { FilterToolbar } from './FilterToolbar'
import { InventoryTable, type SortDir } from './InventoryTable'
import { GroupedTable } from './GroupedTable'
import { computeDeviceGroups, type DeviceGroup } from './groupedView'
import { SkeletonRows } from './SkeletonRows'
import { BulkActionBar } from './BulkActionBar'
import { BulkEscalationModal } from './BulkEscalationModal'
import { ImportWizardModal } from './ImportWizardModal'
import { DeviceDrawer } from './DeviceDrawer'
import { boundsFor, isConfiguredBase, isConfiguredLevel } from './validation'
import './inventory.css'
import './inventory-table.css'

/** A device another page asked to show; `seq` makes repeats re-apply. */
export interface FocusRequest {
  devID: string
  sensor: CbmSensorKey
  seq: number
}

export function InventoryPage({ request = null }: { request?: FocusRequest | null }) {
  const { rows, areaOptions: assetAreaOptions, status, error, refresh } = useDeviceInventory()
  const {
    config,
    saveState,
    lastSavedAt,
    pendingCount,
    retrySync,
    getEntry,
    setEnabled,
    setBase,
    setEscalation,
    setThresholdOverride,
    truncateEscalations,
    applyBulk,
  } = useAlertConfig()
  const {
    filters,
    setFilters,
    clearFilters,
    focusDevice,
    filtered,
    areaOptions,
    assetTypeOptions,
    limitOptions,
  } = useInventoryFilters(rows, assetAreaOptions, getEntry)

  useEffect(() => {
    if (request) focusDevice(request.devID, request.sensor)
    // Only a NEW request (seq) re-applies; focusDevice is stable per render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request?.seq])

  /** Toggle a value in the Warning/Critical column's Excel-style filter. */
  const toggleLimitFilter = (bound: 'warning' | 'critical', value: number | null) => {
    const key = bound === 'warning' ? 'warningLimits' : 'criticalLimits'
    setFilters((f) => ({
      ...f,
      [key]: f[key].includes(value) ? f[key].filter((v) => v !== value) : [...f[key], value],
    }))
  }
  const clearLimitFilter = (bound: 'warning' | 'critical') =>
    setFilters((f) => ({ ...f, [bound === 'warning' ? 'warningLimits' : 'criticalLimits']: [] }))
  const selection = useRowSelection(filtered)
  const [bulkOpen, setBulkOpen] = useState(false)
  const [bulkEscalationOpen, setBulkEscalationOpen] = useState(false)
  const [contacts, setContacts] = useState<Contact[]>([])
  const [drawerDevID, setDrawerDevID] = useState<string | null>(null)
  // Escalation columns: the user's explicitly requested column count.
  // Configuring an added blank "consumes" it (no auto-spawning blanks).
  const [manualColumns, setManualColumns] = useState(0)
  const [sortDir, setSortDir] = useState<SortDir>('asc')
  // Devices = per-device rows; Grouped = one row per Area+Type+Sensor+limits
  // cluster where a single config fans out to every member device.
  const [viewMode, setViewMode] = useState<'devices' | 'grouped'>('devices')
  const toast = useToast()
  const [clipboard, setClipboard] = useState<{
    sensor: CbmSensorKey
    mode: 'escalations' | 'full'
    entry: SensorAlertEntry
  } | null>(null)

  const [contactsSettled, setContactsSettled] = useState(false)
  useEffect(() => {
    // Recipient picker data; an empty list just disables picking, not the
    // page. Group members are merged in so recipients picked via a contact
    // GROUP resolve in trigger payloads even when absent from /account/contact.
    Promise.all([fetchContacts().catch(() => []), fetchContactGroups()])
      .then(([list, groups]) => {
        setContacts(mergeContacts(list, groups))
        setContactsSettled(true)
      })
      .catch(() => {
        setContacts([])
        setContactsSettled(true)
      })
  }, [])

  // The trigger-engine reconciler builds payloads from rows + contacts;
  // `ready` additionally gates load-time pending-drift detection.
  useEffect(() => {
    setSyncContext({ rows, contacts, ready: status === 'ready' && contactsSettled })
  }, [rows, contacts, status, contactsSettled])

  // Scroll coordination: wheel over the table first collapses the page
  // (docking the table at the top), then scrolls the rows. Scrolling up
  // from the top of the rows glides the page back open in one smooth move.
  useEffect(() => {
    if (status !== 'ready') return
    const inner = document.querySelector('.inventory-table-scroll')
    const outer = document.querySelector('.app-shell')
    if (!(inner instanceof HTMLElement) || !(outer instanceof HTMLElement)) return
    let expanding = false
    const onWheel = (event: WheelEvent) => {
      const outerMax = outer.scrollHeight - outer.clientHeight
      if (event.deltaY > 0 && outer.scrollTop < outerMax - 1) {
        outer.scrollTop += event.deltaY
        event.preventDefault()
      } else if (event.deltaY < 0 && inner.scrollTop <= 0 && outer.scrollTop > 0) {
        event.preventDefault()
        if (!expanding) {
          expanding = true
          outer.scrollTo({ top: 0, behavior: 'smooth' })
          setTimeout(() => {
            expanding = false
          }, 450)
        }
      }
    }
    inner.addEventListener('wheel', onWheel, { passive: false })
    return () => inner.removeEventListener('wheel', onWheel)
  }, [status])

  const summary = useMemo(
    () => computeSummary(rows, getEntry, filters.sensor),
    [rows, getEntry, filters.sensor],
  )

  const sorted = useMemo(() => {
    const list = [...filtered].sort((a, b) => a.devName.localeCompare(b.devName))
    return sortDir === 'asc' ? list : list.reverse()
  }, [filtered, sortDir])

  // All devices render on one page (no pagination).
  const pageRows = sorted
  const pageIds = useMemo(() => sorted.map((r) => r.devID), [sorted])
  const pageSelectedCount = pageIds.filter((id) => selection.selected.has(id)).length
  const pageAllSelected = pageIds.length > 0 && pageSelectedCount === pageIds.length
  const pageIndeterminate = pageSelectedCount > 0 && !pageAllSelected

  const selectedRows = useMemo(
    () => filtered.filter((r) => selection.selected.has(r.devID)),
    [filtered, selection.selected],
  )

  const configuredLevels = useMemo(
    () =>
      Math.max(0, ...filtered.map((r) => getEntry(r.devID, filters.sensor).escalations.length)),
    [filtered, getEntry, filters.sensor],
  )
  const escalationColumns = Math.max(1, configuredLevels, manualColumns)

  // Added blank columns are per-sensor intent; reset when switching sensors.
  useEffect(() => {
    setManualColumns(0)
  }, [filters.sensor])

  /** Bulk updates preserve every field not being changed. */
  const bulkSetEnabled = (enabled: boolean) => {
    applyBulk(
      selectedRows.map((r) => ({
        devID: r.devID,
        sensor: filters.sensor,
        entry: { ...getEntry(r.devID, filters.sensor), enabled },
      })),
    )
  }

  const bulkDeleteEscalations = () => {
    applyBulk(
      selectedRows.map((r) => ({
        devID: r.devID,
        sensor: filters.sensor,
        entry: { ...getEntry(r.devID, filters.sensor), escalations: [] },
      })),
    )
  }

  /**
   * Clearing the base clears the escalations with it — patchEntrySlot enforces
   * that rule, because the engine deletes the whole trigger when the base goes.
   */
  const bulkDeleteBase = () => {
    applyBulk(
      selectedRows.map((r) => ({
        devID: r.devID,
        sensor: filters.sensor,
        entry: patchEntrySlot(getEntry(r.devID, filters.sensor), 'base', null),
      })),
    )
  }

  const bulkApplyThresholds = (override: ThresholdOverride) => {
    applyBulk(
      selectedRows.map((r) => ({
        devID: r.devID,
        sensor: filters.sensor,
        entry: { ...getEntry(r.devID, filters.sensor), thresholdOverride: override },
      })),
    )
    toast.show({
      color: 'Positive',
      content: `Manual ${CBM_CONFIG.sensors[filters.sensor].label} limits applied to ${selectedRows.length} device${selectedRows.length === 1 ? '' : 's'}.`,
    })
  }

  const drawerRow = useMemo(
    () => rows.find((r) => r.devID === drawerDevID) ?? null,
    [rows, drawerDevID],
  )

  const copyRowPolicy = (row: DeviceInventoryRow, mode: 'escalations' | 'full') => {
    setClipboard({ sensor: filters.sensor, mode, entry: getEntry(row.devID, filters.sensor) })
    setDrawerDevID(null)
    toast.show({
      color: 'Positive',
      content: `${CBM_CONFIG.sensors[filters.sensor].label} ${
        mode === 'full' ? 'policy (status + escalations)' : 'escalation chain'
      } from ${row.devName} copied — select devices, then Paste via ⋯ More in the action bar.`,
    })
  }

  const pastePolicy = () => {
    if (!clipboard) return
    applyBulk(
      selectedRows.map((r) => {
        const current = getEntry(r.devID, clipboard.sensor)
        return {
          devID: r.devID,
          sensor: clipboard.sensor,
          // Policy fields only — trigger refs live OUTSIDE entries (in
          // config.triggers) precisely so copy/paste can never leak the
          // source device's engine trigger ids, and thresholdOverride stays
          // behind because limits are per-device. Channels + severities ARE
          // part of the policy: without them a pasted recipient falls back
          // to the both-channels / both-severities defaults.
          entry:
            clipboard.mode === 'full'
              ? {
                  enabled: clipboard.entry.enabled,
                  escalations: clipboard.entry.escalations,
                  ...(clipboard.entry.base ? { base: clipboard.entry.base } : {}),
                  ...(clipboard.entry.channels ? { channels: clipboard.entry.channels } : {}),
                  ...(clipboard.entry.severities ? { severities: clipboard.entry.severities } : {}),
                  // The TARGET's manual limits survive: overrides are
                  // per-device values, never part of the copied policy.
                  ...(current.thresholdOverride
                    ? { thresholdOverride: current.thresholdOverride }
                    : {}),
                }
              : {
                  ...current,
                  escalations: clipboard.entry.escalations,
                  // Copied maps win for the recipients they name; the
                  // target's own recipients keep their existing choices.
                  ...(clipboard.entry.channels || current.channels
                    ? { channels: { ...current.channels, ...clipboard.entry.channels } }
                    : {}),
                  ...(clipboard.entry.severities || current.severities
                    ? { severities: { ...current.severities, ...clipboard.entry.severities } }
                    : {}),
                },
        }
      }),
    )
  }

  /** Bulk apply ONE notification slot (base / level i) to a set of devices. */
  const applySlotToDevices = (
    devices: DeviceInventoryRow[],
    target: 'base' | number,
    value: BaseNotification | EscalationLevel | null,
    channels?: Record<string, AlertChannel>,
    severities?: Record<string, AlertSeverityScope>,
  ) => {
    applyBulk(
      devices.map((r) => {
        const current = getEntry(r.devID, filters.sensor)
        let entry = patchEntrySlot(current, target, value)
        // A bulk/group apply is the authority: the channel and severity
        // chosen here win on every target device. Merged rather than
        // replaced so recipients configured on OTHER slots keep theirs.
        if (channels) entry = { ...entry, channels: { ...entry.channels, ...channels } }
        if (severities) entry = { ...entry, severities: { ...entry.severities, ...severities } }
        return { devID: r.devID, sensor: filters.sensor, entry }
      }),
    )
  }

  /** Strictest ordering window for a slot across the current selection. */
  const bulkSlotBounds = (target: 'base' | number) =>
    boundsFor(
      selectedRows.map((r) => getEntry(r.devID, filters.sensor)),
      target,
    )

  const bulkApplySlot = (
    target: 'base' | number,
    value: BaseNotification | EscalationLevel,
    channels?: Record<string, AlertChannel>,
    severities?: Record<string, AlertSeverityScope>,
  ) => {
    applySlotToDevices(selectedRows, target, value, channels, severities)
    setBulkEscalationOpen(false)
  }

  const deviceGroups = useMemo(
    () => (viewMode === 'grouped' ? computeDeviceGroups(filtered, getEntry, filters.sensor) : []),
    [viewMode, filtered, getEntry, filters.sensor],
  )

  const patchGroup = (
    group: DeviceGroup,
    target: 'base' | number,
    value: BaseNotification | EscalationLevel | null,
    channels?: Record<string, AlertChannel>,
    severities?: Record<string, AlertSeverityScope>,
  ) => applySlotToDevices(group.rows, target, value, channels, severities)

  const toggleGroupEnabled = (group: DeviceGroup, enabled: boolean) => {
    applyBulk(
      group.rows.map((r) => ({
        devID: r.devID,
        sensor: filters.sensor,
        entry: { ...getEntry(r.devID, filters.sensor), enabled },
      })),
    )
  }

  /**
   * Wizard rows replace status+escalations. Base precedence: explicit Base
   * columns in the file win; a file without them keeps the device's
   * already-configured base (else the parser's L1 seed applies).
   */
  /** Limits mode of the wizard: rewrite each device+sensor's manual override. */
  const applyLimits = (changes: LimitChange[]) => {
    applyBulk(
      changes.map(({ devID, sensor, override }) => {
        const { thresholdOverride: _prev, ...rest } = getEntry(devID, sensor)
        return { devID, sensor, entry: override ? { ...rest, thresholdOverride: override } : rest }
      }),
    )
    const devices = new Set(changes.map((c) => c.devID)).size
    toast.show({
      color: 'Positive',
      content: `Limit values updated on ${devices} device${devices === 1 ? '' : 's'}.`,
    })
  }

  const applyImport = (
    entries: (Parameters<typeof applyBulk>[0][number] & { hasExplicitBase?: boolean })[],
  ) => {
    applyBulk(
      entries.map(({ hasExplicitBase, ...item }) => {
        const current = getEntry(item.devID, item.sensor)
        // The sheet's limit columns are read-only reference data — the
        // device's manual override must survive a trigger-config import.
        const withOverride = current.thresholdOverride
          ? { ...item, entry: { ...item.entry, thresholdOverride: current.thresholdOverride } }
          : item
        if (hasExplicitBase) return withOverride
        return isConfiguredBase(current.base)
          ? { ...withOverride, entry: { ...withOverride.entry, base: current.base } }
          : withOverride
      }),
    )
  }

  return (
    <div className="policy-page">
      {status === 'loading' && (
        <div className="page-loader" data-testid="page-loader" aria-hidden="true">
          <div className="page-loader-bar" />
        </div>
      )}
      <PageHeader
        saveState={saveState}
        lastSavedAt={lastSavedAt}
        onRetrySync={retrySync}
        onOpenImport={() => setBulkOpen(true)}
      />


      <SummaryCards
        summary={summary}
        sensorLabel={CBM_CONFIG.sensors[filters.sensor].label}
        pendingCount={pendingCount}
      />

      <section className="table-card">
        <FilterToolbar
          filters={filters}
          setFilters={setFilters}
          clearFilters={clearFilters}
          areaOptions={areaOptions}
          assetTypeOptions={assetTypeOptions}
          viewMode={viewMode}
          onViewModeChange={setViewMode}
        />
        <Divider variant="Subtle" />

        {status === 'loading' && <SkeletonRows />}

        {status === 'error' && (
          <div className="inventory-state" data-testid="inventory-error">
            <p className="inventory-error-text">Failed to load devices: {error}</p>
            <Button variant="Secondary" label="Retry" onClick={refresh} />
          </div>
        )}

        {status === 'ready' && (
          <>
            {rows.length === 0 ? (
              <div className="inventory-state" data-testid="inventory-empty">
                <EmptyState
                  illustration={<NoDevicesConfiguredIllustration size={90} />}
                  title="No devices found"
                  description="No CBM devices are linked to this account's assets yet."
                  primaryAction={<Button variant="Secondary" label="Refresh" onClick={refresh} />}
                />
              </div>
            ) : viewMode === 'grouped' ? (
              <GroupedTable
                groups={deviceGroups}
                contacts={contacts}
                sensorLabel={CBM_CONFIG.sensors[filters.sensor].label}
                escalationColumns={escalationColumns}
                onPatchGroup={patchGroup}
                onToggleGroup={toggleGroupEnabled}
              />
            ) : (
              <>
                <InventoryTable
                  rows={pageRows}
                  filters={filters}
                  limitOptions={limitOptions}
                  onToggleLimitFilter={toggleLimitFilter}
                  onClearLimitFilter={clearLimitFilter}
                  selection={selection}
                  pageAllSelected={pageAllSelected}
                  pageIndeterminate={pageIndeterminate}
                  onTogglePage={() => selection.setMany(pageIds, !pageAllSelected)}
                  sortDir={sortDir}
                  onToggleSort={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                  contacts={contacts}
                  alertConfig={config}
                  getAlertEntry={getEntry}
                  onToggleEnabled={setEnabled}
                  onSetBase={setBase}
                  onSetEscalation={setEscalation}
                  onSetThresholdOverride={setThresholdOverride}
                  onTruncateEscalations={truncateEscalations}
                  onRowClick={(row) => setDrawerDevID(row.devID)}
                  escalationColumns={escalationColumns}
                  onAddColumn={() => setManualColumns(escalationColumns + 1)}
                  onRemoveColumn={() => setManualColumns(Math.max(0, escalationColumns - 1))}
                  onColumnsReset={() => setManualColumns(0)}
                />
                {filtered.length === 0 && (
                  <div className="inventory-state" data-testid="inventory-empty">
                    <EmptyState
                      illustration={<NoSearchResultIllustration size={90} />}
                      title="No devices match the current filters"
                      description="Try adjusting the search or filter criteria."
                      primaryAction={
                        <Button variant="Secondary" label="Reset Filters" onClick={clearFilters} />
                      }
                    />
                  </div>
                )}
              </>
            )}

            <div className="table-footer">
              <p className="inventory-count">
                Showing {sorted.length} of {rows.length} devices
              </p>
            </div>
          </>
        )}
      </section>

      <BulkActionBar
        count={selection.selected.size}
        sensorLabel={CBM_CONFIG.sensors[filters.sensor].label}
        clipboard={
          clipboard
            ? {
                sensorLabel: CBM_CONFIG.sensors[clipboard.sensor].label,
                mode: clipboard.mode,
                levels: clipboard.entry.escalations.filter(isConfiguredLevel).length,
              }
            : null
        }
        canCopy={selectedRows.length === 1}
        onEnable={() => bulkSetEnabled(true)}
        onDisable={() => bulkSetEnabled(false)}
        onApplyThresholds={bulkApplyThresholds}
        onApplyEscalation={() => setBulkEscalationOpen(true)}
        onCopyConfiguration={() => selectedRows[0] && copyRowPolicy(selectedRows[0], 'full')}
        onDeleteEscalation={bulkDeleteEscalations}
        onDeleteBase={bulkDeleteBase}
        onExportSelected={() =>
          void exportSelected(selectedRows, config, filters.sensor, escalationColumns)
        }
        onPaste={pastePolicy}
        onClear={selection.clear}
      />

      <DeviceDrawer
        row={drawerRow}
        sensor={filters.sensor}
        contacts={contacts}
        getEntry={getEntry}
        onCopy={(mode) => drawerRow && copyRowPolicy(drawerRow, mode)}
        onClose={() => setDrawerDevID(null)}
      />

      <BulkEscalationModal
        isOpen={bulkEscalationOpen}
        count={selection.selected.size}
        sensorLabel={CBM_CONFIG.sensors[filters.sensor].label}
        contacts={contacts}
        boundsForSlot={bulkSlotBounds}
        onApply={bulkApplySlot}
        onClose={() => setBulkEscalationOpen(false)}
      />

      <ImportWizardModal
        isOpen={bulkOpen}
        onClose={() => setBulkOpen(false)}
        rows={filtered}
        isFiltered={filtered.length !== rows.length}
        config={config}
        sensor={filters.sensor}
        contacts={contacts}
        minLevels={escalationColumns}
        onApply={applyImport}
        onApplyLimits={applyLimits}
      />
    </div>
  )
}
