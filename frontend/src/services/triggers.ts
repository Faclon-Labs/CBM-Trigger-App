import { api, ApiError } from './iosense/api'
import { CBM_CONFIG, type CbmLevel, type CbmSensorKey } from '../config/cbm'
import type { DeviceInventoryRow } from './cbmParser'
import {
  DEFAULT_BASE_TIME,
  DEFAULT_BASE_TIME_FORMAT,
  alertTypeFor,
  channelFor,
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
 * escalationMatrix title/message/description reject the non-ASCII em dash
 * (U+2014) as a bare "Invalid data"; parentheses, brackets, "/" and ":" are
 * accepted, and top-level fields accept everything. See sanitizeMatrixText.
 * There is no occValue cap and no list endpoint — the app stores every id
 * it creates in cbmAlerts.triggers.
 */

/**
 * Engine `nType`: 'borderCross' alerts once when the limit is crossed;
 * 'alwaysAlert' keeps alerting while the breach persists.
 */
export const N_TYPE = { once: 'borderCross', always: 'alwaysAlert' } as const
export type NType = (typeof N_TYPE)[keyof typeof N_TYPE]

/** Bump when the payload mapping changes → forces a re-sync for all. */
export const TRIGGER_BUILDER_VERSION = 17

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
 * spelling; dB and other plain units pass through. deviceData.unit keeps
 * the real unit — only composed text uses this.
 */
const UNIT_TEXT: Record<string, string> = {
  'mm/s': 'mm-s',
  'm/s²': 'm-s2',
  '°C': 'degree celsius',
}

export function engineUnitLabel(unit: string): string {
  if (!sanitizeTriggerTextEnabled()) return unit
  const mapped = UNIT_TEXT[unit]
  if (mapped) return mapped
  return unit.replace(/\//g, '-').replace(/²/g, '2').replace(/³/g, '3').replace(/°/g, 'deg ').trim()
}

/** 1 → "1st", 2 → "2nd", 3 → "3rd", 4 → "4th"… (escalation email titles). */
function ordinal(n: number): string {
  return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`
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
 * One engine trigger document for a device × channel × severity. Pure —
 * every account-varying input (category id, last value) comes resolved.
 */
export function buildTriggerPayload(input: BuildTriggerInput): BuiltTrigger {
  const { row, sensor, channel, severity, limit, entry, contacts } = input
  const warnings: string[] = []
  const sensorConfig = CBM_CONFIG.sensors[sensor]
  const severityLabel = CBM_CONFIG.severity[severity].label
  const slot = `${row.devName} ${sensorConfig.label} ${severityLabel} (${channel})`

  const deviceSensors = row.raw.sensors ?? []
  const channelMeta = deviceSensors.find((s) => s.sensorId === channel)
  const channelName = channelMeta?.sensorName || `${sensorConfig.label} ${channel}`
  // `||`, not `??`: an empty-string unitSelected entry must fall back too.
  const unit = row.raw.unitSelected?.[channel] || sensorConfig.defaultUnit
  const leftExp = `${row.devID}_${channel}`

  // Title = "{channelSensorName} ({Severity}) [{devID}]". Titles are unique
  // account-wide and the platform composes the email subject as
  // "ALERT: {title} {devName}", so the devID is the compact unique part that
  // avoids repeating the device name. A sibling channel sharing the display
  // name additionally gets the channel id. A duplicate-title rejection can
  // therefore only mean an unmanaged orphan of ours — surfaced as a warning,
  // never worked around by creating a second alerting trigger.
  const siblingSameName = sensorConfig.sensorIds.some(
    (id) =>
      id !== channel &&
      deviceSensors.some(
        (s) => s.sensorId === id && (s.sensorName || `${sensorConfig.label} ${id}`) === channelName,
      ),
  )
  const title = sanitizeTriggerText(
    `${channelName} (${severityLabel}) [${row.devID}${siblingSameName ? ` ${channel}` : ''}]`,
  )
  const unitText = engineUnitLabel(unit)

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

  // Email copy: the platform composes the subject as "ALERT: {title}" +
  // "{message}" and the body prints message + a "Device:-" line, so neither
  // repeats the device name or the sensor name in brackets. The breach
  // duration comes from the base condition (occ = duration / poll rate).
  const severityWord = severityLabel.toLowerCase()
  // Every duration below is the one THIS severity waits: a split slot
  // makes warning and critical differ (durationFor resolves both shapes).
  const baseCondition = entry.base
    ? durationFor(entry.base, severity)
    : { occValue: occFromDuration(DEFAULT_BASE_TIME, DEFAULT_BASE_TIME_FORMAT), time: DEFAULT_BASE_TIME, timeFormat: DEFAULT_BASE_TIME_FORMAT }
  const baseDuration = durationLabel(baseCondition)
  const message = sanitizeTriggerText(
    `${channelName} crossed the ${severityWord} limit of ${limit} ${unitText} — above for more than ${baseDuration}`,
  )
  const description = sanitizeDescriptionText(
    `${channelName} above the ${severityWord} limit for more than ${baseDuration}. Auto-managed by CBM Trigger Management (${row.devID}/${channel}/${severity}) — do not edit manually.`,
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
    escalationMatrix.push({
      level: levelNumber,
      // Escalation email subject: "ALERT: {title} {ordinal} Escalation".
      title: sanitizeTriggerText(`${title} ${ordinal(levelNumber)} Escalation`),
      message: sanitizeTriggerText(
        `${channelName} still above the ${severityWord} limit of ${limit} ${unitText} — for more than ${levelDuration}`,
      ),
      description: sanitizeDescriptionText(
        `${channelName} above the ${severityWord} limit for more than ${levelDuration} — escalation ${levelNumber}. Auto-managed by CBM Trigger Management (${row.devID}/${channel}/${severity}) — do not edit manually.`,
      ),
      messageType: 'createMessage',
      selectedContacts: levelContacts.resolved,
      eventTags: [],
      type: 'occurrenceWithTill',
      condition: {
        // occValue = base repeats; time/timeFormat = the level's own duration.
        occValue: repeatCount,
        timeFormat: levelCondition.timeFormat,
        time: levelCondition.time,
      },
    })
  }

  const payload: TriggerPayload = {
    state: input.state,
    deviceData: [{ sensorId: channel, sensorName: channelName, unit }],
    devID: row.devID,
    title,
    customShow: `1*${leftExp}+0`,
    leftExp,
    // 2 = greater-than ("Processed Reading g <limit>" in the platform UI).
    operator: 2,
    rightExp: limit,
    rightExpType: 'number',
    message,
    messageType: 'createMessage',
    description,
    checkRange: false,
    checkCustomRange: false,
    // Derived from the duration at build time rather than read from the
    // stored occValue, so a poll-rate change reaches already-loaded policies.
    occValue: occFromDuration(baseCondition.time, baseCondition.timeFormat),
    nType: N_TYPE[alertTypeFor(entry.base, severity)],
    soundAlarmConfig: { active: false, alarmTone: 'assets/sounds/alarm.mp3', alarmDurationInSec: 30 },
    scope: { [leftExp]: input.lastValue ?? '0' },
    type: 1,
    condition: `Processed Reading g ${limit}`,
    selectedContacts: base.resolved,
    intervals: [],
    timezone: currentTimezone(),
    eventTags: input.eventCategoryId ? [input.eventCategoryId] : [],
    tags: ['hidden'],
    activeEscalation: escalationMatrix.length > 0,
    escalationMatrix,
  }

  return { payload, warnings }
}

interface NotifexpResponse {
  success: boolean
  data?: { _id?: string }
  errors?: unknown[]
}

/** Surface the platform's own error text (e.g. duplicate-title) verbatim. */
function serverMessage(response: NotifexpResponse, fallback: string): string {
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
