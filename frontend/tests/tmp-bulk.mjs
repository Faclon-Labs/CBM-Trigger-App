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

// Slot-targeted apply: default slot is Base (30min prefilled) — apply it.
await bar.getByRole('button', { name: 'Apply Escalation' }).click()
const modal = page.locator('.bulk-escalation')
await modal.waitFor()
// The picker is a select: Base is the default value, and opening it lists all
// four slots (the menu portals out of the modal, so query page-level).
const slotPicker = modal.getByRole('combobox', { name: 'Notification' })
check('slot picker defaults to Base', (await slotPicker.inputValue()) === 'Base')
await slotPicker.click()
const slotOptions = await page.getByRole('menuitemradio').allTextContents()
check(
  'slot picker offers Base/1st/2nd/3rd',
  ['Base', '1st Escalation', '2nd Escalation', '3rd Escalation'].every((l) =>
    slotOptions.some((o) => o.includes(l)),
  ),
  slotOptions.join('|'),
)
await page.keyboard.press('Escape')
await modal.getByText('Devi lal gadri').click()
await modal.getByRole('button', { name: 'Apply', exact: true }).click()
await page.waitForTimeout(400)
const baseCell = await row('Cooling Fan A1810').locator('.col-base .esc-card').textContent()
check('base slot applied to selected rows', baseCell?.includes('30min') === true && baseCell?.includes('Devi') === true, baseCell ?? '')

// Now the 1st Escalation slot — the base must stay untouched.
await bar.getByRole('button', { name: 'Apply Escalation' }).click()
await modal.waitFor()
await modal.getByRole('combobox', { name: 'Notification' }).click()
// The SelectInput menu portals out of the modal — look it up page-level.
await page.getByRole('menuitemradio', { name: '1st Escalation' }).click()
// Whole multiple of the 30min base (45min would be 1.5 repeats).
await modal.locator('.buffer-row input').fill('60')
await modal.getByText('Vijay Chintala').click()
await modal.getByRole('button', { name: 'Apply', exact: true }).click()
await page.waitForTimeout(400)
const escCells = await row('Cooling Fan A1810').locator('.col-escalation .esc-card').first().textContent()
check('escalation applied to selected row', escCells?.includes('60min') === true && escCells?.includes('Vijay') === true, escCells ?? '')
const baseAfterLevel = await row('Cooling Fan A1810').locator('.col-base .esc-card').textContent()
check('base slot untouched by level apply', baseAfterLevel?.includes('Devi') === true, baseAfterLevel ?? '')

// Row selection persists; delete escalations lives under ⋯ More
await bar.getByRole('button', { name: 'More' }).click()
await page.locator('.bulk-more-menu').getByText('Delete Escalations').click()
await page.getByRole('button', { name: 'Delete', exact: true }).click()
await page.waitForTimeout(400)
const row1AfterDelete = await row('Cooling Fan A1810').locator('.col-escalation .esc-card').first().textContent()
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
