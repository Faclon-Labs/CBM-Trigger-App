import { CBM_CONFIG, CBM_LEVELS, eventCategoryNames, type CbmLevel, type CbmSensorKey } from '../config/cbm'
import {
  isConfiguredBase,
  isConfiguredLevel,
  type CbmAlertConfig,
  type SensorAlertEntry,
  type TriggerRef,
  type TriggerRefMap,
} from './alertConfig'
import type { DeviceInventoryRow } from './cbmParser'
import { contactByEmail, type Contact } from './contacts'
import { resolveCategoryId, resolveEventCategoryIds } from './eventCategories'
import {
  buildTriggerPayload,
  createTrigger,
  updateTrigger,
  currentTimezone,
  deleteTrigger,
  setTriggerState,
  TRIGGER_GONE,
  TRIGGER_BUILDER_VERSION,
} from './triggers'
import { api, ApiError } from './iosense/api'

/**
 * Reconciles the app's alert policies with the platform trigger engine.
 *
 * Desired state = one trigger per enabled device+sensor policy (with a
 * configured base recipient) × live channel on the device × severity with a
 * finite effective limit. Stored trigger ids + config hashes live in
 * cbmAlerts.triggers, so unchanged slots cost zero network calls and there
 * is no dependency on a (non-existent) trigger list endpoint.
 *
 * Runs as a module singleton AFTER each successful config save (never on
 * load): single-flight with a dirty flag — edits made mid-run schedule a
 * fresh pass, and hash-idempotence makes the loop converge to a no-op.
 */
export type SyncStatus = 'idle' | 'pending' | 'syncing' | 'synced' | 'error'

export interface TriggerSyncState {
  status: SyncStatus
  /** Engine-write progress of the current run; null outside 'syncing'. */
  progress: { done: number; total: number } | null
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
  /** Persist ref changes (merged into live config + quiet-saved). */
  applyTriggerRefs: (updates: TriggerRefUpdate[]) => void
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
  /** 'on' when the policy is enabled; 'off' silences without deleting. */
  state: 'on' | 'off'
  hash: string
}

// ---------------------------------------------------------------------------
// Module state

let ctx: SyncContext | null = null
let bridge: ConfigBridge | null = null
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

export function subscribeSyncState(listener: (state: TriggerSyncState) => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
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

function djb2(text: string): string {
  let hash = 5381
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
  }
  return (hash >>> 0).toString(36)
}

function sortedResolvedEmails(recipients: string[], contacts: Contact[]): string[] {
  return recipients
    .filter((email) => contactByEmail(contacts, email))
    .map((email) => email.toLowerCase())
    .sort()
}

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
): string {
  return djb2(
    JSON.stringify([
      TRIGGER_BUILDER_VERSION,
      devID,
      sensor,
      channel,
      severity,
      limit,
      entry.base?.occValue ?? null,
      sortedResolvedEmails(entry.base?.recipients ?? [], contacts),
      entry.escalations
        .filter(isConfiguredLevel)
        .map((level) => [
          level.occValue,
          level.time,
          level.timeFormat,
          sortedResolvedEmails(level.recipients, contacts),
        ]),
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
): DesiredComputation {
  const desired: DesiredTrigger[] = []
  const warnings: string[] = []

  for (const row of rows) {
    const sensors = config.devices[row.devID]
    if (!sensors) continue
    const onDevice = new Set((row.raw.sensors ?? []).map((s) => s.sensorId))

    for (const sensor of CBM_CONFIG.sensorOrder) {
      const entry = sensors[sensor]
      // Disabled policies stay DESIRED (as state:'off') so their existing
      // engine triggers are silenced in place rather than deleted; ones
      // that were never created stay deferred (filtered in computeSyncOps).
      if (!entry || !isConfiguredBase(entry.base)) continue
      const label = `${row.devName} ${CBM_CONFIG.sensors[sensor].label}`

      const resolvedBase = (entry.base?.recipients ?? []).filter((email) =>
        contactByEmail(contacts, email),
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
          // Tolerant match: exact name, alias spellings, then case-insensitive.
          const categoryId = resolveCategoryId(categories, eventCategoryNames(sensor, severity))
          desired.push({
            devID: row.devID,
            sensor,
            channel,
            severity,
            limit,
            row,
            entry,
            categoryId,
            state: entry.enabled ? 'on' : 'off',
            hash: slotHash(row.devID, sensor, channel, severity, limit, entry, contacts, categoryId),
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
// Reconcile

function createLimiter(width: number) {
  let active = 0
  const queue: (() => void)[] = []
  return async function limit<T>(task: () => Promise<T>): Promise<T> {
    if (active >= width) {
      await new Promise<void>((resolve) => queue.push(resolve))
    }
    active++
    try {
      return await task()
    } finally {
      active--
      queue.shift()?.()
    }
  }
}

// SERIAL on purpose: the platform's notifexp backend mishandles concurrent
// writes on one account ("MongooseError: Cannot set a document's session to
// a session that has ended", observed live 2026-08-10). The platform UI
// also only ever writes one trigger at a time.
const OPS_CONCURRENCY = 1

/**
 * Engine writes occasionally fail transiently (the Mongoose session error
 * above). Retry with a short backoff; duplicate-title failures are
 * permanent (retrying a half-applied create would just duplicate it).
 */
async function withRetry<T>(task: () => Promise<T>): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
    try {
      return await task()
    } catch (cause) {
      lastError = cause
      const message = cause instanceof Error ? cause.message : String(cause)
      // Deterministic failures (duplicate title; the engine's null-deref
      // crash on a missing _id; missing triggers; 404s) — retrying cannot
      // help.
      if (/already exists|cannot read propert|no longer exists/i.test(message)) throw cause
      if (cause instanceof ApiError && cause.status === 404) throw cause
    }
  }
  throw lastError
}

type SyncOp =
  | { kind: 'create'; slot: DesiredTrigger }
  /** Content changed → in-place full-doc PUT (id stable); DELETE +
   *  re-create only as fallback when the PUT fails (see triggers.ts). */
  | { kind: 'update'; slot: DesiredTrigger; id: string }
  /** Only the on/off state differs → one toggle GET. */
  | { kind: 'toggle'; slot: DesiredTrigger; id: string; hash: string }
  | { kind: 'delete'; devID: string; sensor: CbmSensorKey; channel: string; severity: CbmLevel; id: string }

interface RunSummary {
  warnings: string[]
  failedOps: number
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
): { ops: SyncOp[]; warnings: string[] } {
  const { desired, warnings } = computeDesiredTriggers(config, rows, contacts, categories)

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
  for (const [devID, sensors] of Object.entries(stored)) {
    if (!rowIds.has(devID)) continue
    for (const [sensor, channels] of Object.entries(sensors)) {
      for (const [channel, levels] of Object.entries(channels ?? {})) {
        for (const severity of CBM_LEVELS) {
          const ref = levels[severity]
          if (!ref) continue
          if (!desiredByKey.has(`${devID}|${sensor}|${channel}|${severity}`)) {
            ops.push({ kind: 'delete', devID, sensor: sensor as CbmSensorKey, channel, severity, id: ref.id })
          }
        }
      }
    }
  }

  return { ops, warnings }
}

/** Persist ids every N completed ops so a tab close orphans at most N. */
const REF_FLUSH_EVERY = 10

async function reconcile(context: SyncContext, configBridge: ConfigBridge): Promise<RunSummary> {
  const { rows, contacts } = context
  const config = configBridge.getLatestConfig()

  const categories = await resolveEventCategoryIds()
  const { ops, warnings } = computeSyncOps(config, rows, contacts, categories)

  if (ops.length === 0) {
    return { warnings, failedOps: 0 }
  }

  // One batched last-value call for every slot being written.
  const pairKeys = new Set<string>()
  const pairs: { devID: string; sensor: string }[] = []
  for (const op of ops) {
    if (op.kind === 'delete' || op.kind === 'toggle') continue
    const key = `${op.slot.devID}|${op.slot.channel}`
    if (!pairKeys.has(key)) {
      pairKeys.add(key)
      pairs.push({ devID: op.slot.devID, sensor: op.slot.channel })
    }
  }
  const lastValues = await fetchLastValues(pairs, warnings)

  const limit = createLimiter(OPS_CONCURRENCY)
  let failedOps = 0
  let done = 0
  setState({ progress: { done: 0, total: ops.length } })
  const refBuffer: TriggerRefUpdate[] = []
  const flushRefs = () => {
    if (refBuffer.length > 0) configBridge.applyTriggerRefs(refBuffer.splice(0))
  }

  await Promise.all(
    ops.map((op) =>
      limit(async () => {
        try {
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
              // success:false (live 2026-08-19), not a 404 — recognize both.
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
            state: slot.state,
            lastValue: lastValues.get(`${slot.devID}|${slot.channel}`) ?? null,
          }
          const built = buildTriggerPayload(buildInput)
          warnings.push(...built.warnings)
          // Duplicate-title = an unmanaged orphan of OURS (titles embed the
          // devID): never "work around" it by creating a second alerting
          // trigger — surface the cleanup instead.
          const orphanWarning = () =>
            warnings.push(
              `${slot.row.devName} ${slot.channel} ${slot.severity}: a trigger titled "${built.payload.title}" already exists on the platform but is not tracked by this app — delete it on the platform's trigger page (or run the app's purge), then retry`,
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
            if (/already exists/i.test(message)) orphanWarning()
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
            throw cause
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
        } catch (cause) {
          failedOps++
          const what =
            op.kind === 'delete'
              ? `delete trigger ${op.id}`
              : `${op.kind} trigger for ${op.slot.devID} ${op.slot.channel} ${op.slot.severity}`
          // The engine's "Invalid data" is opaque — when the slot had no
          // resolvable event category, that is the most likely cause and
          // the fix (create the category in ENMS) is worth spelling out.
          const hint =
            op.kind !== 'delete' && op.slot.categoryId == null
              ? ` (no event category matched "${eventCategoryNames(op.slot.sensor, op.slot.severity)[0]}" on this account — create it in ENMS)`
              : ''
          warnings.push(
            `Failed to ${what}: ${cause instanceof Error ? cause.message : String(cause)}${hint}`,
          )
        } finally {
          done++
          setState({ progress: { done, total: ops.length } })
          // Persist ids as we go — a tab closed mid-bulk-run must orphan at
          // most REF_FLUSH_EVERY triggers, not the whole run.
          if (refBuffer.length >= REF_FLUSH_EVERY) flushRefs()
        }
      }),
    ),
  )

  // ALWAYS persist what succeeded — a created id that isn't stored would be
  // an orphaned engine trigger the app can never manage again.
  flushRefs()

  return { warnings, failedOps }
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
          status: summary.failedOps > 0 ? 'error' : 'synced',
          progress: null,
          pendingOps: 0,
          warnings: summary.warnings,
          failedOps: summary.failedOps,
          lastSyncAt: Date.now(),
        })
      } catch (cause) {
        setState({
          status: 'error',
          progress: null,
          pendingOps: 0,
          warnings: [cause instanceof Error ? cause.message : String(cause)],
          failedOps: 0,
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
 * Maintenance purge: delete EVERY tracked engine trigger (testing cleanup).
 * Serial like all engine writes, with progress + incremental ref clearing;
 * the caller is responsible for disabling policies first so the next sync
 * doesn't recreate anything (disabled + no ref = deferred).
 */
export async function purgeAllTriggers(): Promise<void> {
  if (!bridge || running) return
  running = true
  hasEverSynced = true
  detectSeq++
  window.addEventListener('beforeunload', unloadGuard)
  try {
    const stored = bridge.getLatestConfig().triggers ?? {}
    const refs: { devID: string; sensor: CbmSensorKey; channel: string; severity: CbmLevel; id: string }[] = []
    for (const [devID, sensors] of Object.entries(stored)) {
      for (const [sensor, channels] of Object.entries(sensors)) {
        for (const [channel, levels] of Object.entries(channels ?? {})) {
          for (const severity of CBM_LEVELS) {
            const ref = levels[severity]
            if (ref) refs.push({ devID, sensor: sensor as CbmSensorKey, channel, severity, id: ref.id })
          }
        }
      }
    }

    const warnings: string[] = []
    let failedOps = 0
    let done = 0
    setState({ status: 'syncing', pendingOps: 0, progress: { done: 0, total: refs.length } })
    const refBuffer: TriggerRefUpdate[] = []
    const flushRefs = () => {
      if (refBuffer.length > 0) bridge?.applyTriggerRefs(refBuffer.splice(0))
    }

    for (const ref of refs) {
      try {
        await withRetry(() => deleteTrigger(ref.id))
        refBuffer.push({ ...ref, ref: null })
      } catch (cause) {
        failedOps++
        warnings.push(
          `Failed to delete trigger ${ref.id} (${ref.devID} ${ref.channel} ${ref.severity}): ${
            cause instanceof Error ? cause.message : String(cause)
          }`,
        )
      } finally {
        done++
        setState({ progress: { done, total: refs.length } })
        if (refBuffer.length >= REF_FLUSH_EVERY) flushRefs()
      }
    }
    flushRefs()

    setState({
      status: failedOps > 0 ? 'error' : 'synced',
      progress: null,
      pendingOps: 0,
      warnings: [
        `Deleted ${refs.length - failedOps} of ${refs.length} synced triggers`,
        ...warnings,
      ],
      failedOps,
      lastSyncAt: Date.now(),
    })
  } finally {
    window.removeEventListener('beforeunload', unloadGuard)
    running = false
    if (dirty) void run()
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
  if (state.status !== 'idle' && state.status !== 'pending') return

  const config = bridge.getLatestConfig()
  // Cheap no-network precheck: nothing enabled-with-base and no stored refs
  // → fresh account, skip even the category fetch.
  const hasStoredRefs = Object.keys(config.triggers ?? {}).length > 0
  const hasActivePolicy = Object.values(config.devices).some((sensors) =>
    Object.values(sensors).some((entry) => entry?.enabled && isConfiguredBase(entry.base)),
  )
  if (!hasStoredRefs && !hasActivePolicy) {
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

  const { ops } = computeSyncOps(bridge.getLatestConfig(), ctx.rows, ctx.contacts, categories)
  if (ops.length > 0) {
    setState({ status: 'pending', pendingOps: ops.length })
  } else if (state.status === 'pending') {
    setState({ status: 'idle', pendingOps: 0 })
  }
}
