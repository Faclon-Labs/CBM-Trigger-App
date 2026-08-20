/** Request-economy checks: exact per-load request budget. */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') => console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const browser = await chromium.launch()
const page = await browser.newPage()
const errors = trackErrors(page)
const counters = await stubPlatform(page)
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(1000)

check('zero metaData calls', counters.metadata === 0, `metadata=${counters.metadata}`)
// Batch children endpoint: ONE request covers every asset (was 1/asset).
check('single batched getChildrenDevices call (≤2 w/ StrictMode dup)', counters.children <= 2 && counters.children >= 1, `children=${counters.children}`)
// Fresh account: the pending-drift precheck must skip even the category GET.
check('no event-category call on fresh load', counters.events === 0, `events=${counters.events}`)
check('no trigger writes on fresh load', counters.notifexp === 0, `notifexp=${counters.notifexp}`)
// 1 assets page + 1 children-by-ID page (4 IDs ≤ 100-chunk) = 2 logical
// calls; dev StrictMode double-mount fires one extra (abandoned) assets call.
check('≤3 findUserDevices calls (2 + StrictMode dup)', counters.devices <= 3, `devices=${counters.devices}`)
const rows = await page.locator('tbody tr').count()
const text = await page.getByTestId('inventory-table').textContent()
check('thresholds parsed from list response', rows === 4 && text?.includes('4.5') === true, `rows=${rows}`)
console.log('errors:', JSON.stringify(errors))
await browser.close()
