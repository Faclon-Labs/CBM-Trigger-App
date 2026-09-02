/**
 * Escalation timing = COUNT OF BASE REPEATS, plus the two settings seams.
 *
 * The engine counts how many times the BASE trigger repeats, so an escalation
 * must be a whole multiple of its base (1hr base + 2hr level = 2). A 1.5 does
 * not fit the field, so the editor blocks it and the payload builder skips it.
 *
 * There is no settings UI yet — the panel is planned — so the non-default
 * branches are driven through the dev-only window.__cbmSettings handle.
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const recipients = ['vijay@iosense.io']
/** One device with a 1hr base, so the multiples are easy to read. */
const configWith = (escalations) => ({
  version: 1,
  devices: {
    FLVM_A1810: {
      velocity: {
        enabled: true,
        base: { time: 1, timeFormat: 'hour', recipients },
        escalations,
      },
    },
  },
})

const openPage = async (browser, { alertConfig, settings }) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = trackErrors(page)
  const writes = []
  await stubPlatform(page, {
    alertConfig,
    onTriggerWrite: (w) => {
      if (w.body && !w.rejected) writes.push(w)
    },
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  if (settings) {
    await page.evaluate((s) => window.__cbmSettings.set(s), settings)
  }
  await page.waitForTimeout(600)
  return { page, errors, writes }
}

const browser = await chromium.launch()

// ---------------------------------------------------------------------------
// Phase A — the editor enforces whole multiples

{
  const { page, errors } = await openPage(browser, { alertConfig: configWith([]) })
  const row = page.locator('.inventory-table tbody tr', { hasText: 'Cooling Fan A1810' })
  await row.locator('.col-escalation .esc-card').first().click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  const amount = popover.locator('.buffer-row input').first()

  // 90min against a 1hr base = 1.5 → refused, with the ratio named.
  await amount.fill('90')
  await page.waitForTimeout(200)
  const err = await popover.locator('.fds-text-input__error, [class*="error"]').first().textContent()
  check(
    '1hr30 against a 1hr base is refused',
    (err ?? '').includes('1.5') && (err ?? '').toLowerCase().includes('whole base repeats'),
    err ?? '(no error shown)',
  )
  check(
    'the refusal suggests valid neighbours',
    (err ?? '').includes('1hr') && (err ?? '').includes('2hr'),
    err ?? '',
  )

  // 2hr = exactly 2 repeats → accepted, and the hint says so.
  await amount.fill('120')
  await page.waitForTimeout(200)
  const hint = await popover.getByTestId('condition-hint').textContent()
  check(
    '2hr is accepted and reads as 2 base repeats',
    (hint ?? '').includes('2 ×') && (hint ?? '').includes('1hr base limit'),
    hint ?? '(no hint)',
  )
  check(
    'the hint states when it actually fires',
    (hint ?? '').includes('2hr after the breach starts'),
    hint ?? '',
  )
  check('phase A console clean', errors.length === 0, JSON.stringify(errors))
  await page.close()
}

// ---------------------------------------------------------------------------
// Phase B — the BASE editor looks downward too

{
  const { page, errors } = await openPage(browser, {
    alertConfig: configWith([{ time: 2, timeFormat: 'hour', recipients }]),
  })
  const row = page.locator('.inventory-table tbody tr', { hasText: 'Cooling Fan A1810' })
  await row.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  // The field inherits the base's own unit (hours) — switch to minutes first,
  // or "50" would read as 50 HOURS and trip the ordering rule instead.
  await popover.getByRole('button', { name: 'Minutes' }).click()
  // 50min would leave the existing 2hr level at 2.4 repeats.
  await popover.locator('.buffer-row input').first().fill('50')
  await page.waitForTimeout(200)
  const err = await popover.locator('.fds-text-input__error, [class*="error"]').first().textContent()
  check(
    'a base that breaks an existing level is refused',
    (err ?? '').includes('2hr') && (err ?? '').includes('2.4'),
    err ?? '(no error shown)',
  )
  check('phase B console clean', errors.length === 0, JSON.stringify(errors))
  await page.close()
}

// ---------------------------------------------------------------------------
// Phase C — the payload carries the count, and a bad level is skipped

{
  const { page, writes } = await openPage(browser, {
    alertConfig: configWith([
      { time: 2, timeFormat: 'hour', recipients },
      { time: 4, timeFormat: 'hour', recipients },
    ]),
  })
  await page.locator('.sync-status-button').click()
  await page.waitForTimeout(3000)
  const matrix = writes.find((w) => w.body?.escalationMatrix?.length)?.body?.escalationMatrix ?? []
  check(
    'levels send base-repeat counts (2hr→2, 4hr→4) not poll occurrences',
    matrix[0]?.condition?.occValue === 2 && matrix[1]?.condition?.occValue === 4,
    JSON.stringify(matrix.map((m) => m.condition)),
  )
  check(
    'the level keeps its own absolute duration in time/timeFormat',
    matrix[0]?.condition?.time === 2 && matrix[0]?.condition?.timeFormat === 'hour',
    JSON.stringify(matrix[0]?.condition),
  )
  check(
    'the base still sends poll occurrences (1hr / 10s = 360)',
    writes[0]?.body?.occValue === 360,
    String(writes[0]?.body?.occValue),
  )
  await page.close()
}

// A non-divisible level can only arrive from a path that bypasses the editor
// (bulk across mixed bases, paste, import) — it must be skipped, never sent
// as a fraction.
{
  const { page, writes } = await openPage(browser, {
    alertConfig: configWith([{ time: 90, timeFormat: 'minute', recipients }]),
  })
  await page.locator('.sync-status-button').click()
  await page.waitForTimeout(3000)
  const post = writes.find((w) => w.body?.title)
  check(
    'a 1.5× level is skipped, not rounded or sent as a fraction',
    (post?.body?.escalationMatrix ?? []).length === 0,
    JSON.stringify(post?.body?.escalationMatrix),
  )
  const warned = await page.locator('.page-header-actions').textContent()
  check('the skip is surfaced, not silent', /\d/.test(warned ?? ''), warned ?? '')
  await page.close()
}

// ---------------------------------------------------------------------------
// Phase D — settings seams (no UI yet; driven through the dev handle)

{
  const { page, writes } = await openPage(browser, {
    alertConfig: configWith([{ time: 2, timeFormat: 'hour', recipients }]),
    settings: { pollIntervalSeconds: 30 },
  })
  await page.locator('.sync-status-button').click()
  await page.waitForTimeout(3000)
  const post = writes.find((w) => w.body?.title)
  check(
    'poll rate 30s: the base sends 120, not 360',
    post?.body?.occValue === 120,
    String(post?.body?.occValue),
  )
  check(
    'poll rate does NOT affect the escalation count',
    post?.body?.escalationMatrix?.[0]?.condition?.occValue === 2,
    JSON.stringify(post?.body?.escalationMatrix?.[0]?.condition),
  )
  // The hint must read the setting, never a hardcoded "10s".
  const row = page.locator('.inventory-table tbody tr', { hasText: 'Cooling Fan A1810' })
  await row.locator('.col-base .esc-card').click()
  const hint = await page.locator('.escalation-popover').getByTestId('condition-hint').textContent()
  check('the base hint reports the configured rate', (hint ?? '').includes('30s'), hint ?? '')
  await page.close()
}

// The matrix whitelist rollback: with the setting OFF the rich copy goes out
// again. Covered so the switch still works the day the platform genuinely
// lifts the restriction (2026-08-31: it had not).
{
  const { page, writes } = await openPage(browser, {
    alertConfig: configWith([{ time: 2, timeFormat: 'hour', recipients }]),
    settings: { sanitizeTriggerText: false },
  })
  await page.locator('.sync-status-button').click()
  await page.waitForTimeout(3000)
  const m = writes.find((w) => w.body?.escalationMatrix?.length)?.body?.escalationMatrix?.[0]
  check(
    'sanitizeTriggerText off: parens and em-dash reach the matrix again',
    m?.title?.includes('(') === true && m?.message?.includes('—') === true,
    JSON.stringify(m?.title),
  )
  await page.close()
}

// The retained method: escalations go back to poll-derived occurrences and the
// whole-multiple rule stops applying.
{
  const { page, writes } = await openPage(browser, {
    alertConfig: configWith([{ time: 90, timeFormat: 'minute', recipients }]),
    settings: { escalationTiming: 'pollOccurrences' },
  })
  await page.locator('.sync-status-button').click()
  await page.waitForTimeout(3000)
  const post = writes.find((w) => w.body?.title)
  check(
    'pollOccurrences mode: 90min level sends 540, not a base multiple',
    post?.body?.escalationMatrix?.[0]?.condition?.occValue === 540,
    JSON.stringify(post?.body?.escalationMatrix?.[0]?.condition),
  )
  const row = page.locator('.inventory-table tbody tr', { hasText: 'Cooling Fan A1810' })
  await row.locator('.col-escalation .esc-card').first().click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  await popover.locator('.buffer-row input').first().fill('90')
  await page.waitForTimeout(200)
  const errCount = await popover.locator('.fds-text-input__error').count()
  check('pollOccurrences mode: the multiple rule does not fire', errCount === 0, String(errCount))
  await page.close()
}

await browser.close()
