import { useCallback, useEffect, useRef, useState } from 'react'
import type { CbmSensorKey } from '../config/cbm'
import {
  EMPTY_ALERT_CONFIG,
  loadAlertConfig,
  saveAlertConfig,
  type AlertChannel,
  type AlertSeverityScope,
  type BaseNotification,
  type CbmAlertConfig,
  type EscalationLevel,
  type SensorAlertEntry,
  type ThresholdOverride,
} from '../services/alertConfig'
import {
  applyRefUpdates,
  notifyConfigLoaded,
  registerConfigBridge,
  requestSync,
  type TriggerRefUpdate,
} from '../services/triggerSync'

export type AlertSaveState = 'idle' | 'saving' | 'saved' | 'error'

const DEFAULT_ENTRY: SensorAlertEntry = { enabled: false, escalations: [] }
const SAVE_DEBOUNCE_MS = 800

export interface BulkEntry {
  devID: string
  sensor: CbmSensorKey
  entry: SensorAlertEntry
}

/**
 * Alert config state: optimistic local updates, debounced persistence to the
 * platform userConfig document, then trigger-engine sync after each
 * successful save (see services/triggerSync.ts).
 */
export function useAlertConfig() {
  const [config, setConfig] = useState<CbmAlertConfig>(EMPTY_ALERT_CONFIG)
  const [saveState, setSaveState] = useState<AlertSaveState>('idle')
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null)
  // Devices with edits not yet persisted (feeds the "Pending changes" KPI).
  const pendingRef = useRef(new Set<string>())
  const [pendingCount, setPendingCount] = useState(0)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Guards stale save resolutions from clobbering newer saving/pending state.
  const saveGen = useRef(0)
  // Synchronous source of truth — EVERY writer assigns it before setConfig;
  // React state is a render mirror (no render-time write-back, it could
  // regress latest between a synchronous write and its state flush).
  const latest = useRef(config)

  useEffect(() => {
    let cancelled = false
    loadAlertConfig()
      .then((loaded) => {
        if (!cancelled) {
          latest.current = loaded
          setConfig(loaded)
          // Gate for load-time pending-drift detection (StrictMode-safe).
          notifyConfigLoaded()
        }
      })
      .catch(() => {
        if (!cancelled) setSaveState('error')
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
      saveAlertConfig(latest.current)
        .then(() => {
          if (gen === saveGen.current) {
            setSaveState('saved')
            setLastSavedAt(Date.now())
            pendingRef.current.clear()
            setPendingCount(0)
          }
          // Sync reads latest.current itself, so even a superseded save may
          // kick it — the scheduler coalesces runs.
          requestSync()
        })
        .catch(() => {
          if (gen === saveGen.current) setSaveState('error')
        })
    }, SAVE_DEBOUNCE_MS)
  }, [])

  /**
   * Trigger-sync write-back: merge new/removed trigger refs into the LIVE
   * config, then persist quietly (no pending churn, no sync re-kick). When a
   * user save is already debouncing, the refs simply ride along with it.
   * All writers mutate latest.current synchronously (React state is a
   * mirror), so the merge can never race a pending render.
   */
  // Serializes quiet ref-persistence saves: bulk syncs flush ids every few
  // ops, and overlapping userConfig PUTs could land out of order.
  const quietSaveChain = useRef(Promise.resolve())

  const applyTriggerRefs = useCallback((updates: TriggerRefUpdate[]): Promise<void> => {
    if (updates.length === 0) return Promise.resolve()
    const merged = applyRefUpdates(latest.current, updates)
    latest.current = merged
    setConfig(merged)
    // Chained + reading latest at execution time: saves never overlap and
    // consecutive flushes coalesce into the newest state. Failure is
    // tolerable: refs stay in memory and persist on the next user save.
    // The promise is returned so the sync can WAIT for a created id to be
    // durable before it issues the next engine write.
    quietSaveChain.current = quietSaveChain.current
      .then(() => saveAlertConfig(latest.current))
      .catch(() => {})
    return quietSaveChain.current
  }, [])

  useEffect(() => {
    registerConfigBridge({
      getLatestConfig: () => latest.current,
      applyTriggerRefs,
    })
  }, [applyTriggerRefs])

  const markPending = useCallback((devIDs: Iterable<string>) => {
    for (const id of devIDs) pendingRef.current.add(id)
    setPendingCount(pendingRef.current.size)
  }, [])

  const update = useCallback(
    (mutate: (draft: CbmAlertConfig) => void) => {
      // Drafts derive from latest.current synchronously (not from React
      // state in an updater) so edits and trigger-ref merges are totally
      // ordered. Spread-carry: `triggers` must survive policy edits —
      // only `devices` is rebuilt here.
      const draft: CbmAlertConfig = {
        ...latest.current,
        version: 1,
        devices: { ...latest.current.devices },
      }
      mutate(draft)
      latest.current = draft
      setConfig(draft)
      scheduleSave()
    },
    [scheduleSave],
  )

  const getEntry = useCallback(
    (devID: string, sensor: CbmSensorKey): SensorAlertEntry =>
      config.devices[devID]?.[sensor] ?? DEFAULT_ENTRY,
    [config],
  )

  const setEntry = useCallback(
    (devID: string, sensor: CbmSensorKey, entry: SensorAlertEntry) => {
      markPending([devID])
      update((draft) => {
        draft.devices[devID] = {
          ...draft.devices[devID],
          [sensor]: { ...entry, lastModified: { at: new Date().toISOString() } },
        }
      })
    },
    [update, markPending],
  )

  /** Manual limit override; null clears back to auto (device metadata). */
  const setThresholdOverride = useCallback(
    (devID: string, sensor: CbmSensorKey, override: ThresholdOverride | null) => {
      const current = latest.current.devices[devID]?.[sensor] ?? DEFAULT_ENTRY
      const entry: SensorAlertEntry = { ...current }
      if (override && (override.warning != null || override.critical != null)) {
        entry.thresholdOverride = override
      } else {
        delete entry.thresholdOverride
      }
      setEntry(devID, sensor, entry)
    },
    [setEntry],
  )

  const setEnabled = useCallback(
    (devID: string, sensor: CbmSensorKey, enabled: boolean) => {
      const current = latest.current.devices[devID]?.[sensor] ?? DEFAULT_ENTRY
      setEntry(devID, sensor, { ...current, enabled })
    },
    [setEntry],
  )

  /** Base notification (recipients + occurrence value); null removes it. */
  const setBase = useCallback(
    (
      devID: string,
      sensor: CbmSensorKey,
      base: BaseNotification | null,
      channels?: Record<string, AlertChannel>,
      severities?: Record<string, AlertSeverityScope>,
    ) => {
      const current = latest.current.devices[devID]?.[sensor] ?? DEFAULT_ENTRY
      const entry: SensorAlertEntry = { ...current }
      if (channels) entry.channels = channels
      if (severities) entry.severities = severities
      if (base && base.recipients.length > 0) {
        entry.base = base
      } else {
        // Removing the base removes the whole alert: the engine deletes the
        // trigger (escalation matrix included), so the levels must not
        // linger in the app config either, and the status flips to disabled
        // — there is no trigger left for "enabled" to describe.
        delete entry.base
        entry.escalations = []
        entry.enabled = false
      }
      setEntry(devID, sensor, entry)
    },
    [setEntry],
  )

  /** Set (or remove, with null) one escalation level, compacting the list. */
  const setEscalation = useCallback(
    (
      devID: string,
      sensor: CbmSensorKey,
      level: number,
      escalation: EscalationLevel | null,
      channels?: Record<string, AlertChannel>,
      severities?: Record<string, AlertSeverityScope>,
    ) => {
      const current = latest.current.devices[devID]?.[sensor] ?? DEFAULT_ENTRY
      const escalations = [...current.escalations]
      if (escalation === null) {
        escalations.splice(level, 1)
      } else {
        while (escalations.length < level) {
          escalations.push({ occValue: 0, time: 0, timeFormat: 'minute', recipients: [] })
        }
        escalations[level] = escalation
      }
      setEntry(devID, sensor, {
        ...current,
        escalations,
        ...(channels ? { channels } : {}),
        ...(severities ? { severities } : {}),
      })
    },
    [setEntry],
  )

  /** Cut every device's escalation chain for a sensor down to keepLevels. */
  const truncateEscalations = useCallback(
    (sensor: CbmSensorKey, keepLevels: number) => {
      markPending(Object.keys(latest.current.devices))
      update((draft) => {
        for (const [devID, sensors] of Object.entries(draft.devices)) {
          const entry = sensors[sensor]
          if (entry && entry.escalations.length > keepLevels) {
            draft.devices[devID] = {
              ...sensors,
              [sensor]: {
                ...entry,
                escalations: entry.escalations.slice(0, keepLevels),
                lastModified: { at: new Date().toISOString() },
              },
            }
          }
        }
      })
    },
    [update, markPending],
  )

  const applyBulk = useCallback(
    (entries: BulkEntry[]) => {
      markPending(entries.map((e) => e.devID))
      update((draft) => {
        const at = new Date().toISOString()
        for (const { devID, sensor, entry } of entries) {
          draft.devices[devID] = {
            ...draft.devices[devID],
            [sensor]: { ...entry, lastModified: { at } },
          }
        }
      })
    },
    [update, markPending],
  )


  return {
    config,
    saveState,
    lastSavedAt,
    pendingCount,
    retrySync: requestSync,
    getEntry,
    setEnabled,
    setBase,
    setEscalation,
    setThresholdOverride,
    truncateEscalations,
    applyBulk,
  }
}
