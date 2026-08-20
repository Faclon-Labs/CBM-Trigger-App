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
 * Trigger severity codes (2026-08-07, user-confirmed): severities map to
 * ENMS event categories resolved AT RUNTIME by exact name — category ids
 * differ per account, the names are fixed: "<eventCategoryBase> <code>",
 * e.g. "Velocity Warning", "Aceleration Critical" (single-c "Aceleration"
 * IS the exact platform spelling — do not correct it).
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
  /**
   * First word of the ENMS event-category names for this sensor's triggers
   * ("<eventCategoryBase> Warning|Critical"). Fixed across accounts; the ids
   * are resolved at runtime via getAllEventCategory.
   */
  eventCategoryBase: string
  /** Alternate spellings seen across accounts (matched case-insensitively). */
  eventCategoryAliases?: string[]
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
  /**
   * Trigger severities. `code` is the suffix of the ENMS event-category name
   * ("<eventCategoryBase> <code>") used to resolve eventTags ids at runtime.
   */
  severity: Record<
    CbmLevel,
    { code: string; label: string; badgeColor: 'Notice' | 'Negative' }
  >
}

/**
 * Data polling frequency (user-confirmed 2026-08-10): one datapoint every
 * 10 seconds. Trigger occurrence values are DERIVED from breach durations
 * with this: occValue = durationSeconds / pollIntervalSeconds
 * (30 min → 180 occurrences).
 */
export const POLL_INTERVAL_SECONDS = 10

export const CBM_CONFIG: CbmConfig = {
  sensorOrder: ['velocity', 'acceleration', 'noise', 'temperature'],
  sensors: {
    velocity: {
      key: 'velocity',
      label: 'Velocity',
      sensorIds: ['D35', 'D37', 'D131'],
      defaultUnit: 'mm/s',
      thresholdPropertyKey: 'Velocity',
      eventCategoryBase: 'Velocity',
    },
    acceleration: {
      key: 'acceleration',
      label: 'Acceleration',
      sensorIds: ['D39', 'D129', 'D137'],
      defaultUnit: 'g',
      thresholdPropertyKey: 'Acceleration',
      // Single-c "Aceleration" is the user-confirmed platform spelling, but
      // accounts differ — the standard spelling is accepted as an alias.
      eventCategoryBase: 'Aceleration',
      eventCategoryAliases: ['Acceleration'],
    },
    noise: {
      key: 'noise',
      label: 'Noise',
      sensorIds: ['D136'],
      defaultUnit: 'dB',
      thresholdPropertyKey: 'Noise',
      eventCategoryBase: 'Noise',
    },
    temperature: {
      key: 'temperature',
      label: 'Temperature',
      sensorIds: ['D127'],
      defaultUnit: '°C',
      thresholdPropertyKey: 'Temperature',
      eventCategoryBase: 'Temperature',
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
    warning: { code: 'Warning', label: 'Warning', badgeColor: 'Notice' },
    critical: { code: 'Critical', label: 'Critical', badgeColor: 'Negative' },
  },
}

/** ENMS event-category name for a sensor+severity ("Velocity Warning"). */
export function eventCategoryName(sensor: CbmSensorKey, level: CbmLevel): string {
  return `${CBM_CONFIG.sensors[sensor].eventCategoryBase} ${CBM_CONFIG.severity[level].code}`
}

/** All candidate category names (primary + alias spellings), in order. */
export function eventCategoryNames(sensor: CbmSensorKey, level: CbmLevel): string[] {
  const config = CBM_CONFIG.sensors[sensor]
  const code = CBM_CONFIG.severity[level].code
  return [config.eventCategoryBase, ...(config.eventCategoryAliases ?? [])].map(
    (base) => `${base} ${code}`,
  )
}

/** True once every discovery placeholder has been filled in. */
export function isCbmConfigComplete(config: CbmConfig = CBM_CONFIG): boolean {
  return !JSON.stringify(config).includes(PLACEHOLDER)
}

/** Dev-time nudge: warn (once) while the config still has placeholders. */
export function assertCbmConfigComplete(): void {
  if (import.meta.env.DEV && !isCbmConfigComplete()) {
    console.warn(
      '[cbm] CBM_CONFIG still contains __PLACEHOLDER__ values — fill them ' +
        'from the live account before relying on the affected feature.',
    )
  }
}
