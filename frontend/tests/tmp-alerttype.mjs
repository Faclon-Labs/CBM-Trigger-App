/**
 * Alert Type (engine nType) + per-severity durations.
 *
 * A slot can be SHARED (one wait for both severities) or SPLIT (warning and
 * critical wait different amounts); the base additionally carries the alert
 * type — Once = borderCross, Always = alwaysAlert — which splits with it.
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const recipients = ['vijay@iosense.io']
const browser = await chromium.launch()

// ─── Phase A: defaults are unchanged (borderCross, one duration) ─────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } })
  const errors = trackErrors(page)
  const writes = []
  await stubPlatform(page, {
    alertConfig: {
      version: 1,
      devices: {
        FLVM_A1810: {
          velocity: { enabled: true, base: { time: 30, timeFormat: 'minute', recipients }, escalations: [] },
        },
      },
    },
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.locator('.sync-status-button').click()
  await page.locator('.page-header-actions', { hasText: 'Triggers synced' }).waitFor({ timeout: 20000 })

  const posts = writes.filter((w) => w.method === 'POST')
  check('both severities created', posts.length === 2, posts.length)
  check(
    'default alert type is borderCross',
    posts.every((w) => w.body.nType === 'borderCross'),
    posts.map((w) => w.body.nType),
  )
  check(
    'shared duration → same occValue on both',
    posts.every((w) => w.body.occValue === 180),
    posts.map((w) => w.body.occValue),
  )
  check('no alert badge for the default', (await page.getByTestId('alert-badge').count()) === 0)
  check('phase A console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase B: toggle Always in the editor → alwaysAlert on the engine ────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  await stubPlatform(page, {
    alertConfig: {
      version: 1,
      devices: {
        FLVM_A1810: {
          velocity: { enabled: true, base: { time: 30, timeFormat: 'minute', recipients }, escalations: [] },
        },
      },
    },
    onSave: (body) => saves.push(body),
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  // Sync the defaults first so the flip below is an in-place UPDATE.
  await page.locator('.sync-status-button').click()
  await page.locator('.page-header-actions', { hasText: 'Triggers synced' }).waitFor({ timeout: 20000 })
  writes.length = 0

  const row = page.locator('tbody tr', { hasText: 'Cooling Fan A1810' })
  await row.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  const circle = page.getByTestId('alert-type-warning')
  check(
    'alert type circle defaults to Once',
    (await circle.getAttribute('aria-pressed')) === 'false' &&
      (await circle.getAttribute('aria-label')) === 'Alert once',
    await circle.getAttribute('aria-label'),
  )
  await circle.click()
  check(
    'circle flips to Always',
    (await circle.getAttribute('aria-pressed')) === 'true' &&
      (await circle.getAttribute('aria-label')) === 'Alert always',
    await circle.getAttribute('aria-label'),
  )
  // The control lives IN the duration row — no separate Alert Type section.
  check('no Alert Type section', (await page.locator('.alert-type').count()) === 0)
  check('circle sits inside the duration row', (await popover.locator('.buffer-row .alert-type-circle').count()) === 1)
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(2600)

  const stored = saves.at(-1)?.config?.cbmAlerts?.devices?.FLVM_A1810?.velocity?.base
  check('alert type persisted on the base', stored?.alertType === 'always', stored)
  const puts = writes.filter((w) => w.method === 'PUT')
  check('change re-synced in place (no delete/create)', puts.length === 2 && !writes.some((w) => w.method === 'POST'), writes.map((w) => w.method))
  check(
    'both triggers now carry alwaysAlert',
    puts.length === 2 && puts.every((w) => w.body.nType === 'alwaysAlert'),
    puts.map((w) => w.body.nType),
  )
  check('base cell shows the repeat badge', (await page.getByTestId('alert-badge').count()) >= 1)
  check('phase B console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase C: split durations + split alert type ─────────────────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  await stubPlatform(page, {
    alertConfig: {
      version: 1,
      devices: {
        FLVM_A1810: {
          velocity: { enabled: true, base: { time: 30, timeFormat: 'minute', recipients }, escalations: [] },
        },
      },
    },
    onSave: (body) => saves.push(body),
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)

  const row = page.locator('tbody tr', { hasText: 'Cooling Fan A1810' })
  await row.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  await popover.locator('.split-toggle input').evaluate((el) => el.click())
  await page.waitForTimeout(200)
  check('two duration fields appear', (await popover.locator('.buffer-row').count()) === 2)
  check(
    'each split row carries its own alert circle',
    (await popover.locator('.buffer-row .alert-type-circle').count()) === 2,
  )
  check(
    'warning field keeps the shared value',
    (await popover.locator('.buffer-row-warning input[type=number]').inputValue()) === '30',
  )
  await popover.locator('.buffer-row-critical input[type=number]').fill('1')
  await popover.locator('.buffer-row-critical').getByRole('button', { name: 'Hours' }).click()
  // Critical repeats, warning alerts once.
  await page.getByTestId('alert-type-critical').click()
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(2600)

  const stored = saves.at(-1)?.config?.cbmAlerts?.devices?.FLVM_A1810?.velocity?.base
  check(
    'per-severity durations stored',
    stored?.bySeverity?.warning?.time === 30 &&
      stored?.bySeverity?.warning?.timeFormat === 'minute' &&
      stored?.bySeverity?.critical?.time === 1 &&
      stored?.bySeverity?.critical?.timeFormat === 'hour',
    stored?.bySeverity,
  )
  check(
    'alert type split with it',
    stored?.bySeverity?.warning?.alertType == null &&
      stored?.bySeverity?.critical?.alertType === 'always',
    stored?.bySeverity,
  )

  const posts = writes.filter((w) => w.method === 'POST')
  const warning = posts.find((w) => w.body.title.includes('Warning'))
  const critical = posts.find((w) => w.body.title.includes('Critical'))
  check(
    'warning trigger: 30min → occ 180, borderCross',
    warning?.body.occValue === 180 && warning?.body.nType === 'borderCross',
    { occ: warning?.body.occValue, nType: warning?.body.nType },
  )
  check(
    'critical trigger: 1hr → occ 360, alwaysAlert',
    critical?.body.occValue === 360 && critical?.body.nType === 'alwaysAlert',
    { occ: critical?.body.occValue, nType: critical?.body.nType },
  )

  const cellText = await row.locator('.col-base .esc-card').textContent()
  check('base cell shows both durations', cellText?.includes('30min') === true && cellText?.includes('1hr') === true, cellText)
  check('phase C console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase D: split escalation level feeds each severity's matrix ────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } })
  const errors = trackErrors(page)
  const writes = []
  await stubPlatform(page, {
    alertConfig: {
      version: 1,
      devices: {
        FLVM_A1810: {
          velocity: {
            enabled: true,
            base: { time: 30, timeFormat: 'minute', recipients },
            escalations: [
              {
                time: 1,
                timeFormat: 'hour',
                recipients,
                bySeverity: {
                  warning: { time: 1, timeFormat: 'hour' },
                  critical: { time: 2, timeFormat: 'hour' },
                },
              },
            ],
          },
        },
      },
    },
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.locator('.sync-status-button').click()
  await page.locator('.page-header-actions', { hasText: 'Triggers synced' }).waitFor({ timeout: 20000 })

  const posts = writes.filter((w) => w.method === 'POST')
  const matrixOf = (severity) =>
    posts.find((w) => w.body.title.includes(severity))?.body.escalationMatrix?.[0]?.condition
  // A SPLIT level over a 30min base: each severity divides by that same base,
  // so warning 1hr = 2 repeats and critical 2hr = 4. The counts differ per
  // severity even though one level object produced both.
  check(
    'warning matrix waits 1hr = 2 base repeats',
    JSON.stringify(matrixOf('Warning')) === JSON.stringify({ occValue: 2, timeFormat: 'hour', time: 1 }),
    matrixOf('Warning'),
  )
  check(
    'critical matrix waits 2hr = 4 base repeats',
    JSON.stringify(matrixOf('Critical')) === JSON.stringify({ occValue: 4, timeFormat: 'hour', time: 2 }),
    matrixOf('Critical'),
  )
  const levelCell = await page
    .locator('tbody tr', { hasText: 'Cooling Fan A1810' })
    .locator('.col-escalation .esc-card')
    .first()
    .textContent()
  check('level cell shows 1hr · 2hr', levelCell?.includes('1hr') === true && levelCell?.includes('2hr') === true, levelCell)
  check('phase D console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase E: the duration row lines up in both modes ────────────────────
// A wrapping field label used to shove the input below the unit toggle.
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 } })
  const errors = trackErrors(page)
  await stubPlatform(page, {
    alertConfig: {
      version: 1,
      devices: {
        FLVM_A1810: {
          velocity: { enabled: true, base: { time: 30, timeFormat: 'minute', recipients }, escalations: [] },
        },
      },
    },
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(900)
  await page.locator('tbody tr', { hasText: 'Cooling Fan A1810' }).locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()

  const rowGeometry = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('.escalation-popover .buffer-row')].map((row) => {
        const input = row.querySelector('.fds-text-input__field').getBoundingClientRect()
        const unit = row.querySelector('.buffer-unit').getBoundingClientRect()
        const circle = row.querySelector('.alert-type-circle')?.getBoundingClientRect()
        const pop = document.querySelector('.escalation-popover').getBoundingClientRect()
        return {
          unitOffset: Math.round(unit.top - input.top),
          circleOffset: circle ? Math.round(circle.top - input.top) : 0,
          overflow: Math.round(row.getBoundingClientRect().right - (pop.right - 16)),
        }
      }),
    )

  const shared = await rowGeometry()
  check(
    'shared row: input, unit toggle and circle share a top edge',
    shared.length === 1 && Math.abs(shared[0].unitOffset) <= 2 && Math.abs(shared[0].circleOffset) <= 2,
    shared,
  )
  check('shared row fits the popover', shared[0].overflow <= 0, shared[0].overflow)

  await popover.locator('.split-toggle input').evaluate((el) => el.click())
  await page.waitForTimeout(250)
  const split = await rowGeometry()
  check(
    'split rows: every control shares its row top edge',
    split.length === 2 && split.every((r) => Math.abs(r.unitOffset) <= 2 && Math.abs(r.circleOffset) <= 2),
    split,
  )
  check('split rows fit the popover', split.every((r) => r.overflow <= 0), split.map((r) => r.overflow))

  // An error footer under one field must not drag its controls out of line.
  await popover.locator('.buffer-row-warning input[type=number]').fill('0')
  await page.waitForTimeout(200)
  const errored = await rowGeometry()
  check(
    'alignment survives an error footer',
    errored.every((r) => Math.abs(r.unitOffset) <= 2 && Math.abs(r.circleOffset) <= 2),
    errored,
  )
  check('phase E console clean', errors.length === 0, errors)
  await page.close()
}

await browser.close()
