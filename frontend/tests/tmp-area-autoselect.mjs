/**
 * Automatic area-source selection: the Area column reads the first "Filter N"
 * asset property with at least TWO distinct values — a filter holding one
 * common name (or nothing) cannot distinguish areas and is skipped for the
 * next. No settings UI is involved; the gear/modal was removed.
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + detail}`)

const browser = await chromium.launch()

const openWith = async (assetProperties) => {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = trackErrors(page)
  await stubPlatform(page, assetProperties ? { assetProperties } : {})
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page.waitForTimeout(600)
  const areaCell = await page
    .locator('.inventory-table tbody tr')
    .first()
    .locator('.col-area')
    .textContent()
  return { page, errors, areaCell }
}

// ---------------------------------------------------------------------------
// Default account: Filter 1 already has 3 distinct areas → used as before.
{
  const { page, errors, areaCell } = await openWith(null)
  check('Filter 1 with several areas is used unchanged', areaCell?.includes('Boiler') === true, areaCell ?? '')
  check('the settings gear is gone from the nav', (await page.getByTestId('settings-button').count()) === 0)
  check('default account console clean', errors.length === 0, JSON.stringify(errors))
  await page.close()
}

// Filter 1 = ONE common name on every asset → skip to Filter 2.
{
  const { page, errors, areaCell } = await openWith([
    { propertyName: 'Filter 1', propertyValue: 'JSW' },
    { propertyName: 'Filter 2', propertyValue: 'Zone North' },
    { propertyName: 'Filter 2', propertyValue: 'Zone South' },
    { propertyName: 'Filter 3', propertyValue: 'Plant X' },
  ])
  check(
    'one common name in Filter 1 → areas come from Filter 2',
    areaCell?.includes('Zone North') === true && areaCell?.includes('JSW') === false,
    areaCell ?? '',
  )
  // The Area FILTER options follow the same source.
  await page.locator('.filter-field').first().click()
  await page.waitForTimeout(300)
  const menu = await page.locator('.fds-select-input__popover').textContent()
  check(
    'area filter options come from Filter 2 too',
    menu?.includes('Zone South') === true && menu?.includes('JSW') === false,
    menu ?? '',
  )
  check('skip-to-2 console clean', errors.length === 0, JSON.stringify(errors))
  await page.close()
}

// Filter 1 AND Filter 2 single-valued → Filter 3.
{
  const { page, errors, areaCell } = await openWith([
    { propertyName: 'Filter 1', propertyValue: 'JSW' },
    { propertyName: 'Filter 2', propertyValue: 'Mumbai' },
    { propertyName: 'Filter 3', propertyValue: 'Plant X' },
    { propertyName: 'Filter 3', propertyValue: 'Plant Y' },
  ])
  check(
    'two single-valued filters → areas come from Filter 3',
    areaCell?.includes('Plant') === true && areaCell?.includes('JSW') === false,
    areaCell ?? '',
  )
  check('skip-to-3 console clean', errors.length === 0, JSON.stringify(errors))
  await page.close()
}

// Everything single/empty: show the one common name, never "Unknown".
{
  const { page, errors, areaCell } = await openWith([
    { propertyName: 'Filter 1', propertyValue: 'JSW' },
  ])
  check(
    'all filters single-valued → the common name still shows',
    areaCell?.includes('JSW') === true && areaCell?.includes('Unknown') === false,
    areaCell ?? '',
  )
  check('all-single console clean', errors.length === 0, JSON.stringify(errors))
  await page.close()
}

await browser.close()
