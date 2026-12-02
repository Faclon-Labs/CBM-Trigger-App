import { api } from './iosense/api'
import { CBM_CONFIG } from '../config/cbm'
import { findDevices, type RawDevice } from './devices'

/**
 * CBM assets: master entries (devID prefix FLVA_*, plus the configured
 * master asset) whose list-response metadata carries the area mapping
 * (the "Filter N" property chosen in Settings) and whose children are the
 * monitored devices.
 *
 * Asset → children linkage uses a custom platform endpoint (not in the MCP
 * function registry), batched:
 *   GET /account/map/cimconAssetsMap/getChildrenDevices/{id1,id2,...}
 *   → { success, data: [{ faclonAssetId, devices: string[] }, ...] }
 * A single id returns a single-object `data`; both shapes are accepted.
 */
export interface CbmAsset {
  assetId: string
  assetName: string
  /** Area value(s) parsed from the asset's configured "Filter N" metadata. */
  areas: string[]
  childDeviceIds: string[]
}

interface ChildrenEntry {
  faclonAssetId: string
  devices: string[]
}

interface ChildrenDevicesResponse {
  success: boolean
  /** Array for comma-separated batch requests; single object for one id. */
  data: ChildrenEntry[] | ChildrenEntry
}

/** All asset entries: prefix search + the master asset (which may not match). */
export async function fetchAssets(): Promise<RawDevice[]> {
  const { assetDevIDPrefix, masterAssetId } = CBM_CONFIG.assets
  const byPrefix = await findDevices({ devID: [assetDevIDPrefix] })
  if (!byPrefix.some((d) => d.devID === masterAssetId)) {
    const master = await findDevices({ devID: [masterAssetId] })
    byPrefix.push(...master.filter((d) => d.devID === masterAssetId))
  }
  return byPrefix
}

/** Ids per batch request — keeps the URL comfortably under length limits. */
const CHILDREN_BATCH_SIZE = 50

async function fetchChildrenBatch(assetIds: string[]): Promise<ChildrenEntry[]> {
  const path = `/account/map/cimconAssetsMap/getChildrenDevices/${assetIds
    .map(encodeURIComponent)
    .join(',')}`
  const response = await api.get<ChildrenDevicesResponse>(path)
  if (!response.success) {
    throw new Error('getChildrenDevices returned success: false')
  }
  // Batch → array; legacy single-id → one object. Tolerate both.
  return Array.isArray(response.data) ? response.data : [response.data]
}

/**
 * Asset → child-device linkage for every asset, via the BATCH endpoint
 * (comma-separated ids, chunked). A failed chunk resolves its assets to
 * empty child lists rather than failing the whole load.
 */
export async function fetchChildrenDevicesForAssets(
  assetIds: string[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>()
  const chunks: string[][] = []
  for (let i = 0; i < assetIds.length; i += CHILDREN_BATCH_SIZE) {
    chunks.push(assetIds.slice(i, i + CHILDREN_BATCH_SIZE))
  }
  const responses = await Promise.all(
    chunks.map((chunk) => fetchChildrenBatch(chunk).catch(() => [] as ChildrenEntry[])),
  )
  for (const [index, entries] of responses.entries()) {
    for (const assetId of chunks[index]) result.set(assetId, [])
    for (const entry of entries) {
      if (entry?.faclonAssetId) result.set(entry.faclonAssetId, entry.devices ?? [])
    }
  }
  return result
}

/** Area sources, in preference order — see selectAreaFilterKey. */
const AREA_FILTER_KEYS = ['Filter 1', 'Filter 2', 'Filter 3'] as const

/**
 * Extract area value(s) from an asset's metadata under one filter key.
 * Tolerant to placement (properties[] or params). Works on the list-response
 * object directly — properties are inlined there.
 *
 * Each entry under the key is ONE area, verbatim: real area names contain
 * commas ("UNIT-1,2,3&4 (Common)"), so splitting on them shattered one area
 * into several bogus ones. An asset with several areas repeats the key.
 */
export function parseAssetAreas(asset: RawDevice, filterKey: string): string[] {
  const key = filterKey.toLowerCase()
  const values: string[] = []

  for (const prop of asset.properties ?? []) {
    if (prop.propertyName?.toLowerCase() === key && prop.propertyValue != null) {
      values.push(String(prop.propertyValue))
    }
  }
  for (const params of Object.values(asset.params ?? {})) {
    for (const param of params) {
      if (param.paramName?.toLowerCase() === key && param.paramValue != null) {
        values.push(String(param.paramValue))
      }
    }
  }

  return [...new Set(values.map((v) => v.trim()).filter(Boolean))]
}

/**
 * Pick which "Filter N" property the Area column reads, once per load and
 * globally across all assets: a filter whose values collapse to ONE common
 * name (an account-wide tag) — or to nothing — cannot distinguish areas, so
 * it is skipped for the next one. The first key with at least two distinct
 * values wins. If none qualifies, the first key with any value at all is
 * used so the column shows that common name rather than "Unknown".
 */
export function selectAreaFilterKey(assetDevices: RawDevice[]): string {
  let firstWithAnyValue: string | null = null
  for (const key of AREA_FILTER_KEYS) {
    const distinct = new Set(assetDevices.flatMap((asset) => parseAssetAreas(asset, key)))
    if (distinct.size >= 2) return key
    if (distinct.size === 1 && firstWithAnyValue == null) firstWithAnyValue = key
  }
  return firstWithAnyValue ?? AREA_FILTER_KEYS[0]
}

/**
 * Composed areas from an ORDERED list of filter keys (the Settings
 * choice): the cross-join of each key's values, space-joined —
 * Filter 1 "SBU2" × Filter 2 ["TG Area","CW Area"] →
 * ["SBU2 TG Area", "SBU2 CW Area"]. A key with no values on this asset
 * is skipped for this asset (a bare "SBU2" remains when Filter 2 is
 * empty), so partially-tagged assets still get an area.
 */
export function composeAssetAreas(asset: RawDevice, keys: string[]): string[] {
  let combos: string[] = []
  for (const key of keys) {
    const values = parseAssetAreas(asset, key)
    if (values.length === 0) continue
    combos =
      combos.length === 0
        ? values
        : combos.flatMap((prefix) => values.map((value) => `${prefix} ${value}`))
  }
  return [...new Set(combos)]
}

/** Assemble CbmAssets from list-response objects + the children map.
 *  `areaKeys` is the Settings composition; [] = auto single-key pick. */
export function buildAssets(
  assetDevices: RawDevice[],
  childrenByAsset: Map<string, string[]>,
  areaKeys: string[] = [],
): CbmAsset[] {
  const autoKey = areaKeys.length === 0 ? selectAreaFilterKey(assetDevices) : null
  return assetDevices.map((asset) => ({
    assetId: asset.devID,
    assetName: asset.devName,
    areas: autoKey ? parseAssetAreas(asset, autoKey) : composeAssetAreas(asset, areaKeys),
    childDeviceIds: childrenByAsset.get(asset.devID) ?? [],
  }))
}
