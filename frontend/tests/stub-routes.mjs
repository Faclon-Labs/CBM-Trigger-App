import { gunzipSync } from 'node:zlib'
/**
 * Shared Playwright route stubs for interaction tests: a 2-asset / 4-device
 * account with areas, thresholds, contacts and an optional saved alert
 * config. Import from tmp-*.mjs scripts.
 */
export const MOCK_JWT = 'Bearer mock-jwt-for-tests'

/**
 * Engine-side trigger store. Created per stubPlatform() call by default;
 * pass the SAME object to several pages when a test needs one platform
 * account to survive a tab close (e.g. resumed-sync checks).
 */
export function createEngine() {
  return {
    /** id → title (duplicate-title simulation). */
    liveTitles: new Map(),
    /** id → 'on' | 'off' (the GET endpoint FLIPS it, like live). */
    liveStates: new Map(),
    /** id → full stored doc (the GET echo / full-doc PUT contract). */
    liveDocs: new Map(),
    nextTriggerId: 0,
    /** Platform clusters (load-entities-gen): id → {_id, name, unit, tags, devConfigs}. */
    clusters: new Map(),
    /** Cluster alerts (loadentitynotifexp): id → full doc (state included). */
    clusterAlerts: new Map(),
    /** alert id → hidden fan-out doc count (devConfigs at write time). */
    fanOut: new Map(),
    /** alert id → remaining merged-list reads that must NOT show it. */
    alertListLag: new Map(),
    /** Seedable ORPHANED fan-out documents: invisible on the merged list
     *  and the platform page, but holding their parent's unique TITLE —
     *  the "trigger does not exist yet already exists" state (2026-12-02).
     *  Listed only by GET /account/getTriggers; removable by notifexp
     *  DELETE. */
    orphanFanOuts: new Map(),
    nextClusterId: 0,
    nextClusterAlertId: 0,
  }
}

/** Thresholds / areas come INLINED in list responses (like the real platform). */
export const DEVICE_PROPERTIES = [
  { propertyName: 'Velocity', propertyValue: 'Warning:4.5,Critical:11.2' },
  { propertyName: 'Acceleration', propertyValue: 'Warning:9.8,Critical:19.6' },
  { propertyName: 'Noise', propertyValue: 'Warning:90,Critical:120' },
  { propertyName: 'Temperature', propertyValue: 'Warning:70,Critical:80' },
]

/* One "Filter 1" entry = one area (names may contain commas), so a
   multi-area asset repeats the key. */
export const ASSET_PROPERTIES = [
  { propertyName: 'Filter 1', propertyValue: 'Boiler' },
  { propertyName: 'Filter 1', propertyValue: 'Press Shop' },
  { propertyName: 'Filter 1', propertyValue: 'CCPH' },
  // Alternative area sources — read only when Settings picks that key.
  { propertyName: 'Filter 2', propertyValue: 'Zone North' },
  { propertyName: 'Filter 2', propertyValue: 'Zone South' },
  { propertyName: 'Filter 3', propertyValue: 'Plant X' },
]

export const makeDevice = (devID, devName, properties = DEVICE_PROPERTIES) =>
  device(devID, devName, properties)

/** Category ids the app resolves for each sensor/severity and escalation level. */
const EVENT_TAG_IDS = {
  velocity: { warning: 'ev1', critical: 'ev2' },
  acceleration: { warning: 'ev3', critical: 'ev4' },
  noise: { warning: 'ev5', critical: 'ev6' },
  temperature: { warning: 'ev7', critical: 'ev8' },
}
const ESCALATION_TAG_IDS = ['ev9', 'ev10', 'ev11']

let seededEvents = 0
/**
 * One ENMS event-log entry as the platform returns it. `level` > 0 adds the
 * escalation tag; `tags` overrides the tag list entirely (foreign events).
 */
export function makeEvent({ id, devID, sensor = 'velocity', severity = 'warning', level = 0, at, isRead = 'yes', message, tags, durationMs = 60_000 }) {
  const eventTags = tags ?? [EVENT_TAG_IDS[sensor][severity], ...(level > 0 ? [ESCALATION_TAG_IDS[level - 1]] : [])]
  const created = new Date(at)
  return {
    _id: id ?? `evt-${++seededEvents}`,
    devID,
    message: message ?? `${sensor} ${severity}${level > 0 ? ` esc ${level}` : ''} on ${devID}`,
    eventTags,
    createdOn: created.toISOString(),
    day: created.toUTCString().slice(0, 3),
    date: created.toISOString().slice(0, 10),
    time: created.toISOString().slice(11, 19),
    triggerDuration: durationMs,
    isRead,
  }
}

const device = (devID, devName, properties = DEVICE_PROPERTIES) => ({
  // UserDevice Mongo ObjectId — findUserDevices rows carry it; clusters
  // reference devices by it (services/clusters.ts desiredDevConfigs).
  _id: `oid-${devID}`,
  devID,
  devName,
  devTypeID: 'CBM',
  devTypeName: 'CBM Sensor',
  tags: [],
  sensors: [
    { sensorId: 'D1', sensorName: 'X-Axis Acceleration Kurtosis' },
    { sensorId: 'D35', sensorName: 'Velocity' },
    { sensorId: 'D39', sensorName: 'Acceleration' },
  ],
  params: {},
  unitSelected: {},
  ...(properties ? { properties } : {}),
})

const listResponse = (devices) => ({
  success: true,
  data: { totalCount: devices.length, order: 'default', sort: 'AtoZ', data: devices },
})

export const ASSETS = [
  device('ST65_ASSET', 'ST-65 Vibration Asset', ASSET_PROPERTIES),
  device('FLVA_A1106', 'Asset A1106', ASSET_PROPERTIES),
]

export const CHILDREN = [
  device('FLVM_A1810', 'Cooling Fan A1810'),
  device('FLVM_A1811', 'Drive Motor A1811'),
  device('FLVM_A1812', 'Feed Pump A1812'),
  device('FLVM_A1813', 'CCPH Press Motor NDE'),
]

const mobile = (number) => [{ _id: `m-${number}`, number, e164Number: number }]

/**
 * Channel coverage: c1 is mail-only (no number → no SMS icon), c2 has both,
 * c4 is SMS-only (no email → keys by contact id, SMS pre-selected).
 */
export const CONTACTS = [
  { _id: 'c1', name: { first: 'Devi lal', last: 'gadri' }, emails: ['devi@iosense.io'] },
  {
    _id: 'c2',
    name: { first: 'Vijay', last: 'Chintala' },
    emails: ['vijay@iosense.io'],
    mobiles: mobile('+919876500002'),
  },
  { _id: 'c3', name: { first: 'Rahul', last: 'Sharma' }, emails: ['rahul@iosense.io'] },
  { _id: 'c4', name: { first: 'Sandeep', last: 'Rao' }, mobiles: mobile('+919876500004') },
]

/** Default contact groups; c9 exists ONLY in a group (merge-resolution). */
export const CONTACT_GROUPS = [
  {
    _id: 'g1',
    title: 'Group A',
    star: false,
    contacts: [
      { _id: 'c1', name: { first: 'Devi lal', last: 'gadri' }, emails: ['devi@iosense.io'], mobiles: [] },
      { _id: 'c9', name: { first: 'Gopesh', last: 'Vijay' }, emails: ['gopesh@iosense.io'], mobiles: [] },
    ],
  },
  {
    _id: 'g2',
    title: 'Group B',
    star: false,
    contacts: [
      { _id: 'c3', name: { first: 'Rahul', last: 'Sharma' }, emails: ['rahul@iosense.io'], mobiles: [] },
    ],
  },
]

function devicesResponseFor(request, children, assets) {
  const search = request.postDataJSON()?.search?.devID ?? []
  const wantsAssets = search.some((s) => s.includes('FLVA_') || s.includes('ST65_ASSET'))
  if (wantsAssets && !search.some((s) => s.startsWith('FLVM_'))) {
    return listResponse(assets)
  }
  // Partial-match OR on the requested ids, like the real platform — chunked
  // requests must not receive the whole account's devices back.
  const matched = children.filter((d) => search.some((s) => d.devID.includes(s)))
  return listResponse(search.length > 0 ? matched : children)
}

/**
 * ENMS event categories the app resolves at runtime. The acceleration pair
 * deliberately uses the DOUBLE-c spelling here (differs from CBM_CONFIG's
 * single-c "Aceleration") — resolution must match via alias spellings.
 */
export const EVENT_CATEGORIES = [
  { _id: 'ev1', name: 'Velocity Warning' },
  { _id: 'ev2', name: 'Velocity Critical' },
  { _id: 'ev3', name: 'Acceleration Warning' },
  { _id: 'ev4', name: 'Acceleration Critical' },
  { _id: 'ev5', name: 'Noise Warning' },
  { _id: 'ev6', name: 'Noise Critical' },
  { _id: 'ev7', name: 'Temperature Warning' },
  { _id: 'ev8', name: 'Temperature Critical' },
  { _id: 'ev9', name: '1st Escalation' },
  { _id: 'ev10', name: '2nd Escalation' },
  { _id: 'ev11', name: '3rd Escalation' },
]

/**
 * Install all platform stubs on a page. Returns request counters.
 * options.alertConfig     — cbmAlerts payload returned by processFlow/byType.
 * options.onSave          — called with the PUT/POST userConfig body.
 * options.onTriggerWrite  — called with {method, id?, body?} per notifexp call.
 * options.notifexpDelayMs — artificial latency per notifexp call; combined
 *                           with counters.notifexpMaxInFlight it lets tests
 *                           assert strictly serial engine writes.
 * options.enforceUniqueTitles — reject POSTs whose title matches a live
 *                           trigger (mimics the engine's duplicate-title
 *                           rule at account scope).
 * options.extraChildren   — additional child devices (e.g. CHILD_WITHOUT_PROPERTIES).
 * options.engine          — SHARED engine store (createEngine()); pass the
 *                           same object to two pages to simulate one
 *                           platform account across a tab close/reopen.
 */
// Server-populated fields a stored doc carries (a PUT body missing them
// falls through to create-and-collide, like live).
const serverFields = (id, body) => ({
  devTypeID: 'ST65_VIBRATION_SENSOR',
  orgHostName: 'iosense.io',
  orgName: 'Faclon Labs',
  added_by: 'user-1',
  thresFactor: 0.98,
  skipFlag: false,
  flag: 0,
  triggerCount: 0,
  UTCintervals: [],
  processedConditonParams: { m: 1, c: 0, min: 0, max: 20 },
  devName: `dev ${body?.devID ?? id}`,
  targetType: 'fixed',
  mappedToWidget: false,
  escalationType: 'occurrenceWithTill',
  __v: 0,
})

let seededOrphans = 0
/** Sensor short label per channel, as the app composes SMS-safe titles. */
const SMS_SENSOR_LABEL = {
  D35: 'Velocity', D37: 'Velocity', D131: 'Velocity',
  D39: 'Accel', D129: 'Accel', D137: 'Accel',
  D136: 'Noise', D127: 'Temp',
}
/**
 * Put an app-shaped trigger on the engine that the app holds NO reference
 * to (an orphan). `marker: 'hyphen'` writes the builder-15/16 slot form
 * ("devID-D35-warning"); `description: ''` makes a description-less doc;
 * `shape: 'legacy'` writes the pre-v18 title/message ("Velocity (Warning)
 * [devID]") instead of the SMS-safe "Velocity Warn devID D35".
 */
export function seedManagedTrigger(
  engine,
  {
    devID,
    channel = 'D35',
    severity = 'warning',
    sensorName = 'Velocity',
    state = 'on',
    marker = 'slash',
    shape = 'compact',
    title,
    description,
    id,
  },
) {
  const sev = severity === 'critical' ? 'Critical' : 'Warning'
  const sevShort = severity === 'critical' ? 'Crit' : 'Warn'
  const docId = id ?? `trg-orphan-${++seededOrphans}`
  const slot = marker === 'hyphen' ? `${devID}-${channel}-${severity}` : `${devID}/${channel}/${severity}`
  const compactTitle = `${SMS_SENSOR_LABEL[channel] ?? 'Velocity'} ${sevShort} ${devID} ${channel}`
  const body = {
    deviceData: [{ sensorId: channel, sensorName, unit: 'mm/s' }],
    devID,
    title: title ?? (shape === 'legacy' ? `${sensorName} (${sev}) [${devID}]` : compactTitle),
    customShow: `1*${devID}_${channel}+0`,
    leftExp: `${devID}_${channel}`,
    operator: 2,
    rightExp: 4.5,
    rightExpType: 'number',
    message:
      shape === 'legacy'
        ? `${sensorName} crossed the ${severity} limit of 4.5 mm-s - above for more than 30 minutes`
        : 'Above 4.5 mm-s for 30min',
    messageType: 'createMessage',
    description:
      description ??
      `${sensorName} above the ${severity} limit for more than 30 minutes. Auto-managed by CBM Trigger Management (${slot}) - do not edit manually.`,
    checkRange: false,
    checkCustomRange: false,
    occValue: 180,
    nType: 'borderCross',
    soundAlarmConfig: { active: false, alarmTone: 'assets/sounds/alarm.mp3', alarmDurationInSec: 30 },
    scope: { [`${devID}_${channel}`]: '0' },
    type: 1,
    condition: 'Processed Reading g 4.5',
    selectedContacts: [],
    intervals: [],
    timezone: 'Asia/Calcutta',
    eventTags: [],
    tags: ['hidden'],
    activeEscalation: false,
    escalationMatrix: [],
  }
  engine.liveTitles.set(docId, body.title)
  engine.liveStates.set(docId, state)
  engine.liveDocs.set(docId, { ...body, ...serverFields(docId, body), _id: docId, state })
  return docId
}

export async function stubPlatform(
  page,
  {
    alertConfig = null,
    /** Seed the app's OWN alerts doc (AISDK_CBM_ALERTS); `alertConfig`
     *  seeds the legacy shared AISDK doc (migration source) instead. */
    alertsConfig = null,
    /** Seed the CBM limits doc (devID → sensor → {warning, critical}). */
    limitsConfig = null,
    /** Seed the CBM clusters doc ({entries, refs} — AISDK_CBM_CLUSTERS). */
    clustersConfig = null,
    /** Seed the CBM app-settings doc (AISDK_CBM_SETTINGS). */
    settingsConfig = null,
    /** GET /account/notifexp (bare) lists live docs; false = "no endpoint". */
    listTriggers = true,
    /** Make the AISDK main-doc save fail: { times: n | 'always', status? }. */
    userConfigFail = null,
    /** Orphan specs for seedManagedTrigger, applied before the page loads. */
    seedTriggers = [],
    onSave = null,
    onTriggerWrite = null,
    notifexpDelayMs = 0,
    enforceUniqueTitles = false,
    /** DELETE /notifexp/{id} responds 500 while GET /notifexp/{id} 404s —
     *  simulates the platform 500ing on already-deleted triggers. */
    notifexpDelete500 = false,
    /** Cluster quota failures: { onCreate?: true, onUpdate?: true }. */
    clusterQuotaFail = null,
    /** Delay every load-entities-gen / loadentitynotifexp response (ms) —
     *  lets tests observe the shared progress bar mid-run. */
    clusterDelayMs = 0,
    /** Shape of the loadentitynotifexp CREATE echo: 'full' (doc in data),
     *  'nested' (doc under data.data), 'noid' (success with an empty data
     *  — the doc is still stored, as seen live 2026-12-01), 'oid'
     *  (_id serialized as {$oid}). */
    clusterAlertCreateEcho = 'full',
    /** Hide each new cluster alert from the next N merged-list reads —
     *  models read-after-write lag (live 2026-12-02). */
    clusterAlertListLagReads = 0,
    /** Hide orphan fan-outs from getTriggers too — models debris created
     *  by ANOTHER user (getTriggers is createdBy-scoped) or held in a
     *  collection no listing exposes (live JSW 2026-12-02). */
    getTriggersOmitsOrphans = false,
    onClusterWrite = null,
    contactGroups = null,
    /** Override the ASSET metadata properties (area filter sources). */
    assetProperties = null,
    /** Override the account's ENMS categories; [] = fresh account. */
    eventCategories = null,
    extraChildren = [],
    /** ENMS event-log entries (makeEvent); filtered by the request's range. */
    eventLog = [],
    /** Make the event-log request fail: { times: n | 'always', status? }. */
    eventLogFail = null,
    engine = createEngine(),
  } = {},
) {
  const children = [...CHILDREN, ...extraChildren]
  const assets = assetProperties
    ? [
        device('ST65_ASSET', 'ST-65 Vibration Asset', assetProperties),
        device('FLVA_A1106', 'Asset A1106', assetProperties),
      ]
    : ASSETS
  const counters = {
    devices: 0,
    children: 0,
    metadata: 0,
    notifexp: 0,
    notifexpInFlight: 0,
    notifexpMaxInFlight: 0,
    events: 0,
    lastDPs: 0,
    /** Bodies POSTed to /account/event (category auto-creation). */
    eventCreates: [],
    /** Writes of the AISDK_CBM_LIMITS doc (latest content in lastLimits). */
    limitSaves: 0,
    lastLimits: limitsConfig,
    /** Latest content of the app's own alerts doc (null until first save). */
    lastAlerts: alertsConfig,
    /** Writes of the AISDK_CBM_CLUSTERS doc (latest content in lastClusters). */
    clusterSaves: 0,
    lastClusters: clustersConfig,
    /** Writes of the AISDK_CBM_SETTINGS doc (latest content in lastSettings). */
    settingsSaves: 0,
    lastSettings: settingsConfig,
    /** Writes to the legacy shared AISDK doc — must stay 0. */
    legacyWrites: 0,
    /** Bare-list requests (never counted as engine writes). */
    lists: 0,
    /** Platform cluster writes (load-entities-gen). */
    clusterCreates: 0,
    clusterPuts: 0,
    clusterDeletes: 0,
    /** Cluster alert writes (loadentitynotifexp). */
    clusterAlertCreates: 0,
    clusterAlertPuts: 0,
    clusterAlertToggles: 0,
    clusterAlertDeletes: 0,
    /** Total hidden fan-out docs the engine currently holds. */
    get fanOutTotal() {
      return [...engine.fanOut.values()].reduce((a, b) => a + b, 0)
    },
    setClusterQuotaFail: (next) => {
      clusterQuotaFail = next
    },
    /** Event-log page requests and the last range body sent. */
    eventLogCalls: 0,
    lastEventLogBody: null,
    userConfigFailures: 0,
    /** Change the save-failure switch mid-test ("fix the save"). */
    setUserConfigFail: (next) => {
      userConfigFail = next
    },
    eventLogFailures: 0,
    setEventLogFail: (next) => {
      eventLogFail = next
    },
  }
  /** Live trigger titles by id (duplicate-title simulation). */
  const { liveTitles, liveStates, liveDocs } = engine
  for (const spec of seedTriggers) seedManagedTrigger(engine, spec)
  await page.route('**/iosense-api/retrieve-sso-token/**', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, token: MOCK_JWT, organisation: 'org', userId: 'u1' }),
    }),
  )
  await page.route('**/iosense-api/account/devices/**', (r) => {
    counters.devices++
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify(devicesResponseFor(r.request(), children, assets)),
    })
  })
  // The per-device metadata endpoint is REMOVED from the app — any call to
  // it is a regression; fail it loudly and count it.
  await page.route('**/iosense-api/account/ai-sdk/metaData/device/**', (r) => {
    counters.metadata++
    r.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false}' })
  })
  await page.route('**/iosense-api/account/map/cimconAssetsMap/getChildrenDevices/**', (r) => {
    counters.children++
    // BATCH endpoint (2026-08-14): comma-separated ids → array response;
    // all stub children live under the FIRST requested asset.
    const ids = decodeURIComponent(r.request().url().split('/').pop() ?? '')
      .split(',')
      .filter(Boolean)
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: ids.map((id, index) => ({
          faclonAssetId: id,
          devices: index === 0 ? children.map((d) => d.devID) : [],
        })),
      }),
    })
  })
  await page.route('**/iosense-api/account/contact', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: CONTACTS }),
    }),
  )
  await page.route('**/iosense-api/account/processFlow/byType/**', (r) => {
    const url = r.request().url()
    const data = url.includes('AISDK_CBM_LIMITS')
      ? counters.lastLimits
        ? { _id: 'lim1', configType: 'AISDK_CBM_LIMITS', config: { cbmLimits: counters.lastLimits } }
        : null
      : url.includes('AISDK_CBM_CLUSTERS')
        ? counters.lastClusters
          ? { _id: 'clu1', configType: 'AISDK_CBM_CLUSTERS', config: { cbmClusters: counters.lastClusters } }
          : null
      : url.includes('AISDK_CBM_SETTINGS')
        ? counters.lastSettings
          ? { _id: 'set1', configType: 'AISDK_CBM_SETTINGS', config: { cbmSettings: counters.lastSettings } }
          : null
      : url.includes('AISDK_CBM_ALERTS')
        ? counters.lastAlerts
          ? { _id: 'alerts1', configType: 'AISDK_CBM_ALERTS', config: { cbmAlerts: counters.lastAlerts } }
          : null
        : alertConfig
          ? { _id: 'cfg1', configType: 'AISDK', config: { cbmAlerts: alertConfig } }
          : null
    r.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data }) })
  })
  /** The app gzips config blobs ({v, gz}) — hand tests the plain JSON. */
  const unpackBlob = (value) => {
    if (typeof value?.gz !== 'string') return value
    return JSON.parse(gunzipSync(Buffer.from(value.gz, 'base64')).toString('utf8'))
  }
  await page.route('**/iosense-api/account/userConfig**', (r) => {
    const body = r.request().postDataJSON()
    if (
      body?.configType !== 'AISDK_CBM_LIMITS' &&
      body?.configType !== 'AISDK_CBM_CLUSTERS' &&
      body?.configType !== 'AISDK_CBM_SETTINGS' &&
      userConfigFail &&
      (userConfigFail.times === 'always' || userConfigFail.times > 0)
    ) {
      if (userConfigFail.times !== 'always') {
        userConfigFail = { ...userConfigFail, times: userConfigFail.times - 1 }
      }
      counters.userConfigFailures++
      // Mirrors the live 413: an HTML error page, not JSON.
      r.fulfill({
        status: userConfigFail.status ?? 413,
        contentType: 'text/html',
        body: '<html><body><h1>413 Request Entity Too Large</h1></body></html>',
      })
      return
    }
    if (body?.config?.cbmAlerts != null) {
      body.config.cbmAlerts = unpackBlob(body.config.cbmAlerts)
    }
    if (body?.config?.cbmLimits != null) {
      body.config.cbmLimits = unpackBlob(body.config.cbmLimits)
    }
    if (body?.config?.cbmClusters != null) {
      body.config.cbmClusters = unpackBlob(body.config.cbmClusters)
    }
    if (body?.config?.cbmSettings != null) {
      body.config.cbmSettings = unpackBlob(body.config.cbmSettings)
    }
    if (body?.configType === 'AISDK_CBM_LIMITS') {
      counters.limitSaves++
      counters.lastLimits = body.config?.cbmLimits ?? {}
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { _id: 'lim1' } }),
      })
      return
    }
    if (body?.configType === 'AISDK_CBM_SETTINGS') {
      counters.settingsSaves++
      counters.lastSettings = body.config?.cbmSettings ?? null
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { _id: 'set1' } }),
      })
      return
    }
    if (body?.configType === 'AISDK_CBM_CLUSTERS') {
      counters.clusterSaves++
      counters.lastClusters = body.config?.cbmClusters ?? null
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { _id: 'clu1' } }),
      })
      return
    }
    if (body?.configType === 'AISDK_CBM_ALERTS') {
      counters.lastAlerts = body.config?.cbmAlerts ?? null
      onSave?.(body)
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { _id: 'alerts1' } }),
      })
      return
    }
    // Anything else is a write to the shared AISDK doc — the app must never
    // do that again (that document is what hit the 413 cap).
    counters.legacyWrites++
    onSave?.(body)
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { _id: 'cfg1' } }),
    })
  })
  // Trigger engine: POST = create, DELETE by id. Tracks in-flight overlap so
  // suites can prove the app writes strictly one at a time.
  await page.route('**/iosense-api/account/notifexp**', (r) => {
    const method = r.request().method()
    // Bare GET = the list endpoint (read, never an engine write).
    if (method === 'GET' && /\/notifexp\/?$/.test(new URL(r.request().url()).pathname)) {
      counters.lists++
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(
          listTriggers
            ? {
                success: true,
                // Like live: device NotifExp docs AND cluster
                // LoadEntityNotifExp docs (loadEntityID set) in one array;
                // the hidden per-pair fan-out docs never appear.
                data: [
                  ...[...liveDocs.values()].map((d) => ({ ...d, state: liveStates.get(d._id) ?? 'on' })),
                  ...[...engine.clusterAlerts.values()].filter((a) => {
                    const lag = engine.alertListLag.get(a._id) ?? 0
                    if (lag > 0) {
                      engine.alertListLag.set(a._id, lag - 1)
                      return false
                    }
                    return true
                  }),
                ],
              }
            : { success: false },
        ),
      })
      return
    }
    counters.notifexp++
    counters.notifexpInFlight++
    counters.notifexpMaxInFlight = Math.max(counters.notifexpMaxInFlight, counters.notifexpInFlight)
    const finish = (payload) => {
      const respond = () => {
        counters.notifexpInFlight--
        r.fulfill({ contentType: 'application/json', body: JSON.stringify(payload) })
      }
      if (notifexpDelayMs > 0) setTimeout(respond, notifexpDelayMs)
      else respond()
    }
    if (method === 'DELETE') {
      const id = r.request().url().split('/').pop()
      engine.orphanFanOuts.delete(id)
      liveStates.delete(id)
      liveDocs.delete(id)
      if (notifexpDelete500) {
        onTriggerWrite?.({ method, id, status: 500 })
        counters.notifexpInFlight--
        r.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ success: false }) })
        return
      }
      liveTitles.delete(id)
      onTriggerWrite?.({ method, id })
      finish({ success: true })
      return
    }
    if (method === 'GET') {
      // The TOGGLE endpoint (like live): flips state and echoes the doc.
      const id = r.request().url().split('/').pop()
      counters.notifexpInFlight--
      if (notifexpDelete500 || !liveTitles.has(id)) {
        r.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: false }) })
        return
      }
      // Live 2026-08-19: GET on a deleted id answers 200 {success:false},
      // NOT a 404 — the app's ghost detection matches on that.
      const flipped = (liveStates.get(id) ?? 'on') === 'on' ? 'off' : 'on'
      liveStates.set(id, flipped)
      onTriggerWrite?.({ method, id, state: flipped })
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          data: { ...(liveDocs.get(id) ?? { title: liveTitles.get(id) }), _id: id, state: flipped },
        }),
      })
      return
    }
    if (method === 'PUT') {
      // Live contract (probe-proven 2026-08-18): the body must be the FULL
      // stored doc (server fields included) with a live _id — a lean body
      // falls through to create-and-collide. Matrix strings re-validated.
      // The `state` field is IGNORED (stored state survives).
      const body = r.request().postDataJSON()
      const id = body?._id
      const hasServerFields = Boolean(body?.added_by && body?.orgHostName)
      if (!id || !liveDocs.has(id) || !hasServerFields) {
        onTriggerWrite?.({ method, id, rejected: true, body })
        finish({ success: false, errors: ['An trigger already exists with this title.'] })
        return
      }
      const stored = { ...liveDocs.get(id), ...body, _id: id, state: liveStates.get(id) ?? 'on' }
      liveDocs.set(id, stored)
      liveTitles.set(id, stored.title)
      onTriggerWrite?.({ method, id, body })
      finish({ success: true, data: stored })
      return
    }
    const body = r.request().postDataJSON()
    // Mirror the live create validator's strictness (probe-proven): the
    // extra fields `state`/`escalationType` are rejected as "Invalid data".
    if ('state' in (body ?? {}) || 'escalationType' in (body ?? {})) {
      onTriggerWrite?.({ method, rejected: true, body })
      finish({ success: false, errors: ['Invalid data'] })
      return
    }
    if (enforceUniqueTitles && [...liveTitles.values()].includes(body?.title)) {
      onTriggerWrite?.({ method, rejected: true, body })
      finish({ success: false, errors: ['An trigger already exists with this title.'] })
      return
    }
    const id = body?._id ?? `trg-${++engine.nextTriggerId}`
    liveTitles.set(id, body?.title)
    liveStates.set(id, 'on')
    liveDocs.set(id, { ...body, ...serverFields(id, body), _id: id, state: 'on' })
    onTriggerWrite?.({ method, id, body })
    finish({ success: true, data: liveDocs.get(id) })
  })
  // ── Platform clusters (load-entities-gen) ────────────────────────────
  const clusterJson = (payload) => ({ contentType: 'application/json', body: JSON.stringify(payload) })
  const clusterDelay = () =>
    clusterDelayMs > 0 ? new Promise((resolve) => setTimeout(resolve, clusterDelayMs)) : null
  const populateCluster = (cluster) => ({
    ...cluster,
    devConfigs: (cluster.devConfigs ?? []).map((c) => ({
      ...c,
      // The list/read endpoints populate `device` with UserDevice fields.
      device: { _id: c.device, devID: String(c.device).replace(/^oid-/, '') },
    })),
  })
  await page.route('**/iosense-api/account/load-entities-gen**', async (r) => {
    await clusterDelay()
    const method = r.request().method()
    const url = new URL(r.request().url())
    const tail = url.pathname.split('/load-entities-gen')[1] ?? ''
    const segments = tail.split('/').filter(Boolean)
    if (method === 'PUT' && segments.length === 2) {
      // Paginated list/search: body {search:{tags|name|all}, ...}.
      const body = r.request().postDataJSON() ?? {}
      const terms = (list) => (Array.isArray(list) ? list.map((t) => String(t).toLowerCase()) : null)
      const tagTerms = terms(body.search?.tags)
      const nameTerms = terms(body.search?.name)
      const docs = [...engine.clusters.values()].filter((c) => {
        if (tagTerms && !tagTerms.some((t) => (c.tags ?? []).some((tag) => tag.toLowerCase().includes(t)))) return false
        if (nameTerms && !nameTerms.some((t) => c.name.toLowerCase().includes(t))) return false
        return true
      })
      r.fulfill(clusterJson({ success: true, data: { totalCount: docs.length, data: docs.map(populateCluster) } }))
      return
    }
    if (method === 'POST') {
      const body = r.request().postDataJSON() ?? {}
      if (!body.name || !body.unit || !Array.isArray(body.devConfigs) || body.devConfigs.length === 0) {
        onClusterWrite?.({ method, rejected: true, body })
        r.fulfill(clusterJson({ success: false, errors: ['Please fill all fields'] }))
        return
      }
      if ([...engine.clusters.values()].some((c) => c.name === body.name)) {
        onClusterWrite?.({ method, rejected: true, body })
        r.fulfill(clusterJson({ success: false, errors: [`Cluster with name ${body.name} already exists`] }))
        return
      }
      counters.clusterCreates++
      const id = `clu-${++engine.nextClusterId}`
      const doc = { _id: id, name: body.name, unit: body.unit, tags: body.tags ?? [], devConfigs: body.devConfigs }
      engine.clusters.set(id, doc)
      onClusterWrite?.({ method, id, body })
      r.fulfill(clusterJson({ success: true, data: doc }))
      return
    }
    if (method === 'PUT') {
      // Full-replacement update (like live: devConfigs/tags replaced whole).
      const body = r.request().postDataJSON() ?? {}
      const existing = body?._id ? engine.clusters.get(body._id) : null
      if (!body?._id || !body?.name || !existing) {
        onClusterWrite?.({ method, rejected: true, body })
        r.fulfill(clusterJson({ success: false, errors: [!existing ? 'Load Entity does not exist.' : 'Please fill all fields'] }))
        return
      }
      if (clusterQuotaFail?.onUpdate) {
        onClusterWrite?.({ method, rejected: true, body })
        r.fulfill(clusterJson({ success: false, errors: ['Missing quota'] }))
        return
      }
      counters.clusterPuts++
      const doc = { ...existing, name: body.name, unit: body.unit ?? existing.unit, tags: body.tags ?? [], devConfigs: body.devConfigs ?? [] }
      engine.clusters.set(doc._id, doc)
      // Like live: linked cluster alerts' fan-out re-syncs with membership.
      for (const [alertId, alert] of engine.clusterAlerts) {
        if (alert.loadEntityID === doc._id || alert.loadEntityID?._id === doc._id) {
          engine.fanOut.set(alertId, doc.devConfigs.length)
        }
      }
      onClusterWrite?.({ method, id: doc._id, body })
      r.fulfill(clusterJson({ success: true, data: doc }))
      return
    }
    if (method === 'DELETE') {
      const id = segments[0]
      if (!engine.clusters.has(id)) {
        r.fulfill(clusterJson({ success: false, errors: ['No such cluster found'] }))
        return
      }
      counters.clusterDeletes++
      engine.clusters.delete(id)
      // Cascade: the cluster's alerts and their fan-out go with it.
      for (const [alertId, alert] of [...engine.clusterAlerts]) {
        const ref = typeof alert.loadEntityID === 'string' ? alert.loadEntityID : alert.loadEntityID?._id
        if (ref === id) {
          engine.clusterAlerts.delete(alertId)
          engine.fanOut.delete(alertId)
        }
      }
      onClusterWrite?.({ method, id })
      r.fulfill(clusterJson({ success: true }))
      return
    }
    // GET /{id}
    const doc = engine.clusters.get(segments[0])
    r.fulfill(
      doc
        ? clusterJson({ success: true, data: populateCluster(doc) })
        : clusterJson({ success: false, errors: ['No entity found with id'] }),
    )
  })

  // The one UNFILTERED definitions surface: fan-out children included.
  await page.route('**/iosense-api/account/getTriggers', (r) =>
    r.fulfill(
      clusterJson([
        ...[...liveDocs.values()].map((d) => ({ ...d, state: liveStates.get(d._id) ?? 'on' })),
        ...engine.clusterAlerts.values(),
        ...(getTriggersOmitsOrphans ? [] : engine.orphanFanOuts.values()),
      ]),
    ),
  )

  // ── Cluster alerts (loadentitynotifexp) ──────────────────────────────
  await page.route('**/iosense-api/account/loadentitynotifexp**', async (r) => {
    await clusterDelay()
    const method = r.request().method()
    const url = new URL(r.request().url())
    const id = url.pathname.split('/').pop()
    if (method === 'POST') {
      const body = r.request().postDataJSON() ?? {}
      // Cluster-shaped bodies only: device-trigger fields are a bug.
      if ('state' in body || 'devID' in body || 'deviceData' in body || 'oldClusterTriggerID' in body) {
        onClusterWrite?.({ method, surface: 'alert', rejected: true, body })
        r.fulfill(clusterJson({ success: false, errors: ['Invalid data'] }))
        return
      }
      const cluster = engine.clusters.get(body.loadEntityID)
      if (!cluster) {
        onClusterWrite?.({ method, surface: 'alert', rejected: true, body })
        r.fulfill(clusterJson({ success: false, errors: ['No such clusterId Found!!'] }))
        return
      }
      if (clusterQuotaFail?.onCreate) {
        onClusterWrite?.({ method, surface: 'alert', rejected: true, body })
        r.fulfill(
          clusterJson({
            success: false,
            errors: [
              `Insufficient quota. You need atleast ${cluster.devConfigs.length} more trigger service quota to create this trigger.`,
            ],
          }),
        )
        return
      }
      const titleTaken =
        [...engine.clusterAlerts.values()].some((a) => a.title === body.title) ||
        [...engine.orphanFanOuts.values()].some((a) => a.title === body.title)
      if (enforceUniqueTitles && titleTaken) {
        onClusterWrite?.({ method, surface: 'alert', rejected: true, body })
        r.fulfill(clusterJson({ success: false, errors: ['An trigger already exists with this title.'] }))
        return
      }
      counters.clusterAlertCreates++
      const alertId = `cla-${++engine.nextClusterAlertId}`
      const doc = { ...body, _id: alertId, state: 'on' }
      engine.clusterAlerts.set(alertId, doc)
      // The server fans out one hidden NotifExp per device+sensor pair.
      engine.fanOut.set(alertId, cluster.devConfigs.length)
      onClusterWrite?.({ method, surface: 'alert', id: alertId, body })
      if (clusterAlertListLagReads > 0) {
        engine.alertListLag.set(alertId, clusterAlertListLagReads)
      }
      const data =
        clusterAlertCreateEcho === 'noid'
          ? {}
          : clusterAlertCreateEcho === 'nested'
            ? { data: doc }
            : clusterAlertCreateEcho === 'oid'
              ? { ...doc, _id: { $oid: alertId } }
              : doc
      r.fulfill(clusterJson({ success: true, data }))
      return
    }
    if (method === 'PUT') {
      const body = r.request().postDataJSON() ?? {}
      const existing = body?._id ? engine.clusterAlerts.get(body._id) : null
      if (!existing) {
        onClusterWrite?.({ method, surface: 'alert', rejected: true, body })
        r.fulfill(clusterJson({ success: false, errors: ['No such trigger found!'] }))
        return
      }
      counters.clusterAlertPuts++
      // Live = delete + recreate under the same id; model the conservative
      // consequence: the recreated doc comes back 'on' whatever it was.
      const doc = { ...body, _id: existing._id, state: 'on' }
      engine.clusterAlerts.set(existing._id, doc)
      const cluster = engine.clusters.get(
        typeof doc.loadEntityID === 'string' ? doc.loadEntityID : doc.loadEntityID?._id,
      )
      engine.fanOut.set(existing._id, cluster?.devConfigs.length ?? 0)
      onClusterWrite?.({ method, surface: 'alert', id: existing._id, body })
      r.fulfill(clusterJson({ success: true, data: doc }))
      return
    }
    if (method === 'DELETE') {
      if (!engine.clusterAlerts.has(id)) {
        r.fulfill(clusterJson({ success: false, errors: ['No such trigger Exists!'] }))
        return
      }
      counters.clusterAlertDeletes++
      engine.clusterAlerts.delete(id)
      engine.fanOut.delete(id)
      onClusterWrite?.({ method, surface: 'alert', id })
      r.fulfill(clusterJson({ success: true }))
      return
    }
    // GET /{id} — the TOGGLE (like live): flips state, echoes NOTHING.
    const alert = engine.clusterAlerts.get(id)
    if (!alert) {
      r.fulfill(clusterJson({ success: false, errors: ['this trigger doesnot exist!'] }))
      return
    }
    counters.clusterAlertToggles++
    alert.state = alert.state === 'on' ? 'off' : 'on'
    onClusterWrite?.({ method, surface: 'alert', id, state: alert.state })
    r.fulfill(clusterJson({ success: true }))
  })

  await page.route('**/iosense-api/account/groupContact/fetch', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: contactGroups ?? CONTACT_GROUPS }),
    }),
  )
  const liveEventCategories = [...(eventCategories ?? EVENT_CATEGORIES)]
  await page.route('**/iosense-api/account/event', (r) => {
    if (r.request().method() === 'POST') {
      const body = r.request().postDataJSON()
      counters.eventCreates.push(body)
      const created = { _id: `ev-created-${counters.eventCreates.length}`, name: body?.name }
      liveEventCategories.push(created)
      r.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: created }),
      })
      return
    }
    counters.events++
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: liveEventCategories }),
    })
  })
  await page.route('**/iosense-api/account/enms/eventLogger/**', (r) => {
    counters.eventLogCalls++
    const body = r.request().postDataJSON() ?? {}
    counters.lastEventLogBody = body
    if (eventLogFail && (eventLogFail.times === 'always' || counters.eventLogFailures < (eventLogFail.times ?? 1))) {
      counters.eventLogFailures++
      r.fulfill({ status: eventLogFail.status ?? 500, contentType: 'text/plain', body: 'event log unavailable' })
      return
    }
    const [pageNo, count] = r
      .request()
      .url()
      .split('/eventLogger/')[1]
      .split('?')[0]
      .split('/')
      .map(Number)
    const start = body.startTime ? Date.parse(body.startTime) : -Infinity
    const end = body.endTime ? Date.parse(body.endTime) : Infinity
    const matched = eventLog
      .filter((e) => {
        const at = Date.parse(e.createdOn)
        return at >= start && at <= end
      })
      .sort((a, b) => Date.parse(b.createdOn) - Date.parse(a.createdOn))
    const slice = matched.slice((pageNo - 1) * count, pageNo * count)
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { totalCount: matched.length, data: slice } }),
    })
  })
  await page.route('**/iosense-api/account/deviceData/getLastDPsofDevicesAndSensorProcessed', (r) => {
    counters.lastDPs++
    const pairs = r.request().postDataJSON()?.devices ?? []
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: pairs.map((p) => ({ devID: p.devID, sensor: p.sensor, time: '2026-08-07T00:00:00Z', value: 3.2, unit: 'mm/s' })),
      }),
    })
  })

  // Test helper: make a trigger disappear engine-side (someone deleted it
  // on the platform) without the app knowing — for ghost-recovery tests.
  counters.vanishTrigger = (id) => {
    liveTitles.delete(id)
    liveStates.delete(id)
    liveDocs.delete(id)
  }
  return counters
}

/** Collect console + page errors (favicon noise filtered). */
export function trackErrors(page) {
  const errors = []
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().includes('favicon')) errors.push(m.text())
  })
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  return errors
}
