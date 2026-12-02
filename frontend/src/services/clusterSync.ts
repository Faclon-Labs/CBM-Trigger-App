import { CBM_LEVELS, eventCategoryNames, type CbmLevel, type CbmSensorKey } from '../config/cbm'
import {
  isConfiguredBase,
  isConfiguredLevel,
  type CbmAlertConfig,
  type SensorAlertEntry,
  type TriggerRef,
} from './alertConfig'
import type { DeviceInventoryRow } from './cbmParser'
import { contactByKey, type Contact } from './contacts'
import { settingsFingerprint } from './appSettings'
import { resolveCategoryId, resolveEscalationCategoryIds } from './eventCategories'
import { MANAGED_MARKER, currentTimezone, deleteTrigger, listAllDefinitions, listTriggers, type EngineTriggerDoc, type EngineTriggerList } from './triggers'
import {
  buildMembership,
  clusterKeySlug,
  deriveClusters,
  platformClusterName,
  CLUSTER_TAG,
  type CbmClusterConfig,
  type ClusterEntry,
  type ClusterMembership,
  type ClusterRefUpdate,
  type DerivedCluster,
} from './clusterConfig'
import {
  CLUSTER_GONE,
  clusterUnit,
  createPlatformCluster,
  deletePlatformCluster,
  desiredDevConfigs,
  listAppClusters,
  membersHashOf,
  updatePlatformCluster,
  type PlatformDevConfig,
} from './clusters'
import {
  CLUSTER_ALERT_GONE,
  CLUSTER_ALERT_NO_ID,
  CLUSTER_BUILDER_VERSION,
  buildClusterAlertPayload,
  createClusterAlert,
  deleteClusterAlert,
  parseManagedClusterSlot,
  setClusterAlertState,
  updateClusterAlert,
} from './clusterTriggers'
import { djb2, policyFingerprint, withRetry } from './syncCore'

/**
 * Cluster reconciler — the cluster half of the sync pass that
 * triggerSync.reconcile runs. Pure computation here plus one imperative
 * phase (runClusterPhase); ALL module state (bridges, scheduler, status)
 * stays in triggerSync so there is exactly one sync brain.
 *
 * Shape of the work, per configured cluster key:
 *   1. ensure the platform cluster exists and matches the derived
 *      membership (create / full-replacement PUT, fingerprinted by
 *      membersHash — '' forces one PUT, e.g. right after adoption);
 *   2. then its ≤2 alert definitions (warning/critical) — create, full-doc
 *      update, state flip or delete, exactly like device slots.
 * The platform cluster id is persisted BEFORE any alert references it,
 * and every create awaits its ref save (halt on failure) — the same
 * no-orphans rule as device triggers.
 */

const DEFAULT_ENTRY: SensorAlertEntry = { enabled: false, escalations: [] }

export interface DesiredClusterAlert {
  key: string
  cluster: DerivedCluster
  entry: ClusterEntry
  severity: CbmLevel
  limit: number
  unit: string
  categoryId: string | null
  escalationCategoryIds: (string | null)[]
  state: 'on' | 'off'
  hash: string
  /** Sticky title variant stored on the ref; null = the composed title. */
  titleOverride: string | null
}

interface ClusterEnsure {
  mode: 'create' | 'update'
  clusterId: string | null
  name: string
  unit: string
  devConfigs: PlatformDevConfig[]
  membersHash: string
}

type ClusterAlertOp =
  | { kind: 'create'; slot: DesiredClusterAlert }
  | { kind: 'update'; slot: DesiredClusterAlert; id: string }
  | { kind: 'toggle'; slot: DesiredClusterAlert; id: string; ref: TriggerRef }
  | { kind: 'delete'; severity: CbmLevel; id: string }

export interface ClusterGroupOp {
  key: string
  clusterName: string
  ensure: ClusterEnsure | null
  /** Known platform cluster id (null until ensure creates one). */
  clusterId: string | null
  alerts: ClusterAlertOp[]
}

export interface ClusterDeleteOp {
  key: string
  clusterId: string
  /** Why the platform cluster goes: policy deleted, or devices migrated. */
  reason: 'policy-removed' | 'orphaned'
  name: string
}

export interface ClusterOps {
  groups: ClusterGroupOp[]
  deletes: ClusterDeleteOp[]
  warnings: string[]
  /** Desired slots by `${key}|${severity}` — the device delete gate reads it. */
  desiredByKey: Map<string, DesiredClusterAlert>
}

const deviceEntryGetter =
  (config: CbmAlertConfig) =>
  (devID: string, sensor: CbmSensorKey): SensorAlertEntry =>
    config.devices[devID]?.[sensor] ?? DEFAULT_ENTRY

/** Derived clusters + membership for one pass — ONE derivation per pass. */
export function clusterWorld(
  alertConfig: CbmAlertConfig,
  clusters: CbmClusterConfig,
  rows: DeviceInventoryRow[],
): { derived: DerivedCluster[]; membership: ClusterMembership } {
  const derived = deriveClusters(rows, deviceEntryGetter(alertConfig))
  return { derived, membership: buildMembership(derived, clusters) }
}

/** Cluster policies for ensureEventCategories (sensor + entry pairs). */
export function clusterPoliciesOf(
  clusters: CbmClusterConfig,
): { sensor: CbmSensorKey; entry: SensorAlertEntry }[] {
  const policies: { sensor: CbmSensorKey; entry: SensorAlertEntry }[] = []
  for (const [key, entry] of Object.entries(clusters.entries)) {
    const sensor = key.split('|')[2] as CbmSensorKey
    if (sensor) policies.push({ sensor, entry: entry.policy })
  }
  return policies
}

function clusterAlertHash(
  key: string,
  severity: CbmLevel,
  limit: number,
  entry: ClusterEntry,
  contacts: Contact[],
  categoryId: string | null,
  escalationCategoryIds: (string | null)[],
): string {
  // The platform cluster id is deliberately NOT in here: a re-created
  // cluster clears the WHOLE key ref (alerts included, see the
  // CLUSTER_GONE path), so alerts are always re-created pointing at the
  // current cluster — and hashing the id would make every alert look
  // changed on the first pass after its own create.
  return djb2(
    JSON.stringify([
      CLUSTER_BUILDER_VERSION,
      settingsFingerprint(),
      key,
      severity,
      limit,
      entry.shortName,
      ...policyFingerprint(entry.policy, severity, contacts, escalationCategoryIds),
      categoryId ?? '',
      currentTimezone(),
    ]),
  )
}

/**
 * Pure diff: configured clusters vs stored refs → the platform writes
 * needed. Shared by the real phase and the read-only pending detection.
 */
export function computeClusterOps(
  clusters: CbmClusterConfig,
  alertConfig: CbmAlertConfig,
  rows: DeviceInventoryRow[],
  contacts: Contact[],
  categories: Map<string, string>,
): ClusterOps {
  const warnings: string[] = []
  const groups: ClusterGroupOp[] = []
  const deletes: ClusterDeleteOp[] = []
  const desiredByKey = new Map<string, DesiredClusterAlert>()
  const { derived } = clusterWorld(alertConfig, clusters, rows)
  const derivedByKey = new Map(derived.map((c) => [c.key, c]))
  const refs = clusters.refs ?? {}

  for (const [key, entry] of Object.entries(clusters.entries)) {
    const ref = refs[key]
    const cluster = derivedByKey.get(key)
    if (!cluster) {
      // Devices migrated away (limits/area changed): the platform cluster
      // goes; the policy entry stays, flagged in the UI, in case the group
      // reappears.
      if (ref?.clusterId) {
        deletes.push({ key, clusterId: ref.clusterId, reason: 'orphaned', name: key })
      }
      continue
    }

    const label = `Cluster ${cluster.name}`
    const desired: DesiredClusterAlert[] = []
    if (isConfiguredBase(entry.policy.base)) {
      const resolvedBase = (entry.policy.base?.recipients ?? []).filter((email) =>
        contactByKey(contacts, email),
      )
      if (resolvedBase.length === 0) {
        warnings.push(`${label}: no base recipient matches an account contact — alerts skipped`)
      } else {
        for (const severity of CBM_LEVELS) {
          const limit = cluster.limits[severity]
          if (limit == null || !Number.isFinite(limit)) {
            warnings.push(`${label}: no ${severity} limit on this group — alert skipped`)
            continue
          }
          if (
            !resolvedBase.some((recipientKey) => {
              const scope = entry.policy.severities?.[recipientKey] ?? 'both'
              return scope === 'both' || scope === severity
            })
          ) {
            continue
          }
          const categoryId = resolveCategoryId(
            categories,
            eventCategoryNames(cluster.sensor, severity),
          )
          const escalationCategoryIds = resolveEscalationCategoryIds(
            categories,
            entry.policy.escalations.filter(isConfiguredLevel).length,
          )
          desired.push({
            key,
            cluster,
            entry,
            severity,
            limit,
            unit: clusterUnit(cluster.rows, cluster.sensor),
            categoryId,
            escalationCategoryIds,
            state: entry.policy.enabled ? 'on' : 'off',
            titleOverride: ref?.alertTitles?.[severity] ?? null,
            hash: clusterAlertHash(
              key,
              severity,
              limit,
              entry,
              contacts,
              categoryId,
              escalationCategoryIds,
            ),
          })
        }
      }
    }
    for (const slot of desired) desiredByKey.set(`${key}|${slot.severity}`, slot)

    const devConfigs = desiredDevConfigs(cluster.rows, cluster.sensor, warnings)
    if (desired.length > 0 && devConfigs.length === 0) {
      warnings.push(`${label}: no member device is usable on the platform — alerts skipped`)
      desired.length = 0
    }
    const unit = clusterUnit(cluster.rows, cluster.sensor)
    const name = platformClusterName(cluster)
    const membersHash = membersHashOf(name, unit, devConfigs)

    // Lazy platform create: nothing exists until a policy wants an alert.
    const wantsPlatform = desired.length > 0 || Object.keys(ref?.alerts ?? {}).length > 0
    let ensure: ClusterEnsure | null = null
    if (!ref?.clusterId) {
      if (wantsPlatform && desired.length > 0) {
        ensure = { mode: 'create', clusterId: null, name, unit, devConfigs, membersHash }
      }
    } else if (ref.membersHash !== membersHash) {
      ensure = { mode: 'update', clusterId: ref.clusterId, name, unit, devConfigs, membersHash }
    }

    const alerts: ClusterAlertOp[] = []
    for (const slot of desired) {
      const alertRef = ref?.alerts[slot.severity]
      if (!alertRef) {
        // Never-created disabled policies stay deferred, like device slots.
        if (slot.state === 'on') alerts.push({ kind: 'create', slot })
      } else if (alertRef.hash !== slot.hash) {
        alerts.push({ kind: 'update', slot, id: alertRef.id })
      } else if ((alertRef.state ?? 'on') !== slot.state) {
        alerts.push({ kind: 'toggle', slot, id: alertRef.id, ref: alertRef })
      }
    }
    for (const severity of CBM_LEVELS) {
      const alertRef = ref?.alerts[severity]
      if (alertRef && !desiredByKey.has(`${key}|${severity}`)) {
        alerts.push({ kind: 'delete', severity, id: alertRef.id })
      }
    }

    if (ensure || alerts.length > 0) {
      groups.push({ key, clusterName: cluster.name, ensure, clusterId: ref?.clusterId ?? null, alerts })
    }
  }

  // Refs whose policy entry is gone entirely: platform objects go too.
  for (const [key, ref] of Object.entries(refs)) {
    if (!clusters.entries[key] && ref.clusterId) {
      deletes.push({ key, clusterId: ref.clusterId, reason: 'policy-removed', name: key })
    }
  }

  return { groups, deletes, warnings, desiredByKey }
}

export function countClusterOps(ops: ClusterOps): number {
  return (
    ops.deletes.length +
    ops.groups.reduce((sum, group) => sum + (group.ensure ? 1 : 0) + group.alerts.length, 0)
  )
}

/**
 * The device-slot release gate: a member device's old per-device trigger
 * may only be deleted once its cluster actually covers that severity —
 * the cluster alert exists (ref), or the cluster intentionally does not
 * want it (not desired / desired off). Anything else keeps the device
 * trigger alive so a failed cluster create never leaves a coverage gap.
 */
export interface ClusterGate {
  membership: ClusterMembership
  releasable: (key: string, severity: CbmLevel) => boolean
  clusterNameOf: (key: string) => string
}

export function buildClusterGate(
  clusters: CbmClusterConfig,
  alertConfig: CbmAlertConfig,
  rows: DeviceInventoryRow[],
  contacts: Contact[],
  categories: Map<string, string>,
): ClusterGate {
  const { derived, membership } = clusterWorld(alertConfig, clusters, rows)
  const names = new Map(derived.map((c) => [c.key, c.name]))
  const ops = computeClusterOps(clusters, alertConfig, rows, contacts, categories)
  const refs = clusters.refs ?? {}
  return {
    membership,
    releasable: (key, severity) => {
      const slot = ops.desiredByKey.get(`${key}|${severity}`)
      if (!slot || slot.state === 'off') return true
      return refs[key]?.alerts[severity]?.id != null
    },
    clusterNameOf: (key) => names.get(key) ?? key,
  }
}

// ---------------------------------------------------------------------------
// Adoption (engine list → refs)

export interface ClusterReconciliation {
  updates: ClusterRefUpdate[]
  /** Surplus managed documents for slots that keep another one. */
  purge: { key: string; severity: CbmLevel; id: string }[]
  adopted: number
  notes: string[]
}

/**
 * Match listed LoadEntityNotifExp documents to cluster slots by the
 * description marker (key slug). Mirrors reconcileRefs for device slots:
 * adopted refs get hash '' (one in-place update brings them in line),
 * surplus docs for a kept slot are purged, docs without a policy are left
 * untouched. The platform cluster id rides along from the doc.
 */
export function reconcileClusterRefs(
  clusters: CbmClusterConfig,
  list: EngineTriggerList,
  desiredByKey: Map<string, DesiredClusterAlert>,
): ClusterReconciliation {
  const slugToKey = new Map<string, string>()
  for (const key of [
    ...Object.keys(clusters.entries),
    ...Object.keys(clusters.refs ?? {}),
  ]) {
    slugToKey.set(clusterKeySlug(key), key)
  }
  const listed = new Set(list.docs.map((doc) => doc._id))
  const stored = clusters.refs ?? {}
  const updates: ClusterRefUpdate[] = []
  const purge: ClusterReconciliation['purge'] = []
  let adopted = 0

  const groups = new Map<string, { key: string; severity: CbmLevel; docs: typeof list.docs }>()
  for (const doc of list.docs) {
    const slot = parseManagedClusterSlot(doc)
    if (!slot) continue
    const key = slugToKey.get(slot.keySlug)
    if (!key) continue
    const groupKey = `${key}|${slot.severity}`
    const group = groups.get(groupKey) ?? { key, severity: slot.severity, docs: [] }
    group.docs.push(doc)
    groups.set(groupKey, group)
  }

  for (const [groupKey, { key, severity, docs }] of groups) {
    const ref = stored[key]?.alerts[severity]
    const keptId = ref && listed.has(ref.id) ? ref.id : null
    if (!keptId && !desiredByKey.has(groupKey)) continue
    const ordered = [...docs].sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0))
    const keep = keptId ?? ordered[0]._id
    if (!keptId) {
      const doc = ordered[0]
      const slot = parseManagedClusterSlot(doc)
      updates.push({
        key,
        ...(slot?.loadEntityId && !stored[key]?.clusterId
          ? { clusterId: slot.loadEntityId, membersHash: '' }
          : {}),
        alert: {
          severity,
          ref: { id: doc._id, hash: '', state: doc.state === 'off' ? 'off' : 'on' },
        },
      })
      adopted++
    }
    if (desiredByKey.has(groupKey)) {
      for (const doc of ordered) if (doc._id !== keep) purge.push({ key, severity, id: doc._id })
    }
  }

  const notes: string[] = []
  if (adopted > 0) {
    notes.push(
      `Adopted ${adopted} existing cluster alert${adopted === 1 ? '' : 's'} from the platform — references restored, nothing re-created`,
    )
  }
  return { updates, purge, adopted, notes }
}

// ---------------------------------------------------------------------------
// The imperative phase

export interface ClusterBridge {
  getLatestClusters: () => CbmClusterConfig
  /** Same durability contract as applyTriggerRefs (see triggerSync). */
  applyClusterRefs: (updates: ClusterRefUpdate[], options?: { persist?: boolean }) => Promise<void>
}

export interface ClusterPhaseResult {
  failedOps: number
  skippedOps: number
  /** Per cluster key: human-readable issues for the table row. */
  clusterIssues: Record<string, string[]>
  adopted: number
  /** Something changed that wants another pass (gone refs cleared…). */
  dirty: boolean
}

export interface ClusterPhaseArgs {
  bridge: ClusterBridge
  alertConfig: CbmAlertConfig
  rows: DeviceInventoryRow[]
  contacts: Contact[]
  categories: Map<string, string>
  /** The engine's document list when this run fetched one; null otherwise. */
  engineList: EngineTriggerList | null
  limit: <T>(task: () => Promise<T>) => Promise<T>
  warnings: string[]
  notes: string[]
  /** Shared halt latch with the device phase. */
  haltRef: { halted: string | null }
  humanizeSaveError: (cause: unknown) => string
  /** Advance the shared progress bar — called once per finished unit
   *  (cluster delete / ensure / alert op), success and failure alike. */
  onOpDone?: () => void
}

export async function runClusterPhase(args: ClusterPhaseArgs): Promise<ClusterPhaseResult> {
  const { bridge, rows, contacts, categories, limit, warnings, notes, haltRef } = args
  const result: ClusterPhaseResult = {
    failedOps: 0,
    skippedOps: 0,
    clusterIssues: {},
    adopted: 0,
    dirty: false,
  }
  const issue = (key: string, text: string) => {
    ;(result.clusterIssues[key] ??= []).push(text)
    warnings.push(text)
  }
  const haltOn = (cause: unknown) => {
    if (!haltRef.halted) haltRef.halted = args.humanizeSaveError(cause)
  }
  /**
   * The no-orphans rule halts the run ONLY when a REFERENCE cannot be
   * persisted — an engine refusal is one failed op, never a pause. Every
   * ref write below goes through persist() so the catch blocks can tell
   * the two apart ("cluster alert create returned no id" halting the run
   * as "references not saved" was this bug, live 2026-12-01).
   */
  class RefSaveFailure extends Error {
    readonly reason: unknown
    constructor(reason: unknown) {
      super('cluster ref save failed')
      this.reason = reason
    }
  }
  const persist = async (save: Promise<void>): Promise<void> => {
    try {
      await save
    } catch (cause) {
      throw new RefSaveFailure(cause)
    }
  }

  // Adoption first: whatever already exists on the engine becomes a ref
  // before any op is computed, so nothing is re-created or collided with.
  let ops = computeClusterOps(bridge.getLatestClusters(), args.alertConfig, rows, contacts, categories)
  warnings.push(...ops.warnings)
  const purges: { key: string; severity: CbmLevel; id: string }[] = []
  if (args.engineList) {
    const reconciliation = reconcileClusterRefs(
      bridge.getLatestClusters(),
      args.engineList,
      ops.desiredByKey,
    )
    if (reconciliation.updates.length > 0) {
      try {
        await bridge.applyClusterRefs(reconciliation.updates)
      } catch (cause) {
        haltOn(cause)
        result.skippedOps = countClusterOps(ops)
        return result
      }
      result.adopted = reconciliation.adopted
      notes.push(...reconciliation.notes)
      const recomputed = computeClusterOps(
        bridge.getLatestClusters(),
        args.alertConfig,
        rows,
        contacts,
        categories,
      )
      ops = { ...recomputed, warnings: [] } // first compute already reported
    }
    purges.push(...reconciliation.purge)
  }

  const knownStates = new Map<string, 'on' | 'off'>()
  for (const doc of args.engineList?.docs ?? []) {
    if (doc.loadEntityID != null) knownStates.set(doc._id, doc.state === 'off' ? 'off' : 'on')
  }

  // Dup-name recovery: list the app's platform clusters once per run.
  let clusterIndex: Promise<Awaited<ReturnType<typeof listAppClusters>> | null> | null = null
  const findByName = async (name: string) => {
    clusterIndex ??= listAppClusters().catch(() => null)
    const all = await clusterIndex
    return all?.find((c) => c.name === name) ?? null
  }

  // Duplicate-TITLE recovery for alert creates (mirrors the device path):
  // the engine refusing a title we compose can only mean a document of
  // ours it is not tracking — re-list once per run and adopt it in place.
  // Match by marker slug first; a title+marker match catches docs whose
  // marker was written under an older key spelling.
  let collisionList: Promise<EngineTriggerList | null> | null = null
  const adoptClusterCollision = async (
    key: string,
    severity: CbmLevel,
    title: string,
    /** A silent-echo create JUST made the document — a cached list
     *  predates it, so those lookups always re-list. */
    fresh = false,
  ): Promise<EngineTriggerDoc | null> => {
    if (fresh) collisionList = listTriggers().catch(() => null)
    collisionList ??= listTriggers().catch(() => null)
    const list = await collisionList
    if (!list) return null
    const slug = clusterKeySlug(key)
    const bySlot = list.docs.filter((doc) => {
      const parsed = parseManagedClusterSlot(doc)
      return parsed != null && parsed.keySlug === slug && parsed.severity === severity
    })
    const pool =
      bySlot.length > 0
        ? bySlot
        : list.docs.filter(
            (doc) =>
              doc.title === title &&
              (doc.description ?? '').includes(MANAGED_MARKER) &&
              doc.loadEntityNotifExpID == null,
          )
    if (pool.length === 0) return null
    // ObjectIds sort by creation time: the oldest has been alerting longest.
    return [...pool].sort((a, b) => (a._id < b._id ? -1 : a._id > b._id ? 1 : 0))[0]
  }

  /**
   * Last resort behind adoptClusterCollision: the colliding title is on
   * NO listable definition, so it must sit on debris the merged list
   * hides — typically an orphaned fan-out child (loadEntityNotifExpID
   * set) left behind by a failed cascade; the platform page hides those
   * too, which is why the user sees "the trigger does not exist".
   * GET /account/getTriggers is the one unfiltered surface. Only
   * documents wearing OUR marker with the EXACT title are deleted —
   * a foreign title still gets the manual-cleanup message.
   * Returns how many documents were removed.
   */
  let allDefinitions: Promise<EngineTriggerDoc[] | null> | null = null
  const sweepTitleDebris = async (title: string): Promise<number> => {
    allDefinitions ??= listAllDefinitions().catch(() => null)
    const docs = await allDefinitions
    if (!docs) return 0
    const debris = docs.filter(
      (doc) => doc.title === title && (doc.description ?? '').includes(MANAGED_MARKER),
    )
    let removed = 0
    for (const doc of debris) {
      try {
        if (doc.loadEntityID != null && doc.loadEntityNotifExpID == null) {
          // A stray cluster DEFINITION the merged list somehow hid.
          await withRetry(() => deleteClusterAlert(doc._id))
        } else {
          // A fan-out child (or plain NotifExp debris) — notifexp delete.
          await withRetry(() => deleteTrigger(doc._id))
        }
        removed++
      } catch {
        // Leave it for the manual-cleanup message below.
      }
    }
    if (removed > 0) {
      // The next list must not resurrect what was just deleted.
      allDefinitions = null
      collisionList = null
    }
    return removed
  }

  const flushAlertRef = (key: string, severity: CbmLevel, ref: TriggerRef | null) =>
    persist(bridge.applyClusterRefs([{ key, alert: { severity, ref } }]))

  const tasks: Promise<void>[] = []

  for (const purgeTarget of purges) {
    tasks.push(
      limit(async () => {
        if (haltRef.halted) return
        try {
          await withRetry(() => deleteClusterAlert(purgeTarget.id))
        } catch (cause) {
          result.failedOps++
          warnings.push(
            `Cluster duplicate cleanup failed (${purgeTarget.id}): ${cause instanceof Error ? cause.message : String(cause)}`,
          )
        }
      }),
    )
  }

  for (const del of ops.deletes) {
    tasks.push(
      limit(async () => {
        if (haltRef.halted) {
          result.skippedOps++
          args.onOpDone?.()
          return
        }
        // (the finally below ticks the worked path)
        try {
          await withRetry(() => deletePlatformCluster(del.clusterId))
          await persist(bridge.applyClusterRefs([{ key: del.key, clusterId: null }]))
        } catch (cause) {
          if (cause instanceof RefSaveFailure) {
            haltOn(cause.reason)
            return
          }
          result.failedOps++
          warnings.push(
            `Removing platform cluster for "${del.key}" failed: ${cause instanceof Error ? cause.message : String(cause)}`,
          )
        } finally {
          args.onOpDone?.()
        }
      }),
    )
  }

  for (const group of ops.groups) {
    tasks.push(
      limit(async () => {
        if (haltRef.halted) {
          const units = (group.ensure ? 1 : 0) + group.alerts.length
          result.skippedOps += units
          for (let i = 0; i < units; i++) args.onOpDone?.()
          return
        }
        let clusterId = group.clusterId
        const label = `Cluster ${group.clusterName}`

        // 1. The platform cluster, before anything references it.
        if (group.ensure) {
          const { ensure } = group
          try {
            if (ensure.mode === 'create') {
              let createdId: string
              try {
                createdId = await withRetry(() =>
                  createPlatformCluster({
                    name: ensure.name,
                    unit: ensure.unit,
                    devConfigs: ensure.devConfigs,
                    tags: [CLUSTER_TAG],
                  }),
                )
              } catch (cause) {
                const message = cause instanceof Error ? cause.message : String(cause)
                const existing = /already exists/i.test(message)
                  ? await findByName(ensure.name)
                  : null
                if (!existing) throw cause
                // Ours by tag+name — take it over and bring it in line.
                createdId = existing._id
                await withRetry(() =>
                  updatePlatformCluster({
                    _id: existing._id,
                    name: ensure.name,
                    unit: ensure.unit,
                    devConfigs: ensure.devConfigs,
                    tags: [CLUSTER_TAG],
                  }),
                )
                notes.push(`${label}: adopted the existing platform cluster "${ensure.name}"`)
              }
              // The id must be durable BEFORE any alert references it.
              await persist(
                bridge.applyClusterRefs([
                  { key: group.key, clusterId: createdId, membersHash: ensure.membersHash },
                ]),
              )
              clusterId = createdId
            } else {
              await withRetry(() =>
                updatePlatformCluster({
                  _id: ensure.clusterId!,
                  name: ensure.name,
                  unit: ensure.unit,
                  devConfigs: ensure.devConfigs,
                  tags: [CLUSTER_TAG],
                }),
              )
              await persist(
                bridge.applyClusterRefs([{ key: group.key, membersHash: ensure.membersHash }]),
              )
            }
            args.onOpDone?.()
          } catch (cause) {
            const message = cause instanceof Error ? cause.message : String(cause)
            if (cause instanceof RefSaveFailure) {
              haltOn(cause.reason)
              args.onOpDone?.()
              return
            }
            if (message === CLUSTER_GONE) {
              // Platform cluster vanished: drop the ref; the next pass
              // recreates it (and re-points the alerts via their hash).
              try {
                await bridge.applyClusterRefs([{ key: group.key, clusterId: null }])
              } catch (saveCause) {
                haltOn(saveCause)
                args.onOpDone?.()
                return
              }
              result.dirty = true
              warnings.push(`${label}: platform cluster was missing — it will be recreated`)
              args.onOpDone?.()
              return
            }
            if (/quota/i.test(message)) {
              result.failedOps++
              result.skippedOps += group.alerts.length
              issue(group.key, `${label}: ${message}`)
              // The ensure + every skipped alert unit count as settled.
              for (let i = 0; i <= group.alerts.length; i++) args.onOpDone?.()
              return
            }
            // Anything else from the ENGINE fails this group's ops but
            // never pauses the run — a pause is for unsaved references.
            result.failedOps++
            result.skippedOps += group.alerts.length
            issue(group.key, `${label}: ${message}`)
            for (let i = 0; i <= group.alerts.length; i++) args.onOpDone?.()
            return
          }
        }

        // 2. Its alert definitions.
        for (const op of group.alerts) {
          if (haltRef.halted) {
            result.skippedOps++
            args.onOpDone?.()
            continue
          }
          try {
            if (op.kind === 'delete') {
              await withRetry(() => deleteClusterAlert(op.id))
              await flushAlertRef(group.key, op.severity, null)
              continue
            }
            if (op.kind === 'toggle') {
              const known = knownStates.get(op.id) ?? op.ref.state ?? 'on'
              try {
                await withRetry(() => setClusterAlertState(op.id, op.slot.state, known))
                await flushAlertRef(group.key, op.slot.severity, {
                  id: op.id,
                  hash: op.ref.hash,
                  state: op.slot.state,
                })
              } catch (cause) {
                if (cause instanceof Error && cause.message === CLUSTER_ALERT_GONE) {
                  await flushAlertRef(group.key, op.slot.severity, null)
                  warnings.push(
                    `${label} ${op.slot.severity}: stored cluster alert was missing on the engine — reference cleared`,
                  )
                  if (op.slot.state === 'on') result.dirty = true
                  continue
                }
                throw cause
              }
              continue
            }
            if (!clusterId) {
              // No platform cluster (create skipped/failed): nothing to
              // attach the alert to this round.
              result.skippedOps++
              continue
            }
            const { slot } = op
            const built = buildClusterAlertPayload({
              cluster: slot.cluster,
              entry: slot.entry,
              severity: slot.severity,
              limit: slot.limit,
              unit: slot.unit,
              clusterId,
              contacts,
              eventCategoryId: slot.categoryId,
              escalationCategoryIds: slot.escalationCategoryIds,
              titleOverride: slot.titleOverride,
            })
            warnings.push(...built.warnings)
            if (op.kind === 'update') {
              try {
                const echoed = await withRetry(() => updateClusterAlert(op.id, built.payload))
                // PUT = delete+recreate server-side; put the state back
                // where the policy wants it (echoed state when the server
                // reports one, else assume the recreate reset it to 'on').
                await setClusterAlertState(op.id, slot.state, echoed ?? 'on')
                await flushAlertRef(group.key, slot.severity, {
                  id: op.id,
                  hash: slot.hash,
                  state: slot.state,
                })
                continue
              } catch (cause) {
                if (!(cause instanceof Error && cause.message === CLUSTER_ALERT_GONE)) throw cause
                // Document vanished: fall through to a plain create.
                await flushAlertRef(group.key, slot.severity, null)
              }
            }
            // Every path below assigns, continues or throws — the
            // nesting is past TS's definite-assignment analysis.
            let created!: { id: string; state: 'on' | 'off' }
            try {
              created = await withRetry(() => createClusterAlert(built.payload))
            } catch (cause) {
              const message = cause instanceof Error ? cause.message : String(cause)
              const silentEcho = message === CLUSTER_ALERT_NO_ID
              if (!silentEcho && !/already exists/i.test(message)) throw cause
              // Silent echo: the engine answered success without an id —
              // the document usually EXISTS, so find it on the list and
              // take it over exactly like a title collision.
              let found = await adoptClusterCollision(
                group.key,
                slot.severity,
                built.payload.title,
                silentEcho,
              )
              if (!found && silentEcho) {
                // Read-after-write lag: the doc the engine just accepted
                // can trail the list — one patient second look before
                // declaring it missing.
                await new Promise((resolve) => setTimeout(resolve, 1500))
                found = await adoptClusterCollision(
                  group.key,
                  slot.severity,
                  built.payload.title,
                  true,
                )
              }
              if (!found) {
                // Nothing adoptable is LISTED — the title may sit on
                // hidden debris of ours (orphaned fan-out children).
                const removed = await sweepTitleDebris(built.payload.title)
                if (removed > 0) {
                  notes.push(
                    `${label} ${slot.severity}: removed ${removed} leftover hidden document${removed === 1 ? '' : 's'} holding the title "${built.payload.title}"`,
                  )
                  try {
                    created = await withRetry(() => createClusterAlert(built.payload))
                  } catch (retryCause) {
                    result.failedOps++
                    issue(
                      group.key,
                      `${label} ${slot.severity}: ${retryCause instanceof Error ? retryCause.message : String(retryCause)}`,
                    )
                    continue
                  }
                } else if (silentEcho) {
                  result.failedOps++
                  issue(
                    group.key,
                    `${label} ${slot.severity}: the engine accepted the alert but returned no id, and nothing adoptable is on the list — check the platform's trigger page, then sync again`,
                  )
                  continue
                } else {
                  // The title is held by a GHOST no surface shows (not the
                  // merged list, not the page, not even getTriggers — which
                  // is also scoped to the CREATING user). The title is not
                  // our identity (the marker is), so create under a sticky
                  // variant instead of staying blocked forever.
                  let variant: { id: string; state: 'on' | 'off'; title: string } | null = null
                  for (const n of [2, 3, 4]) {
                    const title = `${built.payload.title}-${n}`.slice(0, 30)
                    try {
                      const made = await withRetry(() =>
                        createClusterAlert({ ...built.payload, title }),
                      )
                      variant = { ...made, title }
                      break
                    } catch (variantCause) {
                      const text =
                        variantCause instanceof Error
                          ? variantCause.message
                          : String(variantCause)
                      if (!/already exists/i.test(text)) throw variantCause
                    }
                  }
                  if (!variant) {
                    result.failedOps++
                    issue(
                      group.key,
                      `${label} ${slot.severity}: a trigger titled "${built.payload.title}" (and its -2/-3/-4 variants) exists on the platform but is not visible on any list — contact the platform team to clear it, then sync again`,
                    )
                    continue
                  }
                  notes.push(
                    `${label} ${slot.severity}: created as "${variant.title}" — the original title is held by a hidden document this account cannot list`,
                  )
                  await persist(
                    bridge.applyClusterRefs([
                      {
                        key: group.key,
                        alert: {
                          severity: slot.severity,
                          ref: { id: variant.id, hash: slot.hash, state: slot.state },
                          title: variant.title,
                        },
                      },
                    ]),
                  )
                  if (variant.state !== slot.state) {
                    await setClusterAlertState(variant.id, slot.state, variant.state)
                  }
                  continue
                }
              }
              if (found) {
              // Ours — take it over in place (id stable), bring its content
              // in line, and record the reference that was lost.
              try {
                const echoed = await withRetry(() => updateClusterAlert(found._id, built.payload))
                await setClusterAlertState(found._id, slot.state, echoed ?? 'on')
                await flushAlertRef(group.key, slot.severity, {
                  id: found._id,
                  hash: slot.hash,
                  state: slot.state,
                })
                result.adopted++
                notes.push(
                  `${label} ${slot.severity}: adopted the existing cluster alert "${built.payload.title}" and updated it`,
                )
                continue
              } catch (adoptCause) {
                if (!(adoptCause instanceof Error && adoptCause.message === CLUSTER_ALERT_GONE)) {
                  throw adoptCause
                }
                // The colliding document vanished mid-run: the title is
                // free again, so the plain create goes through now.
                created = await withRetry(() => createClusterAlert(built.payload))
              }
              }
            }
            // No orphans: the id must land in the config before moving on.
            await flushAlertRef(group.key, slot.severity, {
              id: created.id,
              hash: slot.hash,
              state: slot.state,
            })
            if (created.state !== slot.state) {
              await setClusterAlertState(created.id, slot.state, created.state)
              await flushAlertRef(group.key, slot.severity, {
                id: created.id,
                hash: slot.hash,
                state: slot.state,
              })
            }
          } catch (cause) {
            if (cause instanceof RefSaveFailure) {
              // Only an unsaved reference pauses the run (no-orphans rule).
              haltOn(cause.reason)
              return
            }
            const message = cause instanceof Error ? cause.message : String(cause)
            if (/quota/i.test(message)) {
              result.failedOps++
              issue(group.key, `${label}: ${message}`)
              continue
            }
            // Any other engine refusal fails THIS op and moves on.
            result.failedOps++
            issue(group.key, `${label} ${('slot' in op ? op.slot.severity : op.severity) ?? ''}: ${message}`)
            continue
          } finally {
            args.onOpDone?.()
          }
        }
      }),
    )
  }

  await Promise.all(tasks)
  return result
}
