import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchDevicesByIds } from '../services/devices'
import {
  buildAssets,
  fetchAssets,
  fetchChildrenDevicesForAssets,
  type CbmAsset,
} from '../services/assets'
import { parseDevice, type DeviceInventoryRow, type ParentAssetInfo } from '../services/cbmParser'
import { assertCbmConfigComplete, CBM_CONFIG } from '../config/cbm'

export type InventoryStatus = 'idle' | 'loading' | 'ready' | 'error'

interface InventoryState {
  rows: DeviceInventoryRow[]
  assets: CbmAsset[]
  /** Area dropdown options: master asset's Filter 1 list, else union. */
  areaOptions: string[]
  status: InventoryStatus
  error: string | null
}

interface InventoryCache {
  rows: DeviceInventoryRow[]
  assets: CbmAsset[]
  areaOptions: string[]
}

/** Module-level cache: back-navigation/remount doesn't refetch. */
let cache: InventoryCache | null = null

function deriveAreaOptions(assets: CbmAsset[]): string[] {
  const master = assets.find((a) => a.assetId === CBM_CONFIG.assets.masterAssetId)
  const areas = master && master.areas.length > 0 ? master.areas : assets.flatMap((a) => a.areas)
  return [...new Set(areas)].sort((a, b) => a.localeCompare(b))
}

/**
 * Asset-driven inventory pipeline — three request groups per load:
 *   1. fetchAssets()                    — FLVA_* masters (+ configured master)
 *   2. fetchChildrenDevicesForAssets()  — asset → child devID linkage
 *   3. fetchDevicesByIds()              — the monitored devices (chunked 100)
 * All metadata (thresholds, areas) is inlined in the list responses — rows
 * are complete immediately, no per-device metadata requests.
 */
export function useDeviceInventory() {
  const [state, setState] = useState<InventoryState>({
    rows: cache?.rows ?? [],
    assets: cache?.assets ?? [],
    areaOptions: cache?.areaOptions ?? [],
    status: cache ? 'ready' : 'idle',
    error: null,
  })
  const runId = useRef(0)

  const load = useCallback(async () => {
    const run = ++runId.current
    const isCurrent = () => runId.current === run
    setState((s) => ({ ...s, status: 'loading', error: null }))

    try {
      const assetDevices = await fetchAssets()
      if (!isCurrent()) return

      const childrenByAsset = await fetchChildrenDevicesForAssets(
        assetDevices.map((a) => a.devID),
      )
      if (!isCurrent()) return

      const assets = buildAssets(assetDevices, childrenByAsset)
      const areaOptions = deriveAreaOptions(assets)

      // Parent lookup: first asset claiming a device wins.
      const parentByDevice = new Map<string, ParentAssetInfo>()
      for (const asset of assets) {
        for (const devID of asset.childDeviceIds) {
          if (!parentByDevice.has(devID)) {
            parentByDevice.set(devID, {
              assetId: asset.assetId,
              assetName: asset.assetName,
              areas: asset.areas,
            })
          }
        }
      }

      const devices = await fetchDevicesByIds([...parentByDevice.keys()])
      if (!isCurrent()) return

      const rows = devices.map((d) => parseDevice(d, parentByDevice.get(d.devID) ?? null))
      cache = { rows, assets, areaOptions }
      setState({ rows, assets, areaOptions, status: 'ready', error: null })
    } catch (cause) {
      if (isCurrent()) {
        setState((s) => ({
          ...s,
          status: 'error',
          error: cause instanceof Error ? cause.message : String(cause),
        }))
      }
    }
  }, [])

  // Invalidates the in-flight run on unmount without cancelling a
  // successor's (StrictMode remount) run.
  const invalidate = useCallback(() => {
    runId.current++
  }, [])

  useEffect(() => {
    assertCbmConfigComplete()
    if (!cache) {
      void load()
    }
    return invalidate
  }, [load, invalidate])

  const refresh = useCallback(() => {
    cache = null
    void load()
  }, [load])

  return { ...state, refresh }
}
