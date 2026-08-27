/** Inline escalation popover checks: edit, save, clamp, dismiss. */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') => console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const savedConfig = {
  version: 1,
  devices: {
    FLVM_A1810: {
      velocity: { enabled: true, escalations: [{ afterMinutes: 25, recipients: ['vijay@iosense.io'] }] },
    },
  },
}

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1366, height: 768 } })
const errors = trackErrors(page)
await stubPlatform(page, { alertConfig: savedConfig })
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(800)

const row = (name) => page.locator('tbody tr', { hasText: name })
// Open an unconfigured row's LAST escalation cell — panel sits fixed right-center
const lastCell = row('Feed Pump A1812').locator('.col-escalation .esc-card').last()
await lastCell.click()
const popover = page.locator('.escalation-popover')
await popover.waitFor()
check('popover opens', await popover.isVisible())

const box1 = await popover.boundingBox()
const rightAnchored = Math.abs(1366 - (box1.x + box1.width) - 24) < 2
const vCentered = Math.abs(box1.y + box1.height / 2 - 384) < 20
check('panel fixed at right, vertically centered', rightAnchored && vCentered, JSON.stringify(box1))

// Escape closes
await page.keyboard.press('Escape')
check('escape closes', !(await popover.isVisible()))

// A different cell opens the panel at the SAME position
await row('Cooling Fan A1810').locator('.col-escalation .esc-card').first().click()
await popover.waitFor()
const box2 = await popover.boundingBox()
check('same position for any cell', Math.abs(box2.x - box1.x) < 2, JSON.stringify(box2))
await page.keyboard.press('Escape')

// Edit existing escalation: open the configured device's level 1 (25min)
await row('Cooling Fan A1810').locator('.col-escalation .esc-card').first().click()
await popover.waitFor()
const amount = await popover.locator('.buffer-row input').inputValue()
check('prefilled buffer', amount === '25', amount)
const removeVisible = await popover.getByRole('button', { name: 'Remove level' }).isVisible()
check('remove level offered for configured', removeVisible)

// Recipient picker is a scrollable checklist with all contacts
const list = popover.getByTestId('recipient-list')
check('recipient checklist rendered', await list.isVisible())
// 4 account contacts (one of them SMS-only) + 1 group-only member.
check('checklist shows all contacts (incl. group-only)', (await list.locator('.recipient-row').count()) === 5)
const vijayChecked = await list
  .locator('.recipient-row', { hasText: 'Vijay Chintala' })
  .locator('input')
  .evaluate((el) => el.checked)
check('existing recipient pre-checked', vijayChecked)

// Change to 2 hours and add a second recipient via the list row
await popover.locator('.buffer-row input').fill('2')
await popover.getByRole('button', { name: 'Hours' }).click()
await list.locator('.recipient-row', { hasText: 'Rahul Sharma' }).click()
const rahulChecked = await list
  .locator('.recipient-row', { hasText: 'Rahul Sharma' })
  .locator('input')
  .evaluate((el) => el.checked)
check('row click checks recipient', rahulChecked)
await popover.getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(400)
const cellText = await row('Cooling Fan A1810').locator('.col-escalation .esc-card').first().textContent()
check('cell shows 2hr + Vijay +1', cellText?.includes('2hr') === true && cellText?.includes('+1') === true, cellText ?? '')

// Outside click closes without saving
await row('Cooling Fan A1810').locator('.col-escalation .esc-card').first().click()
await popover.waitFor()
await page.locator('.page-title').click()
check('outside click closes', !(await popover.isVisible()))

console.log('console errors:', JSON.stringify(errors))
await browser.close()
