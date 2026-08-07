/** Selection + bulk action bar checks. */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') => console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const saves = []
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
const errors = trackErrors(page)
await stubPlatform(page, { onSave: (body) => saves.push(body) })
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(800)

// Select two rows via checkboxes
await page.getByRole('checkbox', { name: 'Select Cooling Fan A1810' }).click({ force: true })
await page.getByRole('checkbox', { name: 'Select Drive Motor A1811' }).click({ force: true })
const bar = page.locator('.bulk-action-bar')
check('bulk bar appears', await bar.isVisible())
check('bar shows count', (await bar.textContent())?.includes('2 devices selected') === true)

// select-all is indeterminate
const selectAll = page.getByRole('checkbox', { name: 'Select all devices' })
check('select-all indeterminate', await selectAll.evaluate((el) => el.indeterminate))

// Enable both
await bar.getByRole('button', { name: 'Enable', exact: true }).click()
await page.waitForTimeout(1200)
const row = (name) => page.locator('tbody tr', { hasText: name })
const toggleOf = (name) => row(name).locator('.status-cell input').getAttribute('aria-checked')
check(
  'bulk enable set toggles',
  (await toggleOf('Cooling Fan A1810')) === 'true' && (await toggleOf('Drive Motor A1811')) === 'true',
  `${await toggleOf('Cooling Fan A1810')},${await toggleOf('Drive Motor A1811')}`,
)
check('save fired', saves.length >= 1, `saves=${saves.length}`)

// Apply escalation chain (1 level) to selection
await bar.getByRole('button', { name: 'Apply Escalation' }).click()
const modal = page.locator('.bulk-escalation')
await modal.waitFor()
await modal.locator('input[type="number"]').fill('45')
await modal.getByText('Vijay Chintala').click()
await modal.getByRole('button', { name: 'Apply', exact: true }).click()
await page.waitForTimeout(400)
const escCells = await row('Cooling Fan A1810').locator('.esc-card').first().textContent()
check('escalation applied to selected row', escCells?.includes('45min') === true && escCells?.includes('Vijay') === true, escCells ?? '')

// Row selection persists; delete escalations lives under ⋯ More
await bar.getByRole('button', { name: 'More' }).click()
await page.locator('.bulk-more-menu').getByText('Delete Escalations').click()
await page.getByRole('button', { name: 'Delete', exact: true }).click()
await page.waitForTimeout(400)
const row1AfterDelete = await row('Cooling Fan A1810').locator('.esc-card').first().textContent()
check('escalations deleted', row1AfterDelete?.includes('Configure') === true, row1AfterDelete ?? '')
const checkedAfterDelete = await row('Cooling Fan A1810')
  .locator('.status-cell input')
  .getAttribute('aria-checked')
check('status preserved after delete', checkedAfterDelete === 'true', `aria-checked=${checkedAfterDelete}`)

// Export selected triggers a download
const downloadPromise = page.waitForEvent('download', { timeout: 10000 })
await bar.getByRole('button', { name: 'Export Selected' }).click()
const download = await downloadPromise
check('export selected downloads', download.suggestedFilename().includes('selected'), download.suggestedFilename())

// Clear selection hides the bar
await bar.getByRole('button', { name: 'Clear' }).click()
check('clear hides bar', !(await bar.isVisible()))

// Select-all visually ticks EVERY row checkbox (controlled `checked`)
await selectAll.click({ force: true })
const rowChecks = await page.locator('tbody td.col-select input').evaluateAll((els) => els.map((el) => el.checked))
check('select-all ticks all row boxes', rowChecks.length === 4 && rowChecks.every(Boolean), JSON.stringify(rowChecks))

// Unchecking one row → header goes indeterminate
await page.getByRole('checkbox', { name: 'Select Cooling Fan A1810' }).click({ force: true })
check('header indeterminate after one uncheck', await selectAll.evaluate((el) => el.indeterminate))
await page.getByRole('checkbox', { name: 'Select Cooling Fan A1810' }).click({ force: true })
check('recheck restores select-all', await selectAll.evaluate((el) => el.checked && !el.indeterminate))

// Filter prune: with all selected, filter to Mechanical → effective selection shrinks
await page.getByRole('combobox', { name: 'Asset Type' }).click()
await page.getByRole('menuitemradio', { name: 'Mechanical' }).click()
const barText = await page.locator('.bulk-action-bar').textContent()
check('selection pruned to filtered', barText?.includes('2 devices selected') === true, barText ?? '')

console.log('console errors:', JSON.stringify(errors))
await browser.close()
