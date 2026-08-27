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

### escalationMatrix character whitelist — LIFTED 2026-08-27

The engine used to reject `escalationMatrix` title/message/description containing
anything outside `[A-Za-z0-9 .,_-]` with a bare "Invalid data" (top-level fields
were always exempt). The platform team lifted it, so the matrix now carries the
same rich copy as the top-level fields: `mm/s`, em-dashes, `(Warning)` /
`[devID]` in the title, and the `(devID/channel/severity)` marker.
`SANITIZE_MATRIX_TEXT` in `services/triggers.ts` is the one-line rollback if it
ever comes back.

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
