/**
 * CBM deployment mapping — the ONE place that knows how this particular
 * CBM account encodes assets, sensors, thresholds, areas and asset types.
 * Every other module reads from CBM_CONFIG; swapping this file re-targets
 * the whole app at a different account.
 *
 * Confirmed against the live account (2026-08-04):
 * - Assets: devID prefix FLVA_*; master ST65_ASSET holds the full area
 *   list in its "Filter 1" metadata; children via cimconAssetsMap.
 * - Thresholds: device metadata `properties[]`, one entry per sensor named
 *   by the sensor label, value "Warning:<num>,Critical:<num>", e.g.
 *   { propertyName: "Velocity", propertyValue: "Warning:4.5,Critical:11.2" }
 * - Asset type: keyword at the end of the device name — Motor → Electrical;
 *   Fan / Pump / Voith → Mechanical.
 * - Live-value sensor channels (used by the upcoming alert evaluation, NOT
 *   for threshold reads): Velocity D35/D37/D131, Acceleration D39/D129/D137,
 *   Noise D136, Temperature D127.
 *
 * Remaining PLACEHOLDER: trigger severity/status codes — inspect an
 * existing trigger on the account when Phase 3 (trigger writes) starts.
 */

export const PLACEHOLDER = '__PLACEHOLDER__'

export type CbmSensorKey = 'velocity' | 'acceleration' | 'noise' | 'temperature'
export type CbmLevel = 'warning' | 'critical'
export type CbmAssetType = 'Electrical' | 'Mechanical'

export const CBM_LEVELS: readonly CbmLevel[] = ['warning', 'critical'] as const

export interface CbmSensorMapping {
  key: CbmSensorKey
  label: string
  /** Live-value channels for this sensor (future alert evaluation). */
  sensorIds: string[]
  /** Fallback unit; prefer device.unitSelected[sensorId] when present. */
  defaultUnit: string
  /** propertyName in device metadata properties[] holding the limits. */
  thresholdPropertyKey: string
}

/**
 * Asset-driven discovery. CBM accounts model assets (masters, devID prefix
 * FLVA_*) with child devices. Areas come from asset metadata ("Filter 1");
 * asset→children linkage from the cimconAssetsMap endpoint.
 */
export interface CbmAssetConfig {
  /** Master asset whose "Filter 1" metadata holds the full area list. */
  masterAssetId: string
  /** devID prefix identifying asset (master) entries in findUserDevices. */
  assetDevIDPrefix: string
  /** Metadata parameter/property key holding area value(s). */
  areaParamKey: string
}

export interface CbmAssetTypeRule {
  type: CbmAssetType
  /** Case-insensitive keywords matched against the device name. */
  keywords: string[]
}

export interface CbmConfig {
  /** Sensor dropdown order; first entry is the default selection. */
  sensorOrder: CbmSensorKey[]
  sensors: Record<CbmSensorKey, CbmSensorMapping>
  assets: CbmAssetConfig
  assetTypeRules: CbmAssetTypeRule[]
  /** Trigger severity/status codes. PLACEHOLDER — Phase 3 concern. */
  severity: Record<
    CbmLevel,
    { code: string | number; label: string; badgeColor: 'Notice' | 'Negative' }
  >
}

export const CBM_CONFIG: CbmConfig = {
  sensorOrder: ['velocity', 'acceleration', 'noise', 'temperature'],
  sensors: {
    velocity: {
      key: 'velocity',
      label: 'Velocity',
      sensorIds: ['D35', 'D37', 'D131'],
      defaultUnit: 'mm/s',
      thresholdPropertyKey: 'Velocity',
    },
    acceleration: {
      key: 'acceleration',
      label: 'Acceleration',
      sensorIds: ['D39', 'D129', 'D137'],
      defaultUnit: 'g',
      thresholdPropertyKey: 'Acceleration',
    },
    noise: {
      key: 'noise',
      label: 'Noise',
      sensorIds: ['D136'],
      defaultUnit: 'dB',
      thresholdPropertyKey: 'Noise',
    },
    temperature: {
      key: 'temperature',
      label: 'Temperature',
      sensorIds: ['D127'],
      defaultUnit: '°C',
      thresholdPropertyKey: 'Temperature',
    },
  },
  assets: {
    masterAssetId: 'ST65_ASSET',
    assetDevIDPrefix: 'FLVA_',
    areaParamKey: 'Filter 1',
  },
  assetTypeRules: [
    { type: 'Electrical', keywords: ['motor'] },
    { type: 'Mechanical', keywords: ['fan', 'pump', 'voith'] },
  ],
  severity: {
    warning: { code: PLACEHOLDER, label: 'Warning', badgeColor: 'Notice' },
    critical: { code: PLACEHOLDER, label: 'Critical', badgeColor: 'Negative' },
  },
}

/** True once every discovery placeholder has been filled in. */
export function isCbmConfigComplete(config: CbmConfig = CBM_CONFIG): boolean {
  return !JSON.stringify(config).includes(PLACEHOLDER)
}

/** Dev-time nudge: warn (once) while the config still has placeholders. */
export function assertCbmConfigComplete(): void {
  if (import.meta.env.DEV && !isCbmConfigComplete()) {
    console.warn(
      '[cbm] CBM_CONFIG still contains __PLACEHOLDER__ values (severity codes) — ' +
        'fill them from an existing trigger before Phase 3 trigger writes.',
    )
  }
}
