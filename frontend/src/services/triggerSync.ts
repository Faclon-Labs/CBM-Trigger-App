import { CBM_CONFIG, CBM_LEVELS, eventCategoryNames, type CbmLevel, type CbmSensorKey } from '../config/cbm'
import {
  recipientInSeverity,
  isConfiguredBase,
  isConfiguredLevel,
  type CbmAlertConfig,
  type SensorAlertEntry,
  type TriggerRef,
  type TriggerRefMap,
} from './alertConfig'
import type { DeviceInventoryRow } from './cbmParser'
import { contactByKey, type Contact } from './contacts'
import { settingsFingerprint } from './appSettings'
import {
  ensureEventCategories,
  resolveCategoryId,
  resolveEscalationCategoryIds,
  resolveEventCategoryIds,
} from './eventCategories'
import {
  buildTriggerPayload,
  createTrigger,
  updateTrigger,
  currentTimezone,
  deleteTrigger,
  setTriggerState,
  listTriggers,
  parseManagedSlot,
  MANAGED_MARKER,
  TRIGGER_GONE,
  TRIGGER_BUILDER_VERSION,
  type EngineTriggerDoc,
  type EngineTriggerList,
  type ManagedSlot,
  type TriggerPayload,
} from './triggers'
import { api, ApiError } from './iosense/api'
import {
  HandledOpError,
  OPS_CONCURRENCY,
  REF_FLUSH_EVERY,
  createLimiter,
  djb2,
  policyFingerprint,
  withRetry,
} from './syncCore'
import {
  buildClusterGate,
  clusterPoliciesOf,
  clusterWorld,
  computeClusterOps,
  countClusterOps,
  runClusterPhase,
  type ClusterBridge,
  type ClusterGate,
} from './clusterSync'
import { clusterFor } from './clusterConfig'

/**
 * Reconciles the app's alert policies with the platform trigger engine.
 *
 * Desired state = one trigger per enabled device+sensor policy (with a
 * configured base recipient) × live channel on the device × severity with a
 * finite effective limit. Stored trigger ids + config hashes live in
 * cbmAlerts.triggers, so unchanged slots cost zero network calls. That map
 * is a CACHE, not the source of truth: every managed document carries its
 * slot in the description, so refs are rebuilt from the engine's list
 * (reconcileRefs) at load and before any run that would create — a trigger
 * that already exists is adopted, never collided with.
 *
 * Runs as a module singleton AFTER each successful config save (never on
 * load): single-flight with a dirty flag — edits made mid-run schedule a
 * fresh pass, and hash-idempotence makes the loop converge to a no-op.
 */
export type SyncStatus = 'idle' | 'pending' | 'syncing' | 'synced' | 'error'

export interface SyncProgress {
  done: number
  total: number
  /** When the engine writes of this run began (ms epoch) — the ETA base. */
  startedAt: number
}

export interface TriggerSyncState {
  status: SyncStatus
  /** Engine-write progress of the current run; null outside 'syncing'. */
  progress: SyncProgress | null
  /**
   * 'pending' only: engine writes detected on load (e.g. an interrupted
   * bulk sync) that wait for an explicit "Sync now" click — the app never
   * writes to the engine just from being opened.
   */
  pendingOps: number
  /** Non-blocking issues from the last run (missing contacts/categories…). */
  warnings: string[]
  /** Engine calls that failed last run (retried on the next save). */
  failedOps: number
  /** Informational rows (adoptions, untouched app triggers) — not issues. */
  notes: string[]
  /** Refs restored from documents found on the engine (load or last run). */
  adopted: number
  /** Set when the last run stopped early because refs could not be saved. */
  halted: string | null
  /** Engine writes skipped because of that halt. */
  skippedOps: number
  /** Per cluster key: issues from the cluster phase (quota, rejects…). */
  clusterIssues: Record<string, string[]>
  lastSyncAt: number | null
}

export interface TriggerRefUpdate {
  devID: string
  sensor: CbmSensorKey
  channel: string
  severity: CbmLevel
  /** New ref after create/update; null after a successful delete. */
  ref: TriggerRef | null
}

interface SyncContext {
  rows: DeviceInventoryRow[]
  contacts: Contact[]
  /** True once rows finished loading AND the contacts fetch settled. */
  ready: boolean
}

interface ConfigBridge {
  /** Live config — re-read at the start of every pass. */
  getLatestConfig: () => CbmAlertConfig
  /**
   * Persist ref changes (merged into live config + quiet-saved). Resolves
   * when the save LANDS and rejects when it cannot — the sync awaits this
   * after every create and halts on rejection, so a tab closed mid-run can
   * leave at most the in-flight writes untracked. `persist: false` merges
   * into memory only (load-time adoption must not write anything); an
   * empty update list with `persist: true` forces a save of what is held.
   */
  applyTriggerRefs: (updates: TriggerRefUpdate[], options?: { persist?: boolean }) => Promise<void>
}

interface DesiredTrigger {
  devID: string
  sensor: CbmSensorKey
  channel: string
  severity: CbmLevel
  limit: number
  row: DeviceInventoryRow
  entry: SensorAlertEntry
  categoryId: string | null
  /** Escalation category ids by matrix level (index 0 = first level). */
  escalationCategoryIds: (string | null)[]
  /** 'on' when the policy is enabled; 'off' silences without deleting. */
  state: 'on' | 'off'
  hash: string
}

// ---------------------------------------------------------------------------
// Module state

let ctx: SyncContext | null = null
let bridge: ConfigBridge | null = null
let clusterBridge: ClusterBridge | null = null
let clustersLoaded = false
/** Persisted ui settings hydrate appSettings (part of every trigger
 *  hash) — detection and sync wait for them like they wait for configs. */
let uiSettingsLoaded = false
let running = false
let dirty = false
// Pending-drift detection bookkeeping (see maybeDetectPending).
let configLoaded = false
let hasEverSynced = false
let detectSeq = 0

let state: TriggerSyncState = {
  status: 'idle',
  progress: null,
  pendingOps: 0,
  warnings: [],
  failedOps: 0,
  notes: [],
  adopted: 0,
  halted: null,
  skippedOps: 0,
  clusterIssues: {},
  lastSyncAt: null,
}
const listeners = new Set<(state: TriggerSyncState) => void>()

function setState(next: Partial<TriggerSyncState>): void {
  state = { ...state, ...next }
  for (const listener of listeners) listener(state)
}

export function getSyncState(): TriggerSyncState {
  return state
}

/** The live alert config as the hook holds it; null before the bridge exists. */
export function getLatestConfigSnapshot(): CbmAlertConfig | null {
  return bridge?.getLatestConfig() ?? null
}

/** devIDs monitored through an enabled, base-configured cluster policy —
 *  for pages (Analysis) that read policies outside the inventory hooks. */
export function getClusterMonitoredSnapshot(rows: DeviceInventoryRow[]): Set<string> {
  const monitored = new Set<string>()
  const clusters = clusterBridge?.getLatestClusters()
  const config = bridge?.getLatestConfig()
  if (!clusters || !config) return monitored
  const gate = { clusters, config }
  const { membership } = clusterWorld(gate.config, gate.clusters, rows)
  for (const [devID, sensors] of membership) {
    for (const key of Object.values(sensors)) {
      const entry = key ? clusters.entries[key] : null
      if (entry && entry.policy.enabled && isConfiguredBase(entry.policy.base)) {
        monitored.add(devID)
        break
      }
    }
  }
  return monitored
}

export function subscribeSyncState(listener: (state: TriggerSyncState) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Completed writes before the remaining-time estimate is shown at all. */
const ETA_MIN_SAMPLE = 3

/**
 * Milliseconds the run still needs, from the average pace of the writes
 * completed so far; null until ETA_MIN_SAMPLE writes have landed (a single
 * slow first write would otherwise project hours).
 */
export function estimateRemainingMs(progress: SyncProgress, now: number): number | null {
  const { done, total, startedAt } = progress
  if (done < ETA_MIN_SAMPLE || done >= total) return null
  const elapsed = Math.max(now - startedAt, 1)
  return (elapsed * (total - done)) / done
}

/** InventoryPage keeps rows + contacts current (needed to build payloads). */
export function setSyncContext(next: SyncContext): void {
  ctx = next
  if (dirty && !running && bridge) {
    void run()
    return
  }
  void maybeDetectPending()
}

/** useAlertConfig registers config access + ref write-back exactly once. */
export function registerConfigBridge(next: ConfigBridge): void {
  bridge = next
}

/** useClusterConfig registers cluster access + ref write-back exactly once.
 *  Optional: with no cluster bridge the sync behaves as before clusters. */
export function registerClusterBridge(next: ClusterBridge): void {
  clusterBridge = next
}

/** Called once the persisted cluster config has loaded (detection gate). */
export function notifyClustersLoaded(): void {
  clustersLoaded = true
  void maybeDetectPending()
}

/** Called once the persisted ui settings have loaded (detection gate —
 *  they feed settingsFingerprint and therefore every trigger hash). */
export function notifyUiSettingsLoaded(): void {
  uiSettingsLoaded = true
  void maybeDetectPending()
}

/** Called once the persisted alert config has loaded (detection gate). */
export function notifyConfigLoaded(): void {
  configLoaded = true
  void maybeDetectPending()
}

/** Request a reconcile pass (called after every successful config save). */
export function requestSync(): void {
  if (running || !ctx || !bridge) {
    dirty = true
    return
  }
  void run()
}

// ---------------------------------------------------------------------------
// Hashing

/**
 * Fingerprint of everything that changes the engine document. Excludes the
 * scope snapshot (changes every reading) and contact details (only emails
 * matter for membership).
 */
function slotHash(
  devID: string,
  sensor: CbmSensorKey,
  channel: string,
  severity: CbmLevel,
  limit: number,
  entry: SensorAlertEntry,
  contacts: Contact[],
  categoryId: string | null,
  escalationCategoryIds: (string | null)[],
): string {
  return djb2(
    JSON.stringify([
      TRIGGER_BUILDER_VERSION,
      // Timing mode + poll rate change every payload, so a settings flip must
      // invalidate every hash rather than leaving live triggers on old values.
      settingsFingerprint(),
      devID,
      sensor,
      channel,
      severity,
      limit,
      // Policy half (base occ/nType, recipients with channels, per-level
      // tuples) — shared with cluster hashes; see syncCore.policyFingerprint.
      ...policyFingerprint(entry, severity, contacts, escalationCategoryIds),
      categoryId ?? '',
      currentTimezone(),
    ]),
  )
}

// ---------------------------------------------------------------------------
// Desired-state computation

export interface DesiredComputation {
  desired: DesiredTrigger[]
  warnings: string[]
}

export function computeDesiredTriggers(
  config: CbmAlertConfig,
  rows: DeviceInventoryRow[],
  contacts: Contact[],
  categories: Map<string, string>,
  clusterGate?: ClusterGate,
): DesiredComputation {
  const desired: DesiredTrigger[] = []
  const warnings: string[] = []

  for (const row of rows) {
    const sensors = config.devices[row.devID]
    if (!sensors) continue
    const onDevice = new Set((row.raw.sensors ?? []).map((s) => s.sensorId))

    for (const sensor of CBM_CONFIG.sensorOrder) {
      // Cluster wins: a device claimed by a CONFIGURED cluster for this
      // sensor has no per-device triggers desired — its stored refs fall
      // into the delete branch of computeSyncOps (gated there until the
      // cluster alert actually exists).
      if (clusterGate && clusterFor(clusterGate.membership, row.devID, sensor)) continue
      const entry = sensors[sensor]
      // Disabled policies stay DESIRED (as state:'off') so their existing
      // engine triggers are silenced in place rather than deleted; ones
      // that were never created stay deferred (filtered in computeSyncOps).
      if (!entry || !isConfiguredBase(entry.base)) continue
      const label = `${row.devName} ${CBM_CONFIG.sensors[sensor].label}`

      const resolvedBase = (entry.base?.recipients ?? []).filter((email) =>
        contactByKey(contacts, email),
      )
      if (resolvedBase.length === 0) {
        warnings.push(`${label}: no base recipient matches an account contact — trigger skipped`)
        continue
      }

      const channels = CBM_CONFIG.sensors[sensor].sensorIds.filter((id) => onDevice.has(id))
      if (channels.length === 0) {
        warnings.push(`${label}: device has no ${sensor} channel — trigger skipped`)
        continue
      }

      for (const channel of channels) {
        for (const severity of CBM_LEVELS) {
          // Effective limit = manual override ?? device metadata (the same
          // rule as features/inventory/validation.effectiveThresholds).
          const limit = entry.thresholdOverride?.[severity] ?? row.thresholds[sensor][severity]
          if (limit == null || !Number.isFinite(limit)) continue
          // Every base recipient scoped to the other severity: this
          // severity's trigger is intentionally not desired (an existing one
          // gets deleted by the normal diff). Not a warning — recipients DO
          // resolve, they just all chose the other side.
          if (!resolvedBase.some((key) => recipientInSeverity(key, entry.severities, severity))) {
            continue
          }
          // Tolerant match: exact name, alias spellings, then case-insensitive.
          const categoryId = resolveCategoryId(categories, eventCategoryNames(sensor, severity))
          const escalationCategoryIds = resolveEscalationCategoryIds(
            categories,
            entry.escalations.filter(isConfiguredLevel).length,
          )
          desired.push({
            devID: row.devID,
            sensor,
            channel,
            severity,
            limit,
            row,
            entry,
            categoryId,
            escalationCategoryIds,
            state: entry.enabled ? 'on' : 'off',
            hash: slotHash(
              row.devID, sensor, channel, severity, limit, entry, contacts, categoryId, escalationCategoryIds,
            ),
          })
        }
      }
    }
  }

  return { desired, warnings }
}

// ---------------------------------------------------------------------------
// Ref-map merge (pure; used by the hook's applyTriggerRefs)

export function applyRefUpdates(config: CbmAlertConfig, updates: TriggerRefUpdate[]): CbmAlertConfig {
  if (updates.length === 0) return config
  const triggers: TriggerRefMap = {}
  for (const [devID, sensors] of Object.entries(config.triggers ?? {})) {
    const devClone: TriggerRefMap[string] = {}
    for (const [sensor, channels] of Object.entries(sensors)) {
      const sensorClone: Record<string, Partial<Record<CbmLevel, TriggerRef>>> = {}
      for (const [channel, levels] of Object.entries(channels ?? {})) {
        sensorClone[channel] = { ...levels }
      }
      devClone[sensor as CbmSensorKey] = sensorClone
    }
    triggers[devID] = devClone
  }

  for (const update of updates) {
    if (update.ref) {
      const dev = (triggers[update.devID] ??= {})
      const sensor = (dev[update.sensor] ??= {})
      sensor[update.channel] = { ...sensor[update.channel], [update.severity]: update.ref }
    } else {
      const dev = triggers[update.devID]
      const sensor = dev?.[update.sensor]
      const channel = sensor?.[update.channel]
      if (!dev || !sensor || !channel) continue
      delete channel[update.severity]
      if (Object.keys(channel).length === 0) {
        delete sensor[update.channel]
        if (Object.keys(sensor).length === 0) {
          delete dev[update.sensor]
          if (Object.keys(dev).length === 0) {
            delete triggers[update.devID]
          }
        }
      }
    }
  }

  const next: CbmAlertConfig = { ...config }
  if (Object.keys(triggers).length > 0) next.triggers = triggers
  else delete next.triggers
  return next
}

// ---------------------------------------------------------------------------
// Last-value snapshot (scope field)

interface LastDPResponse {
  success: boolean
  data?: { devID?: string; sensor?: string; value?: unknown }[]
}

/** Pairs per request — mirrors the platform's page size (devices.ts). */
const LASTDP_CHUNK = 100

async function fetchLastValues(
  pairs: { devID: string; sensor: string }[],
  warnings: string[],
): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  if (pairs.length === 0) return map
  const chunks: { devID: string; sensor: string }[][] = []
  for (let i = 0; i < pairs.length; i += LASTDP_CHUNK) {
    chunks.push(pairs.slice(i, i + LASTDP_CHUNK))
  }
  // Reads may run in parallel — only notifexp WRITES need to be serial.
  const results = await Promise.all(
    chunks.map(async (chunk) => {
      try {
        const response = await api.put<LastDPResponse>(
          '/account/deviceData/getLastDPsofDevicesAndSensorProcessed',
          { devices: chunk },
        )
        return response.data ?? []
      } catch {
        return null
      }
    }),
  )
  if (results.some((r) => r === null)) {
    // Cold devices / influx hiccups must not block trigger writes.
    warnings.push('Could not fetch some last sensor values — affected triggers start with scope 0')
  }
  for (const dp of results.flatMap((r) => r ?? [])) {
    if (dp?.devID && dp.sensor && dp.value != null) {
      map.set(`${dp.devID}|${dp.sensor}`, String(dp.value))
    }
  }
  return map
}

// ---------------------------------------------------------------------------
// Engine reconciliation: rebuild refs from what actually exists

const slotKeyOf = (s: { devID: string; sensor: string; channel: string; severity: string }) =>
  `${s.devID}|${s.sensor}|${s.channel}|${s.severity}`

export interface PurgeTarget {
  devID: string
  sensor: CbmSensorKey
  channel: string
  severity: CbmLevel
  id: string
}

export interface EngineReconciliation {
  /** Adopted refs: a slot's ref set to the engine document found for it. */
  updates: TriggerRefUpdate[]
  /** Surplus managed documents for slots that keep another one. */
  purge: PurgeTarget[]
  adopted: number
  /** Managed documents for slots without a policy — left untouched. */
  unmanaged: number
  notes: string[]
}

/**
 * Pure: match the engine's documents to app slots and decide which refs to
 * adopt. Only slots with a policy (desiredKeys) are adopted — a managed
 * document whose policy is gone is reported, not adopted, because adopting
 * it would make the next run delete it, and the policy may have been lost
 * to a config overwrite rather than removed on purpose. Refs are never
 * cleared here (a scoped or partial list must not wipe them); a ref whose
 * document is gone is handled per op via TRIGGER_GONE. The hash of an
 * adopted ref is '' so the next run brings the document in line with one
 * in-place update.
 */
export function reconcileRefs(
  config: CbmAlertConfig,
  list: EngineTriggerList,
  desiredKeys: Set<string>,
): EngineReconciliation {
  const listed = new Set(list.docs.map((doc) => doc._id))
  const groups = new Map<string, { slot: ManagedSlot; docs: EngineTriggerDoc[] }>()
  for (const doc of list.docs) {
    const slot = parseManagedSlot(doc)
    if (!slot) continue
    const key = slotKeyOf(slot)
    const group = groups.get(key) ?? { slot, docs: [] }
    group.docs.push(doc)
    groups.set(key, group)
  }
  const stored = config.triggers ?? {}
  const updates: TriggerRefUpdate[] = []
  const purge: PurgeTarget[] = []
  let adopted = 0
  let unmanaged = 0
  for (const { slot, docs } of groups.values()) {
    const key = slotKeyOf(slot)
    const ref = stored[slot.devID]?.[slot.sensor]?.[slot.channel]?.[slot.severity]
    // A stored ref the list confirms stays authoritative.
    const keptId = ref && listed.has(ref.id) ? ref.id : null
    if (!keptId && !desiredKeys.has(key)) {
      unmanaged += docs.length
      continue
    }
    // ObjectIds sort by creation time: the oldest has been alerting longest.
    const ordered = [...docs].sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0))
    const keep = keptId ?? ordered[0]._id
    if (!keptId) {
      const doc = ordered[0]
      updates.push({ ...slot, ref: { id: doc._id, hash: '', state: doc.state === 'off' ? 'off' : 'on' } })
      adopted++
    }
    if (desiredKeys.has(key)) {
      for (const doc of ordered) if (doc._id !== keep) purge.push({ ...slot, id: doc._id })
    }
  }
  const notes: string[] = []
  if (adopted > 0) {
    notes.push(
      `Adopted ${adopted} existing trigger${adopted === 1 ? '' : 's'} from the platform — references restored, nothing re-created`,
    )
  }
  if (purge.length > 0) {
    notes.push(
      `${purge.length} duplicate app trigger${purge.length === 1 ? '' : 's'} found on the platform — removed on sync`,
    )
  }
  if (unmanaged > 0) {
    notes.push(
      `${unmanaged} app-created trigger${unmanaged === 1 ? '' : 's'} exist for devices without a policy — left untouched`,
    )
  }
  return { updates, purge, adopted, unmanaged, notes }
}

let engineIndex: { list: EngineTriggerList | null; at: number } | null = null
let engineIndexInFlight: Promise<EngineTriggerList | null> | null = null
/** Refs adopted at load live in memory until the next run saves them. */
let unpersistedAdoptions = false
/** Adoptions made at load — reported by the run that persists them. */
let loadAdopted = 0
let loadNotes: string[] = []

/** The engine's document list, cached per session; one request in flight at a time. */
async function loadEngineIndex(options: {
  maxAgeMs: number
  force?: boolean
}): Promise<EngineTriggerList | null> {
  if (!options.force && engineIndex && Date.now() - engineIndex.at <= options.maxAgeMs) {
    return engineIndex.list
  }
  engineIndexInFlight ??= listTriggers()
    .then((list) => {
      engineIndex = { list, at: Date.now() }
      return list
    })
    .finally(() => {
      engineIndexInFlight = null
    })
  return engineIndexInFlight
}

/**
 * List the engine and adopt what belongs to configured slots. With
 * `persist: true` the adopted refs are saved before returning (and the
 * save's failure propagates); with `persist: false` they stay in memory.
 */
async function reconcileRefsWithEngine(
  configBridge: ConfigBridge,
  context: SyncContext,
  categories: Map<string, string>,
  options: { persist: boolean; maxAgeMs: number; force?: boolean },
  warnings: string[],
  notes: string[],
): Promise<{ purge: PurgeTarget[]; adopted: number }> {
  let list: EngineTriggerList | null
  try {
    list = await loadEngineIndex(options)
  } catch (cause) {
    warnings.push(
      `Could not list the platform's triggers (${cause instanceof Error ? cause.message : String(cause)}) — existing triggers cannot be adopted this time`,
    )
    return { purge: [], adopted: 0 }
  }
  if (!list) return { purge: [], adopted: 0 }
  const config = configBridge.getLatestConfig()
  const { desired } = computeDesiredTriggers(config, context.rows, context.contacts, categories)
  const result = reconcileRefs(config, list, new Set(desired.map(slotKeyOf)))
  notes.push(...result.notes)
  if (result.updates.length > 0) {
    await configBridge.applyTriggerRefs(result.updates, { persist: options.persist })
    unpersistedAdoptions = !options.persist
  } else if (options.persist && unpersistedAdoptions) {
    await configBridge.applyTriggerRefs([], { persist: true })
    unpersistedAdoptions = false
  }
  return { purge: result.purge, adopted: result.adopted }
}

function humanizeSaveError(cause: unknown): string {
  if (cause instanceof ApiError) {
    if (cause.status === 413) return 'the platform rejected the configuration save as too large (HTTP 413)'
    // A browser reports a response without CORS headers — which is what the
    // platform's own error pages (413 included) look like — as a bare
    // network failure, so name that possibility.
    if (cause.status === 0) return 'the platform did not accept the configuration save (network error — usually a size rejection, shown as HTTP 413 in DevTools)'
    return `the platform answered HTTP ${cause.status} to the configuration save`
  }
  return cause instanceof Error ? cause.message : String(cause)
}

function haltWarning(skipped: number, reason: string): string {
  const tail = 'Nothing about the triggers needs changing: Sync again once the configuration saves succeed — every trigger already created is adopted from the platform, never duplicated'
  return skipped > 0
    ? `${skipped} trigger update${skipped === 1 ? ' was' : 's were'} not applied: ${reason}. ${tail}`
    : `Trigger references could not be saved: ${reason}. ${tail}`
}

// ---------------------------------------------------------------------------
// Reconcile

type SyncOp =
  | { kind: 'create'; slot: DesiredTrigger }
  /** Content changed → in-place full-doc PUT (id stable); DELETE +
   *  re-create only as fallback when the PUT fails (see triggers.ts). */
  | { kind: 'update'; slot: DesiredTrigger; id: string }
  /** Only the on/off state differs → one toggle GET. */
  | { kind: 'toggle'; slot: DesiredTrigger; id: string; hash: string }
  | { kind: 'delete'; devID: string; sensor: CbmSensorKey; channel: string; severity: CbmLevel; id: string }
  /** Surplus managed document for a slot that keeps another one. */
  | { kind: 'purge'; devID: string; sensor: CbmSensorKey; channel: string; severity: CbmLevel; id: string }

interface RunSummary {
  warnings: string[]
  notes: string[]
  failedOps: number
  adopted: number
  halted: string | null
  skippedOps: number
  clusterIssues: Record<string, string[]>
}

/**
 * Pure diff: desired triggers vs stored refs → the engine writes needed.
 * Shared by the real reconcile and the read-only pending detection.
 */
export function computeSyncOps(
  config: CbmAlertConfig,
  rows: DeviceInventoryRow[],
  contacts: Contact[],
  categories: Map<string, string>,
  clusterGate?: ClusterGate,
): { ops: SyncOp[]; warnings: string[]; notes: string[] } {
  const notes: string[] = []
  const { desired, warnings } = computeDesiredTriggers(
    config,
    rows,
    contacts,
    categories,
    clusterGate,
  )

  const stored = config.triggers ?? {}
  const desiredByKey = new Map<string, DesiredTrigger>()
  for (const slot of desired) {
    desiredByKey.set(`${slot.devID}|${slot.sensor}|${slot.channel}|${slot.severity}`, slot)
  }

  const ops: SyncOp[] = []
  for (const slot of desired) {
    const ref = stored[slot.devID]?.[slot.sensor]?.[slot.channel]?.[slot.severity]
    if (!ref) {
      // Never-created disabled policies stay deferred: creating a
      // state-'off' trigger would only clutter the platform page.
      if (slot.state === 'on') ops.push({ kind: 'create', slot })
    } else if (ref.hash !== slot.hash) {
      ops.push({ kind: 'update', slot, id: ref.id })
    } else if ((ref.state ?? 'on') !== slot.state) {
      ops.push({ kind: 'toggle', slot, id: ref.id, hash: ref.hash })
    }
  }

  // Deletions: stored refs with no desired slot. Restricted to devices in
  // the current inventory — a device missing from rows may just be a load
  // gap, and deleting its triggers on that evidence would be wrong.
  const rowIds = new Set(rows.map((r) => r.devID))
  const rowNames = new Map(rows.map((r) => [r.devID, r.devName]))
  const handedOver = new Set<string>()
  for (const [devID, sensors] of Object.entries(stored)) {
    if (!rowIds.has(devID)) continue
    for (const [sensor, channels] of Object.entries(sensors)) {
      for (const [channel, levels] of Object.entries(channels ?? {})) {
        for (const severity of CBM_LEVELS) {
          const ref = levels[severity]
          if (!ref) continue
          if (desiredByKey.has(`${devID}|${sensor}|${channel}|${severity}`)) continue
          // Safe hand-over: a slot released to a cluster is deleted only
          // once the cluster alert for its severity exists (or the cluster
          // intentionally skips that severity) — a failed cluster create
          // must never leave a coverage gap.
          const clusterKey = clusterGate
            ? clusterFor(clusterGate.membership, devID, sensor as CbmSensorKey)
            : null
          if (clusterKey && !clusterGate!.releasable(clusterKey, severity)) {
            handedOver.add(
              `${rowNames.get(devID) ?? devID} ${CBM_CONFIG.sensors[sensor as CbmSensorKey].label}: kept until cluster "${clusterGate!.clusterNameOf(clusterKey)}" alerts are created`,
            )
            continue
          }
          ops.push({ kind: 'delete', devID, sensor: sensor as CbmSensorKey, channel, severity, id: ref.id })
        }
      }
    }
  }
  notes.push(...handedOver)

  return { ops, warnings, notes }
}

async function reconcile(context: SyncContext, configBridge: ConfigBridge): Promise<RunSummary> {
  const { rows, contacts } = context
  const config = configBridge.getLatestConfig()
  const clusters = clusterBridge?.getLatestClusters() ?? null

  // A sync run is allowed to write, so missing ENMS categories are created
  // here (never in the read-only pending detection). Cluster policies need
  // the same categories as device ones.
  const categoryWarnings: string[] = []
  const categories = await ensureEventCategories(
    config,
    await resolveEventCategoryIds(),
    categoryWarnings,
    clusters ? clusterPoliciesOf(clusters) : [],
  )
  // Adoptions made at load (memory only) become durable in this run, so
  // they count as this run's adoptions.
  const notes: string[] = loadNotes
  const preWarnings: string[] = []
  let adopted = loadAdopted
  loadAdopted = 0
  loadNotes = []
  let purge: PurgeTarget[] = []
  // List the engine before any run that would CREATE (or the session's
  // first run): a slot whose document already exists is adopted instead of
  // collided with. Runs that only update/toggle skip the list.
  const preGate = clusters
    ? buildClusterGate(clusters, config, rows, contacts, categories)
    : undefined
  const pre = computeSyncOps(config, rows, contacts, categories, preGate)
  const preClusterOps = clusters
    ? computeClusterOps(clusters, config, rows, contacts, categories)
    : null
  const clusterWantsList =
    preClusterOps != null &&
    (preClusterOps.groups.some(
      (group) =>
        group.ensure?.mode === 'create' || group.alerts.some((op) => op.kind === 'create'),
    ) ||
      countClusterOps(preClusterOps) > 0)
  const needsList =
    engineIndex === null || pre.ops.some((op) => op.kind === 'create') || clusterWantsList
  try {
    if (needsList) {
      const engine = await reconcileRefsWithEngine(
        configBridge,
        context,
        categories,
        { persist: true, maxAgeMs: 0, force: true },
        preWarnings,
        notes,
      )
      adopted += engine.adopted
      purge = engine.purge
    } else if (unpersistedAdoptions) {
      // Refs adopted at load were kept in memory only — make them durable
      // before the engine is touched.
      await configBridge.applyTriggerRefs([], { persist: true })
      unpersistedAdoptions = false
    }
  } catch (cause) {
    // The pre-flight save failed: nothing has been written to the engine
    // yet, and nothing will be until saves work again.
    const reason = humanizeSaveError(cause)
    return {
      warnings: [haltWarning(pre.ops.length, reason), ...categoryWarnings, ...preWarnings],
      notes,
      failedOps: 0,
      adopted,
      halted: reason,
      skippedOps: pre.ops.length,
      clusterIssues: {},
    }
  }

  // ── Cluster phase FIRST: platform clusters + cluster alerts. Device
  // deletes released to a cluster are gated on the refs this phase saves,
  // so the device diff below is computed AFTER it with a fresh gate.
  const warnings: string[] = []
  const clusterHaltRef = { halted: null as string | null }
  let clusterFailed = 0
  let clusterSkipped = 0
  let clusterIssues: Record<string, string[]> = {}
  // ONE progress bar (and ETA) across both phases: total starts as the
  // cluster units + the pre-gate device diff, then is corrected to the
  // real device diff once the cluster phase has run (the gate only
  // shrinks it). Purge cleanups are untracked extras — Math.max keeps
  // `done` from overtaking the total.
  const runStartedAt = Date.now()
  let progressDone = 0
  let progressTotal = (preClusterOps ? countClusterOps(preClusterOps) : 0) + pre.ops.length
  const tickProgress = () => {
    progressDone++
    progressTotal = Math.max(progressTotal, progressDone)
    setState({ progress: { done: progressDone, total: progressTotal, startedAt: runStartedAt } })
  }
  if (clusterBridge) {
    if (progressTotal > 0) {
      setState({ progress: { done: 0, total: progressTotal, startedAt: runStartedAt } })
    }
    const phase = await runClusterPhase({
      bridge: clusterBridge,
      alertConfig: config,
      rows,
      contacts,
      categories,
      engineList: engineIndex?.list ?? null,
      limit: createLimiter(OPS_CONCURRENCY),
      warnings,
      notes,
      haltRef: clusterHaltRef,
      humanizeSaveError,
      onOpDone: tickProgress,
    })
    clusterFailed = phase.failedOps
    clusterSkipped = phase.skippedOps
    clusterIssues = phase.clusterIssues
    adopted += phase.adopted
    if (phase.dirty) dirty = true
    if (clusterHaltRef.halted) {
      const reason = clusterHaltRef.halted
      const remaining = computeSyncOps(
        configBridge.getLatestConfig(),
        rows,
        contacts,
        categories,
        buildClusterGate(clusterBridge.getLatestClusters(), config, rows, contacts, categories),
      )
      return {
        warnings: [haltWarning(remaining.ops.length, reason), ...categoryWarnings, ...preWarnings, ...warnings],
        notes,
        failedOps: clusterFailed,
        adopted,
        halted: reason,
        skippedOps: clusterSkipped + remaining.ops.length,
        clusterIssues,
      }
    }
  }

  const postGate = clusterBridge
    ? buildClusterGate(
        clusterBridge.getLatestClusters(),
        configBridge.getLatestConfig(),
        rows,
        contacts,
        categories,
      )
    : undefined
  const diff = computeSyncOps(configBridge.getLatestConfig(), rows, contacts, categories, postGate)
  warnings.unshift(...categoryWarnings, ...preWarnings, ...diff.warnings)
  notes.push(...diff.notes)
  const ops: SyncOp[] = [...diff.ops, ...purge.map((target) => ({ kind: 'purge' as const, ...target }))]

  if (ops.length === 0) {
    return {
      warnings,
      notes,
      failedOps: clusterFailed,
      adopted,
      halted: null,
      skippedOps: clusterSkipped,
      clusterIssues,
    }
  }

  // One batched last-value call for every slot being written.
  const pairKeys = new Set<string>()
  const pairs: { devID: string; sensor: string }[] = []
  for (const op of ops) {
    if (op.kind === 'delete' || op.kind === 'toggle' || op.kind === 'purge') continue
    const key = `${op.slot.devID}|${op.slot.channel}`
    if (!pairKeys.has(key)) {
      pairKeys.add(key)
      pairs.push({ devID: op.slot.devID, sensor: op.slot.channel })
    }
  }
  const lastValues = await fetchLastValues(pairs, warnings)

  const limit = createLimiter(OPS_CONCURRENCY)
  let failedOps = 0
  // The cluster phase already advanced the shared bar; fold the REAL
  // device diff into the total (the pre-gate estimate may differ).
  progressTotal = progressDone + ops.length
  setState({
    progress: { done: progressDone, total: progressTotal, startedAt: runStartedAt },
  })
  const refBuffer: TriggerRefUpdate[] = []
  const flushRefs = (): Promise<void> =>
    refBuffer.length > 0 ? configBridge.applyTriggerRefs(refBuffer.splice(0)) : Promise.resolve()
  // Halt: once a ref save fails, every op still queued returns untouched —
  // creating triggers whose ids cannot be stored is how orphans are made.
  let halted: string | null = null
  let skippedOps = 0
  let adoptedInRun = 0
  const haltOn = (cause: unknown) => {
    if (!halted) halted = humanizeSaveError(cause)
  }
  // Duplicate-title collisions re-list once per run (shared across the
  // concurrent ops) and adopt the managed document for the slot.
  let collisionIndex: Promise<EngineTriggerList | null> | null = null
  const adoptCollision = async (slot: DesiredTrigger, title: string): Promise<EngineTriggerDoc | null> => {
    collisionIndex ??= loadEngineIndex({ maxAgeMs: 0, force: true }).catch(() => null)
    const list = await collisionIndex
    if (!list) return null
    const key = slotKeyOf(slot)
    const bySlot = list.docs.filter((doc) => {
      const parsed = parseManagedSlot(doc)
      return parsed != null && slotKeyOf(parsed) === key
    })
    const pool =
      bySlot.length > 0
        ? bySlot
        : list.docs.filter(
            (doc) => doc.title === title && (doc.description ?? '').includes(MANAGED_MARKER),
          )
    if (pool.length === 0) return null
    return [...pool].sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0))[0]
  }

  await Promise.all(
    ops.map((op) =>
      limit(async () => {
        // Captured so the catch can print the exact body the engine refused
        // — its "Invalid data" response names no field.
        let lastBuiltPayload: unknown
        try {
          if (halted) {
            skippedOps++
            return
          }
          if (op.kind === 'purge') {
            await withRetry(() => deleteTrigger(op.id))
            return
          }
          if (op.kind === 'delete') {
            await withRetry(() => deleteTrigger(op.id))
            refBuffer.push({
              devID: op.devID,
              sensor: op.sensor,
              channel: op.channel,
              severity: op.severity,
              ref: null,
            })
            return
          }
          if (op.kind === 'toggle') {
            // Pure enable/disable: one toggle GET, deterministic via the
            // echoed state (setTriggerState re-flips when needed).
            const { slot } = op
            try {
              await withRetry(() => setTriggerState(op.id, slot.state))
              refBuffer.push({
                devID: slot.devID,
                sensor: slot.sensor,
                channel: slot.channel,
                severity: slot.severity,
                ref: { id: op.id, hash: op.hash, state: slot.state },
              })
            } catch (cause) {
              // A deleted trigger answers the toggle GET with 200 +
              // success:false, not a 404 — recognize both.
              const gone =
                (cause instanceof ApiError && cause.status === 404) ||
                (cause instanceof Error && cause.message === TRIGGER_GONE)
              if (gone) {
                // Trigger vanished: enabled policies recreate on the next
                // pass (drop the ref); disabled ones just forget it.
                refBuffer.push({
                  devID: slot.devID,
                  sensor: slot.sensor,
                  channel: slot.channel,
                  severity: slot.severity,
                  ref: null,
                })
                warnings.push(
                  `${slot.row.devName} ${slot.channel} ${slot.severity}: stored trigger was missing on the engine — reference cleared`,
                )
                if (slot.state === 'on') dirty = true
                return
              }
              throw cause
            }
            return
          }
          const { slot } = op
          const buildInput = {
            row: slot.row,
            sensor: slot.sensor,
            channel: slot.channel,
            severity: slot.severity,
            limit: slot.limit,
            entry: slot.entry,
            contacts,
            eventCategoryId: slot.categoryId,
            escalationCategoryIds: slot.escalationCategoryIds,
            state: slot.state,
            lastValue: lastValues.get(`${slot.devID}|${slot.channel}`) ?? null,
          }
          const built = buildTriggerPayload(buildInput)
          // Kept for the catch below: the engine names no field when it
          // rejects, so the body has to be logged alongside the error.
          lastBuiltPayload = built.payload
          warnings.push(...built.warnings)
          // Duplicate title with nothing of ours to adopt = a trigger somebody
          // made by hand with the app's title. Never "work around" it by
          // creating a second alerting trigger — surface the cleanup.
          const orphanWarning = () =>
            warnings.push(
              `${slot.row.devName} ${slot.channel} ${slot.severity}: a trigger titled "${built.payload.title}" exists on the platform but is not managed by this app — rename or delete it on the platform's trigger page, then sync again`,
            )
          // Content change: in-place GET + PUT + state restore — the id
          // stays stable and nothing is deleted. Fall back to DELETE +
          // re-create only when the update path fails (e.g. ghost id).
          let updateFellBack = false
          if (op.kind === 'update') {
            try {
              await withRetry(() => updateTrigger(op.id, built.payload, slot.state))
              refBuffer.push({
                devID: slot.devID,
                sensor: slot.sensor,
                channel: slot.channel,
                severity: slot.severity,
                ref: { id: op.id, hash: slot.hash, state: slot.state },
              })
              return
            } catch {
              updateFellBack = true
              await withRetry(() => deleteTrigger(op.id))
            }
          }
          let id: string
          try {
            id = await withRetry(() => createTrigger(built.payload))
          } catch (cause) {
            const message = cause instanceof Error ? cause.message : String(cause)
            const duplicate = /already exists/i.test(message)
            if (duplicate) {
              const found = await adoptCollision(slot, built.payload.title)
              if (found) {
                // Ours — take it over in place (id stable) and bring its
                // content in line, exactly like a stored ref would be.
                await withRetry(() => updateTrigger(found._id, built.payload, slot.state))
                refBuffer.push({
                  devID: slot.devID,
                  sensor: slot.sensor,
                  channel: slot.channel,
                  severity: slot.severity,
                  ref: { id: found._id, hash: slot.hash, state: slot.state },
                })
                try {
                  await flushRefs()
                } catch (flushCause) {
                  haltOn(flushCause)
                }
                adoptedInRun++
                notes.push(
                  `${slot.row.devName} ${slot.channel} ${slot.severity}: adopted the existing trigger "${built.payload.title}" and updated it`,
                )
                return
              }
              orphanWarning()
            }
            if (updateFellBack) {
              // The old trigger is gone — drop the ref so the next pass
              // retries this slot as a plain create.
              refBuffer.push({
                devID: slot.devID,
                sensor: slot.sensor,
                channel: slot.channel,
                severity: slot.severity,
                ref: null,
              })
            }
            // The orphan warning above already names the device, the slot
            // and the fix — don't also emit the raw engine message.
            throw duplicate ? new HandledOpError(message) : cause
          }
          // Fresh creates start 'on'; silence immediately when desired off.
          if (slot.state === 'off') {
            await withRetry(() => setTriggerState(id, 'off'))
          }
          refBuffer.push({
            devID: slot.devID,
            sensor: slot.sensor,
            channel: slot.channel,
            severity: slot.severity,
            ref: { id, hash: slot.hash, state: slot.state },
          })
          // Persist the new id NOW and wait for it. A failed save halts the
          // run: this id is held in memory (and the document stays
          // adoptable from the engine's list), but nothing more is created
          // until refs can be saved again.
          try {
            await flushRefs()
          } catch (flushCause) {
            haltOn(flushCause)
          }
        } catch (cause) {
          failedOps++
          // Already reported with a specific, actionable message.
          if (cause instanceof HandledOpError) return
          // The engine's "Invalid data" names no field, so print the exact
          // body it refused — as a string, because the console collapses
          // objects and hides the useful fields behind "…".
          if (op.kind !== 'delete' && op.kind !== 'purge') {
            const p = lastBuiltPayload as TriggerPayload | undefined
            console.error(
              `[cbm] engine rejected ${op.kind}: ${cause instanceof Error ? cause.message : String(cause)}\n` +
                `  rightExp=${JSON.stringify(p?.rightExp)} condition=${JSON.stringify(p?.condition)}\n` +
                `  occValue=${JSON.stringify(p?.occValue)} nType=${JSON.stringify(p?.nType)}\n` +
                `  unit=${JSON.stringify(p?.deviceData?.[0]?.unit)} sensorName=${JSON.stringify(p?.deviceData?.[0]?.sensorName)}\n` +
                `  eventTags=${JSON.stringify(p?.eventTags)} contacts=${p?.selectedContacts?.length}\n` +
                `  escalations=${p?.escalationMatrix?.length} activeEscalation=${p?.activeEscalation}\n` +
                `  FULL: ${JSON.stringify(p)}`,
            )
          }
          const what =
            op.kind === 'delete'
              ? `delete trigger ${op.id}`
              : op.kind === 'purge'
                ? `remove duplicate trigger ${op.id}`
                : `${op.kind} trigger for ${op.slot.devID} ${op.slot.channel} ${op.slot.severity}`
          // The engine's "Invalid data" is opaque — when the slot had no
          // resolvable event category, that is the most likely cause and
          // the fix (create the category in ENMS) is worth spelling out.
          const hint =
            op.kind !== 'delete' && op.kind !== 'purge' && op.slot.categoryId == null
              ? ` (no event category matched "${eventCategoryNames(op.slot.sensor, op.slot.severity)[0]}" on this account — create it in ENMS)`
              : ''
          warnings.push(
            `Failed to ${what}: ${cause instanceof Error ? cause.message : String(cause)}${hint}`,
          )
        } finally {
          tickProgress()
          // Batch the rest (update / toggle / delete refs): those ids are
          // already stored, so losing the buffer costs a re-check, never an
          // untracked trigger. Creates flushed themselves above.
          if (refBuffer.length >= REF_FLUSH_EVERY) flushRefs().catch(haltOn)
        }
      }),
    ),
  )

  // ALWAYS persist what succeeded — a created id that isn't stored would be
  // an orphaned engine trigger the app can never manage again. Awaited so
  // the run only reports "synced" once its refs are durable.
  try {
    await flushRefs()
  } catch (cause) {
    haltOn(cause)
  }
  if (halted) warnings.push(haltWarning(skippedOps, halted))

  return {
    warnings,
    notes,
    failedOps: failedOps + clusterFailed,
    adopted: adopted + adoptedInRun,
    halted,
    skippedOps: skippedOps + clusterSkipped,
    clusterIssues,
  }
}

/** Leaving mid-run would abandon queued engine writes — warn first. */
function unloadGuard(event: BeforeUnloadEvent): void {
  event.preventDefault()
  event.returnValue = ''
}

async function run(): Promise<void> {
  running = true
  // Any real sync permanently supersedes load-time pending detection.
  hasEverSynced = true
  detectSeq++
  window.addEventListener('beforeunload', unloadGuard)
  try {
    do {
      dirty = false
      if (!ctx || !bridge) break
      setState({ status: 'syncing', pendingOps: 0, progress: null })
      try {
        const summary = await reconcile(ctx, bridge)
        setState({
          status: summary.failedOps > 0 || summary.halted ? 'error' : 'synced',
          progress: null,
          pendingOps: 0,
          warnings: summary.warnings,
          failedOps: summary.failedOps,
          notes: summary.notes,
          adopted: summary.adopted,
          halted: summary.halted,
          skippedOps: summary.skippedOps,
          clusterIssues: summary.clusterIssues,
          lastSyncAt: Date.now(),
        })
      } catch (cause) {
        setState({
          status: 'error',
          progress: null,
          pendingOps: 0,
          warnings: [cause instanceof Error ? cause.message : String(cause)],
          failedOps: 0,
          notes: [],
          adopted: 0,
          halted: null,
          skippedOps: 0,
          clusterIssues: {},
          lastSyncAt: Date.now(),
        })
      }
    } while (dirty)
  } finally {
    window.removeEventListener('beforeunload', unloadGuard)
    running = false
  }
}

/**
 * Load-time drift detection (READ-ONLY — never writes to the engine): after
 * rows, contacts and the saved config are all in, diff desired triggers vs
 * stored refs. A non-empty diff (e.g. a bulk sync interrupted by a closed
 * tab, or config edited elsewhere) surfaces as status 'pending' with a
 * "Sync now" affordance; the actual writes wait for that explicit click or
 * for the next normal save.
 */
async function maybeDetectPending(): Promise<void> {
  if (!bridge || !ctx?.ready || !configLoaded || running || dirty || hasEverSynced) return
  // With a cluster bridge registered, detection also waits for the cluster
  // doc — half-loaded state would misread cluster slots as device drift.
  if (clusterBridge && !clustersLoaded) return
  // Settings hydrate the hash inputs; comparing against defaults would
  // report phantom drift on every document.
  if (!uiSettingsLoaded) return
  if (state.status !== 'idle' && state.status !== 'pending') return

  const config = bridge.getLatestConfig()
  const clusters = clusterBridge?.getLatestClusters() ?? null
  // Cheap no-network precheck: nothing enabled-with-base and no stored refs
  // → fresh account, skip even the category fetch.
  const hasStoredRefs = Object.keys(config.triggers ?? {}).length > 0
  const hasActivePolicy = Object.values(config.devices).some((sensors) =>
    Object.values(sensors).some((entry) => entry?.enabled && isConfiguredBase(entry.base)),
  )
  const hasClusterState =
    clusters != null &&
    (Object.keys(clusters.entries).length > 0 || Object.keys(clusters.refs ?? {}).length > 0)
  if (!hasStoredRefs && !hasActivePolicy && !hasClusterState) {
    if (state.status === 'pending') setState({ status: 'idle', pendingOps: 0 })
    return
  }

  const seq = ++detectSeq
  let categories: Map<string, string>
  try {
    categories = await resolveEventCategoryIds()
  } catch {
    return // offline/failed read → no indicator, never an error on load
  }
  if (seq !== detectSeq || running || hasEverSynced || !ctx) return

  // Adopt what already exists on the engine — in memory only: opening the
  // app never writes, not even the config. The refs ride along with the
  // next save or run.
  const notes: string[] = []
  let adopted = 0
  let purgeCount = 0
  try {
    const engine = await reconcileRefsWithEngine(
      bridge,
      ctx,
      categories,
      { persist: false, maxAgeMs: 60_000 },
      [],
      notes,
    )
    adopted = engine.adopted
    purgeCount = engine.purge.length
    loadAdopted += engine.adopted
    loadNotes = [...loadNotes, ...notes]
  } catch {
    // A failed list never surfaces as an error on load.
  }
  if (seq !== detectSeq || running || hasEverSynced || !ctx) return

  const latestClusters = clusterBridge?.getLatestClusters() ?? null
  const gate = latestClusters
    ? buildClusterGate(latestClusters, bridge.getLatestConfig(), ctx.rows, ctx.contacts, categories)
    : undefined
  const { ops } = computeSyncOps(bridge.getLatestConfig(), ctx.rows, ctx.contacts, categories, gate)
  const clusterPending = latestClusters
    ? countClusterOps(
        computeClusterOps(latestClusters, bridge.getLatestConfig(), ctx.rows, ctx.contacts, categories),
      )
    : 0
  const pendingOps = ops.length + purgeCount + clusterPending
  if (pendingOps > 0) {
    setState({ status: 'pending', pendingOps, adopted, notes })
  } else if (state.status === 'pending') {
    setState({ status: 'idle', pendingOps: 0, adopted: 0, notes: [] })
  }
}
