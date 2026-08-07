import { api, ApiError } from './iosense/api'
import type { CbmSensorKey } from '../config/cbm'

/**
 * Alert configuration (Status + Escalations), persisted on the platform via
 * the account userConfig endpoints (configType AISDK) so it survives reloads
 * and is not tied to this browser. Stored under config.cbmAlerts, merging
 * with whatever else lives in the AISDK config document.
 *
 * functionIDs: getUserConfigByType, addUserConfig, updateUserConfig.
 */
export interface EscalationLevel {
  /** Breach must persist longer than this many minutes. */
  afterMinutes: number
  recipients: string[]
}

export interface ThresholdOverride {
  warning?: number
  critical?: number
}

export interface SensorAlertEntry {
  /** enabled → alerts fire on breach; disabled → frozen. */
  enabled: boolean
  escalations: EscalationLevel[]
  /**
   * Manual limits entered in-app; effective limit = override ?? device
   * metadata. Displayed with a dashed box to mark the manual source.
   */
  thresholdOverride?: ThresholdOverride
  /** Stamped on every edit through this app (audit display). */
  lastModified?: { at: string }
}

export interface CbmAlertConfig {
  version: 1
  devices: Record<string, Partial<Record<CbmSensorKey, SensorAlertEntry>>>
}

export const EMPTY_ALERT_CONFIG: CbmAlertConfig = { version: 1, devices: {} }

const CONFIG_TYPE = 'AISDK'
const CONFIG_TITLE = 'CBM Alert Management'

interface UserConfigDoc {
  _id: string
  configType: string
  title?: string
  description?: string
  config?: Record<string, unknown> & { cbmAlerts?: CbmAlertConfig }
}

interface GetByTypeResponse {
  success: boolean
  // Observed as a single doc; tolerate a list shape too.
  data?: UserConfigDoc | UserConfigDoc[] | null
}

interface WriteResponse {
  success: boolean
  data?: UserConfigDoc
}

/** The AISDK doc is shared with other apps — keep the rest of it intact. */
let docId: string | null = null
let docConfig: Record<string, unknown> = {}

/**
 * The stored doc is external JSON — normalize it so no shape (missing
 * escalations array, non-string recipients, junk numbers) can reach the
 * render path. Unknown device/sensor keys pass through harmlessly.
 */
function sanitizeAlertConfig(stored: unknown): CbmAlertConfig | null {
  if (stored == null || typeof stored !== 'object') return null
  const devices = (stored as { devices?: unknown }).devices
  if (devices == null || typeof devices !== 'object') return null

  const clean: CbmAlertConfig = { version: 1, devices: {} }
  for (const [devID, sensors] of Object.entries(devices as Record<string, unknown>)) {
    if (sensors == null || typeof sensors !== 'object') continue
    const cleanSensors: CbmAlertConfig['devices'][string] = {}
    for (const [sensor, entry] of Object.entries(sensors as Record<string, unknown>)) {
      if (entry == null || typeof entry !== 'object') continue
      const rawEscalations = (entry as { escalations?: unknown }).escalations
      const escalations: EscalationLevel[] = (Array.isArray(rawEscalations) ? rawEscalations : [])
        .filter((e): e is Record<string, unknown> => e != null && typeof e === 'object')
        .map((e) => {
          const minutes = Number(e.afterMinutes)
          return {
            afterMinutes: Number.isFinite(minutes) && minutes > 0 ? minutes : 0,
            recipients: (Array.isArray(e.recipients) ? e.recipients : []).filter(
              (r): r is string => typeof r === 'string' && r.length > 0,
            ),
          }
        })
      const rawOverride = (entry as { thresholdOverride?: unknown }).thresholdOverride
      let thresholdOverride: ThresholdOverride | undefined
      if (rawOverride != null && typeof rawOverride === 'object') {
        const warning = Number((rawOverride as { warning?: unknown }).warning)
        const critical = Number((rawOverride as { critical?: unknown }).critical)
        const clean: ThresholdOverride = {}
        if (Number.isFinite(warning)) clean.warning = warning
        if (Number.isFinite(critical)) clean.critical = critical
        if (clean.warning != null || clean.critical != null) thresholdOverride = clean
      }
      const rawModified = (entry as { lastModified?: unknown }).lastModified
      const modifiedAt =
        rawModified != null &&
        typeof rawModified === 'object' &&
        typeof (rawModified as { at?: unknown }).at === 'string'
          ? { at: (rawModified as { at: string }).at }
          : undefined
      cleanSensors[sensor as CbmSensorKey] = {
        enabled: Boolean((entry as { enabled?: unknown }).enabled),
        escalations,
        ...(thresholdOverride ? { thresholdOverride } : {}),
        ...(modifiedAt ? { lastModified: modifiedAt } : {}),
      }
    }
    clean.devices[devID] = cleanSensors
  }
  return clean
}

export async function loadAlertConfig(): Promise<CbmAlertConfig> {
  try {
    const response = await api.get<GetByTypeResponse>(
      `/account/processFlow/byType/${CONFIG_TYPE}`,
    )
    const docs = Array.isArray(response.data) ? response.data : [response.data]
    const doc =
      docs.find((d) => d?._id && d.configType === CONFIG_TYPE) ?? docs.find((d) => d?._id)
    if (response.success && doc?._id) {
      docId = doc._id
      docConfig = { ...(doc.config ?? {}) }
      const stored = sanitizeAlertConfig(doc.config?.cbmAlerts)
      if (stored) return stored
    }
    return EMPTY_ALERT_CONFIG
  } catch (cause) {
    // No config document yet is a normal first-run state, not an error.
    if (cause instanceof ApiError && (cause.status === 404 || cause.status === 400)) {
      return EMPTY_ALERT_CONFIG
    }
    throw cause
  }
}

export async function saveAlertConfig(cbmAlerts: CbmAlertConfig): Promise<void> {
  docConfig = { ...docConfig, cbmAlerts }
  if (docId) {
    const response = await api.put<WriteResponse>(`/account/userConfig/${docId}`, {
      configType: CONFIG_TYPE,
      config: docConfig,
    })
    if (!response.success) {
      throw new Error('updateUserConfig returned success: false')
    }
    return
  }
  const response = await api.post<WriteResponse>('/account/userConfig', {
    configType: CONFIG_TYPE,
    title: CONFIG_TITLE,
    description: 'Alert status and escalation configuration for CBM devices',
    config: docConfig,
  })
  if (!response.success) {
    throw new Error('addUserConfig returned success: false')
  }
  docId = response.data?._id ?? null
}
