import { ApiError } from './iosense/api'
import {
  alertTypeFor,
  channelFor,
  durationFor,
  escalationRepeatCount,
  isConfiguredLevel,
  occFromDuration,
  recipientInSeverity,
  type SensorAlertEntry,
} from './alertConfig'
import { contactByKey, type Contact } from './contacts'
import { escalationTiming } from './appSettings'
import type { CbmLevel } from '../config/cbm'

/**
 * Pure, stateless pieces shared by the per-device reconciler
 * (triggerSync.ts) and the cluster reconciler (clusterSync.ts). Kept in a
 * leaf module so neither sync imports the other for them.
 */

// ---------------------------------------------------------------------------
// Hashing

export function djb2(text: string): string {
  let hash = 5381
  for (let i = 0; i < text.length; i++) {
    hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
  }
  return (hash >>> 0).toString(36)
}

/**
 * Recipient membership AS THE ENGINE WILL SEE IT: each key paired with the
 * channel it resolves to. The channel has to be in here — it prunes the
 * address arrays in the payload, so a mail→SMS switch with the same people
 * is a real document change that would otherwise hash identical and never
 * re-sync.
 */
function sortedResolvedEmails(
  recipients: string[],
  contacts: Contact[],
  entry: Pick<SensorAlertEntry, 'channels' | 'severities'>,
  severity: CbmLevel,
): string[] {
  return recipients
    .flatMap((key) => {
      // Out-of-scope recipients are not on this severity's trigger, so they
      // must not be in its fingerprint either — otherwise a scope flip would
      // re-sync a trigger whose document did not change.
      if (!recipientInSeverity(key, entry.severities, severity)) return []
      const contact = contactByKey(contacts, key)
      return contact ? [`${key.toLowerCase()}:${channelFor(key, entry.channels, contact)}`] : []
    })
    .sort()
}

/**
 * The POLICY half of an alert-document fingerprint, exactly as slotHash has
 * always composed it: base occurrence + alert type + resolved base
 * recipients + one tuple per configured escalation level. Spread into the
 * enclosing hash array so existing device hashes are unchanged.
 */
export function policyFingerprint(
  entry: SensorAlertEntry,
  severity: CbmLevel,
  contacts: Contact[],
  escalationCategoryIds: (string | null)[],
): unknown[] {
  // Matrix level numbers skip levels with no recipient in this severity's
  // scope, exactly as the payload does.
  let matrixLevel = 0
  return [
    // Per-severity: a split slot sends a different duration (and, for the
    // base, a different nType) to each severity's trigger.
    // Re-derived like the payload (see triggers.ts) so a poll-rate change
    // is a real hash change rather than a silent divergence.
    entry.base
      ? occFromDuration(
          durationFor(entry.base, severity).time,
          durationFor(entry.base, severity).timeFormat,
        )
      : null,
    alertTypeFor(entry.base, severity),
    sortedResolvedEmails(entry.base?.recipients ?? [], contacts, entry, severity),
    entry.escalations
      .filter(isConfiguredLevel)
      .map((level) => {
        const condition = durationFor(level, severity)
        const inScope = level.recipients.some((key) =>
          recipientInSeverity(key, entry.severities, severity),
        )
        const escalationCategoryId = inScope ? escalationCategoryIds[matrixLevel++] ?? '' : ''
        return [
          // The value actually SENT — under 'baseRepeats' that is the base
          // multiple, so changing the base's duration re-syncs its levels.
          escalationTiming() === 'baseRepeats'
            ? escalationRepeatCount(level, entry.base, severity)
            : condition.occValue,
          condition.time,
          condition.timeFormat,
          sortedResolvedEmails(level.recipients, contacts, entry, severity),
          // Inside the per-level tuple so level-less slots hash unchanged.
          escalationCategoryId,
        ]
      }),
  ]
}

// ---------------------------------------------------------------------------
// Write plumbing

export function createLimiter(width: number) {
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

// Low on purpose: the notifexp backend occasionally errors on concurrent
// writes to one account ("MongooseError: Cannot set a document's session to
// a session that has ended"). That error is transient and withRetry absorbs
// it with backoff, so a small window is safe — it lets the awaited ref-save
// of one create overlap the engine writes of others, which is what turns a
// 10-minute 800-trigger run into minutes. Do not raise further without
// watching the failure rate on a real account.
export const OPS_CONCURRENCY = 3

/**
 * Batch size for ref persistence of ops that CANNOT orphan anything
 * (update / toggle / delete — the engine object already exists and its id
 * is already stored). Creates never wait for this batch: their id is
 * flushed and awaited immediately.
 */
export const REF_FLUSH_EVERY = 10

/**
 * Engine writes occasionally fail transiently (the Mongoose session error
 * above). Retry with a short backoff; duplicate-title failures are
 * permanent (retrying a half-applied create would just duplicate it).
 */
export async function withRetry<T>(task: () => Promise<T>): Promise<T> {
  let lastError: unknown
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
    try {
      return await task()
    } catch (cause) {
      lastError = cause
      const message = cause instanceof Error ? cause.message : String(cause)
      // Deterministic failures (duplicate title; the engine's null-deref
      // crash on a missing _id; missing triggers; 404s; a gone cluster; a
      // create whose echo carried no id — the document EXISTS, retrying
      // just duplicates it) — retrying cannot help.
      if (
        /already exists|cannot read propert|no longer exists|does not exist|returned no id/i.test(
          message,
        )
      ) {
        throw cause
      }
      if (cause instanceof ApiError && cause.status === 404) throw cause
    }
  }
  throw lastError
}

/** An op whose failure was already reported with a specific warning. */
export class HandledOpError extends Error {}
