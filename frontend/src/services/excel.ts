import { CBM_CONFIG, type CbmSensorKey } from '../config/cbm'
import { getUiSettingsSnapshot } from './uiSettings'
import type { DeviceInventoryRow } from './cbmParser'
import type { Contact } from './contacts'
import {
  DEFAULT_BASE_TIME,
  alertTypeFor,
  defaultBase,
  durationFromMinutes,
  escalationFromMinutes,
  isSplit,
  levelMinutes,
  minutesFor,
  type AlertChannel,
  type AlertSeverityScope,
  type AlertType,
  type BaseNotification,
  type CbmAlertConfig,
  type Duration,
  type EscalationLevel,
  type SensorAlertEntry,
  type ThresholdOverride,
} from './alertConfig'

/**
 * Sensor-scoped Excel bulk config.
 *
 * WRITE (template / export): exceljs, lazy-imported — identity + limit
 * columns are locked behind sheet protection, cells centered, header bold.
 * READ (upload): SheetJS, lazy-imported — tolerant header + duration parsing.
 */

/** 1 → "1st", 2 → "2nd", 3 → "3rd", 4 → "4th"… (template has few levels). */
function ordinal(n: number): string {
  return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`
}

const FIXED_HEADERS = [
  'Device Name',
  'Sensor',
  'Warning Limit',
  'Critical Limit',
  'Status',
  // Engine nType: "Once" (borderCross) or "Always" (alwaysAlert); a split
  // policy writes "Once | Always" (warning | critical).
  'Alert Type',
  // Base notification = the trigger's own recipients + breach duration.
  // Left empty, the base is seeded from level-1 recipients at 30min.
  'Base Duration (min/hr)',
  'Base Recipients',
  // NO occurrence column: the engine value is derived from the duration at
  // the 10s poll rate — nothing to fill in, so nothing to show.
  // Channels are POLICY-scoped (one choice per recipient across base and
  // every level), so they get ONE column rather than a marker smeared
  // through each recipient cell: "devi@x.io=mail; vijay@x.io=mail+sms".
  // Blank = mail for everyone.
  'Recipient Channels',
  // Severity scope is policy-scoped the same way: "vijay@x.io=critical"
  // means that person gets only the critical trigger. Blank = both.
  'Recipient Severities',
]
/** First N columns are read-only reference data (locked under protection). */
const LOCKED_COLUMN_COUNT = 4

const durationHeader = (level: number) => `${ordinal(level)} Escalation Duration (min/hr)`
const recipientsHeader = (level: number) => `${ordinal(level)} Escalation Recipients`

/** 30 → "30min", 120 → "2hr" — the format users type back in. */
export function formatDurationCell(minutes: number): string {
  return minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60}hr` : `${minutes}min`
}

/**
 * A slot's duration cell: "30min" when both severities share it,
 * "30min | 1hr" (warning | critical) when the slot is split.
 */
function durationCell(slot: SplitSlot | undefined): string {
  if (!slot || slot.time <= 0) return ''
  if (!isSplit(slot)) return formatDurationCell(levelMinutes(slot))
  return `${formatDurationCell(minutesFor(slot, 'warning'))} | ${formatDurationCell(minutesFor(slot, 'critical'))}`
}

/**
 * Recipient Channels cell: "devi@x.io=mail; vijay@x.io=mail+sms". Only
 * recipients that differ from the mail default are written, so the common
 * all-mail policy leaves the cell empty.
 */
function channelsCell(entry: SensorAlertEntry | undefined): string {
  if (!entry?.channels) return ''
  const keys = new Set([
    ...(entry.base?.recipients ?? []),
    ...entry.escalations.flatMap((e) => e.recipients),
  ])
  const parts: string[] = []
  for (const key of keys) {
    const channel = entry.channels[key]
    if (channel == null || channel === 'email') continue
    parts.push(`${key}=${channel === 'both' ? 'mail+sms' : 'sms'}`)
  }
  return parts.join('; ')
}

/**
 * "devi@x.io=mail; vijay@x.io=sms" → channel map. Unknown words and unknown
 * recipients are ignored rather than failing the row: the channel is an
 * optional refinement, and rejecting a whole device over a typo here would
 * be a worse trade than falling back to mail.
 */
export function parseChannelsCell(value: unknown): Record<string, AlertChannel> {
  const raw = String(value ?? '').trim()
  if (raw === '') return {}
  const map: Record<string, AlertChannel> = {}
  for (const part of raw.split(';')) {
    const [rawKey, rawChannel] = part.split('=')
    const key = (rawKey ?? '').trim().toLowerCase()
    if (!key || rawChannel == null) continue
    const word = rawChannel.trim().toLowerCase().replace(/[^a-z+]/g, '')
    if (word === 'mail' || word === 'email') map[key] = 'email'
    else if (word === 'sms' || word === 'phone' || word === 'text') map[key] = 'sms'
    else if (word === 'mail+sms' || word === 'sms+mail' || word === 'both') map[key] = 'both'
  }
  return map
}

/**
 * Recipient Severities cell: "vijay@x.io=critical; devi@x.io=warning".
 * Only recipients narrower than the both-severities default are written,
 * so the common case leaves the cell empty.
 */
function severitiesCell(entry: SensorAlertEntry | undefined): string {
  if (!entry?.severities) return ''
  const keys = new Set([
    ...(entry.base?.recipients ?? []),
    ...entry.escalations.flatMap((e) => e.recipients),
  ])
  const parts: string[] = []
  for (const key of keys) {
    const scope = entry.severities[key]
    if (scope === 'warning' || scope === 'critical') parts.push(`${key}=${scope}`)
  }
  return parts.join('; ')
}

/**
 * "vijay@x.io=critical" → severity-scope map. Same leniency as the channel
 * cell: unknown words and unknown recipients are ignored, falling back to
 * both severities.
 */
export function parseSeveritiesCell(value: unknown): Record<string, AlertSeverityScope> {
  const raw = String(value ?? '').trim()
  if (raw === '') return {}
  const map: Record<string, AlertSeverityScope> = {}
  for (const part of raw.split(';')) {
    const [rawKey, rawScope] = part.split('=')
    const key = (rawKey ?? '').trim().toLowerCase()
    if (!key || rawScope == null) continue
    const word = rawScope.trim().toLowerCase().replace(/[^a-z+]/g, '')
    if (word === 'warning' || word === 'critical' || word === 'both') map[key] = word
  }
  return map
}

/** Alert Type cell: "Once", "Always", or "Once | Always" when split. */
function alertTypeCell(base: BaseNotification | undefined): string {
  if (!base) return ''
  const word = (t: AlertType) => (t === 'always' ? 'Always' : 'Once')
  const warning = alertTypeFor(base, 'warning')
  const critical = alertTypeFor(base, 'critical')
  return warning === critical ? word(warning) : `${word(warning)} | ${word(critical)}`
}

type SplitSlot = Duration & { bySeverity?: { warning: Duration; critical: Duration } }

/**
 * "30min" → one value for both severities; "30min | 1hr" → warning |
 * critical. Returns minutes per severity, or null when a half is
 * unparseable (the caller flags the row).
 */
export function parseDurationCell(
  value: unknown,
): { warning: number; critical: number; split: boolean } | null {
  const raw = String(value ?? '').trim()
  const parts = raw.split('|').map((p) => p.trim())
  if (parts.length > 2) return null
  const warning = parseDurationValue(parts[0])
  if (warning == null) return null
  if (parts.length === 1) return { warning, critical: warning, split: false }
  const critical = parseDurationValue(parts[1])
  if (critical == null) return null
  return { warning, critical, split: warning !== critical }
}

/** "Once" / "Always" / "Once | Always" → per-severity alert types. */
export function parseAlertTypeCell(
  value: unknown,
): { warning: AlertType; critical: AlertType } | null {
  const raw = String(value ?? '').trim()
  if (raw === '') return { warning: 'once', critical: 'once' }
  const word = (part: string): AlertType | null => {
    const key = part.trim().toLowerCase().replace(/[^a-z]/g, '')
    if (key === 'once' || key === 'alertonce' || key === 'bordercross') return 'once'
    if (key === 'always' || key === 'alertalways' || key === 'alwaysalert' || key === 'repeat')
      return 'always'
    return null
  }
  const parts = raw.split('|')
  if (parts.length > 2) return null
  const warning = word(parts[0])
  if (!warning) return null
  if (parts.length === 1) return { warning, critical: warning }
  const critical = word(parts[1])
  if (!critical) return null
  return { warning, critical }
}

/**
 * "30" | "30min" | "30m" | "2hr" | "2h" | "1.5hr" (any case, spaces ok)
 * → minutes; null when unparseable/empty.
 */
export function parseDurationValue(value: unknown): number | null {
  if (value == null || value === '') return null
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  const match = String(value)
    .trim()
    .toLowerCase()
    .match(/^([\d.]+)\s*(hr|hrs|hour|hours|h|min|mins|minute|minutes|m)?$/)
  if (!match) return null
  const amount = Number(match[1])
  if (!Number.isFinite(amount) || amount <= 0) return null
  const isHours = match[2] != null && match[2].startsWith('h')
  return isHours ? amount * 60 : amount
}

export interface ParsedUploadRow {
  devID: string
  sensor: CbmSensorKey
  entry: SensorAlertEntry
  /** File carried its own Base Recipients (wins over any existing base). */
  hasExplicitBase: boolean
  /** Threshold values in the file that differ from current metadata. */
  thresholdDiff: { warning?: number; critical?: number }
}

export interface UploadResult {
  sensor: CbmSensorKey | null
  rows: ParsedUploadRow[]
  /** Human-readable reasons for skipped rows — ANY entry blocks the apply. */
  skipped: string[]
  /** Devices whose threshold cells differ from current values (not applied). */
  thresholdDiffs: { devName: string; warning?: number; critical?: number }[]
}

function maxEscalations(rows: DeviceInventoryRow[], config: CbmAlertConfig, sensor: CbmSensorKey) {
  return Math.max(
    1,
    ...rows.map((r) => config.devices[r.devID]?.[sensor]?.escalations.length ?? 0),
  )
}

export function downloadBuffer(buffer: ArrayBuffer, filename: string) {
  const blob = new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

async function writeSensorWorkbook(
  rows: DeviceInventoryRow[],
  config: CbmAlertConfig,
  sensor: CbmSensorKey,
  filename: string,
  minLevels: number,
): Promise<void> {
  const ExcelJS = (await import('exceljs')).default
  const sensorConfig = CBM_CONFIG.sensors[sensor]
  // Include table columns added but not yet configured (empty, ready to fill).
  const levels = Math.max(maxEscalations(rows, config, sensor), minLevels)

  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet(`${sensorConfig.label} alerts`)
  // Header row + device-name column stay on screen while scrolling.
  sheet.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }]

  const headers = [
    ...FIXED_HEADERS,
    ...Array.from({ length: levels }, (_, i) => [durationHeader(i + 1), recipientsHeader(i + 1)]).flat(),
  ]
  sheet.columns = headers.map((header, i) => ({
    header,
    width:
      i === 0
        ? 34
        : i >= FIXED_HEADERS.length
          ? (i - FIXED_HEADERS.length) % 2 === 0
            ? 30
            : 42
          : header === 'Base Recipients'
            ? 42
            : header === 'Base Duration (min/hr)'
              ? 22
              : header === 'Alert Type'
                ? 18
                : 16,
  }))

  // Devices always read A→Z in the sheet, whatever the table is sorted by.
  const ordered = [...rows].sort((a, b) =>
    a.devName.localeCompare(b.devName, undefined, { numeric: true, sensitivity: 'base' }),
  )
  for (const row of ordered) {
    const entry = config.devices[row.devID]?.[sensor]
    const pair = row.thresholds[sensor]
    // Effective limits: manual override wins over device metadata.
    const warning = entry?.thresholdOverride?.warning ?? pair.warning
    const critical = entry?.thresholdOverride?.critical ?? pair.critical
    const cells: (string | number)[] = [
      row.devName,
      sensorConfig.label,
      warning ?? '',
      critical ?? '',
      entry?.enabled ? 'enabled' : 'disabled',
      alertTypeCell(entry?.base),
      durationCell(entry?.base),
      entry?.base?.recipients.join('; ') ?? '',
      channelsCell(entry),
      severitiesCell(entry),
    ]
    for (let i = 0; i < levels; i++) {
      const esc = entry?.escalations[i]
      cells.push(durationCell(esc))
      cells.push(esc?.recipients.join('; ') ?? '')
    }
    sheet.addRow(cells)
  }

  sheet.eachRow((row, rowNumber) => {
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.alignment = { horizontal: 'center', vertical: 'middle' }
      if (rowNumber === 1) {
        cell.font = { bold: true }
        // Header row stays locked entirely.
      } else {
        // Identity + limits are reference data; status, base and escalation
        // columns stay editable.
        cell.protection = { locked: colNumber <= LOCKED_COLUMN_COUNT }
      }
    })
  })

  await sheet.protect('', {
    selectLockedCells: true,
    selectUnlockedCells: true,
    formatColumns: true,
    formatRows: true,
  })

  downloadBuffer(await workbook.xlsx.writeBuffer(), filename)
}

export async function buildTemplate(
  rows: DeviceInventoryRow[],
  config: CbmAlertConfig,
  sensor: CbmSensorKey,
  minLevels = 1,
): Promise<void> {
  await writeSensorWorkbook(rows, config, sensor, `cbm-alerts-${sensor}.xlsx`, minLevels)
}

/** Sensor-scoped export of a selection (bulk action bar). */
export async function exportSelected(
  rows: DeviceInventoryRow[],
  config: CbmAlertConfig,
  sensor: CbmSensorKey,
  minLevels = 1,
): Promise<void> {
  await writeSensorWorkbook(rows, config, sensor, `cbm-alerts-${sensor}-selected.xlsx`, minLevels)
}

function asNumber(value: unknown): number | null {
  if (value == null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

/**
 * Map a raw sheet record to canonical keys. Header matching is tolerant:
 * case/punctuation-insensitive, and the legacy machine names
 * (devName, esc1_minutes, …) still work.
 */
function normalizeRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [rawKey, value] of Object.entries(record)) {
    const key = rawKey.toLowerCase().replace(/[^a-z0-9]/g, '')
    if (key === 'devicename' || key === 'devname') out.devName = value
    else if (key === 'sensor') out.sensor = value
    else if (key === 'warninglimit' || key === 'warning') out.warning = value
    else if (key === 'criticallimit' || key === 'critical') out.critical = value
    else if (key === 'status') out.status = value
    else if (key === 'alerttype') out.alertType = value
    else if (key.startsWith('baseduration')) out.baseDuration = value
    else if (key === 'baserecipients') out.baseRecipients = value
    else if (key === 'recipientchannels' || key === 'channels') out.channels = value
    else if (key === 'recipientseverities' || key === 'severities') out.severities = value
    // 'baseoccurrencevalue' etc. deliberately ignored — occ is derived.
    else {
      const duration =
        key.match(/^(\d+)(?:st|nd|rd|th)escalationduration/) ?? key.match(/^esc(\d+)minutes$/)
      if (duration) {
        out[`esc${duration[1]}_minutes`] = value
        continue
      }
      const recipients =
        key.match(/^(\d+)(?:st|nd|rd|th)escalationrecipients/) ?? key.match(/^esc(\d+)recipients$/)
      if (recipients) out[`esc${recipients[1]}_recipients`] = value
    }
  }
  return out
}

/** Loose syntax gate — the account check below is the real filter. */
const EMAIL_RE = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/

/**
 * Split a recipients cell and validate every address: a typo like
 * "vijay.chiintala@jsw.in" parses fine but matches no account contact, and
 * the engine would silently drop it at sync time — so it is rejected here,
 * while the file can still be fixed and re-uploaded.
 */
function parseRecipients(
  cell: unknown,
  known: Set<string> | null,
  label: string,
  problems: string[],
): string[] {
  const entries = String(cell ?? '')
    .split(/[;,]/)
    .map((s) => s.trim())
    .filter(Boolean)
  const valid: string[] = []
  for (const email of entries) {
    if (!EMAIL_RE.test(email)) {
      problems.push(`${label}: "${email}" is not a valid email address`)
      continue
    }
    if (known && !known.has(email.toLowerCase())) {
      problems.push(`${label}: "${email}" is not an account contact (check the spelling)`)
      continue
    }
    valid.push(email)
  }
  return valid
}

export async function parseUpload(
  file: File,
  rows: DeviceInventoryRow[],
  /** Account contacts (incl. group members) — recipients must resolve to
   *  one of these. An empty list disables the check rather than failing
   *  every row (the contacts fetch may simply have failed). */
  contacts: Contact[] = [],
): Promise<UploadResult> {
  const XLSX = await import('xlsx')
  const book = XLSX.read(await file.arrayBuffer())
  const sheet = book.Sheets[book.SheetNames[0]]
  const rawRecords = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: '' })
  const records = rawRecords.map(normalizeRecord)

  // Rows are matched by device NAME (the file carries no devID).
  const byName = new Map<string, DeviceInventoryRow[]>()
  for (const row of rows) {
    const key = row.devName.trim().toLowerCase()
    byName.set(key, [...(byName.get(key) ?? []), row])
  }
  const validSensors = new Set(CBM_CONFIG.sensorOrder)
  const knownEmails =
    contacts.length > 0
      ? new Set(contacts.flatMap((c) => (c.email ? [c.email.toLowerCase()] : [])))
      : null
  const result: UploadResult = { sensor: null, rows: [], skipped: [], thresholdDiffs: [] }

  for (const [index, record] of records.entries()) {
    const line = `row ${index + 2}` // +2: 1-based + header row
    // Anything this row adds to `skipped` disqualifies it: a flagged row is
    // never imported in part (the wizard blocks on the whole file anyway).
    const problemsBefore = result.skipped.length
    const devName = String(record.devName ?? '').trim()
    const sensor = String(record.sensor ?? '').trim().toLowerCase() as CbmSensorKey

    if (!devName) {
      result.skipped.push(`${line}: missing device name`)
      continue
    }
    if (!validSensors.has(sensor)) {
      result.skipped.push(`${line} (${devName}): unknown sensor "${record.sensor}"`)
      continue
    }
    result.sensor = result.sensor ?? sensor
    if (sensor !== result.sensor) {
      result.skipped.push(`${line} (${devName}): sensor "${sensor}" differs from the file's sensor "${result.sensor}"`)
      continue
    }
    const matches = byName.get(devName.toLowerCase()) ?? []
    if (matches.length === 0) {
      result.skipped.push(`${line}: unknown device "${devName}"`)
      continue
    }
    if (matches.length > 1) {
      result.skipped.push(`${line}: device name "${devName}" is ambiguous (${matches.length} devices)`)
      continue
    }
    const device = matches[0]
    const devID = device.devID

    const escalations: EscalationLevel[] = []
    for (let i = 1; ; i++) {
      if (!(`esc${i}_minutes` in record) && !(`esc${i}_recipients` in record)) break
      const rawDuration = record[`esc${i}_minutes`]
      const duration = parseDurationCell(rawDuration)
      const rawRecipients = record[`esc${i}_recipients`]
      const recipients = parseRecipients(
        rawRecipients,
        knownEmails,
        `${line} (${devName}): escalation ${i} recipient`,
        result.skipped,
      )
      const durationEmpty = rawDuration == null || String(rawDuration).trim() === ''
      const recipientsEmpty = String(rawRecipients ?? '').trim() === ''
      if (durationEmpty && recipientsEmpty) continue
      if (duration == null || recipients.length === 0) {
        result.skipped.push(
          `${line} (${devName}): escalation ${i} needs a duration like "30min", "2hr" or "30min | 1hr" (warning | critical) and recipients`,
        )
        continue
      }
      escalations.push({
        ...escalationFromMinutes(duration.warning, recipients),
        ...(duration.split
          ? {
              bySeverity: {
                warning: durationFromMinutes(duration.warning),
                critical: durationFromMinutes(duration.critical),
              },
            }
          : {}),
      })
    }

    const status = String(record.status ?? '').trim().toLowerCase()
    // Explicit Base columns win; empty base cells fall back to seeding the
    // base from level-1 recipients (same rule as legacy-config migration).
    // The occurrence value is ALWAYS recalculated from the duration — the
    // sheet's "Base Occurrence Value" column is informational and ignored.
    const baseRecipients = parseRecipients(
      record.baseRecipients,
      knownEmails,
      `${line} (${devName}): base recipient`,
      result.skipped,
    )
    const hasExplicitBase = baseRecipients.length > 0
    // Alert Type applies to the base trigger (engine nType) — validated even
    // when the base is seeded from level 1, so a typo never passes silently.
    const rawAlertType = record.alertType
    const alertTypes = parseAlertTypeCell(rawAlertType)
    if (alertTypes == null) {
      result.skipped.push(
        `${line} (${devName}): alert type "${String(rawAlertType)}" must be "Once", "Always" or "Once | Always"`,
      )
    }
    const alertBlock = (side: 'warning' | 'critical') =>
      alertTypes?.[side] === 'always' ? { alertType: 'always' as const } : {}
    let base: SensorAlertEntry['base'] | null = null
    if (hasExplicitBase) {
      const duration = parseDurationCell(record.baseDuration ?? '')
      if (record.baseDuration != null && String(record.baseDuration).trim() !== '' && duration == null) {
        result.skipped.push(
          `${line} (${devName}): base duration must look like "30min", "2hr" or "30min | 1hr" (warning | critical)`,
        )
      }
      const resolved = duration ?? {
        warning: DEFAULT_BASE_TIME,
        critical: DEFAULT_BASE_TIME,
        split: false,
      }
      base = {
        ...durationFromMinutes(resolved.warning),
        recipients: baseRecipients,
        ...alertBlock('warning'),
        ...(resolved.split || alertTypes?.warning !== alertTypes?.critical
          ? {
              bySeverity: {
                warning: { ...durationFromMinutes(resolved.warning), ...alertBlock('warning') },
                critical: { ...durationFromMinutes(resolved.critical), ...alertBlock('critical') },
              },
            }
          : {}),
      }
    } else if (escalations[0] && escalations[0].recipients.length > 0) {
      base = {
        ...defaultBase([...escalations[0].recipients]),
        ...alertBlock('warning'),
        ...(alertTypes && alertTypes.warning !== alertTypes.critical
          ? {
              bySeverity: {
                warning: { ...durationFromMinutes(DEFAULT_BASE_TIME), ...alertBlock('warning') },
                critical: { ...durationFromMinutes(DEFAULT_BASE_TIME), ...alertBlock('critical') },
              },
            }
          : {}),
      }
    }
    // Channels are pruned to the recipients this row actually carries, so a
    // stale entry left in the cell cannot resurrect a removed recipient.
    const parsedChannels = parseChannelsCell(record.channels)
    const rowKeys = new Set([...(base?.recipients ?? []), ...escalations.flatMap((e) => e.recipients)])
    const channels: Record<string, AlertChannel> = {}
    for (const [key, channel] of Object.entries(parsedChannels)) {
      if (rowKeys.has(key)) channels[key] = channel
    }
    const parsedSeverities = parseSeveritiesCell(record.severities)
    const severities: Record<string, AlertSeverityScope> = {}
    for (const [key, scope] of Object.entries(parsedSeverities)) {
      if (rowKeys.has(key) && scope !== 'both') severities[key] = scope
    }
    const entry: SensorAlertEntry = {
      enabled: status === 'enabled' || status === 'true' || status === 'on',
      escalations,
      ...(base ? { base } : {}),
      ...(Object.keys(channels).length > 0 ? { channels } : {}),
      ...(Object.keys(severities).length > 0 ? { severities } : {}),
    }

    const pair = device.thresholds[sensor]
    const warning = asNumber(record.warning)
    const critical = asNumber(record.critical)
    const thresholdDiff: ParsedUploadRow['thresholdDiff'] = {}
    if (warning != null && warning !== pair.warning) thresholdDiff.warning = warning
    if (critical != null && critical !== pair.critical) thresholdDiff.critical = critical
    if (thresholdDiff.warning != null || thresholdDiff.critical != null) {
      result.thresholdDiffs.push({ devName, ...thresholdDiff })
    }

    if (result.skipped.length > problemsBefore) continue
    result.rows.push({ devID, sensor, entry, hasExplicitBase, thresholdDiff })
  }

  return result
}

/* ── Limit-values template (all sensors, warning/critical only) ─────────
   The second bulk-upload mode: no trigger config at all, just the manual
   limit values. One row per device, one Warning+Critical column pair per
   sensor. A value equal to the device metadata is "fine" (no override); a
   differing value becomes/updates the manual thresholdOverride — the same
   store the table's limit editor writes. */

const LIMIT_SENSORS = Object.keys(CBM_CONFIG.sensors) as CbmSensorKey[]

/** One device+sensor whose effective limits change on apply. */
export interface LimitChange {
  devID: string
  devName: string
  sensor: CbmSensorKey
  warning: number | null
  critical: number | null
  /** null = back to pure metadata (override removed). */
  override: ThresholdOverride | null
}

export interface LimitsUploadResult {
  changes: LimitChange[]
  skipped: string[]
}

const effectivePair = (
  row: DeviceInventoryRow,
  config: CbmAlertConfig,
  sensor: CbmSensorKey,
): { warning: number | null; critical: number | null } => {
  const meta = row.thresholds[sensor]
  const override = config.devices[row.devID]?.[sensor]?.thresholdOverride
  return {
    warning: override?.warning ?? meta.warning ?? null,
    critical: override?.critical ?? meta.critical ?? null,
  }
}

export async function buildLimitsTemplate(
  rows: DeviceInventoryRow[],
  config: CbmAlertConfig,
): Promise<void> {
  const ExcelJS = (await import('exceljs')).default
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Limits')
  // Both header rows + the identity columns stay on screen while scrolling.
  sheet.views = [{ state: 'frozen', xSplit: 2, ySplit: 2 }]

  const border = {
    top: { style: 'thin' as const },
    bottom: { style: 'thin' as const },
    left: { style: 'thin' as const },
    right: { style: 'thin' as const },
  }
  const fill = (argb: string) => ({ type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb } })

  sheet.getColumn(1).width = 34
  sheet.getColumn(2).width = 16
  for (let i = 0; i < LIMIT_SENSORS.length * 2; i++) sheet.getColumn(3 + i).width = 12

  // Row 1: identity headers (merged down) + one merged group per sensor.
  sheet.mergeCells(1, 1, 2, 1)
  sheet.mergeCells(1, 2, 2, 2)
  sheet.getCell(1, 1).value = 'Device Name'
  sheet.getCell(1, 2).value = 'DeviceID'
  LIMIT_SENSORS.forEach((sensor, i) => {
    const col = 3 + i * 2
    sheet.mergeCells(1, col, 1, col + 1)
    sheet.getCell(1, col).value = CBM_CONFIG.sensors[sensor].label
    sheet.getCell(2, col).value = 'Warning'
    sheet.getCell(2, col + 1).value = 'Critical'
  })

  const ordered = [...rows].sort((a, b) =>
    a.devName.localeCompare(b.devName, undefined, { numeric: true, sensitivity: 'base' }),
  )
  for (const row of ordered) {
    const cells: (string | number)[] = [row.devName, row.devID]
    for (const sensor of LIMIT_SENSORS) {
      const pair = effectivePair(row, config, sensor)
      cells.push(pair.warning ?? '', pair.critical ?? '')
    }
    const added = sheet.addRow(cells)
    // A value bypassing the metadata keeps the app's override marker: a
    // dashed blue box on a light-blue fill, exactly like the table cell.
    LIMIT_SENSORS.forEach((sensor, i) => {
      const meta = row.thresholds[sensor]
      const override = config.devices[row.devID]?.[sensor]?.thresholdOverride
      const mark = (cell: import('exceljs').Cell) => {
        cell.fill = fill('FFF5F8FF')
        cell.border = {
          top: { style: 'dashed', color: { argb: 'FF2563EB' } },
          bottom: { style: 'dashed', color: { argb: 'FF2563EB' } },
          left: { style: 'dashed', color: { argb: 'FF2563EB' } },
          right: { style: 'dashed', color: { argb: 'FF2563EB' } },
        }
      }
      if (override?.warning != null && override.warning !== meta.warning) mark(added.getCell(3 + i * 2))
      if (override?.critical != null && override.critical !== meta.critical) mark(added.getCell(4 + i * 2))
    })
  }

  sheet.eachRow((row, rowNumber) => {
    row.eachCell({ includeEmpty: true }, (cell, colNumber) => {
      cell.alignment = { horizontal: 'center', vertical: 'middle' }
      if (rowNumber <= 2) {
        // Screenshot theme: yellow identity headers, orange Warning, red
        // Critical (white text), all boxed.
        cell.border = border
        cell.font = { bold: true }
        if (colNumber <= 2) {
          if (rowNumber === 1) cell.fill = fill('FFFFC000')
        } else if (rowNumber === 2) {
          const warningCol = (colNumber - 3) % 2 === 0
          cell.fill = fill(warningCol ? 'FFED7D31' : 'FFE34935')
          cell.font = { bold: true, color: { argb: 'FFFFFFFF' } }
        }
      } else {
        cell.protection = { locked: colNumber <= 2 }
      }
    })
  })

  await sheet.protect('', {
    selectLockedCells: true,
    selectUnlockedCells: true,
    formatColumns: true,
    formatRows: true,
  })

  downloadBuffer(await workbook.xlsx.writeBuffer(), 'cbm-limits.xlsx')
}

/**
 * Parse the limits sheet back. Matching is by DeviceID when the column is
 * present (names repeat in real plants), by name otherwise. A blank cell
 * keeps the current effective value; a number equal to the metadata clears
 * that side's override; any other number becomes the override.
 */
export async function parseLimitsUpload(
  file: File,
  rows: DeviceInventoryRow[],
  config: CbmAlertConfig,
): Promise<LimitsUploadResult> {
  const XLSX = await import('xlsx')
  const book = XLSX.read(await file.arrayBuffer())
  const sheet = book.Sheets[book.SheetNames[0]]
  if (!sheet) throw new Error('The file has no sheets')
  const grid = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1, defval: '' })
  if (grid.length < 3) return { changes: [], skipped: ['No data rows found below the two header rows'] }

  const norm = (v: unknown) => String(v ?? '').trim().toLowerCase()
  const groupRow = grid[0] ?? []
  // Merged group cells surface their label in the FIRST column of the pair.
  const sensorCols = new Map<CbmSensorKey, number>()
  for (const sensor of LIMIT_SENSORS) {
    const label = CBM_CONFIG.sensors[sensor].label.toLowerCase()
    const at = groupRow.findIndex((cell) => norm(cell) === label)
    if (at >= 0) sensorCols.set(sensor, at)
  }
  if (sensorCols.size === 0) {
    return { changes: [], skipped: ['No sensor columns recognised — use the downloaded limits template'] }
  }
  const idCol = groupRow.findIndex((cell) => norm(cell).replace(/[^a-z]/g, '') === 'deviceid')

  const byID = new Map(rows.map((r) => [r.devID.toLowerCase(), r]))
  const byName = new Map(rows.map((r) => [r.devName.trim().toLowerCase(), r]))
  const result: LimitsUploadResult = { changes: [], skipped: [] }
  const seen = new Set<string>()

  grid.slice(2).forEach((cells, i) => {
    const line = `Row ${i + 3}`
    const name = String(cells[0] ?? '').trim()
    const id = idCol >= 0 ? String(cells[idCol] ?? '').trim() : ''
    if (!name && !id) return
    const row = (id && byID.get(id.toLowerCase())) || byName.get(name.toLowerCase())
    if (!row) {
      result.skipped.push(`${line} (${name || id}): device not found in the current table`)
      return
    }
    if (seen.has(row.devID)) {
      result.skipped.push(`${line} (${row.devName}): duplicate device row`)
      return
    }
    seen.add(row.devID)

    for (const [sensor, col] of sensorCols) {
      const label = CBM_CONFIG.sensors[sensor].label
      const current = effectivePair(row, config, sensor)
      const parse = (raw: unknown, side: string): number | null | undefined => {
        const text = String(raw ?? '').trim()
        if (text === '') return undefined // blank = keep current
        const n = Number(text)
        if (!Number.isFinite(n) || n <= 0) {
          result.skipped.push(`${line} (${row.devName}): ${label} ${side} "${text}" is not a positive number`)
          return null
        }
        return n
      }
      const rawWarning = parse(cells[col], 'warning')
      const rawCritical = parse(cells[col + 1], 'critical')
      if (rawWarning === null || rawCritical === null) continue
      const warning = rawWarning === undefined ? current.warning : rawWarning
      const critical = rawCritical === undefined ? current.critical : rawCritical
      if (warning != null && critical != null && warning >= critical) {
        result.skipped.push(
          `${line} (${row.devName}): ${label} warning ${warning} must be below critical ${critical}`,
        )
        continue
      }
      if (warning === current.warning && critical === current.critical) continue

      const meta = row.thresholds[sensor]
      const override: ThresholdOverride = {}
      if (warning != null && warning !== meta.warning) override.warning = warning
      if (critical != null && critical !== meta.critical) override.critical = critical
      result.changes.push({
        devID: row.devID,
        devName: row.devName,
        sensor,
        warning,
        critical,
        override: Object.keys(override).length > 0 ? override : null,
      })
    }
  })

  return result
}

/** One fired alert as the analysis export writes it. */
export interface AlertExportRow {
  time: string
  device: string
  devID: string
  area: string
  assetType: string
  sensor: string
  severity: string
  level: string
  duration: string
  read: string
  message: string
}

/** Alert Analysis → "cbm-alerts-<range>.xlsx": the filtered alert rows. */
export async function exportAlerts(rows: AlertExportRow[], filename: string): Promise<void> {
  const ExcelJS = (await import('exceljs')).default
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Alerts')
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.columns = [
    { header: 'Time', key: 'time', width: 20 },
    { header: 'Device', key: 'device', width: 30 },
    { header: 'Device ID', key: 'devID', width: 16 },
    { header: 'Area', key: 'area', width: 18 },
    // Settings: the column follows the Asset Type dimension toggle.
    ...(getUiSettingsSnapshot().assetTypeEnabled
      ? [{ header: 'Asset Type', key: 'assetType', width: 14 }]
      : []),
    { header: 'Sensor', key: 'sensor', width: 14 },
    { header: 'Severity', key: 'severity', width: 10 },
    { header: 'Level', key: 'level', width: 10 },
    { header: 'Duration', key: 'duration', width: 12 },
    { header: 'Acknowledged', key: 'read', width: 14 },
    { header: 'Message', key: 'message', width: 44 },
  ]
  sheet.getRow(1).font = { bold: true }
  for (const row of rows) sheet.addRow(row)
  const buffer = await workbook.xlsx.writeBuffer()
  downloadBuffer(buffer as ArrayBuffer, filename)
}
