/**
 * Auth smoke test — 15 checks against a running dev server (default
 * http://localhost:5199, override with BASE_URL).
 *
 * Platform endpoints are intercepted at the browser level (Playwright
 * routes), so this verifies CLIENT behavior — SSO single-exchange under
 * StrictMode, verbatim token storage, headers, 401 handling — without
 * needing credentials. The real-data end-to-end pass is a separate,
 * credential-gated step.
 *
 * Run: npm run test:smoke
 */
import { chromium } from 'playwright'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5199'
const MOCK_JWT = 'Bearer mock-jwt-for-smoke-test'
const SCREENSHOT_DIR = join(dirname(fileURLToPath(import.meta.url)), 'screenshots')
mkdirSync(SCREENSHOT_DIR, { recursive: true })

const results = []
function check(name, passed, detail = '') {
  results.push({ name, passed, detail })
  console.log(`${passed ? '✓' : '✗'} ${name}${detail && !passed ? ` — ${detail}` : ''}`)
}

// Metadata properties come INLINED in list responses (like the real
// platform) — the per-device metaData endpoint must NOT be called.
const ASSET_PROPERTIES = [{ propertyName: 'Filter 1', propertyValue: 'Boiler, Press Shop' }]
const DEVICE_PROPERTIES = [
  { propertyName: 'Velocity', propertyValue: 'Warning:4.5,Critical:11.2' },
  { propertyName: 'Acceleration', propertyValue: 'Warning:9.8,Critical:19.6' },
  { propertyName: 'Noise', propertyValue: 'Warning:90,Critical:120' },
  { propertyName: 'Temperature', propertyValue: 'Warning:70,Critical:80' },
]

const device = (devID, devName, properties) => ({
  devID,
  devName,
  devTypeID: 'CBM',
  devTypeName: 'CBM Sensor',
  tags: [],
  sensors: [{ sensorId: 'D0', sensorName: 'Velocity' }],
  params: {},
  unitSelected: {},
  properties,
})

const listResponse = (devices) => ({
  success: true,
  data: { totalCount: devices.length, order: 'default', sort: 'AtoZ', data: devices },
})

const ASSETS = [
  device('ST65_ASSET', 'ST-65 Vibration Asset', ASSET_PROPERTIES),
  device('FLVA_A1106', 'Asset A1106', ASSET_PROPERTIES),
]
const CHILDREN = [
  device('FLVM_A1810', 'Cooling Fan A1810', DEVICE_PROPERTIES),
  device('FLVM_A1811', 'Drive Motor A1811', DEVICE_PROPERTIES),
]

// findUserDevices is hit twice by the pipeline: once for FLVA_*/master
// assets, once for the child devices by ID. Route on the search body.
function devicesResponseFor(request) {
  const body = request.postDataJSON()
  const search = body?.search?.devID ?? []
  const wantsAssets = search.some((s) => s.includes('FLVA_') || s.includes('ST65_ASSET'))
  return wantsAssets && !search.some((s) => s.startsWith('FLVM_'))
    ? listResponse(ASSETS)
    : listResponse(CHILDREN)
}

const childrenMap = {
  success: true,
  data: { faclonAssetId: 'FLVA_A1106', devices: ['FLVM_A1810', 'FLVM_A1811'] },
}

const browser = await chromium.launch()

try {
  // ── Scenario A: nothing to authenticate with → gate renders ──────────
  {
    const page = await browser.newPage()
    await page.goto(BASE_URL)
    const gate = page.getByTestId('auth-unauthenticated')
    await gate.waitFor({ timeout: 5000 }).catch(() => {})
    check('A1 unauthenticated gate renders', await gate.isVisible())
    const stored = await page.evaluate(() => localStorage.getItem('bearer_token'))
    check('A2 no token stored when unauthenticated', stored === null, `got ${stored}`)
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'gate-unauthenticated.png') })
    await page.close()
  }

  // ── Scenario B: SSO exchange under StrictMode ────────────────────────
  {
    const page = await browser.newPage()
    const consoleErrors = []
    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text())
    })

    let ssoCalls = 0
    let ssoHeaders = null
    await page.route('**/iosense-api/retrieve-sso-token/**', (route) => {
      ssoCalls++
      ssoHeaders = route.request().headers()
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ success: true, token: MOCK_JWT, organisation: 'org', userId: 'u1' }),
      })
    })

    let devicesHeaders = null
    await page.route('**/iosense-api/account/devices/**', (route) => {
      devicesHeaders = route.request().headers()
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify(devicesResponseFor(route.request())),
      })
    })
    // The metadata endpoint is removed from the app; any call is a regression.
    let metadataCalls = 0
    await page.route('**/iosense-api/account/ai-sdk/metaData/device/**', (route) => {
      metadataCalls++
      route.fulfill({ status: 500, contentType: 'application/json', body: '{"success":false}' })
    })
    await page.route('**/iosense-api/account/map/cimconAssetsMap/getChildrenDevices/**', (route) => {
      route.fulfill({ contentType: 'application/json', body: JSON.stringify(childrenMap) })
    })
    await page.route('**/iosense-api/account/contact', (route) => {
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) })
    })
    await page.route('**/iosense-api/account/groupContact/fetch', (route) => {
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: [] }) })
    })
    await page.route('**/iosense-api/account/processFlow/byType/**', (route) => {
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ success: true, data: null }) })
    })
    await page.route('**/iosense-api/account/userConfig**', (route) => {
      route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ success: true, data: { _id: 'cfg1' } }),
      })
    })

    await page.goto(`${BASE_URL}/?token=one-time-sso-token`)
    await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
    // Give StrictMode's second effect pass time to (incorrectly) re-fire.
    await page.waitForTimeout(1000)

    check('B1 SSO exchanged exactly once under StrictMode', ssoCalls === 1, `calls=${ssoCalls}`)
    check('B2 ?token stripped from URL', !page.url().includes('token='), page.url())

    const stored = await page.evaluate(() => localStorage.getItem('bearer_token'))
    check('B3 token stored verbatim', stored === MOCK_JWT, `got ${stored}`)
    check(
      'B4 no doubled Bearer prefix',
      stored !== null && !stored.startsWith('Bearer Bearer'),
      `got ${stored}`,
    )
    check(
      'B5 Authorization header sent verbatim',
      devicesHeaders?.authorization === MOCK_JWT,
      `got ${devicesHeaders?.authorization}`,
    )
    check(
      'B6 organisation header sent',
      devicesHeaders?.organisation === 'https://iosense.io',
      `got ${devicesHeaders?.organisation}`,
    )
    check(
      'B7 ngsw-bypass header sent',
      devicesHeaders?.['ngsw-bypass'] === 'true',
      `got ${devicesHeaders?.['ngsw-bypass']}`,
    )
    check(
      'B8 Content-Type absent on GET (SSO exchange)',
      ssoHeaders !== null && !('content-type' in ssoHeaders),
      `got ${ssoHeaders?.['content-type']}`,
    )

    const rowCount = await page.locator('[data-testid="inventory-table"] tbody tr').count()
    const tableText = await page.getByTestId('inventory-table').textContent()
    check(
      'B9 rows render thresholds from list response, no metaData calls',
      rowCount === 2 &&
        tableText.includes('4.5') &&
        tableText.includes('11.2') &&
        metadataCalls === 0,
      `rows=${rowCount} metadataCalls=${metadataCalls}`,
    )

    const realErrors = consoleErrors.filter((e) => !e.includes('favicon'))
    check('B10 no console errors', realErrors.length === 0, realErrors.join(' | '))
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'inventory-authenticated.png'), fullPage: true })
    await page.close()
  }

  // ── Scenario C: stored token, API answers 401 → session cleared ──────
  {
    const page = await browser.newPage()
    await page.route('**/iosense-api/account/devices/**', (route) => {
      route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, errors: ['unauthorized'] }),
      })
    })
    await page.addInitScript((jwt) => localStorage.setItem('bearer_token', jwt), MOCK_JWT)
    await page.goto(BASE_URL)

    const gate = page.getByTestId('auth-unauthenticated')
    await gate.waitFor({ timeout: 10000 }).catch(() => {})
    check('C1 401 returns to the gate', await gate.isVisible())
    const stored = await page.evaluate(() => localStorage.getItem('bearer_token'))
    check('C2 401 clears stored token', stored === null, `got ${stored}`)

    const text = await page.textContent('body')
    check('C3 session-expired message shown', /session expired/i.test(text ?? ''))
    await page.screenshot({ path: join(SCREENSHOT_DIR, 'gate-after-401.png') })
    await page.close()
  }
} finally {
  await browser.close()
}

const failed = results.filter((r) => !r.passed)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length > 0) {
  process.exit(1)
}
