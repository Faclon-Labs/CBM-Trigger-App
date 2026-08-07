/**
 * Shared Playwright route stubs for interaction tests: a 2-asset / 4-device
 * account with areas, thresholds, contacts and an optional saved alert
 * config. Import from tmp-*.mjs scripts.
 */
export const MOCK_JWT = 'Bearer mock-jwt-for-tests'

/** Thresholds / areas come INLINED in list responses (like the real platform). */
export const DEVICE_PROPERTIES = [
  { propertyName: 'Velocity', propertyValue: 'Warning:4.5,Critical:11.2' },
  { propertyName: 'Acceleration', propertyValue: 'Warning:9.8,Critical:19.6' },
  { propertyName: 'Noise', propertyValue: 'Warning:90,Critical:120' },
  { propertyName: 'Temperature', propertyValue: 'Warning:70,Critical:80' },
]

export const ASSET_PROPERTIES = [
  { propertyName: 'Filter 1', propertyValue: 'Boiler, Press Shop, CCPH' },
]

export const makeDevice = (devID, devName, properties = DEVICE_PROPERTIES) =>
  device(devID, devName, properties)

const device = (devID, devName, properties = DEVICE_PROPERTIES) => ({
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

export const CONTACTS = [
  { _id: 'c1', name: { first: 'Devi lal', last: 'gadri' }, emails: ['devi@iosense.io'] },
  { _id: 'c2', name: { first: 'Vijay', last: 'Chintala' }, emails: ['vijay@iosense.io'] },
  { _id: 'c3', name: { first: 'Rahul', last: 'Sharma' }, emails: ['rahul@iosense.io'] },
]

function devicesResponseFor(request, children) {
  const search = request.postDataJSON()?.search?.devID ?? []
  const wantsAssets = search.some((s) => s.includes('FLVA_') || s.includes('ST65_ASSET'))
  return wantsAssets && !search.some((s) => s.startsWith('FLVM_'))
    ? listResponse(ASSETS)
    : listResponse(children)
}

/**
 * Install all platform stubs on a page. Returns request counters.
 * options.alertConfig   — cbmAlerts payload returned by processFlow/byType.
 * options.onSave        — called with the PUT/POST userConfig body.
 * options.extraChildren — additional child devices (e.g. CHILD_WITHOUT_PROPERTIES).
 */
export async function stubPlatform(
  page,
  { alertConfig = null, onSave = null, extraChildren = [] } = {},
) {
  const children = [...CHILDREN, ...extraChildren]
  const counters = { devices: 0, metadata: 0 }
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
      body: JSON.stringify(devicesResponseFor(r.request(), children)),
    })
  })
  // The per-device metadata endpoint is REMOVED from the app — any call to
  // it is a regression; fail it loudly and count it.
  await page.route('**/iosense-api/account/ai-sdk/metaData/device/**', (r) => {
    counters.metadata++
    r.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false}' })
  })
  await page.route('**/iosense-api/account/map/cimconAssetsMap/getChildrenDevices/**', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { faclonAssetId: 'FLVA_A1106', devices: children.map((d) => d.devID) },
      }),
    }),
  )
  await page.route('**/iosense-api/account/contact', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: CONTACTS }),
    }),
  )
  await page.route('**/iosense-api/account/processFlow/byType/**', (r) =>
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: alertConfig
          ? { _id: 'cfg1', configType: 'AISDK', config: { cbmAlerts: alertConfig } }
          : null,
      }),
    }),
  )
  await page.route('**/iosense-api/account/userConfig**', (r) => {
    onSave?.(r.request().postDataJSON())
    r.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: { _id: 'cfg1' } }),
    })
  })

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
