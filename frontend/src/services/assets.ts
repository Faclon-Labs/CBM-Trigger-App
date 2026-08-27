import { api } from './iosense/api'
import { CBM_CONFIG } from '../config/cbm'
import { findDevices, type RawDevice } from './devices'

/**
 * CBM assets: master entries (devID prefix FLVA_*, plus the configured
 * master asset) whose list-response metadata carries the area mapping
 * ("Filter 1") and whose children are the actual monitored devices.
 *
 * Asset → children linkage uses a CUSTOM platform endpoint (spec provided
 * by the user; not in the MCP function registry). BATCH form (2026-08-14):
 *   GET /account/map/cimconAssetsMap/getChildrenDevices/{id1,id2,...}
 *   → { success, data: [{ faclonAssetId, devices: string[] }, ...] }
 * A single id still returns the legacy single-object `data` — both shapes
 * are tolerated.
 */
export interface CbmAsset {
  assetId: string
  assetName: string
  /** Area value(s) parsed from the asset's "Filter 1" metadata. */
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

/**
 * Extract area value(s) from an asset's metadata under the configured key
 * ("Filter 1"). Tolerant to placement (properties[] or params). Works on the
 * list-response object directly — properties are inlined there.
 *
 * Each "Filter 1" entry is ONE area, verbatim: real area names contain commas
 * ("UNIT-1,2,3&4 (Common)"), so splitting on them shattered one area into
 * several bogus ones. An asset with several areas repeats the key instead.
 */
export function parseAssetAreas(asset: RawDevice): string[] {
  const key = CBM_CONFIG.assets.areaParamKey.toLowerCase()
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

/** Assemble CbmAssets from list-response objects + the children map. */
export function buildAssets(
  assetDevices: RawDevice[],
  childrenByAsset: Map<string, string[]>,
): CbmAsset[] {
  return assetDevices.map((asset) => ({
    assetId: asset.devID,
    assetName: asset.devName,
    areas: parseAssetAreas(asset),
    childDeviceIds: childrenByAsset.get(asset.devID) ?? [],
  }))
}
