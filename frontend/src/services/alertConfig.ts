import { api, ApiError } from './iosense/api'
import { CBM_LEVELS, type CbmLevel, type CbmSensorKey } from '../config/cbm'
import { pollIntervalSeconds } from './appSettings'

/**
 * Alert configuration (Status + Base + Escalations), persisted on the
 * platform via the account userConfig endpoints (configType AISDK) so it
 * survives reloads and is not tied to this browser. Stored under
 * config.cbmAlerts, merging with whatever else lives in the AISDK document.
 *
 * The model mirrors the trigger-engine payload (POST /account/notifexp)
 * 1:1: `base` = the trigger's own selectedContacts + occValue; each
 * escalation level = one escalationMatrix entry with condition
 * {occValue, timeFormat, time}.
 *
 * functionIDs: getUserConfigByType, addUserConfig, updateUserConfig.
 */
export type EscalationTimeFormat = 'minute' | 'hour'

/**
 * Engine `nType`: 'once' alerts on the border crossing only, 'always'
 * keeps alerting while the breach persists. See N_TYPE in services/triggers.
 */
export type AlertType = 'once' | 'always'

/** One breach duration; occValue is DERIVED (duration / poll rate). */
export interface Duration {
  occValue: number
  time: number
  timeFormat: EscalationTimeFormat
}

/**
 * Engine escalationMatrix[].condition + recipients. The user configures the
 * duration (time + timeFormat), never an occurrence value directly.
 *
 * `occValue` here is the poll-derived count and is only sent under the
 * 'pollOccurrences' timing mode. Under 'baseRepeats' the engine wants the
 * number of base repeats, which depends on the base and is therefore derived
 * at payload-build time (escalationRepeatCount) rather than stored.
 */
export interface EscalationLevel {
  /** Poll-derived; sent only in 'pollOccurrences' mode. */
  occValue: number
  /** condition.time — how long the breach must persist. */
  time: number
  /** condition.timeFormat — unit of `time`. */
  timeFormat: EscalationTimeFormat
  recipients: string[]
  /**
   * SPLIT slot: warning and critical wait different amounts. Absent ⇒ the
   * top-level duration applies to both severities. When present the
   * top-level fields mirror the warning value so every plain reader (sheet
   * export, drawer, legacy configs) still shows something sensible.
   */
  bySeverity?: { warning: Duration; critical: Duration }
}

/**
 * The trigger's base notification: selectedContacts + top-level occValue.
 * Same duration-driven shape as a level — occValue is derived.
 */
export interface BaseNotification {
  occValue: number
  time: number
  timeFormat: EscalationTimeFormat
  recipients: string[]
  /** Engine nType for both severities while the slot is not split. */
  alertType?: AlertType
  /** SPLIT slot — see EscalationLevel.bySeverity; the base also splits its
   *  alert type, since nType is a per-trigger (= per-severity) field. */
  bySeverity?: {
    warning: Duration & { alertType?: AlertType }
    critical: Duration & { alertType?: AlertType }
  }
}

export interface ThresholdOverride {
  warning?: number
  critical?: number
}

/** How one recipient is notified. Absent from the map = unset, see channelFor. */
export type AlertChannel = 'email' | 'sms' | 'both'

/** Which severities one recipient is alerted for. Absent = both. */
export type AlertSeverityScope = 'warning' | 'critical' | 'both'

export interface SensorAlertEntry {
  /** enabled → alerts fire on breach; disabled → engine triggers deleted. */
  enabled: boolean
  /** Base Limit column; without recipients here no trigger is created. */
  base?: BaseNotification
  escalations: EscalationLevel[]
  /**
   * Delivery channel per recipient key, owned by the POLICY rather than by
   * each slot: the base and every escalation level read this one map, so a
   * recipient cannot end up on mail in the base and SMS in level 2. Set where
   * the recipient first appears (see channelOwnerSlot); locked elsewhere.
   */
  channels?: Record<string, AlertChannel>
  /**
   * Severity scope per recipient key — the same POLICY ownership as
   * `channels`: one choice per person across the base and every level, set
   * where they first appear, locked elsewhere. A recipient scoped to one
   * severity is simply left out of the other severity's trigger.
   */
  severities?: Record<string, AlertSeverityScope>
  /**
   * Manual limits entered in-app; effective limit = override ?? device
   * metadata. Displayed with a dashed box to mark the manual source.
   */
  thresholdOverride?: ThresholdOverride
  /** Stamped on every edit through this app (audit display). */
  lastModified?: { at: string }
}

/** Engine trigger owned by this app for one device+sensor+channel+severity. */
export interface TriggerRef {
  id: string
  /** Fingerprint of the payload-relevant config at last successful sync. */
  hash: string
  /**
   * Engine-side state as last set by the app. State flips use the toggle
   * endpoint (GET /notifexp/{id}), so the current side must be tracked.
   */
  state?: 'on' | 'off'
}

/** devID → sensorKey → channel (e.g. "D35") → severity → ref. */
export type TriggerRefMap = Record<
  string,
  Partial<Record<CbmSensorKey, Record<string, Partial<Record<CbmLevel, TriggerRef>>>>>
>

export interface CbmAlertConfig {
  version: 1
  devices: Record<string, Partial<Record<CbmSensorKey, SensorAlertEntry>>>
  /**
   * Written ONLY by triggerSync (never by policy editors, never copied
   * between devices). Sibling of `devices` so entry copy/paste/import can
   * never leak another device's trigger ids.
   */
  triggers?: TriggerRefMap
}

export const EMPTY_ALERT_CONFIG: CbmAlertConfig = { version: 1, devices: {} }

/** Default breach duration for a new/seeded base notification (minutes). */
export const DEFAULT_BASE_TIME = 30
export const DEFAULT_BASE_TIME_FORMAT: EscalationTimeFormat = 'minute'

/**
 * Duration → engine occurrence value (datapoints in breach at the configured
 * poll rate). The rate is a SETTING, not a constant — 30s accounts exist —
 * so this must never be inlined as "/ 10".
 */
export function occFromDuration(
  time: number,
  timeFormat: EscalationTimeFormat,
): number {
  const seconds = timeFormat === 'hour' ? time * 3600 : time * 60
  return Math.max(1, Math.round(seconds / pollIntervalSeconds()))
}

/**
 * How many times the BASE repeats before this escalation level fires — the
 * value the engine wants in `escalationMatrix[].condition.occValue` under the
 * 'baseRepeats' timing mode.
 *
 * Returns null when the level is not a WHOLE multiple of the base (a 1hr base
 * with a 1hr30 level is 1.5, and the engine field takes only integers), so
 * every caller has to decide explicitly rather than silently rounding.
 */
export function escalationRepeatCount(
  level: EscalationLevel,
  base: BaseNotification | undefined,
  severity: CbmLevel,
): number | null {
  if (base == null) return null
  const baseMinutes = minutesFor(base, severity)
  const levelMinutes = minutesFor(level, severity)
  if (!(baseMinutes > 0) || !(levelMinutes > 0)) return null
  const count = levelMinutes / baseMinutes
  return Number.isInteger(count) && count >= 1 ? count : null
}

/** Human duration for descriptions and warnings: "30 minutes", "1 hour", "2 hours". */
export function durationLabel(level: Pick<EscalationLevel, 'time' | 'timeFormat'>): string {
  const unit = level.timeFormat === 'hour' ? 'hour' : 'minute'
  return `${level.time} ${unit}${level.time === 1 ? '' : 's'}`
}

/** Compact duration for trigger text and table cells: "30min", "1.5hr", "2hr". */
export function compactDurationLabel(level: Pick<EscalationLevel, 'time' | 'timeFormat'>): string {
  return `${level.time}${level.timeFormat === 'hour' ? 'hr' : 'min'}`
}

/** A level that actually escalates (not a chain-padding entry). */
export function isConfiguredLevel(level: EscalationLevel): boolean {
  return level.recipients.length > 0 && level.time > 0
}

/** Base notification that actually notifies someone → a trigger can exist. */
export function isConfiguredBase(base: BaseNotification | undefined): boolean {
  return base != null && base.recipients.length > 0 && base.time > 0
}

/**
 * The channel one recipient is notified on for this policy.
 *
 * A recipient with no recorded choice reads as 'both' — the engine delivers
 * to every address it is handed, so an unset entry keeps that behaviour
 * rather than silently dropping a channel from a live policy.
 *
 * The result is clamped to what the contact can actually receive: SMS on a
 * contact with no number would configure a leg that never arrives. `reach`
 * is what the contact has, not what was asked for.
 */
export function channelFor(
  key: string,
  channels: Record<string, AlertChannel> | undefined,
  reach?: { email: string | null; mobile: string | null },
): AlertChannel {
  const stored = channels?.[key] ?? 'both'
  if (!reach) return stored
  const email = reach.email != null && stored !== 'sms'
  const sms = reach.mobile != null && stored !== 'email'
  if (email && sms) return 'both'
  if (sms) return 'sms'
  if (email) return 'email'
  // Neither survives the clamp (e.g. 'sms' asked of a contact with no
  // number): fall back to whatever the contact can actually be reached on.
  return reach.mobile != null ? 'sms' : 'email'
}

/** A recipient's severity scope for this policy; unset reads as both. */
export function severityScopeFor(
  key: string,
  severities: Record<string, AlertSeverityScope> | undefined,
): AlertSeverityScope {
  return severities?.[key] ?? 'both'
}

/** Whether this recipient belongs on the given severity's trigger. */
export function recipientInSeverity(
  key: string,
  severities: Record<string, AlertSeverityScope> | undefined,
  severity: CbmLevel,
): boolean {
  const scope = severityScopeFor(key, severities)
  return scope === 'both' || scope === severity
}

/**
 * The slot that OWNS a recipient's channel — the earliest one listing them,
 * base first. Only that slot's picker is editable; every later slot shows the
 * choice locked, which is what keeps one person on one channel per policy.
 */
export function channelOwnerSlot(
  entry: SensorAlertEntry | undefined,
  key: string,
): 'base' | number | null {
  if (entry?.base?.recipients.includes(key)) return 'base'
  const index = (entry?.escalations ?? []).findIndex((e) => e.recipients.includes(key))
  return index === -1 ? null : index
}

/**
 * Recipients whose channel the slot being edited does NOT own — the picker
 * shows these read-only. A recipient the slot is about to add for the first
 * time is absent from the entry, so it is not locked and this slot becomes
 * its owner on save.
 */
export function lockedChannelKeys(
  entry: SensorAlertEntry | undefined,
  slot: 'base' | number,
): Set<string> {
  const keys = new Set([
    ...(entry?.base?.recipients ?? []),
    ...(entry?.escalations ?? []).flatMap((e) => e.recipients),
  ])
  const locked = new Set<string>()
  for (const key of keys) {
    const owner = channelOwnerSlot(entry, key)
    if (owner != null && owner !== slot) locked.add(key)
  }
  return locked
}

/**
 * Minutes → level condition, the one conversion rule shared by the legacy
 * sanitizer migration and Excel duration imports: hour-divisible values are
 * stored as hours; occValue derives from the duration.
 */
export function durationFromMinutes(minutes: number): Duration {
  const m = Number.isFinite(minutes) && minutes > 0 ? minutes : 0
  const hours = m > 0 && m % 60 === 0
  const time = hours ? m / 60 : m
  const timeFormat: EscalationTimeFormat = hours ? 'hour' : 'minute'
  return { occValue: time > 0 ? occFromDuration(time, timeFormat) : 0, time, timeFormat }
}

export function escalationFromMinutes(minutes: number, recipients: string[]): EscalationLevel {
  return { ...durationFromMinutes(minutes), recipients }
}

/** Level condition → total minutes (Excel duration cells). */
export function levelMinutes(level: Pick<EscalationLevel, 'time' | 'timeFormat'>): number {
  return level.timeFormat === 'hour' ? level.time * 60 : level.time
}

// ---------------------------------------------------------------------------
// Per-severity access — the ONLY way callers should read a slot's duration
// or alert type, so shared and split slots behave identically everywhere.

/** A slot whose duration may differ per severity. */
type SplittableSlot = Duration & { bySeverity?: { warning: Duration; critical: Duration } }

/** True when warning and critical wait different amounts. */
export function isSplit(slot: SplittableSlot | undefined): boolean {
  return slot?.bySeverity != null
}

/** The duration this severity actually waits. */
export function durationFor(slot: SplittableSlot, severity: CbmLevel): Duration {
  return slot.bySeverity?.[severity] ?? slot
}

/** Minutes this severity actually waits. */
export function minutesFor(slot: SplittableSlot, severity: CbmLevel): number {
  return levelMinutes(durationFor(slot, severity))
}

/** Engine nType for this severity — 'once' unless explicitly set. */
export function alertTypeFor(base: BaseNotification | undefined, severity: CbmLevel): AlertType {
  if (base == null) return 'once'
  return (base.bySeverity?.[severity]?.alertType ?? base.alertType) === 'always' ? 'always' : 'once'
}

/**
 * Patch ONE notification slot of an entry: the base or a 0-based escalation
 * level. Everything else (status, other levels, thresholds) is preserved.
 * `null` clears the slot. Shared by the bulk Apply modal and group rows.
 */
export function patchEntrySlot(
  current: SensorAlertEntry,
  target: 'base' | number,
  value: BaseNotification | EscalationLevel | null,
): SensorAlertEntry {
  if (target === 'base') {
    const entry = { ...current }
    if (value && value.recipients.length > 0) return { ...entry, base: value }
    // Removing the base removes the whole alert: the engine deletes the
    // trigger (escalation matrix included), so the levels must not linger
    // in the app config either, and the status flips to disabled — there is
    // no trigger left for "enabled" to describe. Same rule as the editor.
    delete entry.base
    return { ...entry, escalations: [], enabled: false }
  }
  const escalations = [...current.escalations]
  if (value === null) {
    escalations.splice(target, 1)
  } else {
    while (escalations.length < target) {
      escalations.push({ occValue: 0, time: 0, timeFormat: 'minute', recipients: [] })
    }
    escalations[target] = value
  }
  return { ...current, escalations }
}

/** Seeded/default base: 30 minutes with the derived occurrence value. */
export function defaultBase(recipients: string[]): BaseNotification {
  return {
    occValue: occFromDuration(DEFAULT_BASE_TIME, DEFAULT_BASE_TIME_FORMAT),
    time: DEFAULT_BASE_TIME,
    timeFormat: DEFAULT_BASE_TIME_FORMAT,
    recipients,
  }
}

/* Storage: every userConfig PUT carries the WHOLE document, and the
   platform rejects large bodies (413 Content Too Large). The generic AISDK
   document is shared with every other AI-SDK app on the account, so a save
   of ours re-sent everyone's data and failed whenever that grew — nothing
   this app could size-manage. The alert config therefore lives in its OWN
   document (ALERTS_CONFIG_TYPE); the AISDK doc is only ever READ, once,
   as the migration source, and never written again. Limits have their own
   document for the same reason. */
const LEGACY_CONFIG_TYPE = 'AISDK'
const ALERTS_CONFIG_TYPE = 'AISDK_CBM_ALERTS'
const ALERTS_CONFIG_TITLE = 'CBM Alert Management'
const LIMITS_CONFIG_TYPE = 'AISDK_CBM_LIMITS'
const LIMITS_CONFIG_TITLE = 'CBM Alert Limits'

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

let alertsDocId: string | null = null
let limitsDocId: string | null = null
/** Last persisted limits JSON — a save that doesn't touch limits skips the second PUT. */
let savedLimitsJson: string | null = null

/* ── Compressed storage ─────────────────────────────────────────────────
   The userConfig PUT has a request-size cap (413 Content Too Large, seen
   live at ~415 devices): a fleet of near-identical policies is exactly the
   JSON gzip eats for breakfast, so both blobs are stored as
   { v: 1, gz: <base64 gzip of the JSON> }. Plain objects still load — docs
   written before compression, and environments without CompressionStream
   (which then also save plain). */

interface PackedBlob {
  v: 1
  gz: string
}

const canCompress = () =>
  typeof CompressionStream !== 'undefined' && typeof DecompressionStream !== 'undefined'

export async function packBlob(value: unknown): Promise<unknown> {
  if (!canCompress()) return value
  const stream = new Blob([JSON.stringify(value)])
    .stream()
    .pipeThrough(new CompressionStream('gzip'))
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return { v: 1, gz: btoa(binary) } satisfies PackedBlob
}

/** Packed blob → parsed JSON; anything else passes through unchanged. */
export async function unpackBlob(stored: unknown): Promise<unknown> {
  const gz = (stored as PackedBlob | null | undefined)?.gz
  if (typeof gz !== 'string' || !canCompress()) return stored
  try {
    const bytes = Uint8Array.from(atob(gz), (c) => c.charCodeAt(0))
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
    return JSON.parse(await new Response(stream).text())
  } catch {
    // A corrupt blob loads as empty rather than crashing the page; the next
    // save rewrites it whole.
    return null
  }
}

/** devID → sensor → manual override, the whole content of the limits doc. */
type StoredLimits = Record<string, Partial<Record<CbmSensorKey, ThresholdOverride>>>

/**
 * Split the in-memory config for storage: the main doc without overrides
 * (and without entries/fields that only restate defaults — the sanitizer
 * rebuilds those on load), plus the compact limits map.
 */
function splitAlertConfig(config: CbmAlertConfig): { main: CbmAlertConfig; limits: StoredLimits } {
  const limits: StoredLimits = {}
  const devices: CbmAlertConfig['devices'] = {}
  for (const [devID, sensors] of Object.entries(config.devices)) {
    const slimSensors: CbmAlertConfig['devices'][string] = {}
    for (const [sensor, entry] of Object.entries(sensors) as [CbmSensorKey, SensorAlertEntry][]) {
      if (entry.thresholdOverride) {
        limits[devID] = { ...limits[devID], [sensor]: entry.thresholdOverride }
      }
      const slim: Record<string, unknown> = {}
      if (entry.enabled) slim.enabled = true
      if (entry.escalations.length > 0) slim.escalations = entry.escalations
      if (entry.base) slim.base = entry.base
      if (entry.channels) slim.channels = entry.channels
      if (entry.severities) slim.severities = entry.severities
      // A limits-only entry stores nothing here (its override is in the
      // limits doc) — dropping lastModified with it is the price of fitting
      // 415-device uploads into the doc.
      if (Object.keys(slim).length === 0) continue
      if (entry.lastModified) slim.lastModified = entry.lastModified
      slimSensors[sensor] = slim as unknown as SensorAlertEntry
    }
    if (Object.keys(slimSensors).length > 0) devices[devID] = slimSensors
  }
  const main: CbmAlertConfig = { version: config.version, devices }
  if (config.triggers) main.triggers = config.triggers
  return { main, limits }
}

/** External JSON → numbers-only override map. */
function sanitizeLimits(stored: unknown): StoredLimits {
  const clean: StoredLimits = {}
  if (stored == null || typeof stored !== 'object') return clean
  for (const [devID, sensors] of Object.entries(stored as Record<string, unknown>)) {
    if (sensors == null || typeof sensors !== 'object') continue
    const cleanSensors: StoredLimits[string] = {}
    for (const [sensor, pair] of Object.entries(sensors as Record<string, unknown>)) {
      if (pair == null || typeof pair !== 'object') continue
      const warning = Number((pair as { warning?: unknown }).warning)
      const critical = Number((pair as { critical?: unknown }).critical)
      const override: ThresholdOverride = {}
      if (Number.isFinite(warning)) override.warning = warning
      if (Number.isFinite(critical)) override.critical = critical
      if (override.warning != null || override.critical != null) {
        cleanSensors[sensor as CbmSensorKey] = override
      }
    }
    if (Object.keys(cleanSensors).length > 0) clean[devID] = cleanSensors
  }
  return clean
}
function cleanRecipients(raw: unknown): string[] {
  return (Array.isArray(raw) ? raw : []).filter(
    (r): r is string => typeof r === 'string' && r.length > 0,
  )
}

/**
 * Channel map, pruned to the recipients the entry still references — a
 * recipient removed from every slot should not leave a channel behind.
 */
function cleanChannels(
  raw: unknown,
  base: BaseNotification | undefined,
  escalations: EscalationLevel[],
): Record<string, AlertChannel> | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const inUse = new Set([...(base?.recipients ?? []), ...escalations.flatMap((e) => e.recipients)])
  const clean: Record<string, AlertChannel> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!inUse.has(key)) continue
    if (value === 'email' || value === 'sms' || value === 'both') clean[key] = value
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

/** Severity map, pruned exactly like cleanChannels. */
function cleanSeverities(
  raw: unknown,
  base: BaseNotification | undefined,
  escalations: EscalationLevel[],
): Record<string, AlertSeverityScope> | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const inUse = new Set([...(base?.recipients ?? []), ...escalations.flatMap((e) => e.recipients)])
  const clean: Record<string, AlertSeverityScope> = {}
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!inUse.has(key)) continue
    if (value === 'warning' || value === 'critical' || value === 'both') clean[key] = value
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

/** One stored duration → clean {time, timeFormat, derived occValue}. */
function sanitizeDuration(raw: unknown): Duration | null {
  if (raw == null || typeof raw !== 'object') return null
  const time = Number((raw as { time?: unknown }).time)
  if (!Number.isFinite(time) || time <= 0) return null
  const timeFormat: EscalationTimeFormat =
    (raw as { timeFormat?: unknown }).timeFormat === 'hour' ? 'hour' : 'minute'
  return { occValue: occFromDuration(time, timeFormat), time, timeFormat }
}

function sanitizeAlertType(raw: unknown): AlertType | undefined {
  return raw === 'always' ? 'always' : raw === 'once' ? 'once' : undefined
}

/**
 * Optional per-severity block. BOTH halves must be present and valid —
 * a half-written split falls back to the shared duration rather than
 * silently alerting on a zero-length wait.
 */
function sanitizeBySeverity(
  raw: unknown,
  withAlertType: boolean,
): { warning: Duration; critical: Duration } | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const source = raw as { warning?: unknown; critical?: unknown }
  const warning = sanitizeDuration(source.warning)
  const critical = sanitizeDuration(source.critical)
  if (!warning || !critical) return undefined
  if (!withAlertType) return { warning, critical }
  const alertOf = (side: unknown) =>
    sanitizeAlertType((side as { alertType?: unknown } | undefined)?.alertType)
  return {
    warning: { ...warning, ...(alertOf(source.warning) ? { alertType: alertOf(source.warning) } : {}) },
    critical: { ...critical, ...(alertOf(source.critical) ? { alertType: alertOf(source.critical) } : {}) },
  }
}

/**
 * One escalation level from stored JSON. Accepts the current shape
 * ({occValue, time, timeFormat, recipients}) and migrates the legacy one
 * ({afterMinutes, recipients}): hour-divisible minutes become hours, and
 * occValue mirrors time (the platform sample convention).
 */
function sanitizeEscalation(e: Record<string, unknown>): EscalationLevel {
  const recipients = cleanRecipients(e.recipients)
  if (e.time != null || e.timeFormat != null || e.occValue != null) {
    const time = Number(e.time)
    const timeFormat: EscalationTimeFormat = e.timeFormat === 'hour' ? 'hour' : 'minute'
    const cleanTime = Number.isFinite(time) && time > 0 ? time : 0
    const bySeverity = sanitizeBySeverity(e.bySeverity, false)
    return {
      // occValue is derived, never trusted from storage — this also
      // auto-migrates old configs where occ mirrored the time value.
      occValue: cleanTime > 0 ? occFromDuration(cleanTime, timeFormat) : 0,
      time: cleanTime,
      timeFormat,
      recipients,
      ...(bySeverity ? { bySeverity } : {}),
    }
  }
  // Legacy shape (pre trigger-engine integration).
  return escalationFromMinutes(Number((e as { afterMinutes?: unknown }).afterMinutes), recipients)
}

/** Base from stored JSON: duration-shaped, legacy occ-only, or absent. */
function sanitizeBase(raw: unknown): BaseNotification | null {
  if (raw == null || typeof raw !== 'object') return null
  const recipients = cleanRecipients((raw as { recipients?: unknown }).recipients)
  const alertType = sanitizeAlertType((raw as { alertType?: unknown }).alertType)
  const bySeverity = sanitizeBySeverity((raw as { bySeverity?: unknown }).bySeverity, true) as
    | BaseNotification['bySeverity']
    | undefined
  const extras = {
    ...(alertType ? { alertType } : {}),
    ...(bySeverity ? { bySeverity } : {}),
  }
  const time = Number((raw as { time?: unknown }).time)
  if (Number.isFinite(time) && time > 0) {
    const timeFormat: EscalationTimeFormat =
      (raw as { timeFormat?: unknown }).timeFormat === 'hour' ? 'hour' : 'minute'
    return { occValue: occFromDuration(time, timeFormat), time, timeFormat, recipients, ...extras }
  }
  // Legacy occ-only base: reconstruct the duration from occ × poll rate.
  const occ = Number((raw as { occValue?: unknown }).occValue)
  const seconds =
    Number.isFinite(occ) && occ > 0 ? occ * pollIntervalSeconds() : DEFAULT_BASE_TIME * 60
  const asHours = seconds % 3600 === 0
  const migratedTime = asHours ? seconds / 3600 : Math.max(1, Math.round(seconds / 60))
  const migratedFormat: EscalationTimeFormat = asHours ? 'hour' : 'minute'
  return {
    occValue: occFromDuration(migratedTime, migratedFormat),
    time: migratedTime,
    timeFormat: migratedFormat,
    recipients,
    ...extras,
  }
}

function sanitizeTriggerRefs(raw: unknown): TriggerRefMap | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const clean: TriggerRefMap = {}
  for (const [devID, sensors] of Object.entries(raw as Record<string, unknown>)) {
    if (sensors == null || typeof sensors !== 'object') continue
    const cleanSensors: TriggerRefMap[string] = {}
    for (const [sensor, channels] of Object.entries(sensors as Record<string, unknown>)) {
      if (channels == null || typeof channels !== 'object') continue
      const cleanChannels: Record<string, Partial<Record<CbmLevel, TriggerRef>>> = {}
      for (const [channel, levels] of Object.entries(channels as Record<string, unknown>)) {
        if (levels == null || typeof levels !== 'object') continue
        const cleanLevels: Partial<Record<CbmLevel, TriggerRef>> = {}
        for (const level of CBM_LEVELS) {
          const ref = (levels as Record<string, unknown>)[level]
          if (ref == null || typeof ref !== 'object') continue
          const id = (ref as { id?: unknown }).id
          const hash = (ref as { hash?: unknown }).hash
          const state = (ref as { state?: unknown }).state
          if (typeof id === 'string' && id && typeof hash === 'string') {
            cleanLevels[level] = {
              id,
              hash,
              // Pre-tracking refs default to 'on' (creates start enabled).
              state: state === 'off' ? 'off' : 'on',
            }
          }
        }
        if (Object.keys(cleanLevels).length > 0) cleanChannels[channel] = cleanLevels
      }
      if (Object.keys(cleanChannels).length > 0) {
        cleanSensors[sensor as CbmSensorKey] = cleanChannels
      }
    }
    if (Object.keys(cleanSensors).length > 0) clean[devID] = cleanSensors
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

/**
 * One stored policy entry → clean SensorAlertEntry (or null for junk).
 * Shared by the device config sanitizer below and the cluster config
 * sanitizer (services/clusterConfig.ts) so both normalize storage the
 * same way, legacy migrations included.
 */
export function sanitizeSensorEntry(entry: unknown): SensorAlertEntry | null {
  if (entry == null || typeof entry !== 'object') return null
  const rawEscalations = (entry as { escalations?: unknown }).escalations
  const escalations: EscalationLevel[] = (Array.isArray(rawEscalations) ? rawEscalations : [])
    .filter((e): e is Record<string, unknown> => e != null && typeof e === 'object')
    .map(sanitizeEscalation)
  let base = sanitizeBase((entry as { base?: unknown }).base) ?? undefined
  if (!base && escalations[0] && escalations[0].recipients.length > 0) {
    // Legacy config predating the Base Limit column: the base trigger
    // used to be implied by level 1 — seed it so alerts keep firing.
    base = defaultBase([...escalations[0].recipients])
  }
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
  const channels = cleanChannels((entry as { channels?: unknown }).channels, base, escalations)
  const severities = cleanSeverities(
    (entry as { severities?: unknown }).severities,
    base,
    escalations,
  )
  return {
    enabled: Boolean((entry as { enabled?: unknown }).enabled),
    escalations,
    ...(base ? { base } : {}),
    ...(channels ? { channels } : {}),
    ...(severities ? { severities } : {}),
    ...(thresholdOverride ? { thresholdOverride } : {}),
    ...(modifiedAt ? { lastModified: modifiedAt } : {}),
  }
}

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
      const cleanEntry = sanitizeSensorEntry(entry)
      if (cleanEntry) cleanSensors[sensor as CbmSensorKey] = cleanEntry
    }
    clean.devices[devID] = cleanSensors
  }
  const triggers = sanitizeTriggerRefs((stored as { triggers?: unknown }).triggers)
  if (triggers) clean.triggers = triggers
  return clean
}

async function loadLimitsDoc(): Promise<StoredLimits> {
  try {
    const response = await api.get<GetByTypeResponse>(
      `/account/processFlow/byType/${LIMITS_CONFIG_TYPE}`,
    )
    const docs = Array.isArray(response.data) ? response.data : [response.data]
    // Exact type match only: byType can echo other docs, and mistaking one
    // for the limits doc would overwrite it on the next save.
    const doc = docs.find((d) => d?._id && d.configType === LIMITS_CONFIG_TYPE)
    if (response.success && doc?._id) {
      limitsDocId = doc._id
      const limits = sanitizeLimits(
        await unpackBlob((doc.config as { cbmLimits?: unknown } | undefined)?.cbmLimits),
      )
      savedLimitsJson = JSON.stringify(limits)
      return limits
    }
  } catch (cause) {
    if (!(cause instanceof ApiError && (cause.status === 404 || cause.status === 400))) {
      throw cause
    }
  }
  limitsDocId = null
  savedLimitsJson = JSON.stringify({})
  return {}
}

/** Fold the limits doc back into the entries (over any legacy embedded override). */
function mergeLimits(config: CbmAlertConfig, limits: StoredLimits): CbmAlertConfig {
  if (Object.keys(limits).length === 0) return config
  const devices = { ...config.devices }
  for (const [devID, sensors] of Object.entries(limits)) {
    const current = { ...devices[devID] }
    for (const [sensor, override] of Object.entries(sensors) as [CbmSensorKey, ThresholdOverride][]) {
      const entry = current[sensor] ?? { enabled: false, escalations: [] }
      current[sensor] = { ...entry, thresholdOverride: override }
    }
    devices[devID] = current
  }
  return { ...config, devices }
}

const isMissing = (cause: unknown) =>
  cause instanceof ApiError && (cause.status === 404 || cause.status === 400)

/** The app's own document; null when it has not been created yet. */
async function loadAlertsDoc(): Promise<CbmAlertConfig | null> {
  try {
    const response = await api.get<GetByTypeResponse>(
      `/account/processFlow/byType/${ALERTS_CONFIG_TYPE}`,
    )
    const docs = Array.isArray(response.data) ? response.data : [response.data]
    // Exact type match only — byType can echo other documents.
    const doc = docs.find((d) => d?._id && d.configType === ALERTS_CONFIG_TYPE)
    if (!response.success || !doc?._id) return null
    alertsDocId = doc._id
    return sanitizeAlertConfig(await unpackBlob(doc.config?.cbmAlerts)) ?? EMPTY_ALERT_CONFIG
  } catch (cause) {
    if (isMissing(cause)) return null
    throw cause
  }
}

/**
 * Migration source: the config as older builds stored it in the shared
 * AISDK document. Read once when the app's own document does not exist;
 * the first save then creates the own document. The AISDK document is
 * never written.
 */
async function loadLegacyConfig(): Promise<CbmAlertConfig | null> {
  try {
    const response = await api.get<GetByTypeResponse>(
      `/account/processFlow/byType/${LEGACY_CONFIG_TYPE}`,
    )
    const docs = Array.isArray(response.data) ? response.data : [response.data]
    const doc =
      docs.find((d) => d?._id && d.configType === LEGACY_CONFIG_TYPE) ?? docs.find((d) => d?._id)
    if (!response.success || !doc?._id) return null
    return sanitizeAlertConfig(await unpackBlob(doc.config?.cbmAlerts))
  } catch (cause) {
    if (isMissing(cause)) return null
    throw cause
  }
}

export async function loadAlertConfig(): Promise<CbmAlertConfig> {
  const limits = await loadLimitsDoc()
  const stored = (await loadAlertsDoc()) ?? (await loadLegacyConfig()) ?? EMPTY_ALERT_CONFIG
  return mergeLimits(stored, limits)
}

/** PUT/POST the limits doc — only called when its content actually changed. */
async function saveLimitsDoc(limits: StoredLimits): Promise<void> {
  const cbmLimits = await packBlob(limits)
  if (limitsDocId) {
    const response = await api.put<WriteResponse>(`/account/userConfig/${limitsDocId}`, {
      configType: LIMITS_CONFIG_TYPE,
      config: { cbmLimits },
    })
    if (!response.success) throw new Error('updateUserConfig (limits) returned success: false')
    return
  }
  const response = await api.post<WriteResponse>('/account/userConfig', {
    configType: LIMITS_CONFIG_TYPE,
    title: LIMITS_CONFIG_TITLE,
    description: 'Manual warning/critical limit overrides for CBM devices',
    config: { cbmLimits },
  })
  if (!response.success) throw new Error('addUserConfig (limits) returned success: false')
  limitsDocId = response.data?._id ?? null
}

export async function saveAlertConfig(cbmAlerts: CbmAlertConfig): Promise<void> {
  const { main, limits } = splitAlertConfig(cbmAlerts)
  // Limits go FIRST: if the main PUT then fails, the merge on reload still
  // restores every override from the limits doc.
  const limitsJson = JSON.stringify(limits)
  if (limitsJson !== savedLimitsJson) {
    if (limitsDocId != null || Object.keys(limits).length > 0) {
      await saveLimitsDoc(limits)
    }
    savedLimitsJson = limitsJson
  }
  const packed = await packBlob(main)
  if (alertsDocId) {
    const response = await api.put<WriteResponse>(`/account/userConfig/${alertsDocId}`, {
      configType: ALERTS_CONFIG_TYPE,
      config: { cbmAlerts: packed },
    })
    if (!response.success) {
      throw new Error('updateUserConfig returned success: false')
    }
    return
  }
  const response = await api.post<WriteResponse>('/account/userConfig', {
    configType: ALERTS_CONFIG_TYPE,
    title: ALERTS_CONFIG_TITLE,
    description: 'Alert status and escalation configuration for CBM devices',
    config: { cbmAlerts: packed },
  })
  if (!response.success) {
    throw new Error('addUserConfig returned success: false')
  }
  alertsDocId = response.data?._id ?? null
}
