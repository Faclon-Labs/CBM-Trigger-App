/**
 * Per-recipient delivery channel (Mail / SMS), owned by the POLICY.
 *
 * Fixtures (stub-routes.mjs): c1 mail-only, c2 mail+mobile, c4 SMS-only.
 * Proves the picker defaults, the base→escalation lock, and — the point of
 * the whole feature — that the engine payload carries ONLY the chosen
 * addresses (the platform ticks whatever it finds, so pruning IS the channel).
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = trackErrors(page)
// The stub reports engine writes through onTriggerWrite; collect the ones
// that carry a payload (POST creates and PUT updates).
const writes = []
await stubPlatform(page, {
  onTriggerWrite: (w) => {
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
const channelBtn = (name, which) =>
  recipientRow(name).locator(`[data-channel="${which}"]`)

// ---------------------------------------------------------------------------
// Phase A — picker defaults and per-contact reachability

await openBase('Cooling Fan A1810')

// Unselected rows carry no channel control at all.
check(
  'no channel control until the recipient is picked',
  (await recipientRow('Vijay Chintala').locator('[data-channel]').count()) === 0,
)

await recipientRow('Vijay Chintala').click()
check('mail is the default channel', (await channelBtn('Vijay Chintala', 'email').getAttribute('aria-pressed')) === 'true')
check('sms is off by default', (await channelBtn('Vijay Chintala', 'sms').getAttribute('aria-pressed')) === 'false')

// c1 (Devi) has no mobile → the SMS icon must not exist on that row.
await recipientRow('Devi lal gadri').click()
check(
  'contact with no phone has no SMS icon',
  (await channelBtn('Devi lal gadri', 'sms').count()) === 0 &&
    (await channelBtn('Devi lal gadri', 'email').count()) === 1,
)

// c4 (Sandeep) has no email → SMS is pre-selected and mail is absent.
await recipientRow('Sandeep Rao').click()
check(
  'SMS-only contact has no mail icon',
  (await channelBtn('Sandeep Rao', 'email').count()) === 0,
)
check(
  'SMS-only contact defaults to SMS',
  (await channelBtn('Sandeep Rao', 'sms').getAttribute('aria-pressed')) === 'true',
)

// Both channels at once, and the last one can never be turned off.
await channelBtn('Vijay Chintala', 'sms').click()
check(
  'both channels selectable together',
  (await channelBtn('Vijay Chintala', 'email').getAttribute('aria-pressed')) === 'true' &&
    (await channelBtn('Vijay Chintala', 'sms').getAttribute('aria-pressed')) === 'true',
)
await channelBtn('Sandeep Rao', 'sms').click()
check(
  'turning off the only channel is refused',
  (await channelBtn('Sandeep Rao', 'sms').getAttribute('aria-pressed')) === 'true',
)

// Clicking a channel must not toggle the row's selection.
check(
  'channel click does not deselect the row',
  (await recipientRow('Vijay Chintala').getAttribute('class'))?.includes('is-selected') === true,
)

// Vijay = both, Devi = mail. Drop Sandeep so the payload assertions below
// only involve the two email-bearing contacts.
await recipientRow('Sandeep Rao').click()
await page.locator('.escalation-popover').getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(500)
check('phase A console clean', errors.length === 0, JSON.stringify(errors))

// ---------------------------------------------------------------------------
// Phase B — the channel is owned by the POLICY, locked in later slots

await row('Cooling Fan A1810').locator('.col-escalation .esc-card').first().click()
await page.locator('.escalation-popover').waitFor()
await recipientRow('Vijay Chintala').click()

const lockedMail = channelBtn('Vijay Chintala', 'email')
check(
  'channel set in Base shows locked in the escalation',
  (await lockedMail.getAttribute('aria-disabled')) === 'true',
)
check(
  'locked control still shows the inherited value',
  (await lockedMail.getAttribute('aria-pressed')) === 'true' &&
    (await channelBtn('Vijay Chintala', 'sms').getAttribute('aria-pressed')) === 'true',
)
// force: aria-disabled already makes Playwright refuse the click, so bypass
// actionability to prove the HANDLER ignores it too, not just the a11y layer.
await channelBtn('Vijay Chintala', 'sms').click({ force: true })
check(
  'clicking a locked control changes nothing',
  (await channelBtn('Vijay Chintala', 'sms').getAttribute('aria-pressed')) === 'true',
)

// A recipient NOT yet in this policy is owned by this slot → editable.
await recipientRow('Rahul Sharma').click()
check(
  'a recipient new to the policy is editable here',
  (await channelBtn('Rahul Sharma', 'email').getAttribute('aria-disabled')) === null,
)

// 60min = 2 base repeats; 45min would be 1.5 and the level would be skipped.
await page.locator('.escalation-popover .buffer-row input').first().fill('60')
await page.locator('.escalation-popover').getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(600)
check('phase B console clean', errors.length === 0, JSON.stringify(errors))

// ---------------------------------------------------------------------------
// Phase C — the payload carries ONLY the chosen addresses

await row('Cooling Fan A1810').locator('.status-cell .fds-switch, .status-cell input').first().click()
await page.waitForTimeout(2500)

check('triggers were written to the engine', writes.length > 0, String(writes.length))

const contactsIn = (payload) => payload?.selectedContacts ?? []
const byName = (payload, name) => contactsIn(payload).find((c) => c.name === name)
const withBase = writes.find((c) => byName(c.body, 'Vijay Chintala'))

const vijay = byName(withBase?.body, 'Vijay Chintala')
check(
  'both-channel recipient keeps mail AND mobile',
  vijay?.emails?.length === 1 && vijay?.mobiles?.length === 1,
  JSON.stringify(vijay),
)

const devi = byName(withBase?.body, 'Devi lal gadri')
check(
  'mail-only recipient is sent with NO mobiles',
  devi?.emails?.length === 1 && devi?.mobiles?.length === 0,
  JSON.stringify(devi),
)

check(
  'whatsapp/calls are never forwarded',
  contactsIn(withBase?.body).every((c) => c.whatsapp?.length === 0 && c.calls?.length === 0),
)

// The escalation matrix must agree with the base for the same person.
const matrixVijay = withBase?.body?.escalationMatrix
  ?.flatMap((m) => m.selectedContacts ?? [])
  .find((c) => c.name === 'Vijay Chintala')
check(
  'matrix carries the same channel as the base',
  matrixVijay != null &&
    matrixVijay.emails.length === vijay.emails.length &&
    matrixVijay.mobiles.length === vijay.mobiles.length,
  JSON.stringify(matrixVijay),
)

// ---------------------------------------------------------------------------
// Phase D — a channel-only edit is a real change, not a no-op

const writesBefore = writes.length
await openBase('Cooling Fan A1810')
await channelBtn('Vijay Chintala', 'sms').click() // both → mail only
await page.locator('.escalation-popover').getByRole('button', { name: 'Save' }).click()
await page.waitForTimeout(2500)

check(
  'a channel-only edit re-syncs the trigger',
  writes.length > writesBefore,
  `before=${writesBefore} after=${writes.length}`,
)
const resent = [...writes].reverse().find((c) => byName(c.body, 'Vijay Chintala'))
check(
  'the re-sent payload drops the mobile',
  byName(resent?.body, 'Vijay Chintala')?.mobiles?.length === 0,
  JSON.stringify(byName(resent?.body, 'Vijay Chintala')),
)

check('phase D console clean', errors.length === 0, JSON.stringify(errors))
await browser.close()
