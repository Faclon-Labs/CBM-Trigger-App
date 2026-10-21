# IOsense API usage — CBM Trigger Management

Every request goes through the single wrapper in
`frontend/src/services/iosense/api.ts` (`api.get/post/put/delete`). The token is sent
verbatim in `Authorization` (the platform issues it already prefixed with `Bearer `) plus
an `organisation` header; base URL and organisation come from `.env`
(`VITE_IOSENSE_BASE_URL`, `VITE_IOSENSE_ORGANISATION`). Never call `fetch` directly.

## Auth

| What | Endpoint | Used by |
| --- | --- | --- |
| SSO token exchange (`?token=` one-time code → JWT) | `GET /iosense-api/retrieve-sso-token/{token}` | `src/auth/` |

## Inventory (read-only)

| functionID / purpose | Endpoint | Used by |
| --- | --- | --- |
| `findUserDevices` — CBM devices + inlined `properties` (limits, area) | `POST /account/devices/` | `services/devices.ts` |
| Asset → child device map | `GET /account/map/cimconAssetsMap/getChildrenDevices/{assetId}` | `services/assets.ts` |
| `getAllEventCategory` — ENMS categories resolved to `eventTags` | `GET /account/event` | `services/eventCategories.ts` |
| `createEventCategory` — missing categories auto-created at sync (name = "<Sensor> <Warning\|Critical>", warning `#D97008`, critical `#E34935`, icon `warning`/outlined/circle, `uid` = epoch ms) | `POST /account/event` | `services/eventCategories.ts` |
| `getLastDPsofDevicesAndSensorCalibrated` — last reading per device+sensor (trigger `scope`); chunked at 100 pairs | `POST /account/deviceData/getLastDPsofDevicesAndSensorProcessed` | `services/triggerSync.ts` |
| Account contacts (recipient picker + trigger `selectedContacts`) | `GET /account/contact` | `services/contacts.ts` |
| ↳ contacts carry `emails[]` AND `mobiles[]`; a contact with only a number is kept and keyed by `_id` (see delivery channel below) | | |
| Contact groups (merged into contacts so group-only members resolve) | `POST /account/groupContact/fetch` | `services/contactGroups.ts` |
| `getEventLogsByTimeRange` — fired alerts for the Analysis page; body `{startTime, endTime, timezone}`, response `data.{totalCount, data[]}` of `{_id, devID, message, eventTags[], createdOn, date, time, day, triggerDuration, isRead}`; paged `count` 500, 4 pages in flight; ONE request covers the window plus the previous window of equal length (comparisons). Unconfirmed live: date encoding and the max `count` — `PAGE_SIZE`/`parsePage` in `services/eventLog.ts` are the single edit point | `PUT /account/enms/eventLogger/{page}/{count}` | `services/eventLog.ts` |
| Mark alerts as read (acknowledge) — **endpoint not yet captured**; `ACK_ENDPOINT` in `services/eventLog.ts` is null and every acknowledge control stays hidden until it is filled | (unknown) | `services/eventLog.ts` |
| Analysis counts **incidents**, not log entries (2026-10-21): each escalation entry (`level` ≥ 1 from its escalation tag or `Esc{n}` title) folds into the latest earlier base entry with the same devID + sensor + severity (`buildIncidents` in `features/analysis/analytics.ts`); an incident is unread if any entry in its chain is. `triggerDuration` = time above the limit before firing (not time in alarm). No new endpoint | (derived from `getEventLogsByTimeRange`) | `features/analysis/analytics.ts` |
| Areas: read from the first asset "Filter N" property (1→2→3) with ≥2 distinct values — a single common name or empty filter is skipped; chosen once per load in `selectAreaFilterKey` | (asset list metadata) | `services/assets.ts` |

## Alert config persistence (configType `AISDK`, key `config.cbmAlerts`)

| functionID | Endpoint | Used by |
| --- | --- | --- |
| `getUserConfigByType` | `GET /account/processFlow/byType/AISDK` | `services/alertConfig.ts` |
| `addUserConfig` | `POST /account/userConfig` | `services/alertConfig.ts` |
| `updateUserConfig` | `PUT /account/userConfig/{docId}` | `services/alertConfig.ts` |

The AISDK document is shared with other apps — only `config.cbmAlerts` is rewritten, the
rest of the document is preserved.

**Size cap (observed live 2026-09-22):** `PUT /account/userConfig/{id}` answers
**413 Content Too Large** (plain text/html error page) when the body outgrows the
server's request limit — 415 devices × 4 sensors of manual limit overrides pushed the
AISDK doc past it and the save was silently lost. Manual limits therefore live in a
SECOND doc, `configType: AISDK_CBM_LIMITS` (`config.cbmLimits = {devID: {sensor:
{warning, critical}}}`), saved before the main PUT and only when changed; the app
merges the two on load. Same GET/POST/PUT endpoints, exact-configType match on read.
Anything else that scales per device × sensor must not go into the AISDK doc.
**Compression (added same day, after the MAIN doc hit 413 too** — pasting one
policy across 130+ devices): both blobs are now stored gzipped —
`config.cbmAlerts` / `config.cbmLimits` = `{ v: 1, gz: <base64 gzip of the
JSON> }`. A 415-device config is ~458 KB plain → ~10 KB packed. Plain objects
(pre-compression docs) still load; environments without `CompressionStream`
save plain. Decoding for tests lives in `tests/stub-routes.mjs` (`unpackBlob`,
node:zlib).

## Trigger engine (custom endpoints, cURL-proven — not in the MCP registry)

| Operation | Endpoint | Notes |
| --- | --- | --- |
| Create | `POST /account/notifexp` | Returns `data._id`. Body must NOT contain `state` or `escalationType` (strict validator → "Invalid data"). |
| Update (in place) | `PUT /account/notifexp` | Body is the FULL stored doc with edits applied; a lean body falls through to create-and-collide. `state` is ignored by PUT. |
| Read / toggle | `GET /account/notifexp/{id}` | **Non-idempotent**: FLIPS `state` and echoes the full doc. `setTriggerState` re-flips when needed. A deleted id answers 200 + `success:false`. |
| Delete | `DELETE /account/notifexp/{id}` | Already-deleted ids can answer 500 — verified with a GET before rethrowing. |

**Write concurrency:** the engine occasionally errors on concurrent writes to one
account (`MongooseError: Cannot set a document's session to a session that has
ended`) — transient, retried with backoff. Writes run **3 at a time**
(`OPS_CONCURRENCY` in `services/triggerSync.ts`): each create still awaits its
own ref-save (a closed tab can orphan at most the writes in flight), but that
save now overlaps other engine writes instead of serialising behind them. Raise
only while watching the failure rate on a real account.

### Trigger text character rules (title/message of base AND escalation)

The engine rejects certain characters in trigger TITLE and MESSAGE — on the
top-level fields and on every escalationMatrix entry — with a bare "Invalid
data". Known-rejected: the em dash `—` (U+2014), `/`, `²`, `°`. Parentheses
and brackets are accepted (titles like `Noise (Critical) [FLVM_A2205]` pass),
and the description field is lenient.

The practical consequence is the UNITS, since they appear in messages:

| unit | sent in text as |
| --- | --- |
| mm/s | mm-s |
| m/s² | m-s2 |
| °C | degC |
| dB | dB (unchanged) |

`engineUnitLabel()` + `sanitizeTriggerText()` in `services/triggers.ts` apply
this (em/en dash + `/` → `-`, `²` → `2`, `°` → ` deg `; unit map with a
generic fallback for unknown units). The full map matters beyond units:
**sensor DISPLAY NAMES can carry the characters** — live "Invalid data" on
FLVM_A2565 whose sensor is named `Vertical RMS Velocity (mm/s)`, composed
into title AND message. `deviceData[0].unit` keeps the real unit and the
DESCRIPTION keeps `/` (lenient field; `sanitizeDescriptionText` maps dashes
only, preserving the `(devID/channel/severity)` marker). Gated by the
`sanitizeTriggerText` setting (default on). Builder v17 re-syncs all.

### SMS template field limits (title and message ≤ 30 characters)

SMS alerts are delivered through a DLT template whose variables are capped at
**30 characters each**; the trigger `title` and `message` are those variables.
Email and SMS share the same fields (the document has no SMS-specific text), so
every title and message — the base and every `escalationMatrix` entry — is
composed within the budget (`SMS_FIELD_MAX` in `services/triggers.ts`):

| field | template | worst case | length |
| --- | --- | --- | --- |
| title | `{sensor} {Warn\|Crit} {devID} {channel}` | `Velocity Warn FLVM_A2205 D131` | 29 |
| message | `Above {limit} {unit} for {duration}` | `Above 100.5 degC for 1.5hr` | 26 |
| escalation title | `Esc{n} {sensor} {Warn\|Crit} {devID}` | `Esc1 Velocity Warn FLVM_A2205` | 29 |
| escalation message | `Above {limit} {unit} for {level duration}` | `Above 11.25 mm-s for 1.5hr` | 26 |

Sensor short names come from `CBM_CONFIG.sensors[*].smsLabel` (Velocity, Accel,
Noise, Temp), severities from `CBM_CONFIG.severity[*].smsLabel` (Warn, Crit).
The channel id is always part of the base title — devID + channel + severity is
the unique key, and the platform appends the device name to the email subject
itself — and is dropped from escalation titles to make room for `Esc{n}`.
Durations use the compact form (`30min`, `1.5hr`); limits are rounded to 6
significant digits in text only (`rightExp` keeps the exact number). The
description is not delivered by SMS or email and keeps the long form plus the
ownership marker, so adoption is unaffected; `parseManagedSlot` also still
recognises the pre-v18 title shape (`Velocity (Warning) [FLVM_A2205]`) on
description-less documents.

A title or message that still exceeds 30 characters (a devID longer than 11
characters) is sent as composed — truncating a title could collide with another
trigger's — and reported in the sync warnings as "… is N characters, over the
SMS limit of 30". Builder v18 re-syncs every live trigger to the new text.
Unverified live: whether the engine accepts identical escalation-entry titles
across sibling-channel documents of one device (`Esc1 Velocity Warn FLVM_A2205`
on both D35 and D131); the fallback is `Esc1 Vel Warn FLVM_A2205 D131`.

### Escalation timing = COUNT OF BASE REPEATS (product-confirmed 2026-08-31)

`escalationMatrix[].condition.occValue` is NOT datapoints in breach — the engine
counts how many times the BASE trigger has repeated:

| Base | Escalation | occValue sent |
| --- | --- | --- |
| 1 hr | 2 hr | 2 |
| 1 hr | 4 hr | 4 |
| 30 min | 2 hr | 4 |

`count = escalationMinutes / baseMinutes`, per severity, and it MUST be a whole
number — the field takes integers only, so a level that does not divide is
skipped with a warning rather than rounded. `condition.time`/`timeFormat` still
carry the level's own absolute duration. **Unverified live:** whether the engine
expects `time` to become the base period once occValue is a repeat count.

The TOP-LEVEL `occValue` is unchanged: base duration ÷ poll rate.

Both the count and the base occurrence are derived at PAYLOAD-BUILD time
(`services/triggers.ts`), never read from the stored config — otherwise a
poll-rate or base change would not reach already-loaded policies.

### Settings (services/appSettings.ts) — no UI yet

`escalationTiming` ('baseRepeats' default | 'pollOccurrences' = the original
duration ÷ poll method, retained) and `pollIntervalSeconds` (10 default, 30
supported). A gear beside Bulk Upload will expose both later; today they are
code-level with a DEV-only `window.__cbmSettings` handle for tests (stripped
from production builds). `settingsFingerprint()` is folded into the sync hash so
flipping either re-syncs every trigger.

### Delivery channel (mail vs SMS) — there is NO channel field

The payload has no `channel` / `medium` / `notificationType` anywhere. The engine
delivers to **whatever address books it finds** on each `selectedContacts` entry,
and the platform UI shows one tick per address present. Confirmed 2026-08-27: a
trigger created by this app showed BOTH the phone number and the email
pre-selected, because `toTriggerContact` used to forward `emails`, `mobiles`,
`whatsapp` and `calls` verbatim.

The app therefore expresses channel by **pruning those arrays** before sending
(`toTriggerContact` in `services/triggers.ts`):

| Chosen channel | `emails` | `mobiles` | `whatsapp` / `calls` |
| --- | --- | --- | --- |
| mail | kept | `[]` | `[]` |
| sms | `[]` | kept | `[]` |
| both | kept | kept | `[]` |

`whatsapp`/`calls` are always emptied — they are not selectable in this app, so
forwarding them would add channels nobody chose. The choice is stored per
recipient on the ENTRY (`cbmAlerts.devices[devID][sensor].channels`), not per
slot, so the base trigger and every `escalationMatrix` entry always agree.

### Escalation entries carry their own ENMS category

Every `escalationMatrix[]` entry sends `eventTags: [<sensor-severity id>, <"1st|2nd|3rd Escalation" id>]`
so a fired escalation is identifiable in the event log (level 4+ carries the sensor tag only).
The escalation categories are auto-created at sync like the sensor ones (`ensureEventCategories`,
colour `#2563EB`), only for the levels present in configured policies. Their ids are folded into
the per-level tuple of `slotHash`, so adding them re-synced only policies with escalations (no
builder version bump). The Analysis page classifies events through `buildEventTagIndex` in
`services/eventLog.ts`; escalation events written before this change have no escalation tag and
are recognised from the "Esc{n}" message prefix instead.

### Severity scope (warning vs critical) — expressed by recipient membership

The engine has no per-recipient severity field either: the app already creates
ONE trigger per device × sensor × channel × severity, so scoping a recipient is
done by **leaving them off the other severity's trigger**. Stored per recipient
on the ENTRY (`cbmAlerts.devices[devID][sensor].severities`, values `warning` |
`critical`, absent = both), policy-scoped and locked outside the owning slot
exactly like `channels`. Filtering happens at payload build (base
`selectedContacts` AND every `escalationMatrix` entry) and in the sync hash, so
a scope flip alone re-syncs. A severity whose base has **zero in-scope
recipients is not desired**: no trigger is created for it, and an existing one
is deleted on the next sync — that is intentional, not a warning. Excel column
`Recipient Severities` (`vijay@x.io=critical; …`, blank = both) round-trips it.

### Trigger references are a CACHE rebuilt from the engine (2026-09-24)

Every created id is stored in `config.cbmAlerts.triggers` (`devID → sensor → channel →
severity → {id, hash, state}`), but that map is no longer the only source of truth. 432
live orphans ("already exists on the platform but this app holds no reference") traced
to three structural causes: (1) a failed config save was silently swallowed, so creates
kept going while their ids were never stored — the 413 period turned one run into
hundreds of orphans; (2) the config is a whole-document last-writer-wins PUT (a second
tab/user wipes the other's refs); (3) "no list endpoint" was ASSUMED, never probed.

| Operation | Endpoint | Notes |
| --- | --- | --- |
| List | `GET /account/notifexp` (bare) | **Probe — not yet confirmed live.** `listTriggers()` in `services/triggers.ts` is the single edit point once the platform trigger page's own request is captured (URL/method/pagination). Accepts `data: Doc[]` or `{data, totalCount}`; 404/400/405/`success:false` = no usable list (app falls back to stored refs only). |

Adoption (`reconcileRefs` in `services/triggerSync.ts`): every managed document carries
`Auto-managed by CBM Trigger Management (devID/channel/severity)` in its description
(builders 15–16 wrote `devID-channel-severity` — both forms parse; a description-less doc
is accepted only with the app's exact title shape AND the `hidden` tag). At load (read-only,
memory only, 60 s cache) and before any run that would create, the list is matched to slots
with a policy: a missing ref is adopted with `hash: ''` (forces one in-place update), surplus
managed docs for a slot are purged, docs for slots WITHOUT a policy are reported and left
untouched (adopting would make the next run delete a live alert whose policy may have been
lost to cause 2). Refs are never cleared from the list — a gone document is still handled
per op via TRIGGER_GONE. A duplicate-title collision mid-run re-lists once and adopts.

Durability: `applyTriggerRefs` now REJECTS when the save cannot land (3 attempts; 413/401/
403 fail immediately). A create waits for that; on rejection the run HALTS — every queued
op returns untouched, header shows "Sync paused — references not saved", one row explains
the cause. With write concurrency 3 at most three creates can land unrecorded, and those are
re-adoptable from the list. Multi-tab/user overwrite of `devices` (policies) remains a known
gap — the fix is an optimistic-concurrency check on the doc before PUT, not a field merge.

### Payload rules worth remembering (`services/triggers.ts`)

- `occValue` is DERIVED from the breach duration at the 10s poll rate — never user-typed.
- `nType`: `borderCross` = alert once, `alwaysAlert` = alert while breached. Only
  `borderCross` is cURL-proven from this app; the mapping lives in the `N_TYPE` constant.
- A slot may be split per severity, so the warning and critical triggers of one device can
  carry different `occValue` (and `nType`).
- `escalationMatrix[].title/message` follow the same character rules and SMS budget as
  the top-level fields (`sanitizeTriggerText`, `SMS_FIELD_MAX`).
- `TRIGGER_BUILDER_VERSION` is part of the config hash — bump it only when the payload
  mapping changes for existing triggers, since it forces a re-sync of every tracked slot.
