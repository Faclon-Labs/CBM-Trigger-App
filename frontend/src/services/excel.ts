import { CBM_CONFIG, type CbmSensorKey } from '../config/cbm'
import type { DeviceInventoryRow } from './cbmParser'
import {
  DEFAULT_BASE_TIME,
  defaultBase,
  escalationFromMinutes,
  levelMinutes,
  occFromDuration,
  type CbmAlertConfig,
  type EscalationLevel,
  type SensorAlertEntry,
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
  // Base notification = the trigger's own recipients + breach duration.
  // Left empty, the base is seeded from level-1 recipients at 30min.
  'Base Duration (min/hr)',
  'Base Recipients',
  // Informational only (LOCKED): derived from the duration at the 10s poll
  // rate; recalculated on upload, never read back.
  'Base Occurrence Value',
]
/** First N columns are read-only reference data (locked under protection). */
const LOCKED_COLUMN_COUNT = 4
/** Derived columns stay locked too — recalculated, never user-typed. */
const LOCKED_HEADERS = new Set(['Base Occurrence Value'])

const durationHeader = (level: number) => `${ordinal(level)} Escalation Duration (min/hr)`
const recipientsHeader = (level: number) => `${ordinal(level)} Escalation Recipients`

/** 30 → "30min", 120 → "2hr" — the format users type back in. */
export function formatDurationCell(minutes: number): string {
  return minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60}hr` : `${minutes}min`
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
  /** Human-readable reasons for skipped rows. */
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

function downloadBuffer(buffer: ArrayBuffer, filename: string) {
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
            : header === 'Base Occurrence Value' || header === 'Base Duration (min/hr)'
              ? 20
              : 16,
  }))

  for (const row of rows) {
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
      entry?.base ? formatDurationCell(levelMinutes(entry.base)) : '',
      entry?.base?.recipients.join('; ') ?? '',
      entry?.base?.occValue ?? '',
    ]
    for (let i = 0; i < levels; i++) {
      const esc = entry?.escalations[i]
      cells.push(esc && esc.time > 0 ? formatDurationCell(levelMinutes(esc)) : '')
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
        // Identity + limits are reference data and derived columns are
        // recalculated on upload; status/base/escalations stay editable.
        cell.protection = {
          locked: colNumber <= LOCKED_COLUMN_COUNT || LOCKED_HEADERS.has(headers[colNumber - 1]),
        }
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
    else if (key.startsWith('baseduration')) out.baseDuration = value
    else if (key === 'baserecipients') out.baseRecipients = value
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

export async function parseUpload(
  file: File,
  rows: DeviceInventoryRow[],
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
  const result: UploadResult = { sensor: null, rows: [], skipped: [], thresholdDiffs: [] }

  for (const [index, record] of records.entries()) {
    const line = `row ${index + 2}` // +2: 1-based + header row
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
      const afterMinutes = parseDurationValue(rawDuration)
      const recipients = String(record[`esc${i}_recipients`] ?? '')
        .split(/[;,]/)
        .map((s) => s.trim())
        .filter(Boolean)
      const durationEmpty = rawDuration == null || String(rawDuration).trim() === ''
      if (durationEmpty && recipients.length === 0) continue
      if (afterMinutes == null || recipients.length === 0) {
        result.skipped.push(
          `${line} (${devName}): escalation ${i} needs a duration like "30min" or "2hr" and recipients`,
        )
        continue
      }
      escalations.push(escalationFromMinutes(afterMinutes, recipients))
    }

    const status = String(record.status ?? '').trim().toLowerCase()
    // Explicit Base columns win; empty base cells fall back to seeding the
    // base from level-1 recipients (same rule as legacy-config migration).
    // The occurrence value is ALWAYS recalculated from the duration — the
    // sheet's "Base Occurrence Value" column is informational and ignored.
    const baseRecipients = String(record.baseRecipients ?? '')
      .split(/[;,]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const hasExplicitBase = baseRecipients.length > 0
    let base: SensorAlertEntry['base'] | null = null
    if (hasExplicitBase) {
      const minutes = parseDurationValue(record.baseDuration) ?? DEFAULT_BASE_TIME
      const condition = escalationFromMinutes(minutes, baseRecipients)
      base = {
        occValue: occFromDuration(condition.time, condition.timeFormat),
        time: condition.time,
        timeFormat: condition.timeFormat,
        recipients: baseRecipients,
      }
    } else if (escalations[0] && escalations[0].recipients.length > 0) {
      base = defaultBase([...escalations[0].recipients])
    }
    const entry: SensorAlertEntry = {
      enabled: status === 'enabled' || status === 'true' || status === 'on',
      escalations,
      ...(base ? { base } : {}),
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

    result.rows.push({ devID, sensor, entry, hasExplicitBase, thresholdDiff })
  }

  return result
}
