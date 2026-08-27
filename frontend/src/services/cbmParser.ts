import { CBM_CONFIG, type CbmAssetType, type CbmConfig, type CbmSensorKey } from '../config/cbm'
import type { RawDevice } from './devices'

/**
 * Pure parsing: raw platform payloads + CBM_CONFIG → inventory rows.
 * No fetching, no React — unit-testable in isolation.
 */
export interface ThresholdPair {
  warning: number | null
  critical: number | null
}

/** Parent-asset linkage injected by the inventory pipeline. */
export interface ParentAssetInfo {
  assetId: string
  assetName: string
  /** Area value(s) from the asset's "Filter 1" metadata. */
  areas: string[]
}

export interface DeviceInventoryRow {
  devID: string
  devName: string
  devTypeID: string
  devTypeName: string
  parentAssetId: string | null
  parentAssetName: string | null
  /** From the parent asset's areas; null → "Unknown" filter bucket. */
  area: string | null
  /** All parent areas (an asset can carry several). */
  areas: string[]
  /** Derived from devName keywords (Motor → Electrical, …); null = unmatched. */
  assetType: CbmAssetType | null
  thresholds: Record<CbmSensorKey, ThresholdPair>
  units: Partial<Record<CbmSensorKey, string>>
  /** Original payload, retained for later trigger/alert work. */
  raw: RawDevice
}

/**
 * Parse a threshold property value like "Warning:4.5,Critical:11.2".
 * Tolerant: any order, any casing, missing parts → null.
 */
export function parseThresholdValue(value: unknown): ThresholdPair {
  const pair: ThresholdPair = { warning: null, critical: null }
  if (value == null) return pair
  for (const part of String(value).split(',')) {
    const [rawKey, rawNum] = part.split(':')
    if (rawKey == null || rawNum == null) continue
    const key = rawKey.trim().toLowerCase()
    const num = Number(rawNum.trim())
    if (!Number.isFinite(num)) continue
    if (key.startsWith('warn')) pair.warning = num
    else if (key.startsWith('crit')) pair.critical = num
  }
  return pair
}

/**
 * Asset type from device-name keywords per config rules. Everything on this
 * plant is mechanical except the motors, so an unmatched name falls back to
 * Mechanical rather than landing in an "Unknown" bucket.
 */
export function deriveAssetType(
  devName: string,
  config: CbmConfig = CBM_CONFIG,
): CbmAssetType | null {
  const name = devName.toLowerCase()
  for (const rule of config.assetTypeRules) {
    if (rule.keywords.some((k) => name.includes(k.toLowerCase()))) {
      return rule.type
    }
  }
  return 'Mechanical'
}

export function parseDevice(
  device: RawDevice,
  parentAsset: ParentAssetInfo | null,
  config: CbmConfig = CBM_CONFIG,
): DeviceInventoryRow {
  // Properties come inlined in the list response — the sole metadata source.
  const properties = device.properties ?? []
  const unitSelected = device.unitSelected

  const thresholds = {} as Record<CbmSensorKey, ThresholdPair>
  const units: Partial<Record<CbmSensorKey, string>> = {}

  for (const key of config.sensorOrder) {
    const sensor = config.sensors[key]
    const property = properties.find(
      (p) => p.propertyName?.toLowerCase() === sensor.thresholdPropertyKey.toLowerCase(),
    )
    thresholds[key] = parseThresholdValue(property?.propertyValue)

    const channelUnit = sensor.sensorIds.map((id) => unitSelected?.[id]).find(Boolean)
    units[key] = channelUnit || sensor.defaultUnit
  }

  return {
    devID: device.devID,
    devName: device.devName,
    devTypeID: device.devTypeID,
    devTypeName: device.devTypeName,
    parentAssetId: parentAsset?.assetId ?? null,
    parentAssetName: parentAsset?.assetName ?? null,
    area: parentAsset?.areas[0] ?? null,
    areas: parentAsset?.areas ?? [],
    assetType: deriveAssetType(device.devName, config),
    thresholds,
    units,
    raw: device,
  }
}
