/** Drawer + copy/paste policy + lastModified checks. */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') => console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const savedConfig = {
  version: 1,
  devices: {
    FLVM_A1810: {
      velocity: {
        enabled: true,
        escalations: [
          { afterMinutes: 25, recipients: ['vijay@iosense.io'] },
          { afterMinutes: 120, recipients: ['rahul@iosense.io', 'devi@iosense.io'] },
        ],
        lastModified: { at: '2026-08-01T10:30:00.000Z' },
        // Policy-scoped per-recipient choices — a paste must carry BOTH.
        channels: { 'vijay@iosense.io': 'email' },
        severities: { 'vijay@iosense.io': 'critical' },
      },
      temperature: { enabled: false, escalations: [{ afterMinutes: 10, recipients: ['devi@iosense.io'] }] },
    },
    // Paste target with its own manual limit — a pasted policy must not
    // touch it (limits are per-device, not part of the policy).
    FLVM_A1811: {
      velocity: { enabled: false, escalations: [], thresholdOverride: { warning: 9.9 } },
    },
  },
}

const saves = []
const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
const errors = trackErrors(page)
await stubPlatform(page, { alertConfig: savedConfig, onSave: (b) => saves.push(b) })
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(800)

const row = (name) => page.locator('tbody tr', { hasText: name })
// Area-cell clicks must NOT open the drawer anymore
await row('Cooling Fan A1810').locator('td.col-area').click()
await page.waitForTimeout(300)
check('area cell does not open drawer', !(await page.locator('.fds-drawer__panel').isVisible()))
// Only clicking the device NAME opens it
await row('Cooling Fan A1810').locator('.device-name').click()
const drawer = page.locator('.fds-drawer__panel')
await drawer.waitFor({ timeout: 5000 })
check('drawer opens on row click', await drawer.isVisible())
const drawerText = await drawer.textContent()
check('drawer shows device name', drawerText?.includes('Cooling Fan A1810') === true)
check('drawer shows all-sensor thresholds', drawerText?.includes('Acceleration') === true && drawerText?.includes('Noise') === true)
check('drawer shows velocity chain', drawerText?.includes('25min') === true && drawerText?.includes('2hr') === true)
check('drawer shows temperature policy', drawerText?.includes('Temperature') === true && drawerText?.includes('10min') === true)
check('drawer shows lastModified', drawerText?.includes('Modified') === true)
check('drawer shows trigger channels', drawerText?.includes('D35') === true && drawerText?.includes('D39') === true)
check('non-trigger channel hidden', drawerText?.includes('D1,') !== true && drawerText?.includes('Kurtosis') !== true)

// Copy complete policy → drawer closes + toast confirms
await drawer.getByRole('button', { name: 'Copy Complete Policy' }).click()
await drawer.waitFor({ state: 'hidden', timeout: 3000 }).catch(() => {})
check('drawer closes after copy', !(await drawer.isVisible()))
const toastText = await page.locator('body').textContent()
check('copy toast shown', toastText?.includes('select devices, then Paste') === true)

// Toggle click must NOT open the drawer
await row('Drive Motor A1811').locator('.status-cell label').click()
await page.waitForTimeout(300)
check('toggle does not open drawer', !(await page.locator('.fds-drawer__panel').isVisible()))

// Select devices 2+3, paste policy
await page.getByRole('checkbox', { name: 'Select Drive Motor A1811' }).click({ force: true })
await page.getByRole('checkbox', { name: 'Select Feed Pump A1812' }).click({ force: true })
const bar = page.locator('.bulk-action-bar')
await bar.getByRole('button', { name: 'More' }).click()
const pasteItem = page.locator('.bulk-more-menu').getByText(/Paste policy/)
check('paste item shows clipboard sensor', (await pasteItem.textContent())?.includes('Velocity') === true)
await pasteItem.click()
const confirmText = await page.locator('.fds-modal, [role="dialog"]').last().textContent()
check('paste confirm mentions 2 devices + levels', confirmText?.includes('2 selected devices') === true && confirmText?.includes('2 levels') === true, confirmText ?? '')
await page.getByRole('button', { name: 'Paste', exact: true }).click()
await page.waitForTimeout(1400)

const row2 = await row('Drive Motor A1811').textContent()
check('pasted chain on device 2', row2?.includes('25min') === true && row2?.includes('Vijay') === true, row2 ?? '')
const row2Checked = await row('Drive Motor A1811')
  .locator('.status-cell input')
  .getAttribute('aria-checked')
check('full paste applied enabled status', row2Checked === 'true', `aria-checked=${row2Checked}`)
const pastedWarning = row('Drive Motor A1811').locator('.limit-cell-warning .limit-value')
check(
  "paste keeps the target's manual limit override",
  (await pastedWarning.textContent())?.includes('9.9') === true &&
    (await pastedWarning.evaluate((el) => el.classList.contains('limit-override'))),
  await pastedWarning.textContent() ?? '',
)

// Channels + severities travel with the paste: on the target device Vijay
// must still be mail-only and critical-only, not the both/both defaults.
await row('Drive Motor A1811').locator('.col-base .esc-card').click()
const popover = page.locator('.escalation-popover')
await popover.waitFor()
const vijayRow = popover.locator('.recipient-row', { hasText: 'Vijay Chintala' })
check(
  'pasted channel preserved (mail on, sms off)',
  (await vijayRow.locator('[data-channel="email"]').getAttribute('aria-pressed')) === 'true' &&
    (await vijayRow.locator('[data-channel="sms"]').getAttribute('aria-pressed')) === 'false',
)
check(
  'pasted severity scope preserved (critical only)',
  (await vijayRow.locator('button[data-severity="warning"]').getAttribute('aria-pressed')) === 'false' &&
    (await vijayRow.locator('button[data-severity="critical"]').getAttribute('aria-pressed')) === 'true',
)
await page.keyboard.press('Escape')
await page.waitForTimeout(300)

// Saved payload has lastModified stamps
const lastSave = saves[saves.length - 1]
const savedEntry = lastSave?.config?.cbmAlerts?.devices?.FLVM_A1811?.velocity
check('save carries lastModified stamp', typeof savedEntry?.lastModified?.at === 'string', JSON.stringify(savedEntry ?? null))

// Deleting the base kills the trigger, so an enabled status has nothing
// left to describe — it must flip to Disabled on its own.
const fanRow = row('Cooling Fan A1810')
check(
  'device enabled before base removal',
  (await fanRow.locator('.status-cell input').getAttribute('aria-checked')) === 'true',
)
await fanRow.locator('.col-base .esc-card').click()
const basePopover = page.locator('.escalation-popover')
await basePopover.waitFor()
await basePopover.getByRole('button', { name: 'Remove' }).click()
await page.waitForTimeout(600)
check(
  'removing the base auto-disables the device',
  (await fanRow.locator('.status-cell input').getAttribute('aria-checked')) === 'false',
  await fanRow.locator('.status-cell').textContent(),
)

console.log('console errors:', JSON.stringify(errors))
await browser.close()
