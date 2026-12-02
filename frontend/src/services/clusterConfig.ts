import { api, ApiError } from './iosense/api'
import { CBM_CONFIG, CBM_LEVELS, type CbmLevel, type CbmSensorKey } from '../config/cbm'
import type { DeviceInventoryRow } from './cbmParser'
import {
  packBlob,
  sanitizeSensorEntry,
  unpackBlob,
  type SensorAlertEntry,
  type TriggerRef,
} from './alertConfig'
import { djb2 } from './syncCore'
import { getUiSettingsSnapshot } from './uiSettings'

/**
 * Cluster triggers — the app-side model.
 *
 * Clusters are AUTO-FORMED, never hand-built: one cluster per unique
 * Area × Asset Type × Sensor × effective-limits group (the same key the
 * grouped view has always used). Membership is therefore DERIVED from the
 * loaded rows on every pass and never persisted; what persists is only
 *   - the policy the user configured on a cluster row (entries), and
 *   - the platform objects the sync created for it (refs):
 *     one IOsense cluster (load-entities-gen) + one alert definition
 *     (loadentitynotifexp) per severity.
 * Both live in their own userConfig document (AISDK_CBM_CLUSTERS) — the
 * main alerts doc has a 413 size cliff and this data is policy-shaped,
 * not device-shaped, so it stays small.
 *
 * Because the group key embeds the limits, a device whose metadata limit
 * changes MIGRATES to another group on the next load. A stored key that no
 * longer matches any derived group is "orphaned": its platform cluster is
 * deleted on sync (cascading its alerts), while the policy entry is kept
 * and flagged in the UI until the user deletes it or a matching group
 * reappears (metadata edits can be transient).
 */

/** Derived at render/sync time from rows — NEVER persisted. */
export interface DerivedCluster {
  /** `${area}|${assetType}|${sensor}|${warn}/${crit}` — grouped-view key. */
  key: string
  /** Display name, e.g. "Boiler Electrical Velocity 4.5/11.2". */
  name: string
  sensor: CbmSensorKey
  area: string
  assetType: string
  /** Uniform across members by construction (part of the key). */
  limits: { warning: number | null; critical: number | null }
  rows: DeviceInventoryRow[]
}

/** Persisted policy for one configured cluster, keyed by group key. */
export interface ClusterEntry {
  /** Same shape/editors as a device policy; thresholdOverride unused. */
  policy: SensorAlertEntry
  /**
   * SMS title tag (≤ CLUSTER_SHORT_MAX): "Velocity Warn {shortName}" and
   * "Esc{n} Velocity Warn {shortName}" must fit SMS_FIELD_MAX. Generated
   * once when the entry is first created and stored so titles never drift.
   */
  shortName: string
  lastModified?: { at: string }
}

/** Platform objects owned for one cluster. Written ONLY by the sync. */
export interface ClusterPlatformRef {
  /** load-entities-gen _id. */
  clusterId: string
  /** Fingerprint of name+unit+devConfigs at last create/PUT; '' forces a PUT. */
  membersHash: string
  /** loadentitynotifexp refs per severity — same shape as device refs. */
  alerts: Partial<Record<CbmLevel, TriggerRef>>
  /**
   * Title VARIANTS an alert had to be created under when its composed
   * title was held by a document no listable surface shows (ghost debris
   * outside even getTriggers' createdBy scope — live 2026-12-02). Sticky:
   * updates reuse it, otherwise every PUT would collide again. Identity
   * never depends on the title — the description marker carries it.
   */
  alertTitles?: Partial<Record<CbmLevel, string>>
}

export interface CbmClusterConfig {
  version: 1
  entries: Record<string, ClusterEntry>
  refs?: Record<string, ClusterPlatformRef>
}

export const EMPTY_CLUSTER_CONFIG: CbmClusterConfig = { version: 1, entries: {} }

/** Platform tag on every app-created cluster — the re-adoption handle. */
export const CLUSTER_TAG = 'cbm-trigger-app'

/** Longest stored shortName: "Esc9 Velocity Warn " (19) + 11 = 30 (SMS cap). */
export const CLUSTER_SHORT_MAX = 11

// ---------------------------------------------------------------------------
// Derivation

/**
 * Effective limit — manual override ?? device metadata, the same rule as
 * features/inventory/validation.effectiveThresholds and the per-device
 * desired computation (triggerSync.ts).
 */
function effectiveLimit(
  row: DeviceInventoryRow,
  entry: SensorAlertEntry,
  sensor: CbmSensorKey,
  severity: CbmLevel,
): number | null {
  return entry.thresholdOverride?.[severity] ?? row.thresholds[sensor][severity]
}

export interface GroupBucket {
  key: string
  name: string
  area: string
  assetType: string
  limits: { warning: number | null; critical: number | null }
  rows: DeviceInventoryRow[]
}

/**
 * The one place the group key/name are spelled — the Cluster tab and the
 * sync both read these buckets, so they can never disagree about
 * membership.
 */
export function groupDevices(
  rows: DeviceInventoryRow[],
  getEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry,
  sensor: CbmSensorKey,
): GroupBucket[] {
  const label = CBM_CONFIG.sensors[sensor].label
  const buckets = new Map<string, GroupBucket>()
  // Settings: with the Asset Type dimension OFF, Electrical and
  // Mechanical devices merge — the key slot becomes the literal 'All'
  // and the display name drops the type word.
  const typed = getUiSettingsSnapshot().assetTypeEnabled
  for (const row of rows) {
    const entry = getEntry(row.devID, sensor)
    const warning = effectiveLimit(row, entry, sensor, 'warning')
    const critical = effectiveLimit(row, entry, sensor, 'critical')
    const area = row.area ?? 'Unknown'
    const assetType = typed ? (row.assetType ?? 'Unknown') : 'All'
    const limits = `${warning ?? '—'}/${critical ?? '—'}`
    const key = `${area}|${assetType}|${sensor}|${limits}`
    const bucket = buckets.get(key)
    if (bucket) bucket.rows.push(row)
    else {
      buckets.set(key, {
        key,
        name: typed
          ? `${area} ${assetType} ${label} ${limits}`
          : `${area} ${label} ${limits}`,
        area,
        assetType,
        limits: { warning, critical },
        rows: [row],
      })
    }
  }
  return [...buckets.values()].sort((a, b) => a.name.localeCompare(b.name))
}

/** Every sensor's groups, flattened — the sync's view of the world. */
export function deriveClusters(
  rows: DeviceInventoryRow[],
  getEntry: (devID: string, sensor: CbmSensorKey) => SensorAlertEntry,
): DerivedCluster[] {
  return CBM_CONFIG.sensorOrder.flatMap((sensor) =>
    groupDevices(rows, getEntry, sensor).map((bucket) => ({ ...bucket, sensor })),
  )
}

/**
 * devID → sensor → owning cluster key. Only CONFIGURED clusters (an entry
 * with a base) claim members — an unconfigured group leaves its devices to
 * their own per-device policies.
 */
export type ClusterMembership = Map<string, Partial<Record<CbmSensorKey, string>>>

export function buildMembership(
  derived: DerivedCluster[],
  config: CbmClusterConfig,
): ClusterMembership {
  const membership: ClusterMembership = new Map()
  for (const cluster of derived) {
    if (!config.entries[cluster.key]) continue
    for (const row of cluster.rows) {
      const sensors = membership.get(row.devID) ?? {}
      sensors[cluster.sensor] = cluster.key
      membership.set(row.devID, sensors)
    }
  }
  return membership
}

export function clusterFor(
  membership: ClusterMembership,
  devID: string,
  sensor: CbmSensorKey,
): string | null {
  return membership.get(devID)?.[sensor] ?? null
}

/** Stored keys whose group no longer exists (devices migrated away). */
export function findOrphanedKeys(config: CbmClusterConfig, derived: DerivedCluster[]): string[] {
  const live = new Set(derived.map((c) => c.key))
  const stored = new Set([...Object.keys(config.entries), ...Object.keys(config.refs ?? {})])
  return [...stored].filter((key) => !live.has(key))
}

// ---------------------------------------------------------------------------
// Naming

/** Stable slug of a group key — used in engine description markers, which
 *  reject most punctuation the raw key carries (spaces, '|', '—'). */
export function clusterKeySlug(key: string): string {
  return djb2(key)
}

/**
 * Deterministic platform cluster name: `CBM {group name}`. Determinism is
 * the recovery path — a lost ref re-adopts the platform cluster by this
 * exact name among CLUSTER_TAG-tagged clusters.
 */
export function platformClusterName(cluster: Pick<DerivedCluster, 'name'>): string {
  return `CBM ${cluster.name}`
}

const alnum = (text: string) => text.replace(/[^A-Za-z0-9]/g, '')

/**
 * Default SMS tag for a new cluster entry: AREA(4) + TYPE(2) + key slug(4)
 * — e.g. "BOILEL3k9z", 10 ≤ CLUSTER_SHORT_MAX. The slug keeps same-area
 * same-type clusters (different limits) distinct.
 */
export function shortNameFrom(cluster: Pick<DerivedCluster, 'key' | 'area' | 'assetType'>): string {
  const area = alnum(cluster.area).slice(0, 4).toUpperCase() || 'CLST'
  // 'All' = the Asset Type dimension is off — no type chars in the tag.
  const type = cluster.assetType === 'All' ? '' : alnum(cluster.assetType).slice(0, 2).toUpperCase()
  return `${area}${type}${clusterKeySlug(cluster.key).slice(0, 4)}`.slice(0, CLUSTER_SHORT_MAX)
}

// ---------------------------------------------------------------------------
// Ref-map merge (pure; used by the hook's applyClusterRefs)

export interface ClusterRefUpdate {
  key: string
  /** New platform cluster id; null clears the whole ref. */
  clusterId?: string | null
  membersHash?: string
  alert?: { severity: CbmLevel; ref: TriggerRef | null; title?: string | null }
}

export function applyClusterRefUpdates(
  config: CbmClusterConfig,
  updates: ClusterRefUpdate[],
): CbmClusterConfig {
  if (updates.length === 0) return config
  const refs: Record<string, ClusterPlatformRef> = {}
  for (const [key, ref] of Object.entries(config.refs ?? {})) {
    refs[key] = { ...ref, alerts: { ...ref.alerts } }
  }
  for (const update of updates) {
    if (update.clusterId === null) {
      delete refs[update.key]
      continue
    }
    const current = refs[update.key] ?? { clusterId: '', membersHash: '', alerts: {} }
    if (update.clusterId != null) current.clusterId = update.clusterId
    if (update.membersHash != null) current.membersHash = update.membersHash
    if (update.alert) {
      if (update.alert.ref) current.alerts[update.alert.severity] = update.alert.ref
      else delete current.alerts[update.alert.severity]
      if (update.alert.title !== undefined) {
        const titles = { ...current.alertTitles }
        if (update.alert.title) titles[update.alert.severity] = update.alert.title
        else delete titles[update.alert.severity]
        if (Object.keys(titles).length > 0) current.alertTitles = titles
        else delete current.alertTitles
      } else if (update.alert.ref == null) {
        // A cleared ref clears its variant too — a fresh create starts
        // from the composed title again.
        const titles = { ...current.alertTitles }
        delete titles[update.alert.severity]
        if (Object.keys(titles).length > 0) current.alertTitles = titles
        else delete current.alertTitles
      }
    }
    refs[update.key] = current
  }
  // A ref without a cluster id AND without alerts carries nothing worth
  // keeping. One with adopted alerts stays: the ensure step recovers the
  // cluster id (by tag+name) and the alerts then update in place instead
  // of colliding on their titles.
  for (const [key, ref] of Object.entries(refs)) {
    if (!ref.clusterId && Object.keys(ref.alerts).length === 0) delete refs[key]
  }
  const next: CbmClusterConfig = { ...config, refs }
  if (Object.keys(refs).length === 0) delete next.refs
  return next
}

// ---------------------------------------------------------------------------
// Persistence — own doc, same pattern as the limits doc (alertConfig.ts)

const CLUSTERS_CONFIG_TYPE = 'AISDK_CBM_CLUSTERS'
const CLUSTERS_CONFIG_TITLE = 'CBM Cluster Alerts'

interface UserConfigDoc {
  _id: string
  configType: string
  config?: Record<string, unknown>
}

interface GetByTypeResponse {
  success: boolean
  data?: UserConfigDoc | UserConfigDoc[] | null
}

interface WriteResponse {
  success: boolean
  data?: UserConfigDoc
}

let clustersDocId: string | null = null

const isMissing = (cause: unknown) =>
  cause instanceof ApiError && (cause.status === 404 || cause.status === 400)

function sanitizeRefs(raw: unknown): Record<string, ClusterPlatformRef> | undefined {
  if (raw == null || typeof raw !== 'object') return undefined
  const clean: Record<string, ClusterPlatformRef> = {}
  for (const [key, ref] of Object.entries(raw as Record<string, unknown>)) {
    if (ref == null || typeof ref !== 'object') continue
    const clusterId = (ref as { clusterId?: unknown }).clusterId
    if (typeof clusterId !== 'string') continue
    const membersHash = (ref as { membersHash?: unknown }).membersHash
    const alerts: Partial<Record<CbmLevel, TriggerRef>> = {}
    const rawAlerts = (ref as { alerts?: unknown }).alerts
    if (rawAlerts != null && typeof rawAlerts === 'object') {
      for (const level of CBM_LEVELS) {
        const alert = (rawAlerts as Record<string, unknown>)[level]
        if (alert == null || typeof alert !== 'object') continue
        const id = (alert as { id?: unknown }).id
        const hash = (alert as { hash?: unknown }).hash
        const state = (alert as { state?: unknown }).state
        if (typeof id === 'string' && id && typeof hash === 'string') {
          alerts[level] = { id, hash, state: state === 'off' ? 'off' : 'on' }
        }
      }
    }
    if (!clusterId && Object.keys(alerts).length === 0) continue
    const alertTitles: Partial<Record<CbmLevel, string>> = {}
    const rawTitles = (ref as { alertTitles?: unknown }).alertTitles
    if (rawTitles != null && typeof rawTitles === 'object') {
      for (const level of CBM_LEVELS) {
        const title = (rawTitles as Record<string, unknown>)[level]
        if (typeof title === 'string' && title && title.length <= 40) {
          alertTitles[level] = title
        }
      }
    }
    clean[key] = {
      clusterId,
      membersHash: typeof membersHash === 'string' ? membersHash : '',
      alerts,
      ...(Object.keys(alertTitles).length > 0 ? { alertTitles } : {}),
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined
}

/** External JSON → clean config; junk shapes load as empty, never crash. */
export function sanitizeClusterConfig(stored: unknown): CbmClusterConfig | null {
  if (stored == null || typeof stored !== 'object') return null
  const clean: CbmClusterConfig = { version: 1, entries: {} }
  const entries = (stored as { entries?: unknown }).entries
  if (entries != null && typeof entries === 'object') {
    for (const [key, entry] of Object.entries(entries as Record<string, unknown>)) {
      if (entry == null || typeof entry !== 'object') continue
      const policy = sanitizeSensorEntry((entry as { policy?: unknown }).policy)
      if (!policy) continue
      const rawShort = (entry as { shortName?: unknown }).shortName
      const shortName =
        typeof rawShort === 'string' && rawShort.trim()
          ? rawShort.trim().slice(0, CLUSTER_SHORT_MAX)
          : clusterKeySlug(key)
      const rawModified = (entry as { lastModified?: unknown }).lastModified
      const modifiedAt =
        rawModified != null &&
        typeof rawModified === 'object' &&
        typeof (rawModified as { at?: unknown }).at === 'string'
          ? { at: (rawModified as { at: string }).at }
          : undefined
      clean.entries[key] = {
        policy,
        shortName,
        ...(modifiedAt ? { lastModified: modifiedAt } : {}),
      }
    }
  }
  const refs = sanitizeRefs((stored as { refs?: unknown }).refs)
  if (refs) clean.refs = refs
  return clean
}

export async function loadClusterConfig(): Promise<CbmClusterConfig> {
  try {
    const response = await api.get<GetByTypeResponse>(
      `/account/processFlow/byType/${CLUSTERS_CONFIG_TYPE}`,
    )
    const docs = Array.isArray(response.data) ? response.data : [response.data]
    // Exact type match only — byType can echo other documents.
    const doc = docs.find((d) => d?._id && d.configType === CLUSTERS_CONFIG_TYPE)
    if (response.success && doc?._id) {
      clustersDocId = doc._id
      return (
        sanitizeClusterConfig(
          await unpackBlob((doc.config as { cbmClusters?: unknown } | undefined)?.cbmClusters),
        ) ?? EMPTY_CLUSTER_CONFIG
      )
    }
  } catch (cause) {
    if (!isMissing(cause)) throw cause
  }
  clustersDocId = null
  return EMPTY_CLUSTER_CONFIG
}

export async function saveClusterConfig(config: CbmClusterConfig): Promise<void> {
  const cbmClusters = await packBlob(config)
  if (clustersDocId) {
    const response = await api.put<WriteResponse>(`/account/userConfig/${clustersDocId}`, {
      configType: CLUSTERS_CONFIG_TYPE,
      config: { cbmClusters },
    })
    if (!response.success) throw new Error('updateUserConfig (clusters) returned success: false')
    return
  }
  const response = await api.post<WriteResponse>('/account/userConfig', {
    configType: CLUSTERS_CONFIG_TYPE,
    title: CLUSTERS_CONFIG_TITLE,
    description: 'Cluster trigger policies and platform references for CBM devices',
    config: { cbmClusters },
  })
  if (!response.success) throw new Error('addUserConfig (clusters) returned success: false')
  clustersDocId = response.data?._id ?? null
}
