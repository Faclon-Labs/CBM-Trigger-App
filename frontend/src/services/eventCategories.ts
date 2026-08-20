import { api } from './iosense/api'

/**
 * ENMS event categories, used as trigger eventTags. Category ids differ per
 * account while the NAMES are fixed ("Velocity Warning", "Aceleration
 * Critical", …), so ids are resolved at runtime by exact name.
 *
 * functionID: getAllEventCategory (GET /account/event).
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
