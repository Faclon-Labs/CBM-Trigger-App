import { api } from './iosense/api'
import { CBM_CONFIG } from '../config/cbm'
import { findDevices, type RawDevice } from './devices'

/**
 * CBM assets: master entries (devID prefix FLVA_*, plus the configured
 * master asset) whose list-response metadata carries the area mapping
 * ("Filter 1") and whose children are the actual monitored devices.
 *
 * Asset → children linkage uses a CUSTOM platform endpoint (spec provided
 * by the user; not in the MCP function registry):
 *   GET /account/map/cimconAssetsMap/getChildrenDevices/{faclonAssetId}
 *   → { success, data: { faclonAssetId, devices: string[] } }
 * A batch variant (all assets in one request) is planned; when its spec
 * arrives, only fetchChildrenDevicesForAssets changes.
 */
export interface CbmAsset {
  assetId: string
  assetName: string
  /** Area value(s) parsed from the asset's "Filter 1" metadata. */
  areas: string[]
  childDeviceIds: string[]
}

interface ChildrenDevicesResponse {
  success: boolean
  data: {
    faclonAssetId: string
    devices: string[]
  }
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

async function fetchChildrenDevices(assetId: string): Promise<string[]> {
  const response = await api.get<ChildrenDevicesResponse>(
    `/account/map/cimconAssetsMap/getChildrenDevices/${encodeURIComponent(assetId)}`,
  )
  if (!response.success) {
    throw new Error(`getChildrenDevices returned success: false for ${assetId}`)
  }
  return response.data.devices ?? []
}

const CHILDREN_CONCURRENCY = 8

/**
 * Asset → child-device linkage for every asset. The single seam for the
 * upcoming batch endpoint — currently one request per asset (concurrency-
 * limited); a failed asset resolves to an empty child list.
 */
export async function fetchChildrenDevicesForAssets(
  assetIds: string[],
): Promise<Map<string, string[]>> {
  const result = new Map<string, string[]>()
  let cursor = 0
  const worker = async () => {
    while (cursor < assetIds.length) {
      const assetId = assetIds[cursor++]
      result.set(assetId, await fetchChildrenDevices(assetId).catch(() => []))
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(CHILDREN_CONCURRENCY, assetIds.length) }, worker),
  )
  return result
}

/**
 * Extract area value(s) from an asset's metadata under the configured key
 * ("Filter 1"). Tolerant to placement (properties[] or params) and shape
 * (single value or comma-separated list). Works on the list-response object
 * directly — properties are inlined there.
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

  return [...new Set(values.flatMap((v) => v.split(',').map((s) => s.trim()).filter(Boolean)))]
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
