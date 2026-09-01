/**
 * Account-level knobs that change what every trigger payload looks like.
 *
 * These are deliberately NOT hardcoded constants any more: a settings panel
 * (planned — a gear beside Bulk Upload) will let the user pick both. No UI
 * exists yet, so the defaults below are the current behaviour exactly, and
 * this module is the single seam that panel will write to.
 *
 * Anything that changes here alters the engine payload for EVERY trigger, so
 * a writer must invalidate the sync fingerprint — `settingsFingerprint()` is
 * folded into slotHash for exactly that reason.
 */

/**
 * How an escalation level's `condition.occValue` is computed.
 *
 * - `baseRepeats` (default, product-confirmed 2026-08-31): the engine counts
 *   how many times the BASE trigger has repeated, so the value is
 *   escalationDuration / baseDuration and must be a whole number.
 * - `pollOccurrences`: the original method — datapoints in breach, i.e.
 *   duration / poll rate, independent of the base. Retained (not deleted)
 *   because the user intends to offer both; keep it working and tested.
 */
export type EscalationTimingMode = 'baseRepeats' | 'pollOccurrences'

export interface AppSettings {
  escalationTiming: EscalationTimingMode
  /** Datapoints arrive this often; 10s and 30s are the expected choices. */
  pollIntervalSeconds: number
  /**
   * Replace the em dash in escalationMatrix title/message/description with
   * an ASCII hyphen. The engine refuses the non-ASCII dash (U+2014) with a
   * bare "Invalid data" — user-bisected on the platform's trigger page
   * 2026-08-31; parens, brackets, "/" and ":" are accepted. ON by default.
   * Turn off only once a create with a literal "—" is PROVEN to succeed.
   */
  sanitizeMatrixText: boolean
}

export const DEFAULT_APP_SETTINGS: AppSettings = {
  escalationTiming: 'baseRepeats',
  pollIntervalSeconds: 10,
  sanitizeMatrixText: true,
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

export function sanitizeMatrixTextEnabled(): boolean {
  return settings.sanitizeMatrixText
}

/**
 * Replace one or both settings. Returns the new value. The future settings
 * panel calls this; tests call it to exercise the non-default branches.
 */
export function setAppSettings(next: Partial<AppSettings>): AppSettings {
  settings = { ...settings, ...next }
  return settings
}

/** Restore defaults — test isolation, so one suite cannot leak into another. */
export function resetAppSettings(): void {
  settings = { ...DEFAULT_APP_SETTINGS }
}

/**
 * Compact identity of the settings that affect a payload. Folded into the
 * trigger sync hash so flipping a setting re-syncs every live trigger instead
 * of leaving them on values derived from the old one.
 */
export function settingsFingerprint(): string {
  return `${settings.escalationTiming}:${pollIntervalSeconds()}:${settings.sanitizeMatrixText}`
}

/** Human label for the poll rate, used in editor hints ("10s", "30s"). */
export function pollRateLabel(): string {
  return `${pollIntervalSeconds()}s`
}

/**
 * DEV-ONLY handle so Playwright suites can exercise the non-default branches
 * before the settings panel exists. Stripped from production builds — the
 * real UI will call setAppSettings directly.
 */
export function exposeSettingsForDev(): void {
  if (!import.meta.env.DEV) return
  ;(window as unknown as { __cbmSettings?: unknown }).__cbmSettings = {
    get: getAppSettings,
    set: setAppSettings,
    reset: resetAppSettings,
  }
}
