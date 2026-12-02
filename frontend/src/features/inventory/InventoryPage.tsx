import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@faclon-labs/design-sdk/Button'
import { Divider } from '@faclon-labs/design-sdk/Divider'
import { useDeviceInventory } from '../../hooks/useDeviceInventory'
import { useInventoryFilters } from '../../hooks/useInventoryFilters'
import { useAlertConfig } from '../../hooks/useAlertConfig'
import { useRowSelection } from '../../hooks/useRowSelection'
import { fetchContacts, type Contact } from '../../services/contacts'
import { fetchContactGroups, mergeContacts } from '../../services/contactGroups'
import { exportSelected, type LimitChange } from '../../services/excel'
import { getSyncState, setSyncContext, subscribeSyncState } from '../../services/triggerSync'
import { useClusterConfig } from '../../hooks/useClusterConfig'
import { useUiSettings } from '../../hooks/useUiSettings'
import { clusterFor, findOrphanedKeys } from '../../services/clusterConfig'
import { SettingsModal } from './SettingsModal'
import type { CbmUiSettings } from '../../services/uiSettings'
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
import { ClusterTable } from './ClusterTable'
import { ClusterMembersDrawer } from './ClusterMembersDrawer'
import type { DerivedCluster } from '../../services/clusterConfig'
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
  const { rows, areaOptions: assetAreaOptions, status, error, refresh, recomputeAreas } = useDeviceInventory()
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
  const { settings: uiSettings, update: updateUiSettings } = useUiSettings()

  const {
    clusterConfig,
    clusterPendingCount,
    clustersLoaded,
    derived,
    membership,
    getClusterEntry,
    setClusterEnabled,
    setClusterBase,
    setClusterEscalation,
    applyClusterBulk,
    migrateClusterEntries,
    deleteClusterEntry,
  } = useClusterConfig(rows, getEntry)

  /**
   * The policy that actually alerts for a device × sensor: the owning
   * cluster's (shown greyed in the Device tab) when the device is claimed
   * by a configured cluster, else the device's own. Filters, KPIs, the
   * table and the drawer all read THIS; edits still go through the
   * per-device setters, which the lock keeps away from members.
   */
  const getEffectiveEntry = useMemo(
    () =>
      (devID: string, sensor: CbmSensorKey): SensorAlertEntry => {
        const key = clusterFor(membership, devID, sensor)
        const policy = key ? getClusterEntry(key)?.policy : null
        return policy ?? getEntry(devID, sensor)
      },
    [membership, getClusterEntry, getEntry],
  )

  const {
    filters,
    setFilters,
    clearFilters,
    focusDevice,
    filtered,
    areaOptions,
    assetTypeOptions,
    limitOptions,
  } = useInventoryFilters(rows, assetAreaOptions, getEffectiveEntry, uiSettings.assetTypeEnabled)

  /** Owning cluster NAME for a device × the selected sensor, or null. */
  const clusterNameFor = (devID: string): string | null => {
    const key = clusterFor(membership, devID, filters.sensor)
    if (!key) return null
    return derived.find((c) => c.key === key)?.name ?? key
  }

  // Land on Cluster view when cluster alerts are configured — once,
  // and never against an explicit user toggle.
  useEffect(() => {
    if (autoLanded.current || userTouchedView.current) return
    if (!clustersLoaded) return
    autoLanded.current = true
    if (Object.keys(clusterConfig.entries).length > 0) setViewMode('clusters')
  }, [clustersLoaded, clusterConfig])

  /**
   * Settings save: snapshot the CURRENT grouping, apply the settings
   * (publishes synchronously), recompute areas from the cached platform
   * data, and let the effect below migrate configured policies onto the
   * new groups once `derived` reflects the change.
   */
  const saveSettings = (next: CbmUiSettings) => {
    const groupingChanged =
      next.assetTypeEnabled !== uiSettings.assetTypeEnabled ||
      JSON.stringify(next.areaFilterKeys) !== JSON.stringify(uiSettings.areaFilterKeys)
    if (groupingChanged && Object.keys(clusterConfig.entries).length > 0) {
      pendingMigration.current = {
        derived,
        keys: Object.keys(clusterConfig.entries),
      }
    }
    updateUiSettings(next)
    if (next.areaFilterKeys.join('|') !== uiSettings.areaFilterKeys.join('|')) {
      recomputeAreas()
    }
  }

  // Migration runs once `derived` is the NEW grouping: each configured
  // old key moves to the new group holding (most of) its members.
  useEffect(() => {
    const pending = pendingMigration.current
    if (!pending || pending.derived === derived) return
    pendingMigration.current = null
    const oldByKey = new Map(pending.derived.map((c) => [c.key, c]))
    const moves: { from: string; to: (typeof derived)[number] }[] = []
    const drops: string[] = []
    for (const key of pending.keys) {
      const old = oldByKey.get(key)
      if (!old) continue
      if (derived.some((c) => c.key === key)) continue // key survived
      const members = new Set(old.rows.map((r) => r.devID))
      let best: (typeof derived)[number] | null = null
      let bestOverlap = 0
      for (const candidate of derived) {
        if (candidate.sensor !== old.sensor) continue
        const overlap = candidate.rows.filter((r) => members.has(r.devID)).length
        if (
          overlap > bestOverlap ||
          (overlap === bestOverlap && best && candidate.name.localeCompare(best.name) < 0)
        ) {
          best = candidate
          bestOverlap = overlap
        }
      }
      if (best && bestOverlap > 0) moves.push({ from: key, to: best })
      else drops.push(key)
    }
    const result = migrateClusterEntries(moves, drops)
    if (result.moved + result.merged + result.dropped > 0) {
      toast.show({
        color: 'Notice',
        content: `Cluster grouping changed: ${result.moved} polic${result.moved === 1 ? 'y' : 'ies'} moved${
          result.merged > 0 ? `, ${result.merged} merged` : ''
        }${result.dropped > 0 ? `, ${result.dropped} dropped` : ''}. Platform alerts rebuild on the next sync.`,
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [derived])

  // Cluster sync issues (quota, engine rejects) for the table rows.
  const [clusterIssues, setClusterIssues] = useState(getSyncState().clusterIssues)
  useEffect(
    () => subscribeSyncState((next) => setClusterIssues(next.clusterIssues)),
    [],
  )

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
  // Devices = per-device rows; Clusters = one row per Area+Type+Sensor+limits
  // group, configured as ONE IOsense cluster alert (no per-device fan-out).
  const [viewMode, setViewMode] = useState<'devices' | 'clusters'>('devices')
  // Auto-landing must never fight the user: one explicit toggle wins.
  const userTouchedView = useRef(false)
  const autoLanded = useRef(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  /** Grouping snapshot taken BEFORE a settings change (migration source). */
  const pendingMigration = useRef<{ derived: typeof derived; keys: string[] } | null>(null)
  const [membersCluster, setMembersCluster] = useState<DerivedCluster | null>(null)
  // Cluster multi-select (bulk bar in Cluster view), keyed by group key.
  const [selectedClusters, setSelectedClusters] = useState<Set<string>>(new Set())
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
    () => computeSummary(rows, getEffectiveEntry, filters.sensor),
    [rows, getEffectiveEntry, filters.sensor],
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
      Math.max(
        0,
        ...filtered.map((r) => getEntry(r.devID, filters.sensor).escalations.length),
        ...Object.entries(clusterConfig.entries)
          .filter(([key]) => key.split('|')[2] === filters.sensor)
          .map(([, entry]) => entry.policy.escalations.length),
      ),
    [filtered, getEntry, filters.sensor, clusterConfig],
  )
  const escalationColumns = Math.max(1, configuredLevels, manualColumns)

  // Added blank columns are per-sensor intent; reset when switching sensors.
  useEffect(() => {
    setManualColumns(0)
    // Cluster keys embed the sensor — a stale selection would silently
    // target other groups after a sensor switch.
    setSelectedClusters(new Set())
  }, [filters.sensor])

  /** Selected rows minus cluster-managed ones; skipped count is toasted. */
  const editableSelection = () => {
    const editable = selectedRows.filter(
      (r) => !clusterFor(membership, r.devID, filters.sensor),
    )
    const skipped = selectedRows.length - editable.length
    if (skipped > 0) {
      toast.show({
        color: 'Notice',
        content: `${skipped} device${skipped === 1 ? '' : 's'} managed by clusters ${skipped === 1 ? 'was' : 'were'} skipped — configure them in Cluster view.`,
      })
    }
    return editable
  }

  /** Bulk updates preserve every field not being changed. */
  const bulkSetEnabled = (enabled: boolean) => {
    applyBulk(
      editableSelection().map((r) => ({
        devID: r.devID,
        sensor: filters.sensor,
        entry: { ...getEntry(r.devID, filters.sensor), enabled },
      })),
    )
  }

  const bulkDeleteEscalations = () => {
    applyBulk(
      editableSelection().map((r) => ({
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
      editableSelection().map((r) => ({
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
    setClipboard({ sensor: filters.sensor, mode, entry: getEffectiveEntry(row.devID, filters.sensor) })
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
      editableSelection().map((r) => {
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
    applySlotToDevices(editableSelection(), target, value, channels, severities)
    setBulkEscalationOpen(false)
  }

  // Cluster view: the FILTERED rows' groups for the selected sensor. The
  // sync derives from ALL rows, so a filter here only narrows the view.
  const sensorClusters = useMemo(
    () =>
      viewMode === 'clusters'
        ? derived.filter(
            (c) => c.sensor === filters.sensor && c.rows.some((r) => filtered.includes(r)),
          )
        : [],
    [viewMode, derived, filters.sensor, filtered],
  )

  // ── Cluster bulk selection + actions (mirrors the device bulk bar) ──
  const selectedClusterList = useMemo(
    () => sensorClusters.filter((c) => selectedClusters.has(c.key)),
    [sensorClusters, selectedClusters],
  )
  const clusterPolicyOf = (key: string): SensorAlertEntry =>
    getClusterEntry(key)?.policy ?? { enabled: false, escalations: [] }
  const toggleClusterSelect = (key: string) =>
    setSelectedClusters((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  const toggleAllClusters = () =>
    setSelectedClusters((prev) =>
      prev.size === sensorClusters.length ? new Set() : new Set(sensorClusters.map((c) => c.key)),
    )

  const bulkClusterSetEnabled = (enabled: boolean) =>
    applyClusterBulk(
      selectedClusterList.map((cluster) => ({
        cluster,
        policy: { ...clusterPolicyOf(cluster.key), enabled },
      })),
    )

  const bulkClusterDeleteEscalations = () =>
    applyClusterBulk(
      selectedClusterList.map((cluster) => ({
        cluster,
        policy: { ...clusterPolicyOf(cluster.key), escalations: [] },
      })),
    )

  const bulkClusterDeleteBase = () =>
    applyClusterBulk(
      selectedClusterList.map((cluster) => ({
        cluster,
        policy: patchEntrySlot(clusterPolicyOf(cluster.key), 'base', null),
      })),
    )

  const copyClusterPolicy = (cluster: DerivedCluster) => {
    // Same clipboard as the Device view: a SensorAlertEntry travels both
    // ways (cluster policies never carry thresholdOverride).
    setClipboard({ sensor: filters.sensor, mode: 'full', entry: clusterPolicyOf(cluster.key) })
    toast.show({
      color: 'Positive',
      content: `${CBM_CONFIG.sensors[filters.sensor].label} policy from cluster ${cluster.name} copied — select clusters (or devices), then Paste via ⋯ More in the action bar.`,
    })
  }

  const pasteClusterPolicy = () => {
    if (!clipboard) return
    applyClusterBulk(
      selectedClusterList.map((cluster) => {
        const current = clusterPolicyOf(cluster.key)
        return {
          cluster,
          policy:
            clipboard.mode === 'full'
              ? {
                  enabled: clipboard.entry.enabled,
                  escalations: clipboard.entry.escalations,
                  ...(clipboard.entry.base ? { base: clipboard.entry.base } : {}),
                  ...(clipboard.entry.channels ? { channels: clipboard.entry.channels } : {}),
                  ...(clipboard.entry.severities ? { severities: clipboard.entry.severities } : {}),
                  // A device clipboard may carry a manual limit override —
                  // meaningless on a cluster (limits ARE the group), dropped.
                }
              : {
                  ...current,
                  escalations: clipboard.entry.escalations,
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

  /** Strictest ordering window for a slot across the selected clusters. */
  const bulkClusterSlotBounds = (target: 'base' | number) =>
    boundsFor(
      selectedClusterList.map((c) => clusterPolicyOf(c.key)),
      target,
    )

  const bulkClusterApplySlot = (
    target: 'base' | number,
    value: BaseNotification | EscalationLevel,
    channels?: Record<string, AlertChannel>,
    severities?: Record<string, AlertSeverityScope>,
  ) => {
    applyClusterBulk(
      selectedClusterList.map((cluster) => {
        let policy = patchEntrySlot(clusterPolicyOf(cluster.key), target, value)
        if (channels) policy = { ...policy, channels: { ...policy.channels, ...channels } }
        if (severities) policy = { ...policy, severities: { ...policy.severities, ...severities } }
        return { cluster, policy }
      }),
    )
    setBulkEscalationOpen(false)
  }

  /** Stored cluster policies whose group no longer exists (this sensor). */
  const orphanedKeys = useMemo(
    () =>
      viewMode === 'clusters'
        ? findOrphanedKeys(clusterConfig, derived).filter(
            (key) => key.split('|')[2] === filters.sensor && clusterConfig.entries[key],
          )
        : [],
    [viewMode, clusterConfig, derived, filters.sensor],
  )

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
        onOpenSettings={() => setSettingsOpen(true)}
      />


      <SummaryCards
        summary={summary}
        sensorLabel={CBM_CONFIG.sensors[filters.sensor].label}
        pendingCount={pendingCount + clusterPendingCount}
      />

      <section className="table-card">
        <FilterToolbar
          filters={filters}
          setFilters={setFilters}
          clearFilters={clearFilters}
          areaOptions={areaOptions}
          assetTypeOptions={assetTypeOptions}
          viewMode={viewMode}
          onViewModeChange={(mode) => {
            userTouchedView.current = true
            setViewMode(mode)
          }}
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
            ) : viewMode === 'clusters' ? (
              <ClusterTable
                clusters={sensorClusters}
                selected={selectedClusters}
                onToggleSelect={toggleClusterSelect}
                onToggleAll={toggleAllClusters}
                allSelected={
                  sensorClusters.length > 0 && selectedClusterList.length === sensorClusters.length
                }
                someSelected={selectedClusterList.length > 0}
                orphanedKeys={orphanedKeys}
                contacts={contacts}
                sensorLabel={CBM_CONFIG.sensors[filters.sensor].label}
                unit={CBM_CONFIG.sensors[filters.sensor].defaultUnit}
                escalationColumns={escalationColumns}
                getClusterEntry={getClusterEntry}
                clusterIssues={clusterIssues}
                onToggleCluster={setClusterEnabled}
                onSetBase={setClusterBase}
                onSetEscalation={setClusterEscalation}
                onDeleteEntry={(key) => deleteClusterEntry(key)}
                onOpenMembers={setMembersCluster}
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
                  getAlertEntry={getEffectiveEntry}
                  getDeviceEntry={getEntry}
                  onToggleEnabled={setEnabled}
                  onSetBase={setBase}
                  onSetEscalation={setEscalation}
                  onSetThresholdOverride={setThresholdOverride}
                  onTruncateEscalations={truncateEscalations}
                  onRowClick={(row) => setDrawerDevID(row.devID)}
                  clusterNameFor={clusterNameFor}
                  assetTypeEnabled={uiSettings.assetTypeEnabled}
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
                {viewMode === 'clusters'
                  ? `Showing ${sensorClusters.length} cluster${sensorClusters.length === 1 ? '' : 's'} covering ${sensorClusters.reduce((n, c) => n + c.rows.length, 0)} devices`
                  : `Showing ${sorted.length} of ${rows.length} devices`}
              </p>
            </div>
          </>
        )}
      </section>

      {viewMode === 'devices' ? (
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
      ) : (
        <BulkActionBar
          count={selectedClusterList.length}
          sensorLabel={CBM_CONFIG.sensors[filters.sensor].label}
          noun="cluster"
          clipboard={
            clipboard
              ? {
                  sensorLabel: CBM_CONFIG.sensors[clipboard.sensor].label,
                  mode: clipboard.mode,
                  levels: clipboard.entry.escalations.filter(isConfiguredLevel).length,
                }
              : null
          }
          canCopy={selectedClusterList.length === 1}
          onEnable={() => bulkClusterSetEnabled(true)}
          onDisable={() => bulkClusterSetEnabled(false)}
          onApplyEscalation={() => setBulkEscalationOpen(true)}
          onCopyConfiguration={() =>
            selectedClusterList[0] && copyClusterPolicy(selectedClusterList[0])
          }
          onDeleteEscalation={bulkClusterDeleteEscalations}
          onDeleteBase={bulkClusterDeleteBase}
          onPaste={pasteClusterPolicy}
          onClear={() => setSelectedClusters(new Set())}
        />
      )}

      <ClusterMembersDrawer cluster={membersCluster} onClose={() => setMembersCluster(null)} />

      <DeviceDrawer
        row={drawerRow}
        sensor={filters.sensor}
        contacts={contacts}
        getEntry={getEffectiveEntry}
        onCopy={(mode) => drawerRow && copyRowPolicy(drawerRow, mode)}
        onClose={() => setDrawerDevID(null)}
      />

      <BulkEscalationModal
        isOpen={bulkEscalationOpen}
        count={viewMode === 'clusters' ? selectedClusterList.length : selection.selected.size}
        sensorLabel={CBM_CONFIG.sensors[filters.sensor].label}
        noun={viewMode === 'clusters' ? 'cluster' : 'device'}
        contacts={contacts}
        boundsForSlot={viewMode === 'clusters' ? bulkClusterSlotBounds : bulkSlotBounds}
        onApply={viewMode === 'clusters' ? bulkClusterApplySlot : bulkApplySlot}
        onClose={() => setBulkEscalationOpen(false)}
      />

      <SettingsModal
        isOpen={settingsOpen}
        settings={uiSettings}
        configuredClusterCount={Object.keys(clusterConfig.entries).length}
        onSave={saveSettings}
        onClose={() => setSettingsOpen(false)}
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
