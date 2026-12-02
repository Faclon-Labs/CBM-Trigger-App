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

## Alert config persistence (own documents; the shared `AISDK` doc is READ-ONLY legacy)

| functionID | Endpoint | Used by |
| --- | --- | --- |
| `getUserConfigByType` | `GET /account/processFlow/byType/{configType}` | `services/alertConfig.ts`, `services/clusterConfig.ts` |
| `addUserConfig` | `POST /account/userConfig` | both |
| `updateUserConfig` | `PUT /account/userConfig/{docId}` | both |

Documents (exact `configType` match on read; all blobs gzipped `{v:1, gz}`):
`AISDK_CBM_ALERTS` (`config.cbmAlerts` — policies + device trigger refs),
`AISDK_CBM_LIMITS` (`config.cbmLimits` — manual overrides), and
`AISDK_CBM_CLUSTERS` (`config.cbmClusters` — cluster policies + platform refs,
2026-12-01; policy-shaped, so it stays far from the 413 cliff). The shared `AISDK`
document is only ever read once as the migration source and never written.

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

### Settings — the gear beside Bulk Upload (2026-12-02)

Persisted in their own doc `AISDK_CBM_SETTINGS` (`config.cbmSettings`, gzipped,
same pattern as the clusters doc; `services/uiSettings.ts` + `useUiSettings`).
Fields: `assetTypeEnabled` (OFF hides the Electrical/Mechanical dimension
app-wide — table column, filters, Analysis chart/column/export, and the cluster
GROUP KEY, whose type slot becomes the literal 'All'), `areaFilterKeys`
(ordered "Filter N" keys composed into the Area label, space-joined cross-join;
[] = the original auto single-key pick), plus the engine-facing values
`escalationTiming` ('baseRepeats' default | 'pollOccurrences'),
`pollIntervalSeconds` (10 default, 30 supported) and `sanitizeTriggerText`.
The engine values hydrate `appSettings.ts` on load BEFORE any sync —
`settingsFingerprint()` is folded into every trigger hash, so triggerSync gates
pending detection on `notifyUiSettingsLoaded()` exactly like the config gates.
`window.__cbmSettings` (DEV-only) remains for tests.

**Grouping changes migrate clusters:** `assetTypeEnabled` and `areaFilterKeys`
are inside the cluster group key, so the Settings save (after an explicit
confirm listing the count) moves each configured policy to the new group
holding its members (`migrateClusterEntries`); merges keep the alphabetically
first policy; refs are never renamed — the sync tears the old platform objects
down (policy-removed path) and creates fresh ones. Landing view is automatic:
the app opens on the Cluster view whenever cluster policies exist.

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

## Cluster triggers (load-entities-gen + loadentitynotifexp) — added 2026-12-01

One alert definition per **cluster × severity** instead of one engine trigger per
device × channel × severity. Clusters in the app are AUTO-FORMED (one per unique
`Area|AssetType|Sensor|warn/crit` group, the grouped view's key); configuring a
cluster row lazily creates the real platform objects on the next sync. The engine
still evaluates one hidden fan-out `NotifExp` per device+sensor pair internally
(quota is consumed per pair) — what shrinks is the account's visible definition
list and this app's sync surface: ~6 docs/device → 2 docs/cluster.

Contracts from the IOsense MCP request specs (server source), **not yet
cURL-proven from this app** — the probe below is the first-run checklist. Errors
commonly arrive HTTP 200 `{success:false, errors:[…]}` — always check `success`.

| Operation | Endpoint | Notes |
| --- | --- | --- |
| Create cluster | `POST /account/load-entities-gen` | `{name, unit, devConfigs:[{device:<UserDevice _id>, devType:<devTypeID>, sensor:<channel>, percentage:100, isProductionDevice:false}], tags:['cbm-trigger-app']}`. Name unique per account ("Cluster with name X already exists"); empty devConfigs → "Please fill all fields". `devConfigs[].device` is the UserDevice Mongo `_id` — present on findUserDevices rows (`RawDevice._id`, confirmed via MCP 2026-12-01) |
| Update cluster | `PUT /account/load-entities-gen` | FULL replacement (`_id` + `name` required; `devConfigs`/`tags` replaced whole). Server re-syncs linked cluster alerts; `"Missing quota"` when members grow; `"Load Entity does not exist."` → app clears the whole key ref and recreates next pass |
| List clusters | `PUT /account/load-entities-gen/{page}/{limit}` | 1-based page; body `{search:{tags:['cbm-trigger-app']}, projection, deviceProjection}`; `devConfigs[].device` populated. Used for adoption by exact name |
| Delete cluster | `DELETE /account/load-entities-gen/{_id}` | Cascades the cluster's alerts + fan-out; "No such cluster found" = done |
| Create cluster alert | `POST /account/loadentitynotifexp` | notifexp-shaped body WITHOUT `devID/deviceData/leftExp/scope/customShow/state/oldClusterTriggerID`, plus `loadEntityID`; **`rightExp` is a STRING**. Fans out per pair; quota text: "Insufficient quota. You need atleast N more…". Response `data.{_id, state}` |
| Update cluster alert | `PUT /account/loadentitynotifexp` | FULL doc incl `_id` — the server **deletes and recreates under the same id**, so the app re-applies the desired state afterwards (echoed state used when present, else assumed reset to 'on') |
| Toggle cluster alert | `GET /account/loadentitynotifexp/{id}` | **GET FLIPS state and echoes `{success}` ONLY** (no state!). `setClusterAlertState` therefore flips only when the KNOWN state (engine list / create / update echo / stored ref) differs from the desired one. Gone → "this trigger doesnot exist!" |
| Delete cluster alert | `DELETE /account/loadentitynotifexp/{id}` | Gone → "No such trigger Exists!" at 200 = done |
| List (merged) | `GET /account/notifexp` | Returns device `NotifExp` AND cluster `LoadEntityNotifExp` docs (the latter carry `loadEntityID` + `state`); hidden fan-out docs (with `loadEntityNotifExpID`) are EXCLUDED. `parseManagedSlot` skips any doc with `loadEntityID`; `parseManagedClusterSlot` owns them |

### App rules (`services/clusterConfig.ts`, `clusters.ts`, `clusterTriggers.ts`, `clusterSync.ts`)

- **Derived identity:** membership is NEVER persisted — recomputed from rows ×
  effective limits each pass (`groupDevices`, the one place the key/name are
  spelled; the Cluster tab builds on the same buckets). A device whose limit or
  area changes MIGRATES groups; a stored key with no matching group is
  "orphaned": platform cluster deleted (cascades alerts), policy entry kept and
  flagged in the UI until deleted or the group reappears.
- **Naming/ownership:** platform cluster `CBM {group name}` + tag
  `cbm-trigger-app` (adoption by exact name among tagged clusters, `membersHash:
  ''` → one aligning PUT). **The description MARKER alone proves ownership of an
  alert doc** — live `GET /account/notifexp` responses do not always inline
  `loadEntityID` on cluster documents (seen 2026-12-01 as unrecoverable
  duplicate-title collisions), so adoption must never require it; only
  `loadEntityNotifExpID` (a fan-out copy) disqualifies a doc. A duplicate-title
  rejection on an alert CREATE re-lists once and adopts in place (marker slug
  first, exact title+marker as fallback for docs written under an older key
  spelling); an adopted alert ref may exist before its cluster id is known and
  must survive ref merges. **Silent create echo (live 2026-12-01):** the create
  can answer `success:true` with no `_id` in `data` — the document IS created.
  The app parses `data`, `data.data`, array heads AND does a bounded deep scan
  (`{$oid}` wrappers included) for the id; when none is found it treats the
  error as DETERMINISTIC (never retried — each retry made another live
  document), adopts the just-created doc from a FRESH list, and — because the
  new doc can LAG the list read (live 2026-12-02, SBU2 Temperature) — takes a
  second look after 1.5 s before reporting "nothing adoptable". The raw echo is
  console.warn'd verbatim so the next envelope drift is diagnosable.
  Only an unsaved reference may pause the run ("references not saved"); any
  engine refusal fails that one op and the run continues. **Invisible title
  debris (live 2026-12-02):** a duplicate-title rejection can point at a doc
  NOBODY can see — an orphaned fan-out child (`loadEntityNotifExpID` set) left
  by a failed cascade holds its parent's unique TITLE while being excluded
  from `GET /account/notifexp` AND from the platform's trigger page ("the
  trigger does not exist" yet "already exists"). `GET /account/getTriggers`
  (bare array, unfiltered — fan-out children and loadEntityID docs included)
  is the only surface that shows them (and it is createdBy-scoped); when
  adoption finds nothing listed,
  the sweep deletes exact-title docs WEARING OUR MARKER there (notifexp
  DELETE for children, loadentitynotifexp DELETE for stray definitions) and
  retries the create once. A foreign title still gets the manual-cleanup
  message — the sweep never touches a document without the marker. **Scope
  gap + final escape hatch (live JSW 2026-12-02):** `getTriggers` is scoped to
  `createdBy = the calling user`, so debris created by ANOTHER user (or held
  in a collection no listing exposes) still collides while being unfindable.
  When the sweep removes nothing, the alert is created under a STICKY title
  variant (`{title}-2`, then -3/-4), persisted per severity in
  `refs[key].alertTitles` so every later PUT reuses it — identity lives in
  the description marker, never the title. Exhausting the variants reports
  "contact the platform team to clear it". Alert description marker:
  `Auto-managed by CBM Trigger Management (cluster/{djb2(key)}/{sensor}/{severity})`.
  Alert title `{Sensor} {Warn|Crit} {shortName}` — `shortName` ≤ 11 chars, stored
  per entry ("Esc9 Velocity Warn " (19) + 11 = 30 = SMS cap).
- **Order within a sync:** cluster phase FIRST (ensure platform cluster → await
  ref save → alerts, each create awaiting its ref save; halt rules identical to
  device creates), then the device diff with a fresh **release gate**: a member
  device's old per-device trigger is deleted only once the cluster alert for its
  severity EXISTS (or the cluster intentionally skips that severity) — a failed
  cluster create (e.g. quota) keeps the device triggers alive and surfaces per
  row (`TriggerSyncState.clusterIssues`).
- **Hashing:** `clusterAlertHash` = builder version + settings + key + severity +
  limit + shortName + `policyFingerprint` (shared with device `slotHash`) +
  category + timezone. The platform cluster id is deliberately NOT hashed (a
  recreated cluster clears the whole key ref, alerts included). Membership drift
  within a surviving key → `membersHashOf(name, unit, devConfigs)` mismatch → one
  full-replacement PUT. `CLUSTER_BUILDER_VERSION` (clusterTriggers.ts) bumps on
  payload-mapping changes.
- **Cluster wins in the UI:** member rows in the Device tab show the cluster
  badge, their policy cells lock, and filters/KPIs/drawer read the cluster's
  policy (`getEffectiveEntry`); thresholds stay editable (they are device-owned —
  changing one moves the device to another group). Bulk/paste/import skip
  members with a toast.

### Live probe checklist (run before trusting the cluster path on a new account)

Capture each request/response verbatim here. `$TOKEN` = the session bearer
(sent verbatim, already "Bearer "-prefixed), `$BASE` = the platform API base
(the app's `VITE_IOSENSE_BASE_URL` upstream, e.g. `https://<host>/api`).

1. `_id` on device rows (read-only — ALREADY CONFIRMED via MCP 2026-12-01 on a
   live account: UserDevice records carry `_id`).
2. `curl -X POST "$BASE/account/load-entities-gen" -H "Authorization: $TOKEN" -H 'Content-Type: application/json' -d '{"name":"CBM Probe Velocity","unit":"mm/s","tags":["cbm-trigger-app"],"devConfigs":[{"device":"<_id>","devType":"<devTypeID>","sensor":"D35","percentage":100,"isProductionDevice":false}]}'` → id; repeat to capture the dup-name text.
3. Create one alert (body per `buildClusterAlertPayload`, rightExp as string) →
   `_id`/`state`; check the platform trigger page shows ONE definition.
4. `GET /account/notifexp` → the alert appears with `loadEntityID` + `state`;
   fan-out docs absent; note the fan-out docs' titles on the platform page.
5. Toggle `GET /account/loadentitynotifexp/{id}` twice → `{success:true}` only.
6. PUT the full doc while state 'off' → is the echoed/stored state preserved or
   reset? (The app assumes reset and re-applies — confirm.)
7. PUT the cluster with a second device of a DIFFERENT devTypeID → accepted?
8. `DELETE /account/loadentitynotifexp/{id}` twice → second = "No such trigger
   Exists!". `DELETE /account/load-entities-gen/{id}` → cascade confirmed.
9. Escalation `condition.occValue` semantics (baseRepeats) on cluster alerts —
   UNVERIFIED; the app sends the same mapping as device triggers.
10. Delete every probe object when done.
