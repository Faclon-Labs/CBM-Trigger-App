import { api } from './iosense/api'

/**
 * Device reads — one endpoint (logged in iosense.md):
 * - findUserDevices  PUT /account/devices/{skip}/{limit}
 * List responses inline all metadata (properties) needed for trigger config.
 */
export interface RawSensor {
  sensorId: string
  sensorName: string
}

export interface RawParam {
  paramName: string
  paramValue: unknown
}

export interface RawDevice {
  /**
   * UserDevice Mongo ObjectId. Present on findUserDevices rows (raw
   * UserDevice aggregation docs); required to reference the device in a
   * platform cluster's devConfigs (services/clusters.ts). Confirmed live
   * 2026-12-01 (devices_search_by_field returns the same record ids).
   */
  _id?: string
  devID: string
  devName: string
  devTypeID: string
  devTypeName: string
  tags?: string[]
  sensors?: RawSensor[]
  params?: Record<string, RawParam[]>
  unitSelected?: Record<string, string>
  location?: { latitude: number; longitude: number }
  star?: boolean
  isHidden?: boolean
  timeCreated?: string
  /**
   * Metadata properties (thresholds, "Filter 1" areas). Inlined in
   * findUserDevices list responses and the sole source for trigger config —
   * there is no per-device metadata endpoint.
   */
  properties?: { propertyName: string; propertyValue: unknown }[]
}

interface FindUserDevicesResponse {
  success: boolean
  data: {
    totalCount: number
    // The devices array is nested at data.data per the platform spec.
    data: RawDevice[]
  }
}

const PAGE_SIZE = 100

export interface DeviceSearch {
  /** Case-insensitive partial/regex match, OR logic across entries. */
  devID?: string[]
  devName?: string[]
  all?: string[]
}

async function fetchDevicesPage(
  page: number,
  search: DeviceSearch,
): Promise<FindUserDevicesResponse['data']> {
  const response = await api.put<FindUserDevicesResponse>(
    `/account/devices/${page}/${PAGE_SIZE}`,
    { search, filter: [], order: 'default', sort: 'AtoZ' },
  )
  if (!response.success) {
    throw new Error('findUserDevices returned success: false')
  }
  return response.data
}

/**
 * Fetch every device matching a search: page 1 first (to learn totalCount),
 * remaining pages in parallel. `skip` is a 1-based page number per the
 * platform spec — if the device count ever disagrees with totalCount,
 * re-verify that assumption against a real 2-page account first.
 */
export async function findDevices(search: DeviceSearch): Promise<RawDevice[]> {
  const first = await fetchDevicesPage(1, search)
  const totalPages = Math.max(1, Math.ceil(first.totalCount / PAGE_SIZE))
  if (totalPages === 1) {
    return first.data
  }
  const rest = await Promise.all(
    Array.from({ length: totalPages - 1 }, (_, i) => fetchDevicesPage(i + 2, search)),
  )
  return [first.data, ...rest.map((p) => p.data)].flat()
}

/**
 * Fetch specific devices by exact devID list. The platform search is a
 * partial-match OR, so results are filtered back to exact IDs. Chunked to
 * keep request bodies bounded at ~2,400 IDs per account.
 */
export async function fetchDevicesByIds(devIDs: string[]): Promise<RawDevice[]> {
  const unique = [...new Set(devIDs)]
  if (unique.length === 0) return []
  // Chunk size matches PAGE_SIZE so each chunk resolves in one request.
  const CHUNK = 100
  const chunks: string[][] = []
  for (let i = 0; i < unique.length; i += CHUNK) {
    chunks.push(unique.slice(i, i + CHUNK))
  }
  const results = await Promise.all(chunks.map((ids) => findDevices({ devID: ids })))
  const wanted = new Set(unique)
  // Dedupe across chunks: partial-match means one chunk's response can
  // contain another chunk's device (e.g. "FLVM_B100" also matches
  // "FLVM_B1000"), which would duplicate rows at bulk scale.
  const byId = new Map<string, RawDevice>()
  for (const device of results.flat()) {
    if (wanted.has(device.devID) && !byId.has(device.devID)) byId.set(device.devID, device)
  }
  return [...byId.values()]
}
