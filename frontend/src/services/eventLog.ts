import { api } from './iosense/api'
import {
  CBM_CONFIG,
  CBM_LEVELS,
  ESCALATION_CATEGORY_NAMES,
  eventCategoryNames,
  type CbmLevel,
  type CbmSensorKey,
} from '../config/cbm'
import { resolveCategoryId } from './eventCategories'

/**
 * ENMS event log — every alert the engine has fired, read for analysis.
 *
 *   list: PUT /account/enms/eventLogger/{page}/{count}
 *         body { startTime, endTime, timezone } (ISO instants, IANA zone)
 *         → { success, data: { totalCount, data: EventLogEntry[] } }
 *
 * An event is one of ours when one of its eventTags is a category the app
 * creates: "<Sensor> <Warning|Critical>" classifies it, "<n> Escalation"
 * marks an escalation level. Anything else is counted as 'other'.
 */
export interface EventLogEntry {
  _id: string
  devID?: string
  message?: string
  eventTags?: string[]
  createdOn?: string
  /** Timezone-adjusted strings the platform adds; informational only. */
  date?: string
  time?: string
  day?: string
  triggerDuration?: number
  isRead?: 'yes' | 'no' | boolean
}

interface EventLogResponse {
  success?: boolean
  data?: { totalCount?: number; data?: EventLogEntry[] } | EventLogEntry[]
}

export interface TimeRange {
  start: Date
  end: Date
}

/** Events per page; the request count is bounded by this and the pool. */
const PAGE_SIZE = 500
const PAGE_POOL = 4

function parsePage(response: EventLogResponse): { entries: EventLogEntry[]; totalCount: number } {
  if (!response?.success) {
    throw new Error('getEventLogsByTimeRange returned success: false')
  }
  const raw = response.data
  const entries = Array.isArray(raw) ? raw : (raw?.data ?? [])
  const announced = Array.isArray(raw) ? undefined : raw?.totalCount
  return {
    entries: entries.filter((e): e is EventLogEntry => e != null && typeof e === 'object'),
    totalCount: typeof announced === 'number' ? announced : entries.length,
  }
}

async function fetchPage(page: number, range: TimeRange, timezone: string) {
  const response = await api.put<EventLogResponse>(`/account/enms/eventLogger/${page}/${PAGE_SIZE}`, {
    startTime: range.start.toISOString(),
    endTime: range.end.toISOString(),
    timezone,
  })
  return parsePage(response)
}

/**
 * Every event in the range: page 1 learns the total, the remaining pages
 * run PAGE_POOL at a time. `onProgress(done, total)` counts pages.
 */
export async function fetchEventLog(
  range: TimeRange,
  timezone: string,
  onProgress?: (done: number, total: number) => void,
): Promise<EventLogEntry[]> {
  const first = await fetchPage(1, range, timezone)
  const totalPages = Math.max(1, Math.ceil(first.totalCount / PAGE_SIZE))
  onProgress?.(1, totalPages)
  if (totalPages === 1) return first.entries
  const pages: EventLogEntry[][] = new Array(totalPages - 1)
  let next = 2
  let done = 1
  const worker = async () => {
    while (next <= totalPages) {
      const page = next++
      pages[page - 2] = (await fetchPage(page, range, timezone)).entries
      onProgress?.(++done, totalPages)
    }
  }
  await Promise.all(Array.from({ length: Math.min(PAGE_POOL, totalPages - 1) }, worker))
  return [first.entries, ...pages].flat()
}

const cache = new Map<string, Promise<EventLogEntry[]>>()

const cacheKey = (range: TimeRange, timezone: string) =>
  `${range.start.getTime()}|${range.end.getTime()}|${timezone}`

/** fetchEventLog with a per-range cache so returning to the page is free. */
export function loadEventLog(
  range: TimeRange,
  timezone: string,
  onProgress?: (done: number, total: number) => void,
): Promise<EventLogEntry[]> {
  const key = cacheKey(range, timezone)
  let pending = cache.get(key)
  if (!pending) {
    pending = fetchEventLog(range, timezone, onProgress).catch((cause) => {
      cache.delete(key)
      throw cause
    })
    cache.set(key, pending)
  }
  return pending
}

export function invalidateEventLog(): void {
  cache.clear()
}

// ---------------------------------------------------------------------------
// Classification

export type EventTagMeta =
  | { kind: 'alert'; sensor: CbmSensorKey; severity: CbmLevel }
  | { kind: 'escalation'; level: number }

/** Category id → what the app meant by it, for every category we own. */
export function buildEventTagIndex(categories: Map<string, string>): Map<string, EventTagMeta> {
  const index = new Map<string, EventTagMeta>()
  for (const sensor of CBM_CONFIG.sensorOrder) {
    for (const severity of CBM_LEVELS) {
      const id = resolveCategoryId(categories, eventCategoryNames(sensor, severity))
      if (id) index.set(id, { kind: 'alert', sensor, severity })
    }
  }
  ESCALATION_CATEGORY_NAMES.forEach((name, i) => {
    const id = resolveCategoryId(categories, [name])
    if (id) index.set(id, { kind: 'escalation', level: i + 1 })
  })
  return index
}

export interface ClassifiedEvent {
  id: string
  devID: string
  message: string
  /** Epoch ms of createdOn. */
  at: number
  /** "YYYY-MM-DD" and "YYYY-MM-DDTHH" in the analysis timezone. */
  dateKey: string
  hourKey: string
  hour: number
  kind: 'alert' | 'other'
  sensor: CbmSensorKey | null
  severity: CbmLevel | null
  /** 0 = base alert, n = nth escalation. */
  level: number
  isRead: boolean
  durationMs: number | null
}

const keyFormatters = new Map<string, Intl.DateTimeFormat>()

function keyFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = keyFormatters.get(timezone)
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone: timezone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        hourCycle: 'h23',
      })
    } catch {
      formatter = new Intl.DateTimeFormat('en-CA', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        hourCycle: 'h23',
      })
    }
    keyFormatters.set(timezone, formatter)
  }
  return formatter
}

/** Bucket keys of an instant in the analysis timezone. */
export function bucketKeys(ms: number, timezone: string): { dateKey: string; hourKey: string; hour: number } {
  const parts = keyFormatter(timezone).formatToParts(new Date(ms))
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value ?? '00'
  const dateKey = `${get('year')}-${get('month')}-${get('day')}`
  const hour = Number(get('hour')) % 24
  return { dateKey, hourKey: `${dateKey}T${String(hour).padStart(2, '0')}`, hour }
}

const ESCALATION_MESSAGE = /^Esc(\d)\b/

/**
 * One log entry → analysis shape. Escalation events written before
 * escalation categories existed carry only the sensor tag, so the level
 * also falls back to the "Esc{n}" title prefix.
 */
export function classifyEvent(
  entry: EventLogEntry,
  index: Map<string, EventTagMeta>,
  timezone: string,
): ClassifiedEvent | null {
  const at = entry.createdOn ? Date.parse(entry.createdOn) : NaN
  if (!Number.isFinite(at)) return null
  let sensor: CbmSensorKey | null = null
  let severity: CbmLevel | null = null
  let level = 0
  for (const tag of entry.eventTags ?? []) {
    const meta = index.get(tag)
    if (!meta) continue
    if (meta.kind === 'alert') {
      sensor = meta.sensor
      severity = meta.severity
    } else {
      level = meta.level
    }
  }
  const message = entry.message ?? ''
  if (sensor && level === 0) {
    const match = ESCALATION_MESSAGE.exec(message)
    if (match) level = Number(match[1])
  }
  const keys = bucketKeys(at, timezone)
  return {
    id: entry._id,
    devID: entry.devID ?? '',
    message,
    at,
    ...keys,
    kind: sensor ? 'alert' : 'other',
    sensor,
    severity,
    level,
    isRead: entry.isRead === 'yes' || entry.isRead === true,
    durationMs: typeof entry.triggerDuration === 'number' ? entry.triggerDuration : null,
  }
}

// ---------------------------------------------------------------------------
// Acknowledge seam

/**
 * The platform's mark-as-read request. null until it is known — the page
 * hides every acknowledge control while this is null.
 */
export const ACK_ENDPOINT: { method: 'put' | 'post'; path: string; body: (ids: string[]) => unknown } | null =
  null

export function isAckConfigured(): boolean {
  return ACK_ENDPOINT != null
}

export async function markEventsRead(ids: string[]): Promise<void> {
  if (!ACK_ENDPOINT) throw new Error('acknowledge endpoint is not configured')
  const response = await api[ACK_ENDPOINT.method]<{ success?: boolean }>(ACK_ENDPOINT.path, ACK_ENDPOINT.body(ids))
  if (!response?.success) throw new Error('mark-as-read returned success: false')
  invalidateEventLog()
}
