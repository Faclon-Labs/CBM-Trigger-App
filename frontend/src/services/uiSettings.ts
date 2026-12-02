import { api, ApiError } from './iosense/api'
import { packBlob, unpackBlob } from './alertConfig'
import { setAppSettings, type AppSettings } from './appSettings'

/**
 * Persisted app settings (the gear beside Bulk Upload) — own userConfig
 * document, same pattern as the clusters doc. Two kinds of fields:
 *
 *  - Display: `assetTypeEnabled` (OFF hides the Electrical/Mechanical
 *    dimension app-wide, clusters included) and `areaFilterKeys` (ordered
 *    master-asset "Filter N" keys composed into the Area label,
 *    "SBU2" + "TG Area" → "SBU2 TG Area"; [] = auto single-key detection,
 *    today's behaviour).
 *  - Advanced: the engine-facing values appSettings.ts holds in memory
 *    (escalation timing, poll rate, text sanitizing). These feed
 *    settingsFingerprint() and therefore EVERY trigger hash, so loading
 *    them must complete before the first sync/pending detection —
 *    triggerSync gates on notifyUiSettingsLoaded().
 *
 * Both display fields are part of the cluster GROUP KEY: changing them
 * migrates cluster policies (see SettingsModal's migration step).
 */
export interface CbmUiSettings {
  version: 1
  assetTypeEnabled: boolean
  areaFilterKeys: string[]
  escalationTiming: AppSettings['escalationTiming']
  pollIntervalSeconds: number
  sanitizeTriggerText: boolean
}

export const DEFAULT_UI_SETTINGS: CbmUiSettings = {
  version: 1,
  assetTypeEnabled: true,
  areaFilterKeys: [],
  escalationTiming: 'baseRepeats',
  pollIntervalSeconds: 10,
  sanitizeTriggerText: true,
}

/** The selectable area composition keys, in their fixed compose order. */
export const AREA_FILTER_KEY_OPTIONS = ['Filter 1', 'Filter 2', 'Filter 3'] as const

const SETTINGS_CONFIG_TYPE = 'AISDK_CBM_SETTINGS'
const SETTINGS_CONFIG_TITLE = 'CBM App Settings'

interface UserConfigDoc {
  _id: string
  configType: string
  config?: Record<string, unknown>
}

interface GetByTypeResponse {
  success: boolean
  data?: UserConfigDoc | UserConfigDoc[] | null
}

interface WriteResponse {
  success: boolean
  data?: UserConfigDoc
}

let settingsDocId: string | null = null

// ---------------------------------------------------------------------------
// Snapshot + subscription (non-hook consumers read the snapshot; the hook
// subscribes so React re-renders on change).

let snapshot: CbmUiSettings = DEFAULT_UI_SETTINGS
const listeners = new Set<() => void>()

export function getUiSettingsSnapshot(): CbmUiSettings {
  return snapshot
}

export function subscribeUiSettings(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Fields mirrored into appSettings (they feed settingsFingerprint). */
function hydrateAppSettings(settings: CbmUiSettings): void {
  setAppSettings({
    escalationTiming: settings.escalationTiming,
    pollIntervalSeconds: settings.pollIntervalSeconds,
    sanitizeTriggerText: settings.sanitizeTriggerText,
  })
}

function publish(next: CbmUiSettings): void {
  snapshot = next
  hydrateAppSettings(next)
  for (const listener of listeners) listener()
}

const isMissing = (cause: unknown) =>
  cause instanceof ApiError && (cause.status === 404 || cause.status === 400)

/** External JSON → clean settings; junk loads as the defaults. */
export function sanitizeUiSettings(stored: unknown): CbmUiSettings {
  const clean = { ...DEFAULT_UI_SETTINGS }
  if (stored == null || typeof stored !== 'object') return clean
  const raw = stored as Record<string, unknown>
  if (typeof raw.assetTypeEnabled === 'boolean') clean.assetTypeEnabled = raw.assetTypeEnabled
  if (Array.isArray(raw.areaFilterKeys)) {
    // Keep only known keys, in the fixed compose order (1 → 2 → 3).
    clean.areaFilterKeys = AREA_FILTER_KEY_OPTIONS.filter((key) =>
      (raw.areaFilterKeys as unknown[]).includes(key),
    )
  }
  if (raw.escalationTiming === 'pollOccurrences' || raw.escalationTiming === 'baseRepeats') {
    clean.escalationTiming = raw.escalationTiming
  }
  const poll = Number(raw.pollIntervalSeconds)
  if (Number.isFinite(poll) && poll > 0) clean.pollIntervalSeconds = poll
  if (typeof raw.sanitizeTriggerText === 'boolean') {
    clean.sanitizeTriggerText = raw.sanitizeTriggerText
  }
  return clean
}

export async function loadUiSettings(): Promise<CbmUiSettings> {
  try {
    const response = await api.get<GetByTypeResponse>(
      `/account/processFlow/byType/${SETTINGS_CONFIG_TYPE}`,
    )
    const docs = Array.isArray(response.data) ? response.data : [response.data]
    // Exact type match only — byType can echo other documents.
    const doc = docs.find((d) => d?._id && d.configType === SETTINGS_CONFIG_TYPE)
    if (response.success && doc?._id) {
      settingsDocId = doc._id
      const settings = sanitizeUiSettings(
        await unpackBlob((doc.config as { cbmSettings?: unknown } | undefined)?.cbmSettings),
      )
      publish(settings)
      return settings
    }
  } catch (cause) {
    if (!isMissing(cause)) throw cause
  }
  settingsDocId = null
  publish(DEFAULT_UI_SETTINGS)
  return DEFAULT_UI_SETTINGS
}

/** Make the chosen settings live IMMEDIATELY (snapshot + appSettings +
 *  subscribers) — persistence follows asynchronously. */
export function publishUiSettings(settings: CbmUiSettings): void {
  publish(settings)
}

export async function saveUiSettings(settings: CbmUiSettings): Promise<void> {
  // Publish first: the UI and the sync must see what the user chose even
  // while the save is in flight (the hook retries failures).
  publish(settings)
  const cbmSettings = await packBlob(settings)
  if (settingsDocId) {
    const response = await api.put<WriteResponse>(`/account/userConfig/${settingsDocId}`, {
      configType: SETTINGS_CONFIG_TYPE,
      config: { cbmSettings },
    })
    if (!response.success) throw new Error('updateUserConfig (settings) returned success: false')
    return
  }
  const response = await api.post<WriteResponse>('/account/userConfig', {
    configType: SETTINGS_CONFIG_TYPE,
    title: SETTINGS_CONFIG_TITLE,
    description: 'Display and alert-engine settings for the CBM Trigger app',
    config: { cbmSettings },
  })
  if (!response.success) throw new Error('addUserConfig (settings) returned success: false')
  settingsDocId = response.data?._id ?? null
}
