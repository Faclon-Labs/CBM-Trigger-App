/**
 * Case C3 — tab closed mid-sync. One shared engine store spans both tabs:
 * tab 1 starts a multi-device sync and is closed at ~50%; tab 2 reopens
 * with whatever config actually persisted and finishes the run.
 *
 * Guarantee: created ids are persisted (and awaited) per create, so the
 * kill can strand AT MOST the one create still in flight. The engine ends
 * with exactly one trigger per slot — never a duplicate — and a stranded
 * create is reported as ONE actionable issue naming the device and the fix
 * (there is no list endpoint, so its id cannot be recovered).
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
  'every trigger created by tab 1 has a stored ref (≤1 in-flight lost)',
  created - refCount(persisted) <= 1,
  { created, refs: refCount(persisted) },
)

// ─── Tab 2: reopen with what actually persisted, finish the run ──────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  await stubPlatform(page, {
    alertConfig: persisted,
    extraChildren,
    engine,
    // The platform rejects a second trigger with the same title — the whole
    // point of the case.
    enforceUniqueTitles: true,
    onTriggerWrite: (w) => writes.push(w),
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
  await page.locator('.sync-status-button').click()
  await page
    .locator('.page-header-actions', { hasText: /Triggers synced|trigger updates? failed/ })
    .waitFor({ timeout: 60000 })
  const headerText = await page.locator('.page-header-actions').textContent()

  // At most ONE slot can collide: the create whose id was still in flight
  // when the tab died. Everything created before it was already durable.
  const rejected = writes.filter((w) => w.rejected)
  check(
    'at most one duplicate-title collision on resume (the in-flight create)',
    rejected.length <= 1,
    rejected.map((w) => w.body?.title),
  )
  check(
    'status matches the collisions',
    rejected.length === 0
      ? /Triggers synced/.test(headerText ?? '')
      : /1 trigger update failed/.test(headerText ?? ''),
    headerText,
  )

  // The engine holds exactly one trigger per slot — nothing duplicated.
  const titles = [...engine.liveTitles.values()]
  check('engine holds exactly one trigger per slot', titles.length === TOTAL_OPS, titles.length)
  check('no duplicate titles on the engine', new Set(titles).size === titles.length, titles.length - new Set(titles).size)
  check(
    'only the remainder (plus any collision) was written on resume',
    writes.filter((w) => w.method === 'POST').length === TOTAL_OPS - created + rejected.length,
    { posts: writes.filter((w) => w.method === 'POST').length, alreadyCreated: created },
  )

  // A collision reports ONE actionable row, not the old pair of
  // (orphan explanation + raw engine message).
  if (rejected.length > 0) {
    await page.getByTestId('sync-issues-toggle').click()
    const rows = page.getByTestId('sync-issues-panel').locator('.sync-issues-row')
    const rowText = await rows.first().textContent()
    check('one issue row per orphan, not two', (await rows.count()) === rejected.length, await rows.count())
    check(
      'the row names the device, the slot and the fix',
      /already exists on the platform/.test(rowText ?? '') &&
        /delete it on the platform's trigger page/.test(rowText ?? ''),
      rowText,
    )
    check(
      'the raw engine message is not repeated',
      !/An trigger already exists with this title/.test(
        (await page.getByTestId('sync-issues-panel').textContent()) ?? '',
      ),
    )
  }
  check('console clean', errors.length === 0, errors)
  await page.close()
}

await browser.close()
