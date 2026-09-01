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
| `getLastDPsofDevicesAndSensorCalibrated` — last reading per device+sensor (trigger `scope`); chunked at 100 pairs | `POST /account/deviceData/getLastDPsofDevicesAndSensorProcessed` | `services/triggerSync.ts` |
| Account contacts (recipient picker + trigger `selectedContacts`) | `GET /account/contact` | `services/contacts.ts` |
| ↳ contacts carry `emails[]` AND `mobiles[]`; a contact with only a number is kept and keyed by `_id` (see delivery channel below) | | |
| Contact groups (merged into contacts so group-only members resolve) | `POST /account/groupContact/fetch` | `services/contactGroups.ts` |

## Alert config persistence (configType `AISDK`, key `config.cbmAlerts`)

| functionID | Endpoint | Used by |
| --- | --- | --- |
| `getUserConfigByType` | `GET /account/processFlow/byType/AISDK` | `services/alertConfig.ts` |
| `addUserConfig` | `POST /account/userConfig` | `services/alertConfig.ts` |
| `updateUserConfig` | `PUT /account/userConfig/{docId}` | `services/alertConfig.ts` |

The AISDK document is shared with other apps — only `config.cbmAlerts` is rewritten, the
rest of the document is preserved.

## Trigger engine (custom endpoints, cURL-proven — not in the MCP registry)

| Operation | Endpoint | Notes |
| --- | --- | --- |
| Create | `POST /account/notifexp` | Returns `data._id`. Body must NOT contain `state` or `escalationType` (strict validator → "Invalid data"). |
| Update (in place) | `PUT /account/notifexp` | Body is the FULL stored doc with edits applied; a lean body falls through to create-and-collide. `state` is ignored by PUT. |
| Read / toggle | `GET /account/notifexp/{id}` | **Non-idempotent**: FLIPS `state` and echoes the full doc. `setTriggerState` re-flips when needed. A deleted id answers 200 + `success:false`. |
| Delete | `DELETE /account/notifexp/{id}` | Already-deleted ids can answer 500 — verified with a GET before rethrowing. |

### escalationMatrix strings reject the EM DASH — and only that (bisected 2026-08-31)

The engine refuses `escalationMatrix` title/message/description containing the
non-ASCII em dash `—` (U+2014) with a bare "Invalid data". **Parens, brackets,
`/` and `:` are all accepted** — the user bisected this character by character
on the platform's own trigger page. Top-level fields accept everything.

History, because it was misread twice: the 2026-08-18 cURL probes
over-generalised the rejection into a full `[A-Za-z0-9 .,_-]` whitelist; on
2026-08-27 it was believed lifted and sanitization was switched off; on
2026-08-31 escalation creates failed again, a working platform-UI payload was
diffed against the app's, and the bisect isolated the dash. Only policies WITH
an escalation failed — matrix-less triggers synced fine, which made it look
sensor-specific (D136).

Now the `sanitizeMatrixText` SETTING (`services/appSettings.ts`), default ON,
maps `—`/`–` → `-` and nothing else. So the matrix keeps `Noise (Critical)
[FLVM_A2205] 1st Escalation` and `mm/s`; only the dash becomes a hyphen.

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

There is **no list endpoint**: every created id is stored in `config.cbmAlerts.triggers`
(`devID → sensor → channel → severity → {id, hash, state}`) and persisted immediately
after each create, so an interrupted run can strand at most one trigger.

### Payload rules worth remembering (`services/triggers.ts`)

- `occValue` is DERIVED from the breach duration at the 10s poll rate — never user-typed.
- `nType`: `borderCross` = alert once, `alwaysAlert` = alert while breached. Only
  `borderCross` is cURL-proven from this app; the mapping lives in the `N_TYPE` constant.
- A slot may be split per severity, so the warning and critical triggers of one device can
  carry different `occValue` (and `nType`).
- `escalationMatrix[].title/message/description` must match the engine's character
  whitelist (letters, digits, space, `-`, `.`, `,`, `_`); `sanitizeMatrixText` enforces it.
- `TRIGGER_BUILDER_VERSION` is part of the config hash — bump it only when the payload
  mapping changes for existing triggers, since it forces a re-sync of every tracked slot.
