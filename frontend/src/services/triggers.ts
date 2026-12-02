import { api, ApiError } from './iosense/api'
import { CBM_CONFIG, type CbmLevel, type CbmSensorKey } from '../config/cbm'
import type { DeviceInventoryRow } from './cbmParser'
import {
  DEFAULT_BASE_TIME,
  DEFAULT_BASE_TIME_FORMAT,
  alertTypeFor,
  channelFor,
  compactDurationLabel,
  durationFor,
  recipientInSeverity,
  escalationRepeatCount,
  durationLabel,
  isConfiguredLevel,
  occFromDuration,
  type AlertChannel,
  type EscalationTimeFormat,
  type SensorAlertEntry,
} from './alertConfig'
import { contactByKey, type Contact, type ContactMobile } from './contacts'
import { escalationTiming, sanitizeTriggerTextEnabled } from './appSettings'

/**
 * Trigger-engine documents (custom endpoints, not in the MCP registry):
 *
 *   create:  POST /account/notifexp        → { success, data: {_id} }
 *   update:  PUT /account/notifexp        → in-place edit, id stable. The
 *            body must be the full stored document (server fields such as
 *            devTypeID/orgHostName/added_by included) with edits applied;
 *            a lean create-shaped body falls through to create-and-collide
 *            ("An trigger already exists with this title"). PUT ignores
 *            `state`.
 *   delete:  DELETE /account/notifexp/{id} → { success }
 *   toggle:  GET /account/notifexp/{id}    → flips `state` on/off and
 *            echoes the full stored document (the update flow's source;
 *            non-idempotent — setTriggerState re-flips when needed).
 *
 *   list:    GET /account/notifexp         → every trigger on the account
 *            (see listTriggers — the one place to adjust if the platform's
 *            list request turns out to be paged or shaped differently).
 *
 * Title and message text — the base and every escalation entry — must be
 * engine-safe (see sanitizeTriggerText) and fit SMS_FIELD_MAX characters.
 * There is no occValue cap. The app stores every id it creates in
 * cbmAlerts.triggers and can rebuild that map from the list: every
 * managed document carries MANAGED_MARKER + its slot in the description.
 */

/**
 * Engine `nType`: 'borderCross' alerts once when the limit is crossed;
 * 'alwaysAlert' keeps alerting while the breach persists.
 */
export const N_TYPE = { once: 'borderCross', always: 'alwaysAlert' } as const
export type NType = (typeof N_TYPE)[keyof typeof N_TYPE]

/** Bump when the payload mapping changes → forces a re-sync for all. */
export const TRIGGER_BUILDER_VERSION = 18

/**
 * Longest title or message the SMS template delivers: each field is one
 * DLT template variable, capped at 30 characters. Email and SMS share the
 * same fields, so every title and message is composed within this budget.
 */
export const SMS_FIELD_MAX = 30

/**
 * Outgoing TITLE and MESSAGE text, for the base and every escalation entry:
 * the engine rejects the em/en dash, "/", "²" and "°" in these fields as a
 * bare "Invalid data". Gated by the `sanitizeTriggerText` setting.
 */
export function sanitizeTriggerText(text: string): string {
  if (!sanitizeTriggerTextEnabled()) return text
  // Every character the engine is known to reject in title/message text.
  // The slash matters beyond units: sensor DISPLAY NAMES can carry one
  // ("Vertical RMS Velocity (mm/s)") and they are composed into both fields,
  // so the unit map alone cannot make the text safe.
  return text
    .replace(/[—–/]/g, '-')
    .replace(/²/g, '2')
    .replace(/°/g, ' deg ')
    .replace(/ {2,}/g, ' ')
}

/**
 * The DESCRIPTION field is lenient (live triggers keep "/" there), so it
 * only gets the dash mapping — the "(devID/channel/severity)" marker keeps
 * its exact spelling.
 */
export function sanitizeDescriptionText(text: string): string {
  if (!sanitizeTriggerTextEnabled()) return text
  return text.replace(/[—–]/g, '-')
}

/**
 * Unit as it may appear in trigger title/message text. The engine rejects
 * "/", "²" and "°" there, so units carrying them get an engine-safe
 * spelling, kept short for the SMS budget; dB and other plain units pass
 * through. deviceData.unit keeps the real unit — only composed text uses
 * this.
 */
const UNIT_TEXT: Record<string, string> = {
  'mm/s': 'mm-s',
  'm/s²': 'm-s2',
  '°C': 'degC',
}

export function engineUnitLabel(unit: string): string {
  if (!sanitizeTriggerTextEnabled()) return unit
  const mapped = UNIT_TEXT[unit]
  if (mapped) return mapped
  return unit.replace(/\//g, '-').replace(/²/g, '2').replace(/³/g, '3').replace(/°/g, 'deg ').trim()
}

/**
 * Ownership marker written into every managed trigger's description,
 * followed by the slot: "(devID/channel/severity)". Builders 15–16 wrote
 * the slot with hyphens ("devID-channel-severity") because the description
 * went through the full sanitizer then — parseManagedSlot accepts both.
 */
export const MANAGED_MARKER = 'Auto-managed by CBM Trigger Management'

/** The fields of a listed engine document the app reads. */
export interface EngineTriggerDoc {
  _id: string
  title?: string
  description?: string
  devID?: string
  state?: string
  deviceData?: { sensorId?: string; sensorName?: string; unit?: string }[]
  leftExp?: string
  tags?: string[]
  /**
   * Present only on cluster (LoadEntityNotifExp) documents, which the
   * list endpoint merges in alongside device triggers. May be a bare id
   * or a populated cluster document.
   */
  loadEntityID?: string | { _id?: string }
  /** Present on the hidden per-pair fan-out docs (excluded from the list). */
  loadEntityNotifExpID?: unknown
}

export interface EngineTriggerList {
  docs: EngineTriggerDoc[]
  /** false when the response announced more documents than it returned. */
  complete: boolean
}

interface ListResponse {
  success?: boolean
  data?: unknown
  totalCount?: number
}

/**
 * Every trigger on the account. null = the platform offers no usable list
 * (404/400/405 or success:false) — callers then fall back to stored refs
 * only. Network and 5xx errors propagate.
 *
 * EDIT HERE once the platform's own list request is captured: adjust the
 * path/method/body and, if the response is paged, loop like findDevices
 * (devices.ts) until `totalCount` is reached.
 */
export async function listTriggers(): Promise<EngineTriggerList | null> {
  let response: ListResponse
  try {
    response = await api.get<ListResponse>('/account/notifexp')
  } catch (cause) {
    if (cause instanceof ApiError && [400, 404, 405].includes(cause.status)) return null
    throw cause
  }
  if (!response?.success) return null
  const raw = response.data
  const inner = (raw as { data?: unknown } | null)?.data
  const docs = Array.isArray(raw) ? raw : Array.isArray(inner) ? inner : null
  if (!docs) return null
  const announced = (raw as { totalCount?: unknown } | null)?.totalCount ?? response.totalCount
  const total = typeof announced === 'number' ? announced : docs.length
  return {
    docs: docs.filter(
      (d): d is EngineTriggerDoc =>
        d != null && typeof d === 'object' && typeof (d as { _id?: unknown })._id === 'string',
    ),
    complete: docs.length >= total,
  }
}

/**
 * EVERY NotifExp document of this user, UNFILTERED — unlike the merged
 * list above, this one includes the hidden per-pair fan-out children of
 * cluster alerts (loadEntityNotifExpID set) and definitions carrying a
 * loadEntityID. Bare-array response (no {success,data} envelope). The
 * cluster sweep needs it: orphaned fan-out children hold their parent's
 * TITLE while being invisible everywhere else, which blocks re-creates
 * with "already exists" for a trigger nobody can see (live 2026-12-02).
 */
export async function listAllDefinitions(): Promise<EngineTriggerDoc[] | null> {
  let response: unknown
  try {
    response = await api.get<unknown>('/account/getTriggers')
  } catch (cause) {
    if (cause instanceof ApiError && [400, 404, 405].includes(cause.status)) return null
    throw cause
  }
  if (!Array.isArray(response)) return null
  return response.filter(
    (d): d is EngineTriggerDoc =>
      d != null && typeof d === 'object' && typeof (d as { _id?: unknown })._id === 'string',
  )
}

export interface ManagedSlot {
  devID: string
  sensor: CbmSensorKey
  channel: string
  severity: CbmLevel
}

/** Channel ids are unique across sensors, so the sensor follows from one. */
export function sensorForChannel(channel: string): CbmSensorKey | null {
  for (const sensor of Object.values(CBM_CONFIG.sensors)) {
    if (sensor.sensorIds.includes(channel)) return sensor.key
  }
  return null
}

const MARKER_SLOT = new RegExp(
  `${MANAGED_MARKER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(?([^\\s()]+?)[/-](D\\d+)[/-](warning|critical)\\)?`,
)
/** Current title shape: "{sensor} {Warn|Crit} {devID} {channel}". */
const TITLE_SLOT = /^\S+ (Warn|Crit) (\S+) (D\d+)$/
/** Title shape of builders up to 17: "{name} ({Severity}) [{devID}( channel)?]". */
const LEGACY_TITLE_SLOT = /\((Warning|Critical)\) \[([^\]\s]+)(?: (D\d+))?\]$/
const SEVERITY_WORD = /\b(Warn(?:ing)?|Crit(?:ical)?)\b/

const severityFromWord = (word: string): CbmLevel => (/^warn/i.test(word) ? 'warning' : 'critical')

/**
 * Which app slot a listed engine document belongs to, or null when the
 * document is not one of ours. Ownership comes from the description
 * marker; a description-less document is accepted only when its title has
 * one of the app's exact shapes (current or legacy) AND it carries the
 * app's 'hidden' tag. The slot is cross-checked against the document's
 * structured fields — any disagreement means "not ours", never a guess.
 */
export function parseManagedSlot(doc: EngineTriggerDoc): ManagedSlot | null {
  // Cluster (LoadEntityNotifExp) documents ride in the same list but are a
  // different id namespace with their own marker — never a device slot, and
  // never counted as "unmanaged" device triggers.
  if (doc.loadEntityID != null || doc.loadEntityNotifExpID != null) return null
  const description = doc.description ?? ''
  let devID: string | undefined
  let channel: string | undefined
  let severity: CbmLevel | undefined
  if (description.includes(MANAGED_MARKER)) {
    const match = MARKER_SLOT.exec(description)
    if (match) {
      devID = match[1]
      channel = match[2]
      severity = match[3] as CbmLevel
    }
  } else if (description.trim() === '') {
    const title = doc.title ?? ''
    const match = TITLE_SLOT.exec(title) ?? LEGACY_TITLE_SLOT.exec(title)
    if (!match || !doc.tags?.includes('hidden')) return null
    severity = severityFromWord(match[1])
    devID = match[2]
    channel = match[3]
  } else {
    return null
  }
  if (doc.devID) {
    if (devID && doc.devID !== devID) return null
    devID = doc.devID
  }
  const fromData = doc.deviceData?.[0]?.sensorId
  const fromExp =
    devID && doc.leftExp?.startsWith(`${devID}_`) ? doc.leftExp.slice(devID.length + 1) : undefined
  const docChannel = fromData || fromExp
  if (docChannel) {
    if (channel && docChannel !== channel) return null
    channel = docChannel
  }
  if (!severity) {
    const match = SEVERITY_WORD.exec(doc.title ?? '')
    if (match) severity = severityFromWord(match[1])
  }
  if (!devID || !channel || !severity) return null
  const sensor = sensorForChannel(channel)
  return sensor ? { devID, sensor, channel, severity } : null
}

/**
 * Text over the SMS budget goes out as composed — truncating a title could
 * collide with another trigger's — and is reported so the policy owner
 * knows which deliveries the SMS template will refuse.
 */
function checkSmsLength(slot: string, label: string, text: string, warnings: string[]): void {
  if (text.length > SMS_FIELD_MAX) {
    warnings.push(
      `${slot}: ${label} is ${text.length} characters, over the SMS limit of ${SMS_FIELD_MAX}`,
    )
  }
}

/** Platform contact shape the engine expects (name flattened to a string). */
export interface TriggerContact {
  _id: string
  name: string
  emails: string[]
  mobiles: ContactMobile[]
  whatsapp: unknown[]
  calls: unknown[]
}

export interface TriggerEscalationEntry {
  level: number
  title: string
  message: string
  description: string
  messageType: 'createMessage'
  selectedContacts: TriggerContact[]
  eventTags: string[]
  type: 'occurrenceWithTill'
  condition: { occValue: number; timeFormat: EscalationTimeFormat; time: number }
}

export interface TriggerPayload {
  /** Present on updates — PUT /account/notifexp takes the full doc. */
  _id?: string
  /** Enable/disable flag — 'off' keeps the trigger but silences it. */
  state: 'on' | 'off'
  deviceData: { sensorId: string; sensorName: string; unit: string }[]
  devID: string
  title: string
  customShow: string
  leftExp: string
  operator: number
  rightExp: number
  rightExpType: 'number'
  message: string
  messageType: 'createMessage'
  description: string
  checkRange: boolean
  checkCustomRange: boolean
  occValue: number
  nType: NType
  soundAlarmConfig: { active: boolean; alarmTone: string; alarmDurationInSec: number }
  scope: Record<string, string>
  type: number
  condition: string
  selectedContacts: TriggerContact[]
  intervals: unknown[]
  timezone: string
  eventTags: string[]
  tags: string[]
  activeEscalation: boolean
  // No escalationType: the server derives it and the create validator
  // rejects it in a request body.
  escalationMatrix: TriggerEscalationEntry[]
}

export interface BuildTriggerInput {
  row: DeviceInventoryRow
  sensor: CbmSensorKey
  /** Live channel on this device (e.g. "D35"). */
  channel: string
  severity: CbmLevel
  /** Effective limit (manual override ?? device metadata). */
  limit: number
  entry: SensorAlertEntry
  contacts: Contact[]
  /** Resolved ENMS category id for this sensor+severity; null → no tag. */
  eventCategoryId: string | null
  /**
   * Resolved escalation category ids, index = matrix level number - 1; a
   * missing or null entry leaves that level with the sensor tag only.
   */
  escalationCategoryIds: (string | null)[]
  /** Last calibrated value for scope, already stringified; null → "0". */
  lastValue: string | null
  /** 'on' for enabled policies; 'off' keeps a disabled trigger silenced. */
  state: 'on' | 'off'
}

export interface BuiltTrigger {
  payload: TriggerPayload
  /** Non-blocking issues (unresolvable recipients, missing category…). */
  warnings: string[]
}

export function currentTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Calcutta'
  } catch {
    return 'Asia/Calcutta'
  }
}

/**
 * Contact → engine contact carrying only the addresses this policy notifies
 * on. The engine has no channel field — it delivers to every address book
 * the contact carries — so pruning the arrays is how the channel is
 * expressed. whatsapp/calls are not selectable here and are always sent
 * empty.
 */
function toTriggerContact(contact: Contact, channel: AlertChannel): TriggerContact {
  const raw = contact.raw
  const emails = raw.emails ?? (contact.email ? [contact.email] : [])
  return {
    _id: raw._id,
    name: contact.name,
    emails: channel === 'sms' ? [] : emails,
    mobiles: channel === 'email' ? [] : (raw.mobiles ?? []),
    whatsapp: [],
    calls: [],
  }
}

/**
 * Stored recipient keys → full platform contacts; missing ones reported.
 * `channels` is the POLICY-level map, so the base call and every escalation
 * call resolve a given recipient to the same channel by construction.
 */
export function resolveRecipients(
  keys: string[],
  contacts: Contact[],
  channels?: Record<string, AlertChannel>,
): { resolved: TriggerContact[]; missing: string[] } {
  const resolved: TriggerContact[] = []
  const missing: string[] = []
  for (const key of keys) {
    const contact = contactByKey(contacts, key)
    if (contact) resolved.push(toTriggerContact(contact, channelFor(key, channels, contact)))
    else missing.push(key)
  }
  return { resolved, missing }
}

/**
 * The text-and-recipients half of an alert document, shared by per-device
 * triggers and cluster alerts (services/clusterTriggers.ts). Everything
 * here is identity-agnostic: the caller names the document through
 * `titleTag` / `escalationTitleTag`, the human subject through `subject`,
 * and the ownership slot through `markerSlot`.
 */
export interface AlertContentInput {
  /** Warning prefix, e.g. "Cooling Fan Velocity Warning (D35)". */
  slot: string
  sensor: CbmSensorKey
  severity: CbmLevel
  /** Effective numeric limit (rightExp keeps the exact value). */
  limit: number
  /** Real unit (deviceData/display); text uses engineUnitLabel of it. */
  unit: string
  /** Title identity after "{sensor} {Warn|Crit} ", e.g. "FLVM_A2205 D35". */
  titleTag: string
  /** Identity in "Esc{n} {sensor} {sev} {tag}" (devID drops the channel). */
  escalationTitleTag: string
  /** Subject of the description sentence, e.g. the channel display name. */
  subject: string
  /** Slot inside the MANAGED_MARKER parentheses, e.g. "devID/D35/warning". */
  markerSlot: string
  entry: SensorAlertEntry
  contacts: Contact[]
  eventCategoryId: string | null
  escalationCategoryIds: (string | null)[]
}

export interface AlertContent {
  title: string
  message: string
  description: string
  /** Base occurrence count (duration ÷ poll rate), derived at build time. */
  occValue: number
  nType: NType
  selectedContacts: TriggerContact[]
  eventTags: string[]
  activeEscalation: boolean
  escalationMatrix: TriggerEscalationEntry[]
  warnings: string[]
}

export function composeAlertContent(input: AlertContentInput): AlertContent {
  const { slot, sensor, severity, limit, unit, entry, contacts } = input
  const warnings: string[] = []
  const sensorConfig = CBM_CONFIG.sensors[sensor]
  const severityLabel = CBM_CONFIG.severity[severity].label

  // Title = "{sensor} {Warn|Crit} {tag}", within SMS_FIELD_MAX. Titles are
  // unique account-wide and the tag is the smallest unique key, so a
  // duplicate-title rejection can only mean an unmanaged orphan of ours —
  // surfaced as a warning, never worked around by creating a second
  // alerting trigger. The platform appends the device name to the email
  // subject itself ("ALERT: {title} {devName}").
  const sensorShort = sensorConfig.smsLabel
  const severityShort = CBM_CONFIG.severity[severity].smsLabel
  const title = sanitizeTriggerText(`${sensorShort} ${severityShort} ${input.titleTag}`)
  checkSmsLength(slot, 'title', title, warnings)
  const unitText = engineUnitLabel(unit)
  // Text-only rounding so a float limit such as 4.4999999 cannot eat the
  // SMS budget; rightExp and condition keep the exact number.
  const limitText = String(parseFloat(limit.toPrecision(6)))

  // Severity scoping: a recipient scoped to the OTHER severity is silently
  // left off this trigger — that is the feature, not a failure.
  const inScope = (key: string) => recipientInSeverity(key, entry.severities, severity)
  const base = resolveRecipients(
    (entry.base?.recipients ?? []).filter(inScope),
    contacts,
    entry.channels,
  )
  for (const email of base.missing) {
    warnings.push(`${slot}: recipient "${email}" is not an account contact — skipped`)
  }
  if (input.eventCategoryId == null) {
    warnings.push(
      `${slot}: event category not found on this account — trigger has no event tag`,
    )
  }

  // Message = "Above {limit} {unit} for {duration}", within SMS_FIELD_MAX:
  // the title already names the sensor, severity and device, so the message
  // carries only the limit and how long the reading has been over it. The
  // breach duration comes from the base condition (occ = duration / poll
  // rate). The description (not delivered by SMS or email) keeps the long
  // form and the ownership marker.
  const severityWord = severityLabel.toLowerCase()
  // Every duration below is the one THIS severity waits: a split slot
  // makes warning and critical differ (durationFor resolves both shapes).
  const baseCondition = entry.base
    ? durationFor(entry.base, severity)
    : { occValue: occFromDuration(DEFAULT_BASE_TIME, DEFAULT_BASE_TIME_FORMAT), time: DEFAULT_BASE_TIME, timeFormat: DEFAULT_BASE_TIME_FORMAT }
  const baseDuration = durationLabel(baseCondition)
  const message = sanitizeTriggerText(
    `Above ${limitText} ${unitText} for ${compactDurationLabel(baseCondition)}`,
  )
  checkSmsLength(slot, 'message', message, warnings)
  const description = sanitizeDescriptionText(
    `${input.subject} above the ${severityWord} limit for more than ${baseDuration}. ${MANAGED_MARKER} (${input.markerSlot}) — do not edit manually.`,
  )

  const escalationMatrix: TriggerEscalationEntry[] = []
  for (const level of entry.escalations.filter(isConfiguredLevel)) {
    const levelKeys = level.recipients.filter(inScope)
    // Every recipient of this level is scoped to the other severity:
    // intentionally no entry on this trigger, and nothing to warn about.
    if (levelKeys.length === 0) continue
    const levelContacts = resolveRecipients(levelKeys, contacts, entry.channels)
    const levelNumber = escalationMatrix.length + 1
    for (const email of levelContacts.missing) {
      warnings.push(
        `${slot}: level ${levelNumber} recipient "${email}" is not an account contact — skipped`,
      )
    }
    if (levelContacts.resolved.length === 0) {
      warnings.push(`${slot}: level ${levelNumber} has no resolvable recipients — level skipped`)
      continue
    }
    const levelCondition = durationFor(level, severity)
    const levelDuration = durationLabel(levelCondition)
    // Under 'baseRepeats' the engine counts base repeats, not datapoints:
    // a 2hr level on a 1hr base is 2. The field takes integers only, so a
    // level that does not divide exactly is skipped rather than rounded.
    const repeatCount =
      escalationTiming() === 'baseRepeats'
        ? escalationRepeatCount(level, entry.base, severity)
        : levelCondition.occValue
    if (repeatCount == null) {
      warnings.push(
        `${slot}: level ${levelNumber} (${levelDuration}) is not a whole multiple of the base (${baseDuration}) — level skipped`,
      )
      continue
    }
    // Escalation title drops the channel to fit "Esc{n}" into the SMS
    // budget; the trigger document it belongs to still names the channel.
    const levelTitle = sanitizeTriggerText(
      `Esc${levelNumber} ${sensorShort} ${severityShort} ${input.escalationTitleTag}`,
    )
    const levelMessage = sanitizeTriggerText(
      `Above ${limitText} ${unitText} for ${compactDurationLabel(levelCondition)}`,
    )
    checkSmsLength(slot, `level ${levelNumber} title`, levelTitle, warnings)
    checkSmsLength(slot, `level ${levelNumber} message`, levelMessage, warnings)
    escalationMatrix.push({
      level: levelNumber,
      title: levelTitle,
      message: levelMessage,
      description: sanitizeDescriptionText(
        `${input.subject} above the ${severityWord} limit for more than ${levelDuration} — escalation ${levelNumber}. ${MANAGED_MARKER} (${input.markerSlot}) — do not edit manually.`,
      ),
      messageType: 'createMessage',
      selectedContacts: levelContacts.resolved,
      // Both tags: the alert classification and the level, so a fired
      // escalation is countable in the event log.
      eventTags: [input.eventCategoryId, input.escalationCategoryIds[levelNumber - 1] ?? null].filter(
        (id): id is string => id != null,
      ),
      type: 'occurrenceWithTill',
      condition: {
        // occValue = base repeats; time/timeFormat = the level's own duration.
        occValue: repeatCount,
        timeFormat: levelCondition.timeFormat,
        time: levelCondition.time,
      },
    })
  }

  return {
    title,
    message,
    description,
    // Derived from the duration at build time rather than read from the
    // stored occValue, so a poll-rate change reaches already-loaded policies.
    occValue: occFromDuration(baseCondition.time, baseCondition.timeFormat),
    nType: N_TYPE[alertTypeFor(entry.base, severity)],
    selectedContacts: base.resolved,
    eventTags: input.eventCategoryId ? [input.eventCategoryId] : [],
    activeEscalation: escalationMatrix.length > 0,
    escalationMatrix,
    warnings,
  }
}

/**
 * One engine trigger document for a device × channel × severity. Pure —
 * every account-varying input (category id, last value) comes resolved.
 */
export function buildTriggerPayload(input: BuildTriggerInput): BuiltTrigger {
  const { row, sensor, channel, severity, limit, entry, contacts } = input
  const sensorConfig = CBM_CONFIG.sensors[sensor]
  const severityLabel = CBM_CONFIG.severity[severity].label
  const slot = `${row.devName} ${sensorConfig.label} ${severityLabel} (${channel})`

  const deviceSensors = row.raw.sensors ?? []
  const channelMeta = deviceSensors.find((s) => s.sensorId === channel)
  const channelName = channelMeta?.sensorName || `${sensorConfig.label} ${channel}`
  // `||`, not `??`: an empty-string unitSelected entry must fall back too.
  const unit = row.raw.unitSelected?.[channel] || sensorConfig.defaultUnit
  const leftExp = `${row.devID}_${channel}`

  const content = composeAlertContent({
    slot,
    sensor,
    severity,
    limit,
    unit,
    titleTag: `${row.devID} ${channel}`,
    escalationTitleTag: row.devID,
    subject: channelName,
    markerSlot: `${row.devID}/${channel}/${severity}`,
    entry,
    contacts,
    eventCategoryId: input.eventCategoryId,
    escalationCategoryIds: input.escalationCategoryIds,
  })

  const payload: TriggerPayload = {
    state: input.state,
    deviceData: [{ sensorId: channel, sensorName: channelName, unit }],
    devID: row.devID,
    title: content.title,
    customShow: `1*${leftExp}+0`,
    leftExp,
    // 2 = greater-than ("Processed Reading g <limit>" in the platform UI).
    operator: 2,
    rightExp: limit,
    rightExpType: 'number',
    message: content.message,
    messageType: 'createMessage',
    description: content.description,
    checkRange: false,
    checkCustomRange: false,
    occValue: content.occValue,
    nType: content.nType,
    soundAlarmConfig: { active: false, alarmTone: 'assets/sounds/alarm.mp3', alarmDurationInSec: 30 },
    scope: { [leftExp]: input.lastValue ?? '0' },
    type: 1,
    condition: `Processed Reading g ${limit}`,
    selectedContacts: content.selectedContacts,
    intervals: [],
    timezone: currentTimezone(),
    eventTags: content.eventTags,
    tags: ['hidden'],
    activeEscalation: content.activeEscalation,
    escalationMatrix: content.escalationMatrix,
  }

  return { payload, warnings: content.warnings }
}

export interface NotifexpResponse {
  success: boolean
  data?: { _id?: string }
  errors?: unknown[]
}

/** Surface the platform's own error text (e.g. duplicate-title) verbatim. */
export function serverMessage(response: NotifexpResponse, fallback: string): string {
  return Array.isArray(response.errors) && response.errors.length > 0
    ? response.errors.map(String).join('; ')
    : fallback
}

interface CreateResponse extends NotifexpResponse {
  data?: { _id?: string; state?: string }
}

/** Create a trigger — returns the engine id. */
export async function createTrigger(payload: TriggerPayload): Promise<string> {
  // The create endpoint rejects a `state` field; fresh triggers start 'on'.
  // State changes go through setTriggerState.
  const { state: _state, ...createBody } = payload
  const response = await api.post<CreateResponse>('/account/notifexp', createBody)
  if (!response.success) {
    throw new Error(serverMessage(response, 'notifexp create returned success: false'))
  }
  const id = response.data?._id
  if (!id) {
    throw new Error('notifexp create returned no trigger id')
  }
  return id
}

interface ToggleResponse {
  success?: boolean
  data?: { _id?: string; state?: string }
}

/** Payload fields overlaid onto the stored doc for an in-place PUT. `state`
 *  is absent — PUT ignores it; it is restored via the toggle afterwards. */
const UPDATE_FIELDS = [
  'deviceData', 'devID', 'title', 'customShow', 'leftExp', 'operator',
  'rightExp', 'rightExpType', 'message', 'messageType', 'description',
  'checkRange', 'checkCustomRange', 'occValue', 'nType', 'soundAlarmConfig',
  'scope', 'type', 'condition', 'selectedContacts', 'intervals', 'timezone',
  'eventTags', 'tags', 'activeEscalation', 'escalationMatrix',
] as const

interface FullDocResponse {
  success?: boolean
  data?: Record<string, unknown> & { _id?: string; state?: string }
}

/**
 * In-place content edit: GET the full stored doc (side effect: state
 * flips), overlay our fields, PUT it back (server fields like devTypeID /
 * orgHostName / added_by pass through untouched — a lean body would fall
 * through to create-and-collide), then restore `desiredState` via the
 * toggle endpoint since PUT ignores `state`. The trigger id is stable.
 */
export async function updateTrigger(
  id: string,
  payload: TriggerPayload,
  desiredState: 'on' | 'off',
): Promise<void> {
  const fetched = await api.get<FullDocResponse>(`/account/notifexp/${id}`)
  if (!fetched?.success || !fetched.data?._id) {
    // A deleted id answers 200 with success:false; the sync falls back to
    // re-create.
    throw new Error(TRIGGER_GONE)
  }
  const doc: Record<string, unknown> = { ...fetched.data }
  for (const field of UPDATE_FIELDS) doc[field] = payload[field]
  const response = await api.put<NotifexpResponse>('/account/notifexp', doc)
  if (!response.success) {
    throw new Error(serverMessage(response, 'notifexp update returned success: false'))
  }
  // The fetch above flipped the stored state; put it back where it belongs.
  if (fetched.data.state !== desiredState) {
    await setTriggerState(id, desiredState)
  }
}

/** Marker for "the stored trigger no longer exists on the engine": the
 *  toggle GET on a deleted id returns 200 with success:false, not a 404. */
export const TRIGGER_GONE = 'stored trigger no longer exists on the engine'

/**
 * Set a trigger's state via the platform's toggle endpoint. The GET FLIPS
 * the state, so this reads the echoed state and flips a second time when
 * the first flip landed on the wrong side (stale tracking) — deterministic
 * regardless of what the engine currently holds.
 */
export async function setTriggerState(id: string, desired: 'on' | 'off'): Promise<void> {
  const first = await api.get<ToggleResponse>(`/account/notifexp/${id}`)
  if (!first?.success) {
    throw new Error(TRIGGER_GONE)
  }
  if (first.data?.state === desired || first.data?.state == null) return
  const second = await api.get<ToggleResponse>(`/account/notifexp/${id}`)
  if (!second?.success || (second.data?.state != null && second.data.state !== desired)) {
    throw new Error(`notifexp toggle could not reach state "${desired}"`)
  }
}

/** Delete an engine trigger; an already-gone trigger (404) counts as done. */
export async function deleteTrigger(id: string): Promise<void> {
  try {
    const response = await api.delete<{ success: boolean }>(`/account/notifexp/${id}`)
    if (!response.success) {
      throw new Error('notifexp delete returned success: false')
    }
  } catch (cause) {
    if (cause instanceof ApiError && cause.status === 404) return
    // Deleting an already-deleted trigger can 500. Verify with a GET — which
    // toggles state, so a second GET restores it before rethrowing. A missing
    // trigger means the goal is met.
    if (cause instanceof ApiError && cause.status >= 500) {
      try {
        const check = await api.get<{ success?: boolean; data?: { _id?: string } }>(
          `/account/notifexp/${id}`,
        )
        if (!check?.success || !check.data?._id) return
        await api.get(`/account/notifexp/${id}`).catch(() => {})
      } catch {
        return
      }
    }
    throw cause
  }
}
