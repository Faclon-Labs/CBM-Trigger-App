import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { CbmSensorKey } from '../config/cbm'
import type {
  AlertChannel,
  AlertSeverityScope,
  BaseNotification,
  EscalationLevel,
  SensorAlertEntry,
} from '../services/alertConfig'
import {
  applyClusterRefUpdates,
  buildMembership,
  deriveClusters,
  loadClusterConfig,
  saveClusterConfig,
  shortNameFrom,
  EMPTY_CLUSTER_CONFIG,
  type CbmClusterConfig,
  type ClusterEntry,
  type ClusterMembership,
  type ClusterRefUpdate,
  type DerivedCluster,
} from '../services/clusterConfig'
import type { DeviceInventoryRow } from '../services/cbmParser'
import {
  notifyClustersLoaded,
  registerClusterBridge,
  requestSync,
} from '../services/triggerSync'
import { saveWithRetry, type AlertSaveState } from './useAlertConfig'
import { getUiSettingsSnapshot, subscribeUiSettings } from '../services/uiSettings'

const SAVE_DEBOUNCE_MS = 800

const DEFAULT_POLICY: SensorAlertEntry = { enabled: false, escalations: [] }

/**
 * Cluster config state — the cluster twin of useAlertConfig: optimistic
 * local updates on latest.current, debounced persistence to the
 * AISDK_CBM_CLUSTERS document, trigger-engine sync after each successful
 * save, and quiet chained ref-saves for the sync's write-backs.
 *
 * Clusters themselves are DERIVED (rows × policies × limits); this hook
 * owns only what the user configured per group key.
 */
export function useClusterConfig(
  rows: DeviceInventoryRow[],
  getDeviceEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry,
) {
  const [clusterConfig, setClusterConfig] = useState<CbmClusterConfig>(EMPTY_CLUSTER_CONFIG)
  const [clustersLoaded, setClustersLoaded] = useState(false)
  const [saveState, setSaveState] = useState<AlertSaveState>('idle')
  const pendingRef = useRef(new Set<string>())
  const [pendingCount, setPendingCount] = useState(0)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const saveGen = useRef(0)
  // Synchronous source of truth — see useAlertConfig for the full rationale.
  const latest = useRef(clusterConfig)

  useEffect(() => {
    let cancelled = false
    loadClusterConfig()
      .then((loaded) => {
        if (!cancelled) {
          latest.current = loaded
          setClusterConfig(loaded)
          setClustersLoaded(true)
          notifyClustersLoaded()
        }
      })
      .catch(() => {
        if (!cancelled) {
          setSaveState('error')
          setClustersLoaded(true)
          // The sync gate must still open, or pending detection never runs.
          notifyClustersLoaded()
        }
      })
    return () => {
      cancelled = true
    }
  }, [])

  const scheduleSave = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current)
    setSaveState('saving')
    const gen = ++saveGen.current
    saveTimer.current = setTimeout(() => {
      saveTimer.current = null
      saveClusterConfig(latest.current)
        .then(() => {
          if (gen === saveGen.current) {
            setSaveState('saved')
            pendingRef.current.clear()
            setPendingCount(0)
          }
          requestSync()
        })
        .catch(() => {
          if (gen === saveGen.current) setSaveState('error')
        })
    }, SAVE_DEBOUNCE_MS)
  }, [])

  // Quiet ref-persistence (sync write-backs): chained, latest-at-execution,
  // rejecting when the save cannot land — the sync halts on that.
  const quietSaveChain = useRef(Promise.resolve())
  const queuedSave = useRef<Promise<void> | null>(null)
  const publishTimer = useRef<number | null>(null)
  const schedulePublish = useCallback(() => {
    if (publishTimer.current != null) return
    publishTimer.current = window.setTimeout(() => {
      publishTimer.current = null
      setClusterConfig(latest.current)
    }, 250)
  }, [])
  useEffect(
    () => () => {
      if (publishTimer.current != null) window.clearTimeout(publishTimer.current)
    },
    [],
  )

  const applyClusterRefs = useCallback(
    (updates: ClusterRefUpdate[], options?: { persist?: boolean }): Promise<void> => {
      if (updates.length > 0) {
        latest.current = applyClusterRefUpdates(latest.current, updates)
        schedulePublish()
      }
      if (options?.persist === false) return Promise.resolve()
      if (updates.length === 0 && !options?.persist) return Promise.resolve()
      if (queuedSave.current) return queuedSave.current
      const attempt: Promise<void> = quietSaveChain.current.then(() => {
        if (queuedSave.current === attempt) queuedSave.current = null
        return saveWithRetry(() => saveClusterConfig(latest.current))
      })
      queuedSave.current = attempt
      quietSaveChain.current = attempt.catch(() => {})
      attempt.catch(() => setSaveState('error'))
      return attempt
    },
    [schedulePublish],
  )

  useEffect(() => {
    registerClusterBridge({
      getLatestClusters: () => latest.current,
      applyClusterRefs,
    })
  }, [applyClusterRefs])

  const update = useCallback(
    (key: string, mutate: (draft: CbmClusterConfig) => void) => {
      const draft: CbmClusterConfig = {
        ...latest.current,
        version: 1,
        entries: { ...latest.current.entries },
      }
      mutate(draft)
      latest.current = draft
      setClusterConfig(draft)
      pendingRef.current.add(key)
      setPendingCount(pendingRef.current.size)
      scheduleSave()
    },
    [scheduleSave],
  )

  // Grouping reads the ui-settings snapshot (asset type, area keys) —
  // subscribing here re-derives the clusters the moment settings change.
  const uiSettings = useSyncExternalStore(subscribeUiSettings, getUiSettingsSnapshot)

  /** Derived clusters for the CURRENT rows/policies — all sensors. */
  const derived: DerivedCluster[] = useMemo(
    () => deriveClusters(rows, getDeviceEntry),
    [rows, getDeviceEntry, uiSettings],
  )

  /** devID → sensor → owning CONFIGURED cluster key. */
  const membership: ClusterMembership = useMemo(
    () => buildMembership(derived, clusterConfig),
    [derived, clusterConfig],
  )

  const getClusterEntry = useCallback(
    (key: string): ClusterEntry | null => clusterConfig.entries[key] ?? null,
    [clusterConfig],
  )

  /** The entry, seeding a fresh one (stored shortName) on first touch. */
  const entryDraft = useCallback((draft: CbmClusterConfig, cluster: DerivedCluster): ClusterEntry => {
    const current = draft.entries[cluster.key]
    if (current) return { ...current, policy: { ...current.policy } }
    return { policy: { ...DEFAULT_POLICY }, shortName: shortNameFrom(cluster) }
  }, [])

  const putEntry = useCallback(
    (cluster: DerivedCluster, mutatePolicy: (policy: SensorAlertEntry) => SensorAlertEntry) => {
      update(cluster.key, (draft) => {
        const entry = entryDraft(draft, cluster)
        draft.entries[cluster.key] = {
          ...entry,
          policy: mutatePolicy(entry.policy),
          lastModified: { at: new Date().toISOString() },
        }
      })
    },
    [update, entryDraft],
  )

  const setClusterEnabled = useCallback(
    (cluster: DerivedCluster, enabled: boolean) => {
      putEntry(cluster, (policy) => ({ ...policy, enabled }))
    },
    [putEntry],
  )

  /** Bulk entry: one cluster's whole replacement policy (bulk bar). */
  const applyClusterBulk = useCallback(
    (items: { cluster: DerivedCluster; policy: SensorAlertEntry }[]) => {
      if (items.length === 0) return
      // One draft + one debounced save for the whole batch, like
      // useAlertConfig.applyBulk — per-item update() calls would stack
      // saves and mark pending one by one.
      const draft: CbmClusterConfig = {
        ...latest.current,
        version: 1,
        entries: { ...latest.current.entries },
      }
      const at = new Date().toISOString()
      for (const { cluster, policy } of items) {
        const entry = entryDraft(draft, cluster)
        draft.entries[cluster.key] = { ...entry, policy, lastModified: { at } }
        pendingRef.current.add(cluster.key)
      }
      latest.current = draft
      setClusterConfig(draft)
      setPendingCount(pendingRef.current.size)
      scheduleSave()
    },
    [entryDraft, scheduleSave],
  )

  /** Base notification; null removes it (and with it the whole alert). */
  const setClusterBase = useCallback(
    (
      cluster: DerivedCluster,
      base: BaseNotification | null,
      channels?: Record<string, AlertChannel>,
      severities?: Record<string, AlertSeverityScope>,
    ) => {
      putEntry(cluster, (policy) => {
        const next: SensorAlertEntry = { ...policy }
        if (channels) next.channels = channels
        if (severities) next.severities = severities
        if (base && base.recipients.length > 0) {
          next.base = base
        } else {
          // Same rule as the device editor: no base, no alert — levels and
          // the enabled flag go with it.
          delete next.base
          next.escalations = []
          next.enabled = false
        }
        return next
      })
    },
    [putEntry],
  )

  /** Set (or remove, with null) one escalation level, compacting the list. */
  const setClusterEscalation = useCallback(
    (
      cluster: DerivedCluster,
      level: number,
      escalation: EscalationLevel | null,
      channels?: Record<string, AlertChannel>,
      severities?: Record<string, AlertSeverityScope>,
    ) => {
      putEntry(cluster, (policy) => {
        const escalations = [...policy.escalations]
        if (escalation === null) {
          escalations.splice(level, 1)
        } else {
          while (escalations.length < level) {
            escalations.push({ occValue: 0, time: 0, timeFormat: 'minute', recipients: [] })
          }
          escalations[level] = escalation
        }
        return {
          ...policy,
          escalations,
          ...(channels ? { channels } : {}),
          ...(severities ? { severities } : {}),
        }
      })
    },
    [putEntry],
  )

  /**
   * Settings migration: move configured policies from their OLD group keys
   * to the groups the NEW settings derive. The old entries are removed in
   * the same batch, so the sync tears down their platform objects
   * (policy-removed path) and creates fresh ones under the new keys —
   * refs are never renamed because platform names/markers embed the old
   * key. When two old entries land on one new key (Electrical+Mechanical
   * merging), the alphabetically-first old key's policy wins.
   * Returns what happened for the caller's toast.
   */
  const migrateClusterEntries = useCallback(
    (
      moves: { from: string; to: DerivedCluster }[],
      drops: string[],
    ): { moved: number; merged: number; dropped: number } => {
      if (moves.length === 0 && drops.length === 0) return { moved: 0, merged: 0, dropped: 0 }
      const draft: CbmClusterConfig = {
        ...latest.current,
        version: 1,
        entries: { ...latest.current.entries },
      }
      const at = new Date().toISOString()
      let moved = 0
      let merged = 0
      const claimed = new Set<string>()
      for (const { from, to } of [...moves].sort((a, b) => a.from.localeCompare(b.from))) {
        const entry = draft.entries[from]
        if (!entry) continue
        delete draft.entries[from]
        pendingRef.current.add(from)
        if (claimed.has(to.key) || draft.entries[to.key]) {
          merged++
          continue
        }
        claimed.add(to.key)
        draft.entries[to.key] = {
          policy: entry.policy,
          shortName: shortNameFrom(to),
          lastModified: { at },
        }
        pendingRef.current.add(to.key)
        moved++
      }
      let dropped = 0
      for (const key of drops) {
        if (draft.entries[key]) {
          delete draft.entries[key]
          pendingRef.current.add(key)
          dropped++
        }
      }
      latest.current = draft
      setClusterConfig(draft)
      setPendingCount(pendingRef.current.size)
      scheduleSave()
      return { moved, merged, dropped }
    },
    [scheduleSave],
  )

  /** Remove a cluster's policy — the sync then deletes its platform objects. */
  const deleteClusterEntry = useCallback(
    (key: string) => {
      update(key, (draft) => {
        delete draft.entries[key]
      })
    },
    [update],
  )

  return {
    clusterConfig,
    clustersLoaded,
    clusterSaveState: saveState,
    clusterPendingCount: pendingCount,
    derived,
    membership,
    getClusterEntry,
    setClusterEnabled,
    setClusterBase,
    setClusterEscalation,
    applyClusterBulk,
    migrateClusterEntries,
    deleteClusterEntry,
  }
}
