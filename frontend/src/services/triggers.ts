import { api, ApiError } from './iosense/api'
import { CBM_CONFIG, type CbmLevel, type CbmSensorKey } from '../config/cbm'
import type { DeviceInventoryRow } from './cbmParser'
import {
  DEFAULT_BASE_TIME,
  DEFAULT_BASE_TIME_FORMAT,
  alertTypeFor,
  channelFor,
  durationFor,
  escalationRepeatCount,
  durationLabel,
  isConfiguredLevel,
  occFromDuration,
  type AlertChannel,
  type EscalationTimeFormat,
  type SensorAlertEntry,
} from './alertConfig'
import { contactByKey, type Contact, type ContactMobile } from './contacts'
import { escalationTiming, sanitizeMatrixTextEnabled } from './appSettings'

/**
 * Trigger-engine documents (custom endpoints; every rule below proven live
 * via cURL probes on 2026-08-18 — not in the MCP registry):
 *
 *   create:  POST /account/notifexp        → { success, data: {_id} }
 *   update:  PUT /account/notifexp        → in-place edit, id stable. The
 *            body must be the FULL STORED DOC (server fields like
 *            devTypeID/orgHostName/added_by included) with edits applied —
 *            a lean create-shape body falls through to create-and-collide
 *            ("An trigger already exists with this title"). PUT IGNORES
 *            the `state` field (stored state survives).
 *   delete:  DELETE /account/notifexp/{id} → { success }
 *   toggle:  GET /account/notifexp/{id}    → FLIPS `state` on/off AND
 *            echoes the full stored doc (the update flow's doc source;
 *            non-idempotent — setTriggerState re-flips when needed).
 *
 * escalationMatrix string fields (title/message/description) reject the
 * NON-ASCII EM DASH (U+2014) as a bare "Invalid data" — bisected on the
 * platform's own trigger page 2026-08-31: "(", ")", "[", "]", "/" and ":"
 * are all fine there. (The 2026-08-18 probes had over-generalised this into
 * a full character whitelist.) Top-level fields accept everything. See the
 * `sanitizeMatrixText` setting. There is NO occ cap (matrix
 * occValue 720 accepted on POST and PUT). There is NO list endpoint — the
 * app stores every id it creates in cbmAlerts.triggers.
 */

/**
 * Engine `nType`: how often a breached trigger notifies. 'borderCross'
 * fires once when the limit is crossed; 'alwaysAlert' keeps alerting while
 * the breach persists. Only 'borderCross' is cURL-proven from this app —
 * 'alwaysAlert' comes from the endpoint contract; if the engine ever
 * rejects it, this map is the single place to fix.
 */
export const N_TYPE = { once: 'borderCross', always: 'alwaysAlert' } as const
export type NType = (typeof N_TYPE)[keyof typeof N_TYPE]

/** Bump when the payload mapping changes → forces a re-sync for all. */
export const TRIGGER_BUILDER_VERSION = 14

/**
 * escalationMatrix title/message/description: swap the EM DASH for an ASCII
 * hyphen, and nothing else.
 *
 * The user bisected the engine's "Invalid data" character by character on
 * the platform's own trigger page (2026-08-31): parens, brackets, "/" and
 * ":" are all accepted in matrix strings — only the non-ASCII em dash
 * (U+2014) is refused. The old whitelist flattening ("mm/s" → "mm-s",
 * "(Critical)" → "Critical") was far broader than the real rule and
 * threw away readable copy for nothing. The en dash is mapped too: same
 * character class, and it costs nothing.
 *
 * Gated by the `sanitizeMatrixText` SETTING (default on) rather than a
 * constant, so the dash can be re-tried against the live engine without a
 * rebuild — see services/appSettings.ts.
 */
export function sanitizeMatrixText(text: string): string {
  if (!sanitizeMatrixTextEnabled()) return text
  return text.replace(/[—–]/g, '-')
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
  // NO escalationType here: stored docs carry it (server-derived), but the
  // strict create validator rejects it in a request body — the platform
  // UI's own create omits it (cURL-proven 2026-08-18).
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
 * Contact → engine contact, carrying ONLY the addresses this policy notifies.
 *
 * The engine has no channel field: it delivers to whatever address books it
 * finds on the contact, which is why an unpruned payload alerts on mail AND
 * SMS at once. Pruning the arrays is therefore how the app expresses channel.
 * whatsapp/calls are always emptied — they are never selectable in this app,
 * so forwarding them would add channels the user never chose.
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

  // Title = "{channelSensorName} ({Severity}) [{devID}]". The engine's
  // unique-title rule is ACCOUNT-WIDE (proven live 2026-08-11: 190 bulk
  // creates collided on clean titles) and the platform composes the email
  // subject as "ALERT: {title} {devName}" — so the devID is the compact
  // unique part that avoids printing the device name twice. A sibling
  // channel sharing the display name additionally gets the channel id.
  // With this format a duplicate-title rejection can only mean an
  // unmanaged orphan of OURS — surfaced as a warning, never worked around
  // by creating a second alerting trigger.
  const siblingSameName = sensorConfig.sensorIds.some(
    (id) =>
      id !== channel &&
      deviceSensors.some(
        (s) => s.sensorId === id && (s.sensorName || `${sensorConfig.label} ${id}`) === channelName,
      ),
  )
  const title = `${channelName} (${severityLabel}) [${row.devID}${siblingSameName ? ` ${channel}` : ''}]`

  const base = resolveRecipients(entry.base?.recipients ?? [], contacts, entry.channels)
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
  const message = `${channelName} crossed the ${severityWord} limit of ${limit} ${unit} — above for more than ${baseDuration}`
  const description = `${channelName} above the ${severityWord} limit for more than ${baseDuration}. Auto-managed by CBM Trigger Management (${row.devID}/${channel}/${severity}) — do not edit manually.`

  const escalationMatrix: TriggerEscalationEntry[] = []
  for (const level of entry.escalations.filter(isConfiguredLevel)) {
    const levelContacts = resolveRecipients(level.recipients, contacts, entry.channels)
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
    /**
     * The escalation's timing value. Under 'baseRepeats' (default) the engine
     * counts BASE REPEATS, not datapoints — a 2hr level on a 1hr base is 2.
     * It has to divide exactly: the field takes integers only, so a level that
     * does not is skipped rather than rounded into a wrong alert time.
     */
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
      // Same rich copy as the top-level fields now that the whitelist is
      // lifted: the real unit ("mm/s"), em-dashes, and the parenthesised
      // slot marker. sanitizeMatrixText is a no-op unless the flag is
      // flipped back — kept around only as the rollback path.
      title: sanitizeMatrixText(`${title} ${ordinal(levelNumber)} Escalation`),
      message: sanitizeMatrixText(
        `${channelName} still above the ${severityWord} limit of ${limit} ${unit} — for more than ${levelDuration}`,
      ),
      description: sanitizeMatrixText(
        `${channelName} above the ${severityWord} limit for more than ${levelDuration} — escalation ${levelNumber}. Auto-managed by CBM Trigger Management (${row.devID}/${channel}/${severity}) — do not edit manually.`,
      ),
      messageType: 'createMessage',
      selectedContacts: levelContacts.resolved,
      eventTags: [],
      type: 'occurrenceWithTill',
      condition: {
        // occValue = base repeats (see above); time/timeFormat still carry
        // the level's own absolute duration, unchanged.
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
    // Re-derived from the duration rather than reusing the stored occValue:
    // that number was computed by the sanitizer at load time, so a poll-rate
    // change would otherwise not reach already-loaded policies.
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
    // NO top-level escalationType: the platform UI's create omits it (the
    // server derives it) and the strict create validator rejects extras.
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
  // The CREATE endpoint rejects the extra `state` field as "Invalid data"
  // (observed live 2026-08-10) — POST without it; fresh triggers start
  // 'on' engine-side. State changes go through setTriggerState.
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

/** Lean payload fields overlaid onto the stored doc for an in-place PUT.
 *  `state` is deliberately absent — PUT ignores it (proven live); state is
 *  restored via the toggle endpoint afterwards. */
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
    // Same live behavior as the toggle: a deleted id answers 200 with
    // success:false. The sync's update op falls back to re-create.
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

/** Marker for "the stored trigger no longer exists on the engine". The
 *  toggle GET on a deleted id returns HTTP 200 with success:false — NOT a
 *  404 (observed live 2026-08-19) — so the sync matches on this message to
 *  clear the ref and recreate. */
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
    // The platform 500s when deleting an already-deleted trigger (observed
    // live 2026-08-10). Verify existence with a GET — but GET on this
    // endpoint TOGGLES the trigger's state, so on success a SECOND GET
    // restores it before rethrowing. Missing trigger → goal met, return.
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
