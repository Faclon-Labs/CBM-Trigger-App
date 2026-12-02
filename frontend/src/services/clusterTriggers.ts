import { api } from './iosense/api'
import { CBM_CONFIG, type CbmLevel, type CbmSensorKey } from '../config/cbm'
import type { Contact } from './contacts'
import {
  composeAlertContent,
  currentTimezone,
  serverMessage,
  MANAGED_MARKER,
  type EngineTriggerDoc,
  type NType,
  type NotifexpResponse,
  type TriggerContact,
  type TriggerEscalationEntry,
} from './triggers'
import {
  clusterKeySlug,
  platformClusterName,
  type ClusterEntry,
  type DerivedCluster,
} from './clusterConfig'

/**
 * Cluster alert definitions (loadentitynotifexp) — ONE document per
 * configured cluster × severity, fanned out by the SERVER into one hidden
 * NotifExp per device+sensor pair (those carry loadEntityNotifExpID and
 * are excluded from the GET /account/notifexp list; quota is consumed per
 * pair). Contracts (IOsense request specs, 2026-11-30):
 *
 *   create:  POST /account/loadentitynotifexp — notifexp-shaped body
 *            WITHOUT devID/deviceData/leftExp/scope/customShow, plus
 *            loadEntityID; rightExp is a STRING; `state` and
 *            `oldClusterTriggerID` must never be sent. → data.{_id, state}
 *   update:  PUT  /account/loadentitynotifexp — FULL doc incl _id (the
 *            server deletes and recreates under the same id) → echoes the
 *            updated doc, state included.
 *   toggle:  GET  /account/loadentitynotifexp/{id} — FLIPS state and
 *            returns {success} ONLY (no echoed state) — so the caller
 *            must know the current state before flipping
 *            (setClusterAlertState below). Gone id → success:false
 *            "this trigger doesnot exist!".
 *   delete:  DELETE /account/loadentitynotifexp/{id} — cascades the
 *            fan-out; gone id → success:false "No such trigger Exists!".
 */

/** Bump when the cluster payload mapping changes → re-sync all clusters. */
export const CLUSTER_BUILDER_VERSION = 1

export const CLUSTER_ALERT_GONE = 'stored cluster alert no longer exists on the engine'

export interface ClusterAlertPayload {
  /** Present on updates — PUT takes the full stored doc. */
  _id?: string
  loadEntityID: string
  title: string
  message: string
  description: string
  operator: number
  /** STRING on this surface (unlike device triggers' numeric rightExp). */
  rightExp: string
  rightExpType: 'number'
  condition: string
  occValue: number
  nType: NType
  type: number
  selectedContacts: TriggerContact[]
  intervals: unknown[]
  timezone: string
  eventTags: string[]
  tags: string[]
  checkRange: boolean
  checkCustomRange: boolean
  messageType: 'createMessage'
  soundAlarmConfig: { active: boolean; alarmTone: string; alarmDurationInSec: number }
  activeEscalation: boolean
  escalationMatrix: TriggerEscalationEntry[]
}

export interface BuildClusterAlertInput {
  cluster: DerivedCluster
  entry: ClusterEntry
  severity: CbmLevel
  /** The group's uniform limit for this severity (finite — caller checks). */
  limit: number
  /** Cluster display unit (clusterUnit of the members). */
  unit: string
  /** Platform cluster id (load-entities-gen) the alert attaches to. */
  clusterId: string
  contacts: Contact[]
  eventCategoryId: string | null
  escalationCategoryIds: (string | null)[]
  /** Sticky title variant from the ref (ghost-collision escape hatch). */
  titleOverride?: string | null
}

export interface BuiltClusterAlert {
  payload: ClusterAlertPayload
  warnings: string[]
}

/** The marker slot written into cluster alert descriptions. */
export function clusterMarkerSlot(key: string, sensor: CbmSensorKey, severity: CbmLevel): string {
  return `cluster/${clusterKeySlug(key)}/${sensor}/${severity}`
}

/**
 * One cluster alert document for a cluster × severity. Text, recipients
 * and the escalation matrix are composed by the SAME core as device
 * triggers (composeAlertContent), so SMS budgets, sanitizing, severity
 * scoping and baseRepeats timing all behave identically.
 */
export function buildClusterAlertPayload(input: BuildClusterAlertInput): BuiltClusterAlert {
  const { cluster, entry, severity, limit, unit } = input
  const sensorConfig = CBM_CONFIG.sensors[cluster.sensor]
  const severityLabel = CBM_CONFIG.severity[severity].label
  const slot = `Cluster ${cluster.name} ${severityLabel}`

  const content = composeAlertContent({
    slot,
    sensor: cluster.sensor,
    severity,
    limit,
    unit,
    titleTag: entry.shortName,
    escalationTitleTag: entry.shortName,
    subject: `${sensorConfig.label} on cluster "${cluster.name}"`,
    markerSlot: clusterMarkerSlot(cluster.key, cluster.sensor, severity),
    entry: entry.policy,
    contacts: input.contacts,
    eventCategoryId: input.eventCategoryId,
    escalationCategoryIds: input.escalationCategoryIds,
  })

  const payload: ClusterAlertPayload = {
    loadEntityID: input.clusterId,
    title: input.titleOverride || content.title,
    message: content.message,
    description: content.description,
    // 2 = greater-than ("Processed Reading g <limit>" in the platform UI).
    operator: 2,
    rightExp: String(limit),
    rightExpType: 'number',
    condition: `Processed Reading g ${limit}`,
    occValue: content.occValue,
    nType: content.nType,
    type: 1,
    selectedContacts: content.selectedContacts,
    intervals: [],
    timezone: currentTimezone(),
    eventTags: content.eventTags,
    tags: ['hidden'],
    checkRange: false,
    checkCustomRange: false,
    messageType: 'createMessage',
    soundAlarmConfig: { active: false, alarmTone: 'assets/sounds/alarm.mp3', alarmDurationInSec: 30 },
    activeEscalation: content.activeEscalation,
    escalationMatrix: content.escalationMatrix,
  }

  return { payload, warnings: content.warnings }
}

// ---------------------------------------------------------------------------
// Ownership parsing (list adoption)

export interface ManagedClusterSlot {
  /** Slug of the group key (clusterKeySlug) — resolved to a key by the
   *  reconciler against the stored entries/refs. */
  keySlug: string
  sensor: CbmSensorKey
  severity: CbmLevel
  /** The platform cluster the document points at, when populated. */
  loadEntityId: string | null
}

const CLUSTER_MARKER_SLOT = new RegExp(
  `${MANAGED_MARKER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\(cluster/([a-z0-9]+)/(velocity|acceleration|noise|temperature)/(warning|critical)\\)`,
)

/** Which cluster slot a listed LoadEntityNotifExp document belongs to, or
 *  null when it is not one of ours (no marker, or not a cluster doc). */
export function parseManagedClusterSlot(doc: EngineTriggerDoc): ManagedClusterSlot | null {
  // A hidden per-pair fan-out doc copies the definition's description —
  // marker included — and must never be adopted as the definition.
  if (doc.loadEntityNotifExpID != null) return null
  // The marker alone is the ownership proof: live list responses are not
  // guaranteed to inline loadEntityID on cluster documents (seen 2026-12-01
  // as unrecoverable duplicate-title collisions), so its absence must not
  // hide our own definitions from adoption.
  const match = CLUSTER_MARKER_SLOT.exec(doc.description ?? '')
  if (!match) return null
  const loadEntityId =
    doc.loadEntityID == null
      ? null
      : typeof doc.loadEntityID === 'string'
        ? doc.loadEntityID
        : (doc.loadEntityID._id ?? null)
  return {
    keySlug: match[1],
    sensor: match[2] as CbmSensorKey,
    severity: match[3] as CbmLevel,
    loadEntityId,
  }
}

// ---------------------------------------------------------------------------
// Engine calls

interface ClusterAlertResponse extends NotifexpResponse {
  data?: { _id?: string; state?: string }
}

export const CLUSTER_ALERT_NO_ID = 'cluster alert create returned no id'

/**
 * The created/updated document from whatever envelope the platform uses:
 * `data` as the doc, `data.data`, or an array head. Seen live 2026-12-01:
 * a create answered success:true with no `data._id` where this spec
 * expected one — the doc WAS created, only the echo differed.
 */
function extractAlertDoc(value: unknown): { _id?: unknown; state?: unknown } | null {
  if (value == null || typeof value !== 'object') return null
  if (Array.isArray(value)) return extractAlertDoc(value[0])
  const obj = value as Record<string, unknown>
  if (typeof obj._id === 'string' && obj._id) return obj
  if ('data' in obj) return extractAlertDoc(obj.data) ?? obj
  return obj
}

/** An id however the serializer spelled it: '…', {$oid:'…'}, {_id:…}. */
function idText(value: unknown): string | null {
  if (typeof value === 'string' && /^[0-9a-fA-F]{24}$|^[\w-]{6,}$/.test(value)) return value
  if (value != null && typeof value === 'object') {
    const oid = (value as { $oid?: unknown }).$oid
    if (typeof oid === 'string' && oid) return oid
  }
  return null
}

/**
 * Last-resort deep scan (bounded) for the created document's identity —
 * live echoes have already shipped `data` empty and envelopes one level
 * deeper than the spec; the next drift should not strand a created doc.
 */
function findAlertIdentity(
  value: unknown,
  depth = 0,
): { id: string; state: 'on' | 'off' | null } | null {
  if (depth > 4 || value == null || typeof value !== 'object') return null
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findAlertIdentity(item, depth + 1)
      if (found) return found
    }
    return null
  }
  const obj = value as Record<string, unknown>
  const id = idText(obj._id)
  if (id) {
    const state = obj.state === 'on' || obj.state === 'off' ? obj.state : null
    return { id, state }
  }
  for (const child of Object.values(obj)) {
    const found = findAlertIdentity(child, depth + 1)
    if (found) return found
  }
  return null
}

export async function createClusterAlert(
  payload: ClusterAlertPayload,
): Promise<{ id: string; state: 'on' | 'off' }> {
  const response = await api.post<ClusterAlertResponse>('/account/loadentitynotifexp', payload)
  if (!response.success) {
    throw new Error(serverMessage(response, 'cluster alert create returned success: false'))
  }
  const doc = extractAlertDoc(response.data) ?? extractAlertDoc(response)
  const direct = typeof doc?._id === 'string' && doc._id ? doc._id : null
  const deep = direct ? null : findAlertIdentity(response)
  const id = direct ?? deep?.id ?? null
  if (!id) {
    // The document may exist despite the silent echo — the caller adopts
    // it from the list. Keep the raw echo visible so the NEXT shape drift
    // is diagnosable from the browser console (warn: tests track errors).
    console.warn(
      '[cbm] cluster alert create echoed no usable id — raw response:',
      JSON.stringify(response).slice(0, 2000),
    )
    throw new Error(CLUSTER_ALERT_NO_ID)
  }
  const state = direct ? (doc?.state === 'off' ? 'off' : 'on') : (deep?.state ?? 'on')
  return { id, state }
}

/**
 * Full-document update (the server deletes and recreates under the same
 * id). Returns the state the engine reports afterwards so the caller can
 * re-apply the desired one — the recreate may reset it.
 */
export async function updateClusterAlert(
  id: string,
  payload: ClusterAlertPayload,
): Promise<'on' | 'off' | null> {
  const response = await api.put<ClusterAlertResponse>('/account/loadentitynotifexp', {
    ...payload,
    _id: id,
  })
  if (!response.success) {
    const message = serverMessage(response, 'cluster alert update returned success: false')
    throw new Error(/no such trigger|doesnot exist|does not exist/i.test(message) ? CLUSTER_ALERT_GONE : message)
  }
  const state = extractAlertDoc(response.data)?.state
  return state === 'on' || state === 'off' ? state : null
}

/** Delete a cluster alert; an already-gone one counts as done. */
export async function deleteClusterAlert(id: string): Promise<void> {
  const response = await api.delete<NotifexpResponse>(`/account/loadentitynotifexp/${id}`)
  if (!response.success) {
    const message = serverMessage(response, 'cluster alert delete returned success: false')
    if (/no such trigger|doesnot exist/i.test(message)) return
    throw new Error(message)
  }
}

/**
 * Set a cluster alert's state. The toggle GET FLIPS blindly and echoes
 * nothing, so the caller supplies the state it knows (from the engine
 * list, the create response, or the update's echoed state): flip only
 * when it differs from the desired one.
 */
export async function setClusterAlertState(
  id: string,
  desired: 'on' | 'off',
  known: 'on' | 'off' | null,
): Promise<void> {
  if (known === desired) return
  const response = await api.get<NotifexpResponse>(`/account/loadentitynotifexp/${id}`)
  if (!response.success) {
    throw new Error(CLUSTER_ALERT_GONE)
  }
}

/** Deterministic platform-cluster body name for one derived cluster. */
export { platformClusterName }
