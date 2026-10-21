/**
 * Escalation ordering guard: base < 1st < 2nd < 3rd. The duration field
 * complains inline (and Save is blocked) while the value would break the
 * chain — per-device popovers, base popover and the bulk modal.
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const recipients = ['vijay@iosense.io']
const savedConfig = {
  version: 1,
  devices: {
    FLVM_A1810: {
      velocity: {
        enabled: true,
        base: { time: 30, timeFormat: 'minute', recipients },
        escalations: [
          { time: 1, timeFormat: 'hour', recipients },
          { time: 2, timeFormat: 'hour', recipients },
        ],
      },
    },
  },
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
const errors = trackErrors(page)
await stubPlatform(page, { alertConfig: savedConfig })
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(800)

const row = page.locator('tbody tr', { hasText: 'Cooling Fan A1810' })
const popover = page.locator('.escalation-popover')
const amount = () => popover.locator('.buffer-row input')
/** design-sdk renders the field's error footer under the input. */
const fieldError = () => popover.locator('.buffer-row .fds-field-footer__text--error')
const cell = (i) => row.locator('.col-escalation .esc-card').nth(i)

// ─── 2nd escalation must stay longer than the 1st ────────────────────────
await cell(1).click()
await popover.waitFor()
check('no complaint on the stored value', (await fieldError().count()) === 0)

await popover.getByRole('button', { name: 'Minutes' }).click()
await amount().fill('30')
await page.waitForTimeout(100)
check(
  'too-short 2nd escalation flagged inline',
  (await fieldError().textContent()) === 'Must be longer than Escalation 1 (1hr).',
  await fieldError().textContent(),
)
check('occurrence hint hidden while invalid', (await popover.locator('.occ-hint').count()) === 0)
check('complaint not duplicated at the form foot', (await popover.locator('.escalation-error').count()) === 0)

await popover.getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(300)
check('save blocked while out of order', await popover.isVisible())
check(
  'cell keeps the old value',
  (await cell(1).textContent())?.includes('2hr') === true,
  await cell(1).textContent(),
)

// Equal to the previous level is still not "greater than".
await amount().fill('60')
await page.waitForTimeout(100)
check('equal duration rejected too', (await fieldError().count()) === 1)

await amount().fill('90')
await page.waitForTimeout(100)
check('valid duration clears the complaint', (await fieldError().count()) === 0)
await popover.getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(400)
check(
  'saves once ordered',
  (await cell(1).textContent())?.includes('90min') === true,
  await cell(1).textContent(),
)

// ─── 1st escalation is squeezed between base (30min) and 2nd (90min) ─────
await cell(0).click()
await popover.waitFor()
await popover.getByRole('button', { name: 'Minutes' }).click()
await amount().fill('120')
await page.waitForTimeout(100)
check(
  'upper neighbour enforced',
  (await fieldError().textContent()) === 'Must be shorter than Escalation 2 (90min).',
  await fieldError().textContent(),
)
await amount().fill('20')
await page.waitForTimeout(100)
check(
  'base lower bound enforced',
  (await fieldError().textContent()) === 'Must be longer than Base limit (30min).',
  await fieldError().textContent(),
)
// Unit switch re-evaluates: 1 hour is inside 30min..90min.
await amount().fill('1')
await popover.getByRole('button', { name: 'Hours' }).click()
await page.waitForTimeout(100)
check('hours unit re-checked against the window', (await fieldError().count()) === 0)
await popover.getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(400)
check(
  '1st escalation saved as 1hr',
  (await cell(0).textContent())?.includes('1hr') === true,
  await cell(0).textContent(),
)

// ─── Base must stay shorter than the 1st escalation ──────────────────────
await row.locator('.col-base .esc-card').click()
await popover.waitFor()
await amount().fill('2')
await popover.getByRole('button', { name: 'Hours' }).click()
await page.waitForTimeout(100)
check(
  'base bounded by the 1st escalation',
  (await fieldError().textContent()) === 'Must be shorter than Escalation 1 (1hr).',
  await fieldError().textContent(),
)
await popover.getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(300)
check('base save blocked', await popover.isVisible())
// 30min, not 45: the base must also DIVIDE the 1hr escalation below it
// (45min would leave that level at 1.33 base repeats).
await amount().fill('30')
await popover.getByRole('button', { name: 'Minutes' }).click()
await page.waitForTimeout(100)
check('valid base accepted', (await fieldError().count()) === 0)
await amount().fill('45')
await page.waitForTimeout(100)
check(
  'a base that does not divide the 1hr level is refused',
  (await fieldError().textContent())?.includes('1.33') === true,
  await fieldError().textContent(),
)
await amount().fill('30')
await page.waitForTimeout(100)
await page.keyboard.press('Escape')

// ─── Bulk modal uses the strictest window across the selection ───────────
await page.getByRole('checkbox', { name: 'Select Cooling Fan A1810' }).click({ force: true })
await page.getByRole('checkbox', { name: 'Select Drive Motor A1811' }).click({ force: true })
await page.locator('.bulk-action-bar').getByRole('button', { name: 'Apply Escalation' }).click()
const modal = page.locator('.bulk-escalation')
await modal.waitFor()
await modal.getByRole('combobox', { name: 'Notification' }).click()
await page.waitForTimeout(200)
await page.getByRole('menuitemradio', { name: '2nd Escalation' }).click()
await page.waitForTimeout(200)
const bulkError = modal.locator('.buffer-row .fds-field-footer__text--error')
await modal.locator('.buffer-row input').fill('15')
await page.waitForTimeout(100)
const bulkText = await bulkError.textContent()
check(
  'bulk apply respects the configured device',
  bulkText === 'Must be longer than Escalation 1 (1hr).',
  bulkText,
)

// ─── Split slots order per severity chain, not globally ──────────────────
// Base is split 30min | 2hr, so a level's warning half must beat 30min
// while its critical half must beat 2hr — independently.
await page.getByRole('checkbox', { name: 'Select Cooling Fan A1810' }).click({ force: true })
await page.getByRole('checkbox', { name: 'Select Drive Motor A1811' }).click({ force: true })
await page.locator('.bulk-action-bar').getByRole('button', { name: 'Clear selection' }).click().catch(() => {})
await page.waitForTimeout(200)

const splitRow = page.locator('tbody tr', { hasText: 'Feed Pump A1812' })
await splitRow.locator('.col-base .esc-card').click()
await popover.waitFor()
await popover.locator('.split-toggle input').evaluate((el) => el.click())
await page.waitForTimeout(150)
await popover.locator('.buffer-row-warning input[type=number]').fill('30')
await popover.locator('.buffer-row-critical input[type=number]').fill('2')
await popover.locator('.buffer-row-critical').getByRole('button', { name: 'Hours' }).click()
await popover.getByTestId('recipient-list').locator('.recipient-row', { hasText: 'Vijay Chintala' }).click()
await popover.getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(600)

await splitRow.locator('.col-escalation .esc-card').first().click()
await popover.waitFor()
await popover.locator('.split-toggle input').evaluate((el) => el.click())
await page.waitForTimeout(150)
const warnField = popover.locator('.buffer-row-warning')
const critField = popover.locator('.buffer-row-critical')
const halfError = (row) => row.locator('.fds-field-footer__text--error')

await warnField.locator('input[type=number]').fill('20')
await critField.locator('input[type=number]').fill('20')
await page.waitForTimeout(150)
check(
  'warning half judged against the 30min warning base',
  (await halfError(warnField).textContent()) === 'Must be longer than Base limit (30min).',
  await halfError(warnField).textContent(),
)
check(
  'critical half judged against the 2hr critical base',
  (await halfError(critField).textContent()) === 'Must be longer than Base limit (2hr).',
  await halfError(critField).textContent(),
)

// 60min clears the warning chain (2 × the 30min base) but is still under the
// 2hr critical base. Each half must be a whole multiple of its own base.
await warnField.locator('input[type=number]').fill('60')
await page.waitForTimeout(150)
check('warning half accepted at 60min', (await halfError(warnField).count()) === 0, await halfError(warnField).allTextContents())
check('critical half still flagged', (await halfError(critField).count()) === 1)

await critField.locator('input[type=number]').fill('4')
await critField.getByRole('button', { name: 'Hours' }).click()
await page.waitForTimeout(150)
check('critical half accepted at 4hr (2 × the 2hr base)', (await halfError(critField).count()) === 0, await halfError(critField).allTextContents())
await page.keyboard.press('Escape')

console.log('console errors:', JSON.stringify(errors))
await browser.close()
