/**
 * Case C3 — tab closed mid-sync. One shared engine store spans both tabs:
 * tab 1 starts a multi-device sync and is closed at ~50%; tab 2 reopens
 * with whatever config actually persisted and finishes the run.
 *
 * Guarantee: created ids are persisted (and awaited) per create, so the
 * kill can strand at most the creates still in flight (the write
 * concurrency). The engine ends with exactly one trigger per slot — never
 * a duplicate — because the reopened tab lists the engine and ADOPTS the
 * stranded documents instead of colliding with them.
 */
import { chromium } from 'playwright'
import { createEngine, makeDevice, stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const DEVICE_COUNT = 12
const TOTAL_OPS = DEVICE_COUNT * 2 // warning + critical per device
const extraChildren = Array.from({ length: DEVICE_COUNT - 4 }, (_, i) =>
  makeDevice(`FLVM_B${1000 + i}`, `Bulk Fan B${1000 + i}`),
)
const policy = () => ({
  enabled: true,
  base: { occValue: 180, time: 30, timeFormat: 'minute', recipients: ['devi@iosense.io'] },
  escalations: [],
})
const devices = {}
for (const id of ['FLVM_A1810', 'FLVM_A1811', 'FLVM_A1812', 'FLVM_A1813']) devices[id] = { velocity: policy() }
for (const d of extraChildren) devices[d.devID] = { velocity: policy() }
const startConfig = { version: 1, devices }

const refCount = (config) => {
  let n = 0
  for (const sensors of Object.values(config?.triggers ?? {}))
    for (const channels of Object.values(sensors))
      for (const levels of Object.values(channels ?? {})) n += Object.keys(levels).length
  return n
}

const browser = await chromium.launch()
// ONE engine account for both tabs — triggers created by tab 1 are still
// there when tab 2 opens, exactly like the platform.
const engine = createEngine()

// ─── Tab 1: start the sync, kill the tab at ~50% ─────────────────────────
const saves = []
let killedAfter = 0
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const counters = await stubPlatform(page, {
    alertConfig: startConfig,
    extraChildren,
    engine,
    notifexpDelayMs: 60,
    onSave: (body) => saves.push(body?.config?.cbmAlerts),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page.waitForTimeout(1200)

  await page.locator('.sync-status-button').click()
  // Let roughly half the creates land, then close the tab mid-run.
  for (let i = 0; i < 100 && counters.notifexp < TOTAL_OPS / 2; i++) {
    await page.waitForTimeout(100)
  }
  killedAfter = counters.notifexp
  check('tab 1 got mid-run before closing', killedAfter >= 6 && killedAfter < TOTAL_OPS, killedAfter)
  await page.close()
}

const persisted = saves.at(-1) ?? startConfig
const created = engine.liveTitles.size
check(
  'every trigger created by tab 1 has a stored ref (≤3 in-flight lost)',
  created - refCount(persisted) <= 3,
  { created, refs: refCount(persisted) },
)
const stranded = created - refCount(persisted)

// ─── Tab 2: reopen with what actually persisted, finish the run ──────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves2 = []
  await stubPlatform(page, {
    alertConfig: persisted,
    extraChildren,
    engine,
    // The platform rejects a second trigger with the same title — the whole
    // point of the case.
    enforceUniqueTitles: true,
    onTriggerWrite: (w) => writes.push(w),
    onSave: (body) => saves2.push(body?.config?.cbmAlerts),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page.waitForTimeout(1500)

  const pending = await page.locator('.sync-status-button').textContent()
  check(
    'reopen offers "N trigger updates pending — Sync now"',
    /trigger updates? pending/.test(pending ?? ''),
    pending,
  )
  check(
    'reopen adopted every stranded create from the engine',
    stranded === 0 ? !/adopted/.test(pending ?? '') : new RegExp(`${stranded} existing adopted`).test(pending ?? ''),
    { stranded, pending },
  )
  await page.locator('.sync-status-button').click()
  await page
    .locator('.page-header-actions', { hasText: /Triggers synced|trigger updates? failed/ })
    .waitFor({ timeout: 60000 })
  const headerText = await page.locator('.page-header-actions').textContent()

  // Stranded creates were adopted from the list, so nothing collides.
  const rejected = writes.filter((w) => w.rejected)
  check('no duplicate-title collision on resume', rejected.length === 0, rejected.map((w) => w.body?.title))
  check('run ends synced', /Triggers synced/.test(headerText ?? ''), headerText)

  // The engine holds exactly one trigger per slot — nothing duplicated.
  const titles = [...engine.liveTitles.values()]
  check('engine holds exactly one trigger per slot', titles.length === TOTAL_OPS, titles.length)
  check('no duplicate titles on the engine', new Set(titles).size === titles.length, titles.length - new Set(titles).size)
  check(
    'only the remainder was created on resume (stranded ones were adopted)',
    writes.filter((w) => w.method === 'POST').length === TOTAL_OPS - created,
    { posts: writes.filter((w) => w.method === 'POST').length, alreadyCreated: created },
  )
  check('every slot has a saved ref after resume', refCount(saves2.at(-1)) === TOTAL_OPS, refCount(saves2.at(-1)))
  check('console clean', errors.length === 0, errors)
  await page.close()
}

await browser.close()
