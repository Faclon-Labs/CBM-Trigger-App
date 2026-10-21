/**
 * CBM deployment mapping — the one place that knows how this account encodes
 * assets, sensors, thresholds, areas and asset types. Every other module
 * reads CBM_CONFIG; swapping this file re-targets the app at another account.
 *
 * - Assets: devID prefix FLVA_*; the master asset holds the full area list
 *   in its "Filter 1" metadata; children come via cimconAssetsMap.
 * - Thresholds: device metadata `properties[]`, one entry per sensor named
 *   by the sensor label, value "Warning:<num>,Critical:<num>", e.g.
 *   { propertyName: "Velocity", propertyValue: "Warning:4.5,Critical:11.2" }
 * - Asset type: keyword in the device name — Motor → Electrical; anything
 *   else → Mechanical.
 * - Live-value sensor channels (trigger conditions, not threshold reads):
 *   Velocity D35/D37/D131, Acceleration D39/D129/D137, Noise D136,
 *   Temperature D127.
 *
 * Severities map to ENMS event categories resolved at runtime by name —
 * category ids differ per account, the names do not: "<eventCategoryBase>
 * <code>", e.g. "Velocity Warning", "Aceleration Critical". The single-c
 * "Aceleration" is the platform's own spelling; do not correct it.
 */

export const PLACEHOLDER = '__PLACEHOLDER__'

export type CbmSensorKey = 'velocity' | 'acceleration' | 'noise' | 'temperature'
export type CbmLevel = 'warning' | 'critical'
export type CbmAssetType = 'Electrical' | 'Mechanical'

export const CBM_LEVELS: readonly CbmLevel[] = ['warning', 'critical'] as const

export interface CbmSensorMapping {
  key: CbmSensorKey
  label: string
  /**
   * Short name used in trigger title/message text, which must fit the SMS
   * template's 30-character variables (see SMS_FIELD_MAX in triggers.ts).
   */
  smsLabel: string
  /** Live-value channels for this sensor (trigger conditions). */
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
    {
      code: string
      label: string
      /** Short form for trigger title text (SMS budget). */
      smsLabel: string
      badgeColor: 'Notice' | 'Negative'
    }
  >
}

export const CBM_CONFIG: CbmConfig = {
  sensorOrder: ['velocity', 'acceleration', 'noise', 'temperature'],
  sensors: {
    velocity: {
      key: 'velocity',
      label: 'Velocity',
      smsLabel: 'Velocity',
      sensorIds: ['D35', 'D37', 'D131'],
      defaultUnit: 'mm/s',
      thresholdPropertyKey: 'Velocity',
      eventCategoryBase: 'Velocity',
    },
    acceleration: {
      key: 'acceleration',
      label: 'Acceleration',
      smsLabel: 'Accel',
      sensorIds: ['D39', 'D129', 'D137'],
      defaultUnit: 'g',
      thresholdPropertyKey: 'Acceleration',
      // Single-c "Aceleration" is the platform's spelling; the standard
      // spelling is accepted as an alias for accounts that use it.
      eventCategoryBase: 'Aceleration',
      eventCategoryAliases: ['Acceleration'],
    },
    noise: {
      key: 'noise',
      label: 'Noise',
      smsLabel: 'Noise',
      sensorIds: ['D136'],
      defaultUnit: 'dB',
      thresholdPropertyKey: 'Noise',
      eventCategoryBase: 'Noise',
    },
    temperature: {
      key: 'temperature',
      label: 'Temperature',
      smsLabel: 'Temp',
      sensorIds: ['D127'],
      defaultUnit: '°C',
      thresholdPropertyKey: 'Temperature',
      eventCategoryBase: 'Temperature',
    },
  },
  assets: {
    masterAssetId: 'ST65_ASSET',
    assetDevIDPrefix: 'FLVA_',
  },
  assetTypeRules: [
    { type: 'Electrical', keywords: ['motor'] },
    { type: 'Mechanical', keywords: ['fan', 'pump', 'voith', 'gearbox'] },
  ],
  severity: {
    warning: { code: 'Warning', label: 'Warning', smsLabel: 'Warn', badgeColor: 'Notice' },
    critical: { code: 'Critical', label: 'Critical', smsLabel: 'Crit', badgeColor: 'Negative' },
  },
}

/**
 * ENMS categories tagged onto escalation entries so a fired escalation is
 * identifiable in the event log; index 0 is the first level. Levels beyond
 * this list carry only the sensor category.
 */
export const ESCALATION_CATEGORY_NAMES = ['1st Escalation', '2nd Escalation', '3rd Escalation'] as const

/** Tile colour for the escalation categories (neutral, unlike severities). */
export const ESCALATION_CATEGORY_COLOR = '#2563EB'

export function escalationCategoryName(level: number): string | null {
  return ESCALATION_CATEGORY_NAMES[level - 1] ?? null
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
