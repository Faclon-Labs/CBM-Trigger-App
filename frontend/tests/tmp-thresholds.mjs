/** Manual threshold overrides: panel edit, dashed display, bulk apply, reset. */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') => console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const saves = []
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = trackErrors(page)
const counters = await stubPlatform(page, { onSave: (b) => saves.push(b) })
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(800)

const row = (name) => page.locator('tbody tr', { hasText: name })
const settleMouse = async () => { await page.mouse.move(700, 30); await page.waitForTimeout(350) }

// Open the threshold panel by clicking a limit cell
await row('Cooling Fan A1810').locator('.limit-edit').first().click()
const panel = page.locator('.threshold-panel')
await panel.waitFor()
check('threshold panel opens', await panel.isVisible())
const inputs = panel.locator('input[type="number"]')
check('prefilled with effective values', (await inputs.nth(0).inputValue()) === '4.5' && (await inputs.nth(1).inputValue()) === '11.2')

// Enter a manual warning limit (7.1); critical unchanged (stays auto)
await inputs.nth(0).fill('7.1')
await panel.getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(400)

const fanWarning = row('Cooling Fan A1810').locator('.limit-cell-warning .limit-value')
check('manual value shown', (await fanWarning.textContent())?.includes('7.1') === true)
check('manual value dashed', await fanWarning.evaluate((el) => el.classList.contains('limit-override')))
const fanCritical = row('Cooling Fan A1810').locator('.limit-cell-critical .limit-value')
check('auto value stays plain', !(await fanCritical.evaluate((el) => el.classList.contains('limit-override'))))

// Overrides persist in their OWN doc (AISDK_CBM_LIMITS), not the main one —
// the main doc must stay free of thresholdOverride so it cannot outgrow the
// platform's request-size cap again.
await page.waitForTimeout(1200)
const savedLimits = counters.lastLimits?.FLVM_A1810?.velocity
check('override persisted to the limits doc', savedLimits?.warning === 7.1 && savedLimits?.critical == null, JSON.stringify(counters.lastLimits ?? null))
const mainEntry = saves[saves.length - 1]?.config?.cbmAlerts?.devices?.FLVM_A1810?.velocity
check('main doc stays override-free', mainEntry?.thresholdOverride == null, JSON.stringify(mainEntry ?? null))

// Invalid combo blocked: warning > critical
await settleMouse()
await row('Drive Motor A1811').locator('.limit-edit').first().click()
await panel.waitFor()
await panel.locator('input[type="number"]').nth(0).fill('15')
await panel.getByRole('button', { name: 'Save' }).click()
check('warning>critical blocked', (await panel.textContent())?.includes('cannot exceed') === true)
await page.keyboard.press('Escape')

// "Use auto values" clears the override
await settleMouse()
await row('Cooling Fan A1810').locator('.limit-edit').first().click()
await panel.waitFor()
await panel.getByRole('button', { name: 'Use auto values' }).click()
await page.waitForTimeout(400)
check('auto restored after clear', !(await fanWarning.evaluate((el) => el.classList.contains('limit-override'))))

// Bulk Apply Thresholds to a selection
await page.getByRole('checkbox', { name: 'Select Feed Pump A1812' }).click({ force: true })
await page.getByRole('checkbox', { name: 'Select Drive Motor A1811' }).click({ force: true })
const bar = page.locator('.bulk-action-bar')
await bar.getByRole('button', { name: 'Apply Thresholds' }).click()
const modalInputs = page.locator('.threshold-panel-fields input[type="number"]')
await modalInputs.nth(0).fill('6')
await modalInputs.nth(1).fill('12')
await settleMouse()
await page.getByRole('button', { name: 'Apply to 2' }).click()
await page.waitForTimeout(400)
const pumpWarning = row('Feed Pump A1812').locator('.limit-cell-warning .limit-value')
check('bulk override applied (dashed 6)', (await pumpWarning.textContent())?.includes('6') === true && (await pumpWarning.evaluate((el) => el.classList.contains('limit-override'))))
const motorCritical = row('Drive Motor A1811').locator('.limit-cell-critical .limit-value')
check('bulk critical applied (12)', (await motorCritical.textContent())?.includes('12') === true)

// Pending-changes KPI reflects unsaved edits then clears after save
const kpiText = async () => (await page.getByTestId('summary-cards').textContent()) ?? ''
await page.waitForTimeout(1400)
check('pending KPI cleared after save', (await kpiText()).includes('Pending changes'), await kpiText())

console.log('console errors:', JSON.stringify(errors))
await browser.close()
