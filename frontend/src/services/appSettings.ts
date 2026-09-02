/**
 * Account-level settings that shape every trigger payload. The defaults are
 * the current behaviour; a settings panel will expose them later and this
 * module is the single seam it writes to. Because any change alters every
 * payload, `settingsFingerprint()` is folded into the sync hash so that
 * flipping a value re-syncs all live triggers.
 */

/**
 * How an escalation level's `condition.occValue` is computed.
 *
 * - `baseRepeats` (default): the engine counts repeats of the BASE trigger,
 *   so the value is escalationDuration / baseDuration and must be a whole
 *   number.
 * - `pollOccurrences`: datapoints in breach — duration / poll rate,
 *   independent of the base.
 */
export type EscalationTimingMode = 'baseRepeats' | 'pollOccurrences'

export interface AppSettings {
  escalationTiming: EscalationTimingMode
  /** Datapoint interval in seconds (10 or 30 in practice). */
  pollIntervalSeconds: number
  /**
   * Make outgoing trigger text engine-safe: em dashes become ASCII hyphens
   * and units lose their special characters (mm/s → mm-s, m/s² → m-s2,
   * °C → degree celsius) in the title/message of the base and every
   * escalation — the engine rejects those characters as "Invalid data".
   * Leave on unless the engine is known to accept them.
   */
  sanitizeTriggerText: boolean
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  escalationTiming: 'baseRepeats',
  pollIntervalSeconds: 10,
  sanitizeTriggerText: true,
}

let settings: AppSettings = { ...DEFAULT_APP_SETTINGS }

export function getAppSettings(): AppSettings {
  return settings
}

/** Poll rate in seconds — the divisor behind every base occurrence value. */
export function pollIntervalSeconds(): number {
  const value = settings.pollIntervalSeconds
  return Number.isFinite(value) && value > 0 ? value : DEFAULT_APP_SETTINGS.pollIntervalSeconds
}

export function escalationTiming(): EscalationTimingMode {
  return settings.escalationTiming
}

export function sanitizeTriggerTextEnabled(): boolean {
  return settings.sanitizeTriggerText
}

/** Replace any subset of the settings; returns the result. */
export function setAppSettings(next: Partial<AppSettings>): AppSettings {
  settings = { ...settings, ...next }
  return settings
}

export function resetAppSettings(): void {
  settings = { ...DEFAULT_APP_SETTINGS }
}

/** Identity of the payload-affecting settings, for the trigger sync hash. */
export function settingsFingerprint(): string {
  return `${settings.escalationTiming}:${pollIntervalSeconds()}:${settings.sanitizeTriggerText}`
}

/** Poll rate for editor hints: "10s", "30s". */
export function pollRateLabel(): string {
  return `${pollIntervalSeconds()}s`
}

/** Development-only window handle used by the test suites; not in production builds. */
export function exposeSettingsForDev(): void {
  if (!import.meta.env.DEV) return
  ;(window as unknown as { __cbmSettings?: unknown }).__cbmSettings = {
    get: getAppSettings,
    set: setAppSettings,
    reset: resetAppSettings,
  }
}
