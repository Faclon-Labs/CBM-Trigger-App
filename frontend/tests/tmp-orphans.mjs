/**
 * Orphan-proof sync: triggers that exist on the engine but have no stored
 * reference are ADOPTED (never collided with), refs are only counted as
 * saved when the save actually lands (otherwise the run halts), and both
 * historical description-marker forms are recognised.
 *
 * Each scenario opens its own page (the sync module is a per-page
 * singleton) against a stub engine seeded with app-shaped orphans.
 */
import { chromium } from 'playwright'
import { createEngine, makeDevice, seedManagedTrigger, stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5174'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

const policy = (enabled = true) => ({
  enabled,
  base: { occValue: 180, time: 30, timeFormat: 'minute', recipients: ['devi@iosense.io'] },
  escalations: [],
})
const refCount = (config) => {
  let n = 0
  for (const sensors of Object.values(config?.triggers ?? {}))
    for (const channels of Object.values(sensors))
      for (const levels of Object.values(channels ?? {})) n += Object.keys(levels).length
  return n
}
const refIds = (config) => {
  const ids = []
  for (const sensors of Object.values(config?.triggers ?? {}))
    for (const channels of Object.values(sensors))
      for (const levels of Object.values(channels ?? {}))
        for (const ref of Object.values(levels)) ids.push(ref)
  return ids
}

const browser = await chromium.launch()

/** Open the app on a fresh page with the given stub options. */
async function open(options) {
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const saves = []
  const engine = options.engine ?? createEngine()
  const counters = await stubPlatform(page, {
    ...options,
    engine,
    onTriggerWrite: (w) => writes.push(w),
    onSave: (b) => saves.push(b?.config?.cbmAlerts),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page.waitForTimeout(1500)
  return { page, errors, writes, saves, engine, counters }
}
const header = (page) => page.locator('.page-header-actions')
const syncAndSettle = async (page) => {
  await page.locator('.sync-status-button').first().click()
  await header(page)
    .locator('text=/Triggers synced|trigger updates? failed|Sync paused|Trigger sync failed/')
    .waitFor({ timeout: 60000 })
  return (await header(page).textContent()) ?? ''
}

// ---------------------------------------------------------------------------
// 1 + 2. Orphans for a configured slot are adopted at load and UPDATED (never
// re-created) on sync.
{
  const { page, errors, writes, saves, counters } = await open({
    alertConfig: { version: 1, devices: { FLVM_A1810: { velocity: policy() } } },
    seedTriggers: [
      { devID: 'FLVM_A1810', channel: 'D35', severity: 'warning' },
      { devID: 'FLVM_A1810', channel: 'D35', severity: 'critical' },
    ],
  })
  const chip = (await page.locator('.sync-status-button').textContent()) ?? ''
  check('load lists the engine', counters.lists >= 1, counters.lists)
  check('load writes nothing to the engine', counters.notifexp === 0, counters.notifexp)
  check(
    'pending chip counts the adopted slots as updates',
    /2 trigger updates pending/.test(chip) && /2 existing adopted/.test(chip),
    chip,
  )
  const text = await syncAndSettle(page)
  check('sync reports the adoption', /Triggers synced/.test(text) && /2 adopted/.test(text), text)
  check('no create was issued', writes.filter((w) => w.method === 'POST').length === 0)
  const puts = writes.filter((w) => w.method === 'PUT' && !w.rejected)
  check(
    'both adopted documents were updated in place',
    puts.length === 2 && puts.every((w) => /^trg-orphan-/.test(w.id)),
    puts.map((w) => w.id),
  )
  const refs = refIds(saves.at(-1))
  check(
    'saved refs point at the adopted ids with a real hash',
    refs.length === 2 && refs.every((r) => /^trg-orphan-/.test(r.id) && r.hash !== ''),
    refs,
  )
  check('scenario 1/2 console clean', errors.length === 0, errors)
  await page.close()
}

// ---------------------------------------------------------------------------
// 2b. A DISABLED policy's orphan is adopted too, then toggled off.
{
  const engine = createEngine()
  const { page, errors, writes } = await open({
    engine,
    alertConfig: {
      version: 1,
      devices: { FLVM_A1810: { velocity: policy() }, FLVM_A1811: { velocity: policy(false) } },
    },
    seedTriggers: [{ devID: 'FLVM_A1811', channel: 'D35', severity: 'warning', id: 'trg-orphan-off' }],
  })
  const chip = (await page.locator('.sync-status-button').textContent()) ?? ''
  check('disabled policy still adopts its orphan', /1 existing adopted/.test(chip), chip)
  await syncAndSettle(page)
  check(
    'adopted document updated then silenced',
    writes.some((w) => w.method === 'PUT' && w.id === 'trg-orphan-off') &&
      engine.liveStates.get('trg-orphan-off') === 'off',
    engine.liveStates.get('trg-orphan-off'),
  )
  check('scenario 2b console clean', errors.length === 0, errors)
  await page.close()
}

// ---------------------------------------------------------------------------
// 3. An app trigger for a slot WITHOUT a policy is neither adopted nor
// deleted — only reported.
{
  const engine = createEngine()
  const { page, errors, writes } = await open({
    engine,
    alertConfig: { version: 1, devices: { FLVM_A1810: { velocity: policy() } } },
    seedTriggers: [{ devID: 'FLVM_A1812', channel: 'D35', severity: 'warning', id: 'trg-orphan-nopolicy' }],
  })
  const chip = (await page.locator('.sync-status-button').textContent()) ?? ''
  check('no adoption without a policy', !/adopted/.test(chip), chip)
  const text = await syncAndSettle(page)
  check('sync completes', /Triggers synced/.test(text), text)
  check(
    'the unmanaged document is left on the engine untouched',
    engine.liveDocs.has('trg-orphan-nopolicy') && !writes.some((w) => w.id === 'trg-orphan-nopolicy'),
  )
  await page.getByTestId('sync-issues-toggle').click()
  const panel = (await page.getByTestId('sync-issues-panel').textContent()) ?? ''
  check('the note says it was left untouched', /without a policy/.test(panel) && /left untouched/.test(panel), panel)
  check('scenario 3 console clean', errors.length === 0, errors)
  await page.close()
}

// ---------------------------------------------------------------------------
// 4. Duplicate-title race inside one run: a document that appears after the
// run listed the engine is adopted on collision, not reported.
{
  const engine = createEngine()
  const devices = {}
  for (const id of ['FLVM_A1810', 'FLVM_A1811', 'FLVM_A1812', 'FLVM_A1813']) devices[id] = { velocity: policy() }
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  let seeded = false
  await stubPlatform(page, {
    alertConfig: { version: 1, devices },
    engine,
    enforceUniqueTitles: true,
    onTriggerWrite: (w) => {
      writes.push(w)
      // Someone else creates the LAST device's critical trigger while this
      // run is already in progress.
      if (!seeded && w.method === 'POST') {
        seeded = true
        seedManagedTrigger(engine, { devID: 'FLVM_A1813', channel: 'D35', severity: 'critical', id: 'trg-orphan-race' })
      }
    },
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('inventory-table').waitFor({ timeout: 15000 })
  await page.waitForTimeout(1500)
  const text = await syncAndSettle(page)
  const rejected = writes.filter((w) => w.rejected)
  check('exactly one collision', rejected.length === 1, rejected.map((w) => w.body?.title))
  check(
    'the collision was adopted and updated in place',
    writes.some((w) => w.method === 'PUT' && w.id === 'trg-orphan-race' && !w.rejected),
  )
  check('run ends synced with the adoption noted', /Triggers synced/.test(text) && /1 adopted/.test(text), text)
  const titles = [...engine.liveTitles.values()]
  check('engine holds one trigger per slot', titles.length === 8 && new Set(titles).size === 8, titles.length)
  await page.getByTestId('sync-issues-toggle').click()
  const panel = (await page.getByTestId('sync-issues-panel').textContent()) ?? ''
  check('no "delete it on the platform" instruction', !/not managed by this app|delete it on the platform/.test(panel), panel)
  check('scenario 4 console clean', errors.length === 0, errors)
  await page.close()
}

// ---------------------------------------------------------------------------
// 5. When refs cannot be saved the run HALTS instead of creating orphans;
// once the save works again, Retry finishes without a single collision.
{
  const engine = createEngine()
  const extraChildren = Array.from({ length: 8 }, (_, i) => makeDevice(`FLVM_B${1000 + i}`, `Bulk Fan B${1000 + i}`))
  const devices = {}
  for (const id of ['FLVM_A1810', 'FLVM_A1811', 'FLVM_A1812', 'FLVM_A1813']) devices[id] = { velocity: policy() }
  for (const d of extraChildren) devices[d.devID] = { velocity: policy() }
  const { page, errors, writes, saves, counters } = await open({
    engine,
    extraChildren,
    alertConfig: { version: 1, devices },
    userConfigFail: { times: 'always' },
    notifexpDelayMs: 40,
  })
  const text = await syncAndSettle(page)
  const posts = writes.filter((w) => w.method === 'POST').length
  check('the run halts after at most the in-flight creates', posts >= 1 && posts <= 3, posts)
  check('header says the sync is paused', /Sync paused — references not saved/.test(text), text)
  await page.getByTestId('sync-issues-toggle').click()
  const rows = page.getByTestId('sync-issues-panel').locator('.sync-issues-row')
  const rowTexts = await rows.allTextContents()
  check(
    'exactly one halt row explaining the cause',
    rowTexts.filter((t) => /trigger updates? (was|were) not applied/.test(t)).length === 1 &&
      rowTexts.some((t) => /HTTP 413/.test(t) && /never duplicated/.test(t)),
    rowTexts,
  )
  check('save failures were reported, not swallowed', counters.userConfigFailures >= 1)

  // Fix the save, retry: the created few are already referenced in memory,
  // the rest are created — no collision, every ref saved.
  counters.setUserConfigFail(null)
  await page.getByRole('button', { name: 'Retry sync' }).click()
  await header(page).locator('text=/Triggers synced|trigger updates? failed|Sync paused/').waitFor({ timeout: 60000 })
  const after = (await header(page).textContent()) ?? ''
  check('retry completes', /Triggers synced/.test(after), after)
  check('no collisions on retry', writes.filter((w) => w.rejected).length === 0)
  check('all 24 refs saved after retry', refCount(saves.at(-1)) === 24, refCount(saves.at(-1)))
  check('engine holds exactly 24 triggers', engine.liveTitles.size === 24, engine.liveTitles.size)
  // The browser logs every 413 response as a resource error — those are the
  // designed save failures; anything else must be clean.
  const realErrors = errors.filter((e) => !/413/.test(e))
  check('scenario 5 console clean (ignoring designed 413s)', realErrors.length === 0, realErrors)
  await page.close()
}

// ---------------------------------------------------------------------------
// 6. Legacy marker forms: builder-15/16 hyphen slots and description-less
// documents with the app's title shape are both recognised.
{
  const { page, errors } = await open({
    alertConfig: { version: 1, devices: { FLVM_A1810: { velocity: policy() } } },
    seedTriggers: [
      { devID: 'FLVM_A1810', channel: 'D35', severity: 'warning', marker: 'hyphen' },
      {
        devID: 'FLVM_A1810',
        channel: 'D35',
        severity: 'critical',
        sensorName: 'Vertical RMS Velocity (mm-s)',
        shape: 'legacy',
        description: '',
      },
    ],
  })
  const chip = (await page.locator('.sync-status-button').textContent()) ?? ''
  check('hyphen marker and description-less docs both adopted', /2 existing adopted/.test(chip), chip)
  const parsed = await page.evaluate(() =>
    import('/src/services/triggers.ts').then((m) => ({
      slash: m.parseManagedSlot({
        _id: 'a',
        devID: 'FLVM_A2091',
        description: 'Axial RMS Velocity above the warning limit for more than 2 hours. Auto-managed by CBM Trigger Management (FLVM_A2091/D35/warning) - do not edit manually.',
      }),
      hyphen: m.parseManagedSlot({
        _id: 'b',
        description: 'Velocity above the critical limit. Auto-managed by CBM Trigger Management (FLVM_A2091-D35-critical) - do not edit manually.',
      }),
      compactTitle: m.parseManagedSlot({
        _id: 'e',
        title: 'Temp Crit FLVM_A2091 D127',
        description: '',
        tags: ['hidden'],
        devID: 'FLVM_A2091',
      }),
      legacyTitle: m.parseManagedSlot({
        _id: 'f',
        title: 'Vertical RMS Velocity (Warning) [FLVM_A2091 D131]',
        description: '',
        tags: ['hidden'],
      }),
      untagged: m.parseManagedSlot({ _id: 'g', title: 'Temp Crit FLVM_A2091 D127', description: '' }),
      foreign: m.parseManagedSlot({ _id: 'c', title: 'Network Disconnected', description: 'Network is out of range.' }),
      mismatch: m.parseManagedSlot({
        _id: 'd',
        devID: 'FLVM_OTHER',
        description: 'Auto-managed by CBM Trigger Management (FLVM_A2091/D35/warning)',
      }),
    })),
  )
  check(
    'parser: slash form → slot',
    parsed.slash?.devID === 'FLVM_A2091' && parsed.slash?.sensor === 'velocity' && parsed.slash?.channel === 'D35' && parsed.slash?.severity === 'warning',
    parsed.slash,
  )
  check('parser: hyphen form → slot', parsed.hyphen?.severity === 'critical' && parsed.hyphen?.channel === 'D35', parsed.hyphen)
  check(
    'parser: description-less current title shape → slot',
    parsed.compactTitle?.devID === 'FLVM_A2091' && parsed.compactTitle?.sensor === 'temperature' && parsed.compactTitle?.channel === 'D127' && parsed.compactTitle?.severity === 'critical',
    parsed.compactTitle,
  )
  check(
    'parser: description-less legacy title shape → slot',
    parsed.legacyTitle?.devID === 'FLVM_A2091' && parsed.legacyTitle?.channel === 'D131' && parsed.legacyTitle?.severity === 'warning',
    parsed.legacyTitle,
  )
  check('parser: description-less title without the hidden tag is not ours', parsed.untagged === null)
  check('parser: foreign trigger is not ours', parsed.foreign === null)
  check('parser: devID disagreement is refused', parsed.mismatch === null)
  check('scenario 6 console clean', errors.length === 0, errors)
  await page.close()
}

// ---------------------------------------------------------------------------
// 7. No usable list endpoint: today's behaviour, and the collision names a
// trigger that cannot be identified rather than pretending.
{
  const { page, errors, writes, counters } = await open({
    alertConfig: { version: 1, devices: { FLVM_A1810: { velocity: policy() } } },
    seedTriggers: [{ devID: 'FLVM_A1810', channel: 'D35', severity: 'warning' }],
    listTriggers: false,
    enforceUniqueTitles: true,
  })
  const chip = (await page.locator('.sync-status-button').textContent()) ?? ''
  check('no adoption without a list endpoint', /2 trigger updates pending/.test(chip) && !/adopted/.test(chip), chip)
  const text = await syncAndSettle(page)
  check('the list was attempted', counters.lists >= 1, counters.lists)
  check('one collision surfaces as a failure', writes.filter((w) => w.rejected).length === 1 && /1 trigger update failed/.test(text), text)
  await page.getByTestId('sync-issues-toggle').click()
  const panel = (await page.getByTestId('sync-issues-panel').textContent()) ?? ''
  check('the row explains the manual fix', /not managed by this app/.test(panel), panel)
  check('scenario 7 console clean', errors.length === 0, errors)
  await page.close()
}

await browser.close()
