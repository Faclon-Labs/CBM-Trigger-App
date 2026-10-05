/**
 * Own-document storage: the alert config lives in AISDK_CBM_ALERTS. A
 * legacy config in the shared AISDK document is read once as the migration
 * source; the shared document is never written again (it is what hit the
 * platform's 413 size cap), and once the own document exists it wins.
 */
import { chromium } from 'playwright'
import { stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5174'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const legacy = {
  version: 1,
  devices: {
    FLVM_A1810: {
      velocity: {
        enabled: true,
        base: { occValue: 180, time: 30, timeFormat: 'minute', recipients: ['devi@iosense.io'] },
        escalations: [],
      },
    },
  },
}
const browser = await chromium.launch()
const row = (page, name) => page.locator('tbody tr', { hasText: name })

// 1. Legacy only → loads from AISDK, first save CREATES the own doc.
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const saves = []
  const counters = await stubPlatform(page, { alertConfig: legacy, onSave: (b) => saves.push(b) })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page.waitForTimeout(800)
  check('legacy policy visible after migration read', (await row(page, 'Cooling Fan A1810').textContent())?.includes('Enabled') === true)

  await row(page, 'Drive Motor A1811').locator('.status-cell label').click()
  await page.waitForTimeout(1800)
  check('first save went to the own document', saves.some((b) => b?.configType === 'AISDK_CBM_ALERTS'), saves.map((b) => b?.configType))
  check('the shared AISDK document was never written', counters.legacyWrites === 0, counters.legacyWrites)
  check('own document holds the migrated policy', counters.lastAlerts?.devices?.FLVM_A1810?.velocity?.enabled === true)

  // 2. Reload: the own document now exists and is the source.
  await page.reload()
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page.waitForTimeout(800)
  check('policy survives a reload from the own document', (await row(page, 'Cooling Fan A1810').textContent())?.includes('Enabled') === true)
  await row(page, 'Feed Pump A1812').locator('.status-cell label').click()
  await page.waitForTimeout(1800)
  check('later saves PUT the own document, still never the shared one', counters.legacyWrites === 0 && saves.filter((b) => b?.configType === 'AISDK_CBM_ALERTS').length >= 2)
  check('console clean', errors.length === 0, errors)
  await page.close()
}

// 3. Both documents exist with different content → the own document wins.
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const own = JSON.parse(JSON.stringify(legacy))
  own.devices.FLVM_A1810.velocity.enabled = false
  await stubPlatform(page, { alertConfig: legacy, alertsConfig: own })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page.waitForTimeout(800)
  check('own document wins over the legacy one', (await row(page, 'Cooling Fan A1810').textContent())?.includes('Disabled') === true)
  await page.close()
}

await browser.close()
