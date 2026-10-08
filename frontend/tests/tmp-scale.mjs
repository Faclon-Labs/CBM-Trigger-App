/**
 * Bulk-scale sync checks: pending-on-load with click-to-resume, per-op
 * progress, strictly serial engine writes, incremental ref persistence,
 * beforeunload guard, and lastDP chunking at ~100 pairs per call.
 */
import { chromium } from 'playwright'
import { makeDevice, stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const browser = await chromium.launch()

const bulkDevice = (i) => makeDevice(`FLVM_B${1000 + i}`, `Bulk Fan B${1000 + i}`)
const bulkPolicy = () => ({
  enabled: true,
  base: { occValue: 180, time: 30, timeFormat: 'minute', recipients: ['devi@iosense.io'] },
  escalations: [{ occValue: 180, time: 30, timeFormat: 'minute', recipients: ['vijay@iosense.io'] }],
})

// ─── Phase 1: 24 devices — pending → click → serial progress → synced ────
{
  const extraCount = 20 // + the 4 standard stub devices = 24
  const extraChildren = Array.from({ length: extraCount }, (_, i) => bulkDevice(i))
  const devices = {}
  for (const d of [...extraChildren]) devices[d.devID] = { velocity: bulkPolicy() }
  for (const id of ['FLVM_A1810', 'FLVM_A1811', 'FLVM_A1812', 'FLVM_A1813']) {
    devices[id] = { velocity: bulkPolicy() }
  }
  const totalOps = 24 * 2 // D35 × warning + critical per device

  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  const counters = await stubPlatform(page, {
    alertConfig: { version: 1, devices },
    extraChildren,
    notifexpDelayMs: 40,
    onSave: (body) => saves.push({ body, notifexpAtSave: counters.notifexp }),
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page.waitForTimeout(1200)

  // Pending on load — read-only, zero engine writes.
  const pendingBtn = page.locator('.sync-status-button')
  const pendingText = await pendingBtn.textContent().catch(() => null)
  check(
    `pending indicator shows ${totalOps} updates`,
    pendingText?.includes(`${totalOps} trigger updates pending`) === true,
    pendingText,
  )
  check('zero engine writes before the click', counters.notifexp === 0, counters.notifexp)

  // Click "Sync now" → progress counter appears, beforeunload guard active.
  await pendingBtn.click()
  await page.waitForTimeout(700)
  const midText = await page.locator('.page-header-actions').textContent()
  const progressVisible = /Syncing triggers \d+\/48/.test(midText ?? '')
  check('progress k/48 visible mid-run', progressVisible, midText)
  // Remaining-time estimate joins the label once 3 writes have landed.
  const midDone = Number(/Syncing triggers (\d+)\/48/.exec(midText ?? '')?.[1] ?? 0)
  check(
    'remaining-time estimate shown once 3 writes landed',
    midDone < 3 || /· (under a minute|~\d+ (min|hr)( \d+ min)?) left/.test(midText ?? ''),
    midText,
  )
  // The estimator and its formatting, deterministically.
  const eta = await page.evaluate(() =>
    Promise.all([import('/src/services/triggerSync.ts'), import('/src/features/inventory/format.ts')]).then(
      ([sync, fmt]) => {
        const now = 1_000_000
        return {
          early: sync.estimateRemainingMs({ done: 2, total: 48, startedAt: now - 2000 }, now),
          steady: sync.estimateRemainingMs({ done: 3, total: 48, startedAt: now - 3000 }, now),
          finished: sync.estimateRemainingMs({ done: 48, total: 48, startedAt: now - 3000 }, now),
          under: fmt.formatRemaining(45_000),
          mins: fmt.formatRemaining(4.2 * 60_000),
          hours: fmt.formatRemaining(95 * 60_000),
          exactHours: fmt.formatRemaining(120 * 60_000),
        }
      },
    ),
  )
  check('ETA hidden before 3 writes', eta.early === null, eta.early)
  check('ETA = elapsed × remaining ÷ done (3 done in 3s of 48 → 45s)', eta.steady === 45_000, eta.steady)
  check('ETA null once every write is done', eta.finished === null, eta.finished)
  check(
    'ETA wording: under a minute / ~5 min / ~1 hr 35 min / ~2 hr',
    eta.under === 'under a minute left' &&
      eta.mins === '~5 min left' &&
      eta.hours === '~1 hr 35 min left' &&
      eta.exactHours === '~2 hr left',
    eta,
  )
  const unloadBlocked = await page.evaluate(
    () => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
  )
  check('beforeunload guarded mid-run', unloadBlocked === true)

  // Wait for completion (48 ops × ~40ms + overhead).
  await page
    .locator('.page-header-actions', { hasText: 'Triggers synced' })
    .waitFor({ timeout: 30000 })
  check('all creates executed', writes.filter((w) => w.method === 'POST').length === totalOps, writes.length)
  // Bounded concurrency (3): overlapping a create's awaited ref-save with
  // other engine writes is the 10-minutes→minutes speedup; the cap stays
  // low because the engine can error on concurrent same-account writes
  // (transient, absorbed by withRetry).
  check('write concurrency capped at 3', counters.notifexpMaxInFlight <= 3, counters.notifexpMaxInFlight)
  const unloadFree = await page.evaluate(
    () => window.dispatchEvent(new Event('beforeunload', { cancelable: true })),
  )
  check('beforeunload released after run', unloadFree === true)

  // Incremental persistence: at least one save landed BEFORE all ops done,
  // and the last save carries every ref.
  const refCount = (body) => {
    const triggers = body?.config?.cbmAlerts?.triggers ?? {}
    let n = 0
    for (const sensors of Object.values(triggers))
      for (const channels of Object.values(sensors))
        for (const levels of Object.values(channels)) n += Object.keys(levels).length
    return n
  }
  const partialSaves = saves.filter((s) => refCount(s.body) > 0 && s.notifexpAtSave < totalOps)
  check('refs persisted incrementally during the run', partialSaves.length >= 1, saves.length)
  check('final save carries all refs', refCount(saves.at(-1)?.body) === totalOps, refCount(saves.at(-1)?.body))

  check('phase 1 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 2: ~110 devices — lastDP chunking at 100 pairs per call ───────
{
  const extraCount = 106 // + 4 standard = 110 devices → 110 lastDP pairs
  const extraChildren = Array.from({ length: extraCount }, (_, i) => bulkDevice(i))
  const devices = {}
  for (const d of extraChildren) devices[d.devID] = { velocity: bulkPolicy() }
  for (const id of ['FLVM_A1810', 'FLVM_A1811', 'FLVM_A1812', 'FLVM_A1813']) {
    devices[id] = { velocity: bulkPolicy() }
  }
  const totalOps = 110 * 2

  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const counters = await stubPlatform(page, {
    alertConfig: { version: 1, devices },
    extraChildren,
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 20000 })
  await page.waitForTimeout(1500)

  await page.locator('.sync-status-button').click()
  await page
    .locator('.page-header-actions', { hasText: 'Triggers synced' })
    .waitFor({ timeout: 60000 })
  check('all 220 ops executed', counters.notifexp === totalOps, counters.notifexp)
  check('lastDP chunked into 2 calls (100 + 10)', counters.lastDPs === 2, counters.lastDPs)
  check('phase 2 console clean', errors.length === 0, errors)
  await page.close()
}

await browser.close()
