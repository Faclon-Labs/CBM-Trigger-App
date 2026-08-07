/** FilterToolbar functional checks: selects, switch, chips, reset. */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const savedConfig = {
  version: 1,
  devices: {
    FLVM_A1810: {
      velocity: { enabled: true, escalations: [{ afterMinutes: 25, recipients: ['vijay@iosense.io'] }] },
    },
    FLVM_A1811: { velocity: { enabled: true, escalations: [] } },
  },
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
const errors = trackErrors(page)
await stubPlatform(page, { alertConfig: savedConfig })
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(800)

const rowCount = () => page.locator('[data-testid="inventory-table"] tbody tr').count()
const check = (name, ok, detail = '') => console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

// Asset Type = Mechanical → 2 rows (Fan, Pump)
await page.getByRole('combobox', { name: 'Asset Type' }).click()
await page.getByRole('menuitemradio', { name: 'Mechanical' }).click()
check('asset type filter', (await rowCount()) === 2, `rows=${await rowCount()}`)

// chip appears; dismiss it
const chip = page.getByTestId('active-filters').getByText('Asset: Mechanical')
check('asset chip shown', await chip.isVisible())
await page.getByTestId('active-filters').locator('button').first().click()
check('chip dismiss restores rows', (await rowCount()) === 4, `rows=${await rowCount()}`)

// Escalation = Missing escalation → only A1811 (enabled, no escalation)
await page.getByRole('combobox', { name: 'Escalation' }).click()
await page.getByRole('menuitemradio', { name: 'Missing escalation' }).click()
check('missing escalation filter', (await rowCount()) === 1, `rows=${await rowCount()}`)
const name = await page.locator('tbody tr td.col-device').first().textContent()
check('missing = Drive Motor A1811', name?.includes('Drive Motor A1811') === true, name ?? '')

// Only Enabled switch on top → still 1 (A1811 enabled)
await page.locator('.filter-switch').click()
check('enabled-only + missing', (await rowCount()) === 1, `rows=${await rowCount()}`)

// Reset restores all, sensor preserved
await page.getByRole('button', { name: 'Reset Filters' }).click()
check('reset restores rows', (await rowCount()) === 4, `rows=${await rowCount()}`)
const sensorValue = await page.getByRole('combobox', { name: 'Sensor' }).inputValue()
check('sensor preserved on reset', sensorValue.includes('Velocity'), sensorValue)

// Search matches by area (live typing still filters)
await page.locator('.filter-search input').fill('CCPH')
await page.waitForTimeout(300)
check('search by area/name', (await rowCount()) === 4, `rows=${await rowCount()}`)
check('no empty suggestion dropdown', !(await page.getByText('No results found').isVisible().catch(() => false)))

// Enter commits the term as a chip and clears the input
await page.locator('.filter-search input').press('Enter')
await page.waitForTimeout(200)
check('enter commits chip', await page.getByTestId('active-filters').getByText('“CCPH”').isVisible())
check('input cleared after commit', (await page.locator('.filter-search input').inputValue()) === '')

// Successive terms narrow WITHIN prior results (AND)
await page.locator('.filter-search input').fill('Motor')
await page.locator('.filter-search input').press('Enter')
await page.waitForTimeout(200)
check('second chip narrows to motors', (await rowCount()) === 2, `rows=${await rowCount()}`)
await page.locator('.filter-search input').fill('NDE')
await page.locator('.filter-search input').press('Enter')
await page.waitForTimeout(200)
check('third chip narrows to 1 row', (await rowCount()) === 1, `rows=${await rowCount()}`)
const narrowed = await page.locator('tbody tr td.col-device').first().textContent()
check('AND result is CCPH Press Motor NDE', narrowed?.includes('CCPH Press Motor NDE') === true, narrowed ?? '')

// Dismissing the last chip restores the previous result set
await page.getByTestId('active-filters').locator('[class*=tag]', { hasText: 'NDE' }).locator('button').click()
await page.waitForTimeout(200)
check('chip dismiss widens results', (await rowCount()) === 2, `rows=${await rowCount()}`)

console.log('console errors:', JSON.stringify(errors))
await browser.close()
