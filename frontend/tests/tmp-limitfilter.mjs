/**
 * Excel-style value filters on the Warning/Critical limit sub-headers:
 * hover-revealed funnel icon, multi-select value dropdown, AND-combining
 * across both bounds, chips, and sensor-switch reset.
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
const errors = trackErrors(page)
await stubPlatform(page, {
  alertConfig: {
    version: 1,
    devices: {
      // Manual override differentiates one device's effective warning limit.
      FLVM_A1810: { velocity: { enabled: false, escalations: [], thresholdOverride: { warning: 9.9, critical: 22 } } },
    },
  },
})
await page.goto(`${BASE_URL}/?token=one-time`)
await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
await page.waitForTimeout(600)

const rowCount = () => page.locator('tbody tr').count()
check('4 rows before filtering', (await rowCount()) === 4, await rowCount())

// Warning header: funnel hidden until hover, revealed on hover.
const warningHeader = page.getByTestId('limit-header-warning')
const warningTrigger = warningHeader.locator('.header-filter-trigger')
const hiddenOpacity = await warningTrigger.evaluate((el) => getComputedStyle(el).opacity)
await warningHeader.hover()
await page.waitForTimeout(250)
const hoverOpacity = await warningTrigger.evaluate((el) => getComputedStyle(el).opacity)
check('funnel hidden until hover', hiddenOpacity === '0' && hoverOpacity === '1', `${hiddenOpacity} → ${hoverOpacity}`)

// Open the dropdown: distinct effective values (override included).
await warningTrigger.locator('button').click()
const menu = page.locator('.header-filter-menu')
await menu.waitFor()
const menuText = await menu.textContent()
check('dropdown lists distinct values', menuText?.includes('4.5 mm/s') === true && menuText?.includes('9.9 mm/s') === true, menuText)

// Select 9.9 → only the overridden device remains; menu stays open (multi).
await menu.getByText('9.9 mm/s').click()
await page.waitForTimeout(300)
check('filter narrows to the overridden device', (await rowCount()) === 1, await rowCount())
check('menu stays open for multi-select', await menu.isVisible())
const visibleRow = await page.locator('tbody tr').textContent()
check('remaining row is Cooling Fan A1810', visibleRow?.includes('Cooling Fan A1810') === true, visibleRow)

// Also select 4.5 → both value groups pass again.
await menu.getByText('4.5 mm/s').click()
await page.waitForTimeout(300)
check('second value widens the filter', (await rowCount()) === 4, await rowCount())
// Deselect 4.5 → back to the 9.9-only view.
await menu.getByText('4.5 mm/s').click()
await page.waitForTimeout(300)
check('deselecting a value works', (await rowCount()) === 1, await rowCount())

// Close, funnel stays visible while the filter is active.
await page.locator('.page-title').click()
check('menu closed on outside click', !(await menu.isVisible()))
const activeOpacity = await warningTrigger.evaluate((el) => getComputedStyle(el).opacity)
check('funnel stays visible while active', activeOpacity === '1', activeOpacity)

// With only the warning filter active, its own dropdown still offers every
// selectable value (self-exclusion — you can widen your selection).
await warningTrigger.locator('button').click()
await menu.waitFor()
const ownMenuText = await menu.textContent()
check(
  'own column keeps all its selectable values',
  ownMenuText?.includes('4.5 mm/s') === true && ownMenuText?.includes('9.9 mm/s') === true,
  ownMenuText,
)
await page.locator('.page-title').click()

// Cascading: with warning=9.9 active, the critical dropdown offers only
// values present in the MATCHING rows (22), not the whole column (11.2).
await page.getByTestId('limit-header-critical').locator('.header-filter-trigger button').click()
await menu.waitFor()
const criticalMenuText = await menu.textContent()
check(
  'critical options cascade from the warning filter',
  criticalMenuText?.includes('22 mm/s') === true && criticalMenuText?.includes('11.2 mm/s') === false,
  criticalMenuText,
)
await menu.getByText('22 mm/s').click()
await page.waitForTimeout(300)
check('critical filter combines (AND)', (await rowCount()) === 1, await rowCount())
await page.locator('.page-title').click()

// Chips for both bounds; dismissing the warning chip restores all rows.
const chips = page.getByTestId('active-filters')
const chipsText = await chips.textContent()
check('chips show both limit filters', chipsText?.includes('Warning: 9.9 mm/s') === true && chipsText?.includes('Critical: 22 mm/s') === true, chipsText)
// Dismissing the warning chip keeps the critical filter active (still 1
// matching row); Clear all restores everything.
await chips.locator('button').first().click()
await page.waitForTimeout(300)
check('warning chip dismissed, critical still filters', (await rowCount()) === 1, await rowCount())
await chips.getByText('Clear all').click()
await page.waitForTimeout(300)
check('clear all restores rows', (await rowCount()) === 4, await rowCount())

// Switching sensors resets limit filters (values are sensor-specific).
await page.getByRole('combobox', { name: 'Sensor' }).click()
await page.getByRole('menuitemradio', { name: 'Temperature' }).click()
await page.waitForTimeout(400)
const chipsAfterSwitch = await page.getByTestId('active-filters').count()
check('sensor switch clears limit filters', chipsAfterSwitch === 0 && (await rowCount()) === 4, chipsAfterSwitch)

// ─── Chip row: one tick per checkbox, no hover wash, matched heights ─────
{
  const area = page.locator('.filter-field').first()
  await area.locator('[role=combobox]').click()
  await page.waitForTimeout(300)
  const menu = page.locator('.fds-select-input__popover').first()
  await menu.locator('.fds-action-list-item').nth(1).click()
  await page.waitForTimeout(300)

  const box = menu.locator(".fds-action-list-item[aria-checked='true'] .fds-action-list-item__checkbox-box").first()
  check(
    'checked box draws exactly one tick (SDK svg only)',
    (await box.locator('svg').count()) === 1 &&
      (await box.evaluate((el) => getComputedStyle(el, '::after').content)) === 'none',
  )

  const rowBg = (i) =>
    menu.locator('.fds-action-list-item').nth(i).evaluate((el) => getComputedStyle(el).backgroundColor)
  const restingRow = await rowBg(0)
  await menu.locator('.fds-action-list-item').nth(0).hover()
  await page.waitForTimeout(250)
  check('menu rows have no hover wash', (await rowBg(0)) === restingRow, restingRow)

  await page.keyboard.press('Escape')
  await page.waitForTimeout(300)
  const heights = await page.evaluate(() => {
    const h = (sel) => Math.round(document.querySelector(sel).getBoundingClientRect().height)
    return { chip: h('.filter-active-chips .fds-tag'), clearAll: h('.filter-clear-chip .fds-btn') }
  })
  check('Clear all is the same height as the filter chips', heights.chip === heights.clearAll, heights)
}

console.log('console errors:', JSON.stringify(errors))
await browser.close()
