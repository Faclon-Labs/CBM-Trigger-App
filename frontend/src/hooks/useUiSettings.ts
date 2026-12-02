import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  getUiSettingsSnapshot,
  loadUiSettings,
  publishUiSettings,
  saveUiSettings,
  subscribeUiSettings,
  type CbmUiSettings,
} from '../services/uiSettings'
import { notifyUiSettingsLoaded, requestSync } from '../services/triggerSync'
import { saveWithRetry, type AlertSaveState } from './useAlertConfig'

/**
 * Persisted app settings (the gear modal). Reads come from the module
 * snapshot via useSyncExternalStore so every consumer re-renders on a
 * change; saves are immediate-publish + retried persistence. Loading
 * gates the trigger sync (notifyUiSettingsLoaded) because the advanced
 * fields feed settingsFingerprint() and therefore every trigger hash.
 */
export function useUiSettings() {
  const settings = useSyncExternalStore(subscribeUiSettings, getUiSettingsSnapshot)
  const [loaded, setLoaded] = useState(false)
  const [saveState, setSaveState] = useState<AlertSaveState>('idle')
  const saveChain = useRef(Promise.resolve())

  useEffect(() => {
    let cancelled = false
    loadUiSettings()
      .catch(() => {
        // Defaults stand; the gate must still open or sync never runs.
      })
      .finally(() => {
        if (!cancelled) setLoaded(true)
        notifyUiSettingsLoaded()
      })
    return () => {
      cancelled = true
    }
  }, [])

  const update = useCallback((next: CbmUiSettings) => {
    const previous = getUiSettingsSnapshot()
    const fingerprintChanged =
      previous.escalationTiming !== next.escalationTiming ||
      previous.pollIntervalSeconds !== next.pollIntervalSeconds ||
      previous.sanitizeTriggerText !== next.sanitizeTriggerText
    setSaveState('saving')
    // Live immediately — recomputes (areas, grouping) read the snapshot
    // right after update() returns; the doc write trails behind.
    publishUiSettings(next)
    // Chained so rapid saves never land out of order.
    saveChain.current = saveChain.current
      .then(() => saveWithRetry(() => saveUiSettings(next)))
      .then(() => {
        setSaveState('saved')
        // Timing/poll/sanitize changes re-hash every trigger — kick the
        // sync so documents follow the new mapping. Display-only changes
        // reach the engine through cluster migration, not here.
        if (fingerprintChanged) requestSync()
      })
      .catch(() => {
        setSaveState('error')
      })
  }, [])

  return { settings, loaded, saveState, update }
}
