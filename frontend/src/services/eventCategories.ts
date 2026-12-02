import { api } from './iosense/api'
import {
  CBM_LEVELS,
  ESCALATION_CATEGORY_COLOR,
  ESCALATION_CATEGORY_NAMES,
  escalationCategoryName,
  eventCategoryNames,
  type CbmLevel,
  type CbmSensorKey,
} from '../config/cbm'
import { isConfiguredBase, isConfiguredLevel, type CbmAlertConfig, type SensorAlertEntry } from './alertConfig'

/**
 * ENMS event categories, used as trigger eventTags. Category ids differ per
 * account while the NAMES are fixed ("Velocity Warning", "Aceleration
 * Critical", "1st Escalation", …), so ids are resolved at runtime by exact
 * name — and created on the account when missing, so a fresh account needs
 * no manual ENMS setup.
 *
 * functionIDs: getAllEventCategory (GET /account/event),
 * createEventCategory (POST /account/event).
 */
interface EventCategory {
  _id: string
  name: string
}

interface EventCategoriesResponse {
  success: boolean
  data?: EventCategory[]
}

let cache: Map<string, string> | null = null
let inFlight: Promise<Map<string, string>> | null = null

/** Case/punctuation-insensitive form for tolerant name comparison. */
function normalizeName(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/**
 * Resolve a category id from candidate names (primary + alias spellings):
 * exact match first, then case/punctuation-insensitive. Null when the
 * account has no matching category at all.
 */
export function resolveCategoryId(
  categories: Map<string, string>,
  candidates: string[],
): string | null {
  for (const name of candidates) {
    const exact = categories.get(name)
    if (exact) return exact
  }
  const wanted = new Set(candidates.map(normalizeName))
  for (const [name, id] of categories) {
    if (wanted.has(normalizeName(name))) return id
  }
  return null
}

/** Exact category name → id. Cached for the session; single in-flight call. */
export function resolveEventCategoryIds(): Promise<Map<string, string>> {
  if (cache) return Promise.resolve(cache)
  if (!inFlight) {
    inFlight = api
      .get<EventCategoriesResponse>('/account/event')
      .then((response) => {
        if (!response.success) {
          throw new Error('getAllEventCategory returned success: false')
        }
        const map = new Map<string, string>()
        for (const category of response.data ?? []) {
          if (category?._id && typeof category.name === 'string') {
            map.set(category.name, category._id)
          }
        }
        cache = map
        return map
      })
      .finally(() => {
        inFlight = null
      })
  }
  return inFlight
}

/** Drop the session cache so the next resolve refetches from the account. */
export function invalidateEventCategories(): void {
  cache = null
}

/** Category tile colors per severity (ENMS convention). */
const SEVERITY_COLORS: Record<CbmLevel, string> = {
  warning: '#D97008',
  critical: '#E34935',
}

const CATEGORY_IMG =
  'https://icons-gallery.s3.ap-south-1.amazonaws.com/IOLens/ENMS-1788432893690.png'

/** uid must be unique per category; Date.now() alone can collide in a loop. */
let uidSequence = 0

async function createEventCategory(name: string, color: string): Promise<void> {
  const response = await api.post<{ success: boolean }>('/account/event', {
    name,
    description: name,
    color,
    icon: 'warning',
    iconType: 'outlined',
    img: CATEGORY_IMG,
    shape: 'circle',
    uid: Date.now() + uidSequence++,
  })
  if (!response.success) {
    throw new Error('createEventCategory returned success: false')
  }
}

/**
 * Escalation category ids for levels 1..levelCount (index 0 = first level);
 * null where the account has no such category or the level has no name.
 */
export function resolveEscalationCategoryIds(
  categories: Map<string, string>,
  levelCount: number,
): (string | null)[] {
  return Array.from({ length: levelCount }, (_, index) => {
    const name = escalationCategoryName(index + 1)
    return name ? resolveCategoryId(categories, [name]) : null
  })
}

/**
 * Create every category the config's policies need but the account lacks,
 * then return a map that includes the new ids: the sensor-severity pair of
 * every sensor with a configured base (the same gate as the desired-trigger
 * computation) and the escalation categories for the levels those policies
 * use. A failed create warns and leaves that trigger untagged — it does not
 * block the sync.
 */
export async function ensureEventCategories(
  config: CbmAlertConfig,
  categories: Map<string, string>,
  warnings: string[],
  /** Cluster policies (sensor + entry) — same category needs as devices. */
  extraPolicies: { sensor: CbmSensorKey; entry: SensorAlertEntry }[] = [],
): Promise<Map<string, string>> {
  const missing = new Map<string, string>()
  let deepestLevel = 0
  const policies: { sensor: CbmSensorKey; entry: SensorAlertEntry }[] = [...extraPolicies]
  for (const sensors of Object.values(config.devices)) {
    for (const [sensor, entry] of Object.entries(sensors)) {
      if (entry) policies.push({ sensor: sensor as CbmSensorKey, entry })
    }
  }
  for (const { sensor, entry } of policies) {
    if (!isConfiguredBase(entry.base)) continue
    for (const severity of CBM_LEVELS) {
      const names = eventCategoryNames(sensor, severity)
      if (resolveCategoryId(categories, names) == null) {
        missing.set(names[0], SEVERITY_COLORS[severity])
      }
    }
    deepestLevel = Math.max(deepestLevel, entry.escalations.filter(isConfiguredLevel).length)
  }
  for (let level = 1; level <= Math.min(deepestLevel, ESCALATION_CATEGORY_NAMES.length); level++) {
    const name = escalationCategoryName(level)
    if (name && resolveCategoryId(categories, [name]) == null) {
      missing.set(name, ESCALATION_CATEGORY_COLOR)
    }
  }
  if (missing.size === 0) return categories

  let created = false
  for (const [name, color] of missing) {
    try {
      await createEventCategory(name, color)
      created = true
    } catch (cause) {
      warnings.push(
        `Could not create event category "${name}": ${cause instanceof Error ? cause.message : String(cause)} — its triggers are created without an event tag`,
      )
    }
  }
  if (!created) return categories
  invalidateEventCategories()
  return resolveEventCategoryIds()
}
