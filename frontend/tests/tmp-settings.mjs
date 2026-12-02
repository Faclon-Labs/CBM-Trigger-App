/**
 * Settings modal (gear beside Bulk Upload): persisted AISDK_CBM_SETTINGS
 * doc, appSettings hydration before sync, the Asset Type dimension
 * toggle, Area composition from multiple master-asset filters, cluster
 * policy migration on grouping changes, the automatic Cluster landing
 * view, and the Inter typography load.
 */
import { chromium } from 'playwright'
import { createEngine, stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const RECIPIENTS = ['vijay@iosense.io']
const ELEC_KEY = 'Boiler|Electrical|velocity|4.5/11.2'
const MECH_KEY = 'Boiler|Mechanical|velocity|4.5/11.2'
const clusterEntry = (shortName, time = 30) => ({
  policy: {
    enabled: true,
    base: { occValue: 180, time, timeFormat: 'minute', recipients: RECIPIENTS },
    escalations: [],
  },
  shortName,
})

const openSettings = async (page) => {
  await page.getByTestId('open-settings').click()
  await page.getByTestId('settings-form').waitFor()
}

const browser = await chromium.launch()

// ─── Phase 1: persistence round-trip + hydration before the editors ─────
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  const counters = await stubPlatform(page, {})
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(900)

  check(
    'Inter actually loads (the SDK only ships the stack, not the files)',
    await page.evaluate(() => document.fonts.check('13px Inter')),
  )

  await openSettings(page)
  const form = page.getByTestId('settings-form')
  check(
    'defaults shown (asset type switch on, no area keys ticked)',
    (await form
      .locator('.settings-row', { hasText: 'Asset Type dimension' })
      .locator('input')
      .evaluate((el) => el.checked)) === true &&
      (await page
        .getByTestId('area-keys')
        .locator('input:checked')
        .count()) === 0,
  )
  // Advanced: poll rate 30s → saved to the settings doc.
  await form.locator('.settings-row', { hasText: 'Data poll rate' }).locator('.fds-select-input, [class*=select]').first().click()
  await page.getByText('30 seconds', { exact: true }).click()
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForTimeout(1400)
  check(
    'settings persisted to AISDK_CBM_SETTINGS (not the legacy doc)',
    counters.settingsSaves > 0 &&
      counters.lastSettings?.pollIntervalSeconds === 30 &&
      counters.legacyWrites === 0,
    { saves: counters.settingsSaves, last: counters.lastSettings },
  )
  check('phase 1 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 2: persisted settings hydrate appSettings on load ────────────
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  await stubPlatform(page, {
    settingsConfig: {
      version: 1,
      assetTypeEnabled: true,
      areaFilterKeys: [],
      escalationTiming: 'baseRepeats',
      pollIntervalSeconds: 30,
      sanitizeTriggerText: true,
    },
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(900)
  // The base-limit editor derives the occurrence hint from the poll rate.
  await page
    .locator('tbody tr', { hasText: 'Cooling Fan A1810' })
    .locator('.col-base .esc-card')
    .click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  const hint = await popover.textContent()
  check(
    'poll rate from the doc reaches the editors (hint says 30s polling)',
    hint?.includes('30s') === true,
    hint?.slice(0, 200),
  )
  check('phase 2 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 3: Asset Type OFF hides the dimension everywhere ─────────────
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  await stubPlatform(page, {
    settingsConfig: {
      version: 1,
      assetTypeEnabled: false,
      areaFilterKeys: [],
      escalationTiming: 'baseRepeats',
      pollIntervalSeconds: 10,
      sanitizeTriggerText: true,
    },
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(900)

  const headerText = await page.getByTestId('inventory-table').locator('thead').textContent()
  check('Asset Type column hidden', !headerText?.includes('Asset Type'), headerText)
  const toolbarText = await page.locator('.filter-toolbar, [class*=filter]').first().textContent()
  check('Asset Type filter hidden', !toolbarText?.includes('Asset Type'), '')

  await page.getByTestId('view-tabs').getByRole('button', { name: 'Cluster' }).click()
  const table = page.getByTestId('cluster-table')
  await table.waitFor()
  const text = await table.textContent()
  check(
    'clusters merge Electrical + Mechanical (one "Boiler Velocity 4.5/11.2" row)',
    text?.includes('Boiler Velocity 4.5/11.2') === true &&
      !text?.includes('Boiler Electrical') &&
      !text?.includes('Boiler Mechanical'),
    text,
  )
  check(
    'merged cluster holds all four devices',
    (await table.locator('tbody tr', { hasText: 'Boiler Velocity 4.5/11.2' }).textContent())?.includes(
      '4 devices',
    ) === true,
  )
  check('phase 3 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 4: Area composition Filter 1 + Filter 2 ──────────────────────
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  await stubPlatform(page, {})
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(900)

  await openSettings(page)
  const keys = page.getByTestId('area-keys')
  await keys.locator('label', { hasText: 'Filter 1' }).locator('input').evaluate((el) => el.click())
  await keys.locator('label', { hasText: 'Filter 2' }).locator('input').evaluate((el) => el.click())
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await page.waitForTimeout(1200)

  // Areas recompute from the cached platform data — no reload.
  const firstArea = await page
    .locator('tbody tr', { hasText: 'Cooling Fan A1810' })
    .locator('.col-area')
    .textContent()
  check(
    'combined areas show as "Filter1 Filter2" without a reload',
    firstArea?.includes('Boiler Zone North') === true &&
      firstArea?.includes('Boiler Zone South') === true,
    firstArea,
  )
  check('phase 4 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 5: grouping change migrates configured cluster policies ──────
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  const engine = createEngine()
  const counters = await stubPlatform(page, {
    clustersConfig: {
      version: 1,
      entries: {
        [ELEC_KEY]: clusterEntry('BOILEL1', 30),
        [MECH_KEY]: clusterEntry('BOILME1', 45),
      },
    },
    engine,
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  // Configured clusters → the app auto-lands on the Cluster view.
  await page.getByTestId('cluster-table').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1100)

  await openSettings(page)
  await page
    .getByTestId('settings-form')
    .locator('.settings-row', { hasText: 'Asset Type dimension' })
    .locator('input')
    .evaluate((el) => el.click())
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  // Destructive grouping change → explicit confirm step.
  await page.getByTestId('settings-warning').waitFor()
  check(
    'confirm step warns about rebuilding both configured clusters',
    (await page.getByTestId('settings-warning').textContent())?.includes('2 configured') === true,
  )
  await page.getByRole('button', { name: /Rebuild 2 clusters & Save/ }).click()
  await page.waitForTimeout(1600)

  const entries = counters.lastClusters?.entries ?? {}
  const mergedKey = 'Boiler|All|velocity|4.5/11.2'
  check(
    'policies migrated onto the merged key (alphabetical winner: Electrical, 30min base)',
    Object.keys(entries).length === 1 &&
      entries[mergedKey]?.policy?.base?.time === 30,
    entries,
  )
  check('phase 5 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 6: automatic landing view ────────────────────────────────────
{
  // With configured clusters → opens on Cluster view.
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  await stubPlatform(page, {
    clustersConfig: { version: 1, entries: { [ELEC_KEY]: clusterEntry('BOILEL1') } },
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('cluster-table').waitFor({ timeout: 10000 })
  check('lands on Cluster view when cluster alerts are configured', true)
  check('phase 6a console clean', errors.length === 0, errors)
  await page.close()

  // Without → Device view stays the landing page.
  const page2 = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors2 = trackErrors(page2)
  await stubPlatform(page2, {})
  await page2.goto(`${BASE_URL}/?token=one-time`)
  await page2.getByTestId('inventory-table').waitFor({ timeout: 10000 })
  await page2.waitForTimeout(900)
  check(
    'lands on Device view with no cluster alerts',
    (await page2.getByTestId('cluster-table').count()) === 0,
  )
  check('phase 6b console clean', errors2.length === 0, errors2)
  await page2.close()
}

await browser.close()
