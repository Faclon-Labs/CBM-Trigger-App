import { useEffect, useMemo, useState } from 'react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Divider } from '@faclon-labs/design-sdk/Divider'
import { Modal, ModalHeader, ModalBody, ModalFooter } from '@faclon-labs/design-sdk/Modal'
import { useDeviceInventory } from '../../hooks/useDeviceInventory'
import { useInventoryFilters } from '../../hooks/useInventoryFilters'
import { useAlertConfig } from '../../hooks/useAlertConfig'
import { useRowSelection } from '../../hooks/useRowSelection'
import { fetchContacts, type Contact } from '../../services/contacts'
import { fetchContactGroups, mergeContacts } from '../../services/contactGroups'
import { exportSelected } from '../../services/excel'
import { setSyncContext } from '../../services/triggerSync'
import {
  patchEntrySlot,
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
import { isConfiguredBase, isConfiguredLevel } from './validation'
import './inventory.css'
import './inventory-table.css'

export function InventoryPage() {
  const { rows, areaOptions: assetAreaOptions, status, error, refresh } = useDeviceInventory()
  const {
    config,
    saveState,
    lastSavedAt,
    pendingCount,
    retrySync,
    purgeSyncedTriggers,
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
    filtered,
    areaOptions,
    assetTypeOptions,
    limitOptions,
    activeCount,
  } = useInventoryFilters(rows, assetAreaOptions, getEntry)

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
  const [purgeOpen, setPurgeOpen] = useState(false)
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
          // source device's engine trigger ids.
          entry:
            clipboard.mode === 'full'
              ? {
                  enabled: clipboard.entry.enabled,
                  escalations: clipboard.entry.escalations,
                  ...(clipboard.entry.base ? { base: clipboard.entry.base } : {}),
                }
              : { ...current, escalations: clipboard.entry.escalations },
        }
      }),
    )
  }

  /** Bulk apply ONE notification slot (base / level i) to a set of devices. */
  const applySlotToDevices = (
    devices: DeviceInventoryRow[],
    target: 'base' | number,
    value: BaseNotification | EscalationLevel | null,
  ) => {
    applyBulk(
      devices.map((r) => ({
        devID: r.devID,
        sensor: filters.sensor,
        entry: patchEntrySlot(getEntry(r.devID, filters.sensor), target, value),
      })),
    )
  }

  const bulkApplySlot = (target: 'base' | number, value: BaseNotification | EscalationLevel) => {
    applySlotToDevices(selectedRows, target, value)
    setBulkEscalationOpen(false)
  }

  /** Engine triggers the app currently tracks (purge action + count). */
  const syncedTriggerCount = useMemo(() => {
    let count = 0
    for (const sensors of Object.values(config.triggers ?? {}))
      for (const channels of Object.values(sensors))
        for (const levels of Object.values(channels ?? {})) count += Object.keys(levels).length
    return count
  }, [config.triggers])

  const deviceGroups = useMemo(
    () => (viewMode === 'grouped' ? computeDeviceGroups(filtered, getEntry, filters.sensor) : []),
    [viewMode, filtered, getEntry, filters.sensor],
  )

  const patchGroup = (
    group: DeviceGroup,
    target: 'base' | number,
    value: BaseNotification | EscalationLevel | null,
  ) => applySlotToDevices(group.rows, target, value)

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
  const applyImport = (
    entries: (Parameters<typeof applyBulk>[0][number] & { hasExplicitBase?: boolean })[],
  ) => {
    applyBulk(
      entries.map(({ hasExplicitBase, ...item }) => {
        if (hasExplicitBase) return item
        const current = getEntry(item.devID, item.sensor)
        return isConfiguredBase(current.base)
          ? { ...item, entry: { ...item.entry, base: current.base } }
          : item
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
        syncedTriggerCount={syncedTriggerCount}
        onPurgeTriggers={() => setPurgeOpen(true)}
      />

      {purgeOpen && (
        <Modal
          isOpen
          size="Small"
          onClose={() => setPurgeOpen(false)}
          header={
            <ModalHeader
              title={`Delete all ${syncedTriggerCount} synced triggers?`}
              onClose={() => setPurgeOpen(false)}
            />
          }
          footer={
            <ModalFooter
              primaryAction={
                <Button
                  color="Negative"
                  label="Delete all"
                  onClick={() => {
                    purgeSyncedTriggers()
                    setPurgeOpen(false)
                  }}
                />
              }
              secondaryAction={
                <Button variant="Secondary" label="Cancel" onClick={() => setPurgeOpen(false)} />
              }
            />
          }
        >
          <ModalBody bodyText="Removes every trigger this app created from the IOsense platform and disables all policies here. Your configured limits, recipients and escalations stay in the app as drafts — re-enabling a device recreates its triggers." />
        </Modal>
      )}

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
          activeCount={activeCount}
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
            <div className="view-tabs" role="tablist" data-testid="view-tabs">
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'devices'}
                className={`view-tab${viewMode === 'devices' ? ' is-active' : ''}`}
                onClick={() => setViewMode('devices')}
              >
                Devices
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={viewMode === 'grouped'}
                className={`view-tab${viewMode === 'grouped' ? ' is-active' : ''}`}
                onClick={() => setViewMode('grouped')}
              >
                Grouped
              </button>
            </div>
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
      />
    </div>
  )
}
