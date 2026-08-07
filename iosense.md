# IOsense API tracking — CBM Trigger Management

Base URL: `https://connector.iosense.io/api` (dev: Vite proxy `/iosense-api`).
Headers on every call (via `frontend/src/services/iosense/api.ts`):
`Authorization` (verbatim, already `Bearer `-prefixed), `organisation: https://iosense.io`, `ngsw-bypass: true`. `Content-Type` only when a body is sent.

MCP server used this session: `iosense-sdk-beta` (staging was unreachable).

## functionIDs in use

| functionID | Endpoint | Called from | Purpose |
|---|---|---|---|
| `validateSSOToken` | `GET /retrieve-sso-token/{token}` | `frontend/src/auth/sso.ts` | Exchange one-time SSO token (from `?token=`) for a Bearer JWT at bootstrap. Single-use, ~60s TTL — exchanged exactly once (module-load URL capture + ref-guarded effect). |
| `findUserDevices` | `PUT /account/devices/{skip}/{limit}` | `frontend/src/services/devices.ts` (`findDevices`, `fetchDevicesByIds`), `frontend/src/services/assets.ts` (`fetchAssets`) | Used twice per load: (1) enumerate assets via `search.devID: ["FLVA_"]` + master `ST65_ASSET`; (2) fetch child devices by exact devID list (chunked **100** = page size, results filtered back to exact matches since search is partial-match OR). `skip` is a 1-based page number; devices array at `response.data.data`. **The list response inlines `properties[]`** (thresholds per sensor, asset "Filter 1" areas) — user-confirmed from live payloads 2026-08-06; the MCP spec's response table omits this field. This is the SOLE metadata source (mandatory to fill). |
| ~~`getDeviceSpecificMetadata`~~ | ~~`GET /account/ai-sdk/metaData/device/{devID}`~~ | **REMOVED** (2026-08-06) | Deleted from the app entirely — filling `properties[]` on devices is mandatory, and `findUserDevices` list responses inline them, so the per-device fetch (and its fallback) is gone. Threshold format (confirmed 2026-08-04): `properties[]` one entry per sensor, e.g. `{ propertyName: "Velocity", propertyValue: "Warning:4.5,Critical:11.2" }`. Tests fail loudly (counting 500-stub) if any code path ever calls it again. |
| *(custom — not in MCP registry)* `getChildrenDevices` | `GET /account/map/cimconAssetsMap/getChildrenDevices/{faclonAssetId}` | `frontend/src/services/assets.ts` (`fetchChildrenDevicesForAssets`) | Asset → child device linkage: `{ success, data: { faclonAssetId, devices: string[] } }`. One request per asset (concurrency 8). Spec provided by the user (2026-08-04). **A batch variant (all assets in one payload) is planned — user will provide the spec; only `fetchChildrenDevicesForAssets` changes when it lands.** |
| *(custom — not in MCP registry)* contacts | `GET /account/contact` | `frontend/src/services/contacts.ts` (`fetchContacts`) | Recipient picker for escalations: `{ success, data: [{ _id, name: {first,last}, emails: [..] }] }`. Contacts without an email are excluded; the first email is stored in escalation `recipients`. Spec provided by the user (2026-08-05). |
| `getUserConfigByType` | `GET /account/processFlow/byType/AISDK` | `frontend/src/services/alertConfig.ts` (`loadAlertConfig`) | Reads the AISDK user-config document; alert config lives under `config.cbmAlerts` (`{ version, devices: { [devID]: { [sensor]: { enabled, escalations: [{afterMinutes, recipients[]}], thresholdOverride?: {warning?, critical?}, lastModified?: {at} } } } }`). `thresholdOverride` (2026-08-07) = MANUAL limits entered in-app; effective limit = override ?? device-metadata `properties[]` value (the future breach engine must use the effective value). `lastModified` is stamped on every edit; the loader sanitizes unknown/legacy shapes. Other keys in the doc are preserved on write. |
| `addUserConfig` | `POST /account/userConfig` | `frontend/src/services/alertConfig.ts` (`saveAlertConfig`) | Creates the AISDK config document on first save (title "CBM Alert Management"). |
| `updateUserConfig` | `PUT /account/userConfig/{id}` | `frontend/src/services/alertConfig.ts` (`saveAlertConfig`) | Debounced (~800ms) persistence of Status toggles, escalation edits and Excel bulk applies. |

## Live-value sensor channels (for the upcoming alert evaluation)

Per user (2026-08-04), breach detection compares live values on these channels against the metadata limits above: Velocity `D35/D37/D131` · Acceleration `D39/D129/D137` · Noise `D136` · Temperature `D127`. Mapped in `frontend/src/config/cbm.ts` (`sensors.*.sensorIds`). Asset type is derived from device-name keywords: Motor → Electrical; Fan/Pump/Voith → Mechanical.

## Pending (next phases)

- Trigger write / creation endpoints — Phase 5; look up via `get_backend` when reached (do not guess).
- Alert delivery: user decided this app owns breach detection + email end to end → requires a backend worker (Phase 5); endpoint needs TBD.
- `CBM_CONFIG` placeholders in `frontend/src/config/cbm.ts` must be filled by the discovery procedure documented there, against one real device, once credentials are available.
