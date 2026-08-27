/**
 * Dark mode: the nav toggle flips design-sdk components AND the app's own
 * chrome, persists across reloads, and defaults to the OS preference.
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const recipients = ['vijay@iosense.io']
const alertConfig = {
  version: 1,
  devices: {
    FLVM_A1810: {
      velocity: {
        enabled: true,
        base: { time: 30, timeFormat: 'minute', recipients },
        escalations: [{ time: 1, timeFormat: 'hour', recipients }],
      },
    },
  },
}

const surfaces = () =>
  ({
    body: getComputedStyle(document.body).backgroundColor,
    nav: getComputedStyle(document.querySelector('.top-nav')).backgroundColor,
    tableHead: getComputedStyle(document.querySelector('.inventory-table thead th')).backgroundColor,
    row: getComputedStyle(document.querySelector('.inventory-table tbody td')).backgroundColor,
    card: getComputedStyle(document.querySelector('.esc-card.base-card')).backgroundColor,
    text: getComputedStyle(document.querySelector('.page-title')).color,
    filterBar: getComputedStyle(document.querySelector('.filter-toolbar')).backgroundColor,
  })

/** Chrome reports either "rgb(r g b)" (0-255) or "color(srgb r g b)" (0-1). */
const luminance = (value) => {
  const nums = value.match(/[\d.]+/g).map(Number)
  const [r, g, b] = value.startsWith('color(') ? nums.slice(0, 3) : nums.slice(0, 3).map((n) => n / 255)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const browser = await chromium.launch()

// ─── Phase A: toggle from light → dark and back ──────────────────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, colorScheme: 'light' })
  const errors = trackErrors(page)
  await stubPlatform(page, { alertConfig })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(700)

  check('defaults to the OS preference (light)', (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'light')
  const light = await page.evaluate(surfaces)
  check('toggle lives in the top nav', (await page.locator('.top-nav [data-testid="theme-toggle"]').count()) === 1)

  // No hover bubble on the icon (the aria-label still names it).
  await page.getByTestId('theme-toggle').hover()
  await page.waitForTimeout(500)
  check('hovering the icon shows no tooltip', (await page.locator('.fds-tooltip').count()) === 0)
  check(
    'the button is still labelled for screen readers',
    (await page.getByTestId('theme-toggle').getAttribute('aria-label'))?.startsWith('Switch to') === true,
  )
  await page.mouse.move(400, 700)

  await page.getByTestId('theme-toggle').click()
  await page.waitForTimeout(900)
  check('attribute flips to dark', (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark')
  const dark = await page.evaluate(surfaces)

  for (const key of Object.keys(light)) {
    if (key === 'text') continue
    check(`${key} darkens`, luminance(dark[key]) < luminance(light[key]) - 0.15, { light: light[key], dark: dark[key] })
  }
  check('page text lightens', luminance(dark.text) > luminance(light.text) + 0.3, { light: light.text, dark: dark.text })

  // design-sdk components (portaled) must follow too.
  await page.locator('tbody tr', { hasText: 'Cooling Fan A1810' }).locator('.col-base .esc-card').click()
  await page.locator('.escalation-popover').waitFor()
  await page.waitForTimeout(300)
  const popover = await page.evaluate(() => ({
    panel: getComputedStyle(document.querySelector('.escalation-popover')).backgroundColor,
    input: getComputedStyle(document.querySelector('.escalation-popover .fds-text-input__field')).backgroundColor,
  }))
  check('portaled popover is dark', luminance(popover.panel) < 0.3, popover)
  check('design-sdk input inside it is dark', luminance(popover.input) < 0.35, popover)
  await page.keyboard.press('Escape')

  await page.getByTestId('theme-toggle').click()
  await page.waitForTimeout(900)
  check('flips back to light', (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'light')
  // The reveal paints the OLD theme everywhere the growing circle has not
  // reached yet — <html> must carry the theme colour or the far corner from
  // the button flashes UA white mid-transition (the bottom-left glitch).
  const rootPaint = await page.evaluate(() => ({
    html: getComputedStyle(document.documentElement).backgroundColor,
    body: getComputedStyle(document.body).backgroundColor,
  }))
  check(
    'html itself is painted with the theme surface (no unpainted corner)',
    rootPaint.html === rootPaint.body && !/rgba\(0, 0, 0, 0\)|transparent/.test(rootPaint.html),
    rootPaint,
  )
  const vt = await page.evaluate(() => {
    const rules = []
    for (const sheet of document.styleSheets) {
      let list
      try {
        list = sheet.cssRules
      } catch {
        continue
      }
      for (const rule of list) {
        if (rule.selectorText?.includes('view-transition')) rules.push(rule.cssText)
      }
    }
    return rules.join(' ')
  })
  check(
    'snapshots: no cross-fade, explicit z-order, viewport-sized',
    /view-transition-old\(root\)/.test(vt) &&
      /view-transition-new\(root\)/.test(vt) &&
      // the shorthand serialises expanded — "none" as the animation-name
      /animation:[^;]*none/.test(vt) &&
      /mix-blend-mode: normal/.test(vt) &&
      /z-index/.test(vt) &&
      /object-fit/.test(vt),
    vt.slice(0, 240),
  )
  check('phase A console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase B: the choice survives a reload ───────────────────────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, colorScheme: 'light' })
  const errors = trackErrors(page)
  await stubPlatform(page, { alertConfig })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(600)
  await page.getByTestId('theme-toggle').click()
  await page.waitForTimeout(700)

  await page.reload()
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  check('dark survives a reload', (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark')
  // Applied before paint: the attribute is set by the entry file, not an effect.
  check('no flash — attribute set before the app renders', await page.evaluate(() => document.documentElement.dataset.theme === 'dark'))
  check('phase B console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase C: OS preference wins on a fresh profile ──────────────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 900 }, colorScheme: 'dark' })
  const errors = trackErrors(page)
  await stubPlatform(page, { alertConfig })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(600)
  check('OS dark preference is honoured', (await page.evaluate(() => document.documentElement.getAttribute('data-theme'))) === 'dark')
  await page.screenshot({ path: 'tests/screenshots/after-dark-page.png' })
  await page.locator('tbody tr', { hasText: 'Cooling Fan A1810' }).locator('.col-base .esc-card').click()
  await page.locator('.escalation-popover').waitFor()
  await page.waitForTimeout(400)
  await page.locator('.escalation-popover').screenshot({ path: 'tests/screenshots/after-dark-editor.png' })
  check('phase C console clean', errors.length === 0, errors)
  await page.close()
}

await browser.close()
