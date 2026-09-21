/**
 * Per-recipient severity scope (warning / critical / both), owned by the
 * POLICY like the delivery channel.
 *
 * Proves: picker defaults + never-zero toggling, the base→escalation lock,
 * per-severity payload filtering (a critical-only recipient never appears on
 * the warning trigger), that a severity with NO in-scope base recipients is
 * not created (and an existing trigger for it is deleted), and the Excel
 * "Recipient Severities" round-trip.
 */
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5174'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = trackErrors(page)
const writes = []
const deletes = []
await stubPlatform(page, {
  onTriggerWrite: (w) => {
    if (w.method === 'DELETE') deletes.push(w)
    if (w.body && !w.rejected) writes.push(w)
  },
})
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(600)

const row = (name) => page.locator('.inventory-table tbody tr', { hasText: name })
const openBase = async (device) => {
  await row(device).locator('.col-base .esc-card').click()
  await page.locator('.escalation-popover').waitFor()
}
const recipientRow = (name) =>
  page.locator('.escalation-popover .recipient-row', { hasText: name })
const sevBtn = (name, which) =>
  recipientRow(name).locator(`button[data-severity="${which}"]`)
const pressed = async (name, which) => (await sevBtn(name, which).getAttribute('aria-pressed')) === 'true'
const saveDraft = async (settle = 500) => {
  await page.locator('.escalation-popover').getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(settle)
}

// ---------------------------------------------------------------------------
// Phase A — defaults and never-zero toggling

await openBase('Cooling Fan A1810')

check(
  'no severity control until the recipient is picked',
  (await recipientRow('Vijay Chintala').locator('button[data-severity]').count()) === 0,
)

await recipientRow('Vijay Chintala').click()
check(
  'both severities lit by default',
  (await pressed('Vijay Chintala', 'warning')) && (await pressed('Vijay Chintala', 'critical')),
)

// both → critical-only.
await sevBtn('Vijay Chintala', 'warning').click()
check(
  'toggling warning off leaves critical-only',
  !(await pressed('Vijay Chintala', 'warning')) && (await pressed('Vijay Chintala', 'critical')),
)

// Never zero: clicking the ONLY lit icon flips scope to the other severity.
await sevBtn('Vijay Chintala', 'critical').click()
check(
  'turning off the last severity flips to the other',
  (await pressed('Vijay Chintala', 'warning')) && !(await pressed('Vijay Chintala', 'critical')),
)
// Back to critical-only for the payload phases.
await sevBtn('Vijay Chintala', 'critical').click()
await sevBtn('Vijay Chintala', 'warning').click()
check(
  'round-trip lands on critical-only',
  !(await pressed('Vijay Chintala', 'warning')) && (await pressed('Vijay Chintala', 'critical')),
)

check(
  'severity click does not deselect the row',
  (await recipientRow('Vijay Chintala').getAttribute('class'))?.includes('is-selected') === true,
)

// Devi stays at the both default.
await recipientRow('Devi lal gadri').click()
check(
  'second recipient defaults to both, independently',
  (await pressed('Devi lal gadri', 'warning')) && (await pressed('Devi lal gadri', 'critical')),
)
await saveDraft()
check('phase A console clean', errors.length === 0, JSON.stringify(errors))

// ---------------------------------------------------------------------------
// Phase B — scope is POLICY-owned: locked in the escalation slot

await row('Cooling Fan A1810').locator('.col-escalation .esc-card').first().click()
await page.locator('.escalation-popover').waitFor()
await recipientRow('Vijay Chintala').click()

check(
  'scope set in Base shows locked in the escalation',
  (await sevBtn('Vijay Chintala', 'warning').getAttribute('aria-disabled')) === 'true',
)
check(
  'locked control shows the inherited critical-only scope',
  !(await pressed('Vijay Chintala', 'warning')) && (await pressed('Vijay Chintala', 'critical')),
)
await sevBtn('Vijay Chintala', 'warning').click({ force: true })
check(
  'clicking a locked severity changes nothing',
  !(await pressed('Vijay Chintala', 'warning')),
)

await recipientRow('Rahul Sharma').click()
check(
  'a recipient new to the policy is editable here',
  (await sevBtn('Rahul Sharma', 'warning').getAttribute('aria-disabled')) === null,
)

// 60min = 2 base repeats, keeps the level valid under baseRepeats timing.
await page.locator('.escalation-popover .buffer-row input').first().fill('60')
await saveDraft(600)
check('phase B console clean', errors.length === 0, JSON.stringify(errors))

// ---------------------------------------------------------------------------
// Phase C — the warning trigger omits critical-only recipients

await row('Cooling Fan A1810').locator('.status-cell .fds-switch, .status-cell input').first().click()
await page.waitForTimeout(2500)
check('triggers were written to the engine', writes.length > 0, String(writes.length))

const names = (payload) => (payload?.selectedContacts ?? []).map((c) => c.name)
const warningWrite = writes.find((w) => w.body?.title?.includes('(Warning)'))
const criticalWrite = writes.find((w) => w.body?.title?.includes('(Critical)'))
check('both severity triggers exist', warningWrite != null && criticalWrite != null)

check(
  'warning trigger lists only the both-scope recipient',
  names(warningWrite?.body).includes('Devi lal gadri') &&
    !names(warningWrite?.body).includes('Vijay Chintala'),
  JSON.stringify(names(warningWrite?.body)),
)
check(
  'critical trigger lists both recipients',
  names(criticalWrite?.body).includes('Devi lal gadri') &&
    names(criticalWrite?.body).includes('Vijay Chintala'),
  JSON.stringify(names(criticalWrite?.body)),
)

const matrixNames = (payload) =>
  (payload?.escalationMatrix ?? []).flatMap((m) => (m.selectedContacts ?? []).map((c) => c.name))
check(
  'warning matrix drops the critical-only recipient too',
  matrixNames(warningWrite?.body).includes('Rahul Sharma') &&
    !matrixNames(warningWrite?.body).includes('Vijay Chintala'),
  JSON.stringify(matrixNames(warningWrite?.body)),
)
check(
  'critical matrix keeps him',
  matrixNames(criticalWrite?.body).includes('Vijay Chintala') &&
    matrixNames(criticalWrite?.body).includes('Rahul Sharma'),
  JSON.stringify(matrixNames(criticalWrite?.body)),
)
check('phase C console clean', errors.length === 0, JSON.stringify(errors))

// ---------------------------------------------------------------------------
// Phase D — a severity with no in-scope base recipients is DELETED, and a
// scope-only edit is a real change

const writesBefore = writes.length
await openBase('Cooling Fan A1810')
await sevBtn('Devi lal gadri', 'warning').click() // both → critical-only
await saveDraft(2500)

check(
  'a scope-only edit re-syncs',
  writes.length > writesBefore || deletes.length > 0,
  `writes ${writesBefore}→${writes.length}, deletes ${deletes.length}`,
)
check('warning trigger deleted once nobody is in scope', deletes.length >= 1, String(deletes.length))
check(
  'no warning payload re-sent after the delete',
  !writes.slice(writesBefore).some((w) => w.body?.title?.includes('(Warning)')),
)

// Re-scope Devi to both → the warning trigger comes back.
await openBase('Cooling Fan A1810')
await sevBtn('Devi lal gadri', 'warning').click() // critical-only → both
const writesMid = writes.length
await saveDraft(2500)
check(
  're-scoping recreates the warning trigger',
  writes.slice(writesMid).some((w) => w.body?.title?.includes('(Warning)')),
  JSON.stringify(writes.slice(writesMid).map((w) => w.body?.title)),
)
check('phase D console clean', errors.length === 0, JSON.stringify(errors))

// ---------------------------------------------------------------------------
// Phase E — Excel round-trip of the Recipient Severities column

const XLSX = await import('xlsx')
const workDir = mkdtempSync(join(tmpdir(), 'cbm-sev-'))

await page.getByRole('button', { name: 'Bulk Upload' }).click()
await page.locator('.wizard').waitFor()
const dl = page.waitForEvent('download')
await page.getByRole('button', { name: /Download cbm-alerts-velocity/ }).click()
const exported = join(workDir, 'exported.xlsx')
await (await dl).saveAs(exported)

const book = XLSX.read(readFileSync(exported))
const rows = XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: '' })
const target = rows.find((r) => String(r['Device Name']).includes('Cooling Fan A1810'))
check(
  'export writes the narrowed scope only',
  String(target?.['Recipient Severities']) === 'vijay@iosense.io=critical',
  JSON.stringify(target?.['Recipient Severities']),
)

// Narrow Devi to warning in the sheet and import it back.
target['Recipient Severities'] = 'vijay@iosense.io=critical; devi@iosense.io=warning'
target.Status = 'enabled'
const outSheet = XLSX.utils.json_to_sheet(rows)
const outBook = XLSX.utils.book_new()
XLSX.utils.book_append_sheet(outBook, outSheet, 'filled')
const filled = join(workDir, 'filled.xlsx')
writeFileSync(filled, XLSX.write(outBook, { type: 'buffer', bookType: 'xlsx' }))

await page.locator('.wizard input[type="file"]').setInputFiles(filled)
await page.getByTestId('bulk-summary').waitFor({ timeout: 10000 })
const summary = await page.getByTestId('bulk-summary').textContent()
check('severities file validates cleanly', !summary?.includes('to fix'), summary ?? '')
await page.getByRole('button', { name: /^Apply / }).click()
await page.waitForTimeout(1500)
await page.getByRole('button', { name: 'Done' }).click()
await page.waitForTimeout(600)

await openBase('Cooling Fan A1810')
check(
  'imported warning-only scope shows in the picker',
  (await pressed('Devi lal gadri', 'warning')) && !(await pressed('Devi lal gadri', 'critical')),
)
check(
  'imported critical-only scope survives the trip',
  !(await pressed('Vijay Chintala', 'warning')) && (await pressed('Vijay Chintala', 'critical')),
)
await page.keyboard.press('Escape')

check('final console clean', errors.length === 0, JSON.stringify(errors))
await browser.close()
