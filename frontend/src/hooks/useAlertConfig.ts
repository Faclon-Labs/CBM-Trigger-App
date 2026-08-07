import { useCallback, useEffect, useRef, useState } from 'react'
import type { CbmSensorKey } from '../config/cbm'
import {
  EMPTY_ALERT_CONFIG,
  loadAlertConfig,
  saveAlertConfig,
  type CbmAlertConfig,
  type EscalationLevel,
  type SensorAlertEntry,
  type ThresholdOverride,
} from '../services/alertConfig'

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
 * platform userConfig document.
 */
export function useAlertConfig() {
  const [config, setConfig] = useState<CbmAlertConfig>(EMPTY_ALERT_CONFIG)
  const [saveState, setSaveState] = useState<AlertSaveState>('idle')
  const [lastSavedAt, setLastSavedAt] = useState<number | null>(null)
  // Devices with edits not yet persisted (feeds the "Pending changes" KPI).
  const pendingRef = useRef(new Set<string>())
  const [pendingCount, setPendingCount] = useState(0)
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const latest = useRef(config)
  latest.current = config

  useEffect(() => {
    let cancelled = false
    loadAlertConfig()
      .then((loaded) => {
        if (!cancelled) setConfig(loaded)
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
    saveTimer.current = setTimeout(() => {
      saveAlertConfig(latest.current)
        .then(() => {
          setSaveState('saved')
          setLastSavedAt(Date.now())
          pendingRef.current.clear()
          setPendingCount(0)
        })
        .catch(() => setSaveState('error'))
    }, SAVE_DEBOUNCE_MS)
  }, [])

  const markPending = useCallback((devIDs: Iterable<string>) => {
    for (const id of devIDs) pendingRef.current.add(id)
    setPendingCount(pendingRef.current.size)
  }, [])

  const update = useCallback(
    (mutate: (draft: CbmAlertConfig) => void) => {
      setConfig((current) => {
        const draft: CbmAlertConfig = {
          version: 1,
          devices: { ...current.devices },
        }
        mutate(draft)
        latest.current = draft
        return draft
      })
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

  /** Set (or remove, with null) one escalation level, compacting the list. */
  const setEscalation = useCallback(
    (devID: string, sensor: CbmSensorKey, level: number, escalation: EscalationLevel | null) => {
      const current = latest.current.devices[devID]?.[sensor] ?? DEFAULT_ENTRY
      const escalations = [...current.escalations]
      if (escalation === null) {
        escalations.splice(level, 1)
      } else {
        while (escalations.length < level) {
          escalations.push({ afterMinutes: 0, recipients: [] })
        }
        escalations[level] = escalation
      }
      setEntry(devID, sensor, { ...current, escalations })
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
    getEntry,
    setEnabled,
    setEscalation,
    setThresholdOverride,
    truncateEscalations,
    applyBulk,
  }
}
