/**
 * Cluster triggers — deep sync behaviour against the stub platform:
 * idempotence, safe hand-over from per-device triggers (quota failure
 * included), toggle semantics (GET flips, no echo), full-doc update with
 * state re-apply, policy delete cascading the platform cluster, orphaned
 * keys, and adoption of pre-existing platform objects from the list.
 * UI basics (table, drawer, locking) live in tmp-groups.mjs.
 */
import { chromium } from 'playwright'
import { createEngine, stubPlatform, trackErrors } from './stub-routes.mjs'

const BASE_URL = process.env.BASE_URL ?? 'http://localhost:5173'
const check = (name, ok, detail = '') =>
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ' — ' + JSON.stringify(detail)}`)

/** Same djb2 the app uses for cluster key slugs (syncCore.ts). */
const djb2 = (text) => {
  let hash = 5381
  for (let i = 0; i < text.length; i++) hash = ((hash << 5) + hash + text.charCodeAt(i)) | 0
  return (hash >>> 0).toString(36)
}

const RECIPIENTS = ['vijay@iosense.io']
const CLUSTER_KEY = 'Boiler|Electrical|velocity|4.5/11.2'
const MEMBERS = ['FLVM_A1811', 'FLVM_A1813'] // the two Electrical motors

/** A configured, enabled cluster policy for the Electrical group. */
const clusterEntry = (overrides = {}) => ({
  policy: {
    enabled: true,
    base: { occValue: 180, time: 30, timeFormat: 'minute', recipients: RECIPIENTS },
    escalations: [],
    ...overrides,
  },
  shortName: 'BOILEL1',
})

const devicePolicy = {
  enabled: true,
  base: { occValue: 180, time: 30, timeFormat: 'minute', recipients: RECIPIENTS },
  escalations: [],
}

const openClusterView = async (page) => {
  await page.getByTestId('view-tabs').getByRole('button', { name: 'Cluster' }).click()
  await page.getByTestId('cluster-table').waitFor()
}

const browser = await chromium.launch()

// ─── Phase 1: idempotence — a second sync writes nothing ─────────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const counters = await stubPlatform(page, {
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry({ enabled: false }) } },
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(900)
  await openClusterView(page)

  const row = page
    .getByTestId('cluster-table')
    .locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  check('seeded cluster policy renders on its row', (await row.textContent())?.includes('30min') === true)

  // Enable → first sync creates everything.
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2800)
  check(
    'first sync: 1 cluster + 2 alerts',
    counters.clusterCreates === 1 && counters.clusterAlertCreates === 2,
    counters,
  )
  const refs = counters.lastClusters?.refs?.[CLUSTER_KEY]
  check(
    'refs persisted (cluster id + both alert ids with hashes)',
    refs?.clusterId === 'clu-1' &&
      typeof refs?.alerts?.warning?.id === 'string' &&
      typeof refs?.alerts?.critical?.id === 'string' &&
      refs?.alerts?.warning?.hash?.length > 0,
    refs,
  )

  // A policy re-save with no content change → zero further engine writes.
  const before = {
    creates: counters.clusterCreates,
    puts: counters.clusterPuts,
    alertCreates: counters.clusterAlertCreates,
    alertPuts: counters.clusterAlertPuts,
    toggles: counters.clusterAlertToggles,
  }
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(1200)
  await row.locator('.status-cell input').evaluate((el) => el.click())
  await page.waitForTimeout(2600)
  check(
    'disable+enable round trip: toggles only, no creates or updates',
    counters.clusterCreates === before.creates &&
      counters.clusterPuts === before.puts &&
      counters.clusterAlertCreates === before.alertCreates &&
      counters.clusterAlertPuts === before.alertPuts &&
      counters.clusterAlertToggles > before.toggles,
    counters,
  )
  check('phase 1 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 2: hand-over — device triggers deleted only AFTER cluster alerts ─
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const counters = await stubPlatform(page, {
    // Both members carry live per-device policies AND live engine triggers.
    alertConfig: {
      version: 1,
      devices: Object.fromEntries(MEMBERS.map((id) => [id, { velocity: devicePolicy }])),
      triggers: Object.fromEntries(
        MEMBERS.map((id, i) => [
          id,
          { velocity: { D35: { warning: { id: `trg-seed-${i}a`, hash: 'stale', state: 'on' } } } },
        ]),
      ),
    },
    seedTriggers: MEMBERS.flatMap((devID, i) => [
      { devID, channel: 'D35', severity: 'warning', id: `trg-seed-${i}a` },
      { devID, channel: 'D35', severity: 'critical', id: `trg-seed-${i}b` },
    ]),
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
    clusterQuotaFail: { onCreate: true },
    onTriggerWrite: (w) => writes.push(w),
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)

  // Load detects pending work; run it.
  await page.getByRole('button', { name: /Sync now/i }).click()
  await page.waitForTimeout(3000)

  // Quota failure on the alert create → device triggers KEPT.
  const deleted = writes.filter((w) => w.method === 'DELETE')
  check('quota failure: no device trigger deleted', deleted.length === 0, deleted)
  await openClusterView(page)
  const row = page
    .getByTestId('cluster-table')
    .locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  await row.locator('.device-issues').first().waitFor({ timeout: 8000 })
  check('quota issue surfaces on the cluster row', true)

  // Lift the quota → next sync creates the alerts, THEN deletes the
  // per-device triggers for both members and severities.
  counters.setClusterQuotaFail(null)
  await page.getByTestId('sync-issues-toggle').click()
  await page.getByTestId('sync-issues-panel').getByRole('button', { name: 'Retry sync' }).click()
  await page.waitForTimeout(3200)
  check('alerts created once quota allows', counters.clusterAlertCreates === 2, counters)
  const deletedIds = writes.filter((w) => w.method === 'DELETE').map((w) => w.id).sort()
  check(
    'per-device triggers handed over (all 4 deleted)',
    JSON.stringify(deletedIds) ===
      JSON.stringify(['trg-seed-0a', 'trg-seed-0b', 'trg-seed-1a', 'trg-seed-1b']),
    deletedIds,
  )
  check('phase 2 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 3: policy update — full-doc PUT, stable id, state re-applied ──
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const engine = createEngine()
  const counters = await stubPlatform(page, {
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
    engine,
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /Sync now/i }).click()
  await page.waitForTimeout(2800)
  const idsBefore = [...engine.clusterAlerts.keys()].sort()
  check('initial alerts exist', idsBefore.length === 2, idsBefore)

  // Change the base duration → both alerts update in place.
  await openClusterView(page)
  const row = page
    .getByTestId('cluster-table')
    .locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  await row.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  await popover.locator('.buffer-row input').fill('45')
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(3000)
  const idsAfter = [...engine.clusterAlerts.keys()].sort()
  check(
    'update is a PUT with a stable id (no delete/create)',
    counters.clusterAlertPuts === 2 && JSON.stringify(idsAfter) === JSON.stringify(idsBefore),
    { puts: counters.clusterAlertPuts, idsBefore, idsAfter },
  )
  const doc = engine.clusterAlerts.get(idsAfter[0])
  check('updated doc carries the new duration', doc?.message?.includes('45min') === true, doc?.message)
  check(
    'state re-applied after the PUT reset it (policy is enabled → on)',
    [...engine.clusterAlerts.values()].every((a) => a.state === 'on'),
    [...engine.clusterAlerts.values()].map((a) => a.state),
  )
  check('phase 3 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 4: deleting the policy cascades; members fall back ────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const writes = []
  const engine = createEngine()
  const counters = await stubPlatform(page, {
    // Members ALSO hold their own configured (enabled) device policies —
    // the cluster suppresses them; deleting it must bring them back.
    alertConfig: {
      version: 1,
      devices: Object.fromEntries(MEMBERS.map((id) => [id, { velocity: devicePolicy }])),
    },
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
    onTriggerWrite: (w) => writes.push(w),
    engine,
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /Sync now/i }).click()
  await page.waitForTimeout(3000)
  check('cluster objects live', engine.clusters.size === 1 && engine.clusterAlerts.size === 2)
  check(
    'member device policies suppressed while clustered',
    writes.filter((w) => w.method === 'POST').length === 0,
    writes.length,
  )

  await openClusterView(page)
  const row = page
    .getByTestId('cluster-table')
    .locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  await row.locator('.cluster-delete').click()
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.waitForTimeout(3200)
  check(
    'platform cluster deleted and alerts cascaded',
    counters.clusterDeletes === 1 && engine.clusters.size === 0 && engine.clusterAlerts.size === 0,
    { deletes: counters.clusterDeletes, clusters: engine.clusters.size },
  )
  check(
    'refs cleared from the clusters doc',
    counters.lastClusters?.refs?.[CLUSTER_KEY] == null,
    counters.lastClusters?.refs,
  )
  const devicePosts = writes.filter((w) => w.method === 'POST')
  check(
    'member devices fall back to their own policies (4 device triggers)',
    devicePosts.length === 4 && new Set(devicePosts.map((w) => w.body.devID)).size === 2,
    devicePosts.map((w) => w.body?.devID),
  )
  check('phase 4 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 5: orphaned key — group gone, platform objects removed ────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const ORPHAN_KEY = 'Boiler|Electrical|velocity|9.9/11.2' // no group matches
  const counters = await stubPlatform(page, {
    clustersConfig: {
      version: 1,
      entries: { [ORPHAN_KEY]: clusterEntry() },
      refs: {
        [ORPHAN_KEY]: {
          clusterId: 'clu-gone',
          membersHash: 'x',
          alerts: { warning: { id: 'cla-gone', hash: 'x', state: 'on' } },
        },
      },
    },
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await openClusterView(page)
  const orphan = page.getByTestId('cluster-orphan')
  check('orphaned policy row shown', await orphan.isVisible())
  check(
    'orphan row explains the migration',
    (await orphan.textContent())?.includes('no longer matches') === true,
  )
  await page.getByRole('button', { name: /Sync now/i }).click()
  await page.waitForTimeout(2600)
  check(
    'orphaned refs cleared (platform cluster already gone = done)',
    counters.lastClusters?.refs?.[ORPHAN_KEY] == null,
    counters.lastClusters?.refs,
  )
  // Deleting the leftover policy removes the row.
  await orphan.locator('.cluster-delete').click()
  await page.getByRole('button', { name: 'Remove', exact: true }).click()
  await page.waitForTimeout(1400)
  check('leftover policy removable', (await page.getByTestId('cluster-orphan').count()) === 0)
  check('phase 5 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 6: adoption — platform objects exist, refs lost ───────────────
{
  const page = await browser.newPage({ viewport: { width: 1500, height: 800 } })
  const errors = trackErrors(page)
  const engine = createEngine()
  // Pre-seed the platform: the app's cluster (by deterministic name+tag)
  // and both alert definitions carrying the ownership marker.
  const slug = djb2(CLUSTER_KEY)
  engine.clusters.set('clu-pre', {
    _id: 'clu-pre',
    name: 'CBM Boiler Electrical Velocity 4.5/11.2',
    unit: 'mm/s',
    tags: ['cbm-trigger-app'],
    devConfigs: MEMBERS.map((devID) => ({
      device: `oid-${devID}`,
      devType: 'CBM',
      sensor: 'D35',
      percentage: 100,
      isProductionDevice: false,
    })),
  })
  for (const severity of ['warning', 'critical']) {
    const id = `cla-pre-${severity}`
    engine.clusterAlerts.set(id, {
      _id: id,
      loadEntityID: 'clu-pre',
      state: 'on',
      title: `Velocity ${severity === 'warning' ? 'Warn' : 'Crit'} BOILEL1`,
      message: 'Above 4.5 mm-s for 30min',
      description: `Velocity on cluster above the ${severity} limit. Auto-managed by CBM Trigger Management (cluster/${slug}/velocity/${severity}) — do not edit manually.`,
      tags: ['hidden'],
      escalationMatrix: [],
    })
    engine.fanOut.set(id, 2)
  }
  const counters = await stubPlatform(page, {
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
    engine,
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /Sync now/i }).click()
  await page.waitForTimeout(3200)

  check(
    'nothing re-created (both alerts + the cluster adopted)',
    counters.clusterCreates === 0 && counters.clusterAlertCreates === 0,
    counters,
  )
  const refs = counters.lastClusters?.refs?.[CLUSTER_KEY]
  check(
    'adopted refs persisted with the pre-existing ids',
    refs?.clusterId === 'clu-pre' &&
      refs?.alerts?.warning?.id === 'cla-pre-warning' &&
      refs?.alerts?.critical?.id === 'cla-pre-critical',
    refs,
  )
  check(
    'adopted docs brought in line with one in-place PUT each',
    counters.clusterAlertPuts === 2,
    counters.clusterAlertPuts,
  )
  check('phase 6 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 7: cluster multi-select — copy / paste / bulk enable / delete ─
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  const MECH_KEY = 'Boiler|Mechanical|velocity|4.5/11.2'
  const counters = await stubPlatform(page, {
    // Electrical configured (disabled) with base + L1; Mechanical untouched.
    clustersConfig: {
      version: 1,
      entries: {
        [CLUSTER_KEY]: {
          policy: {
            enabled: false,
            base: { occValue: 180, time: 30, timeFormat: 'minute', recipients: RECIPIENTS },
            escalations: [{ occValue: 360, time: 1, timeFormat: 'hour', recipients: RECIPIENTS }],
          },
          shortName: 'BOILEL1',
        },
      },
    },
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(900)
  await openClusterView(page)
  const table = page.getByTestId('cluster-table')
  const electrical = table.locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  const mechanical = table.locator('tbody tr', { hasText: 'Boiler Mechanical Velocity 4.5/11.2' })

  // Select ONE cluster → bar appears, Copy enabled, no device-only actions.
  await electrical.locator('.col-select input').evaluate((el) => el.click())
  const bar = page.locator('.bulk-action-bar')
  await bar.waitFor()
  check('bar counts clusters', (await bar.textContent())?.includes('1 cluster selected') === true)
  const barText = await bar.textContent()
  check(
    'device-only actions hidden (no Thresholds / Export)',
    !barText?.includes('Apply Thresholds') && !barText?.includes('Export Selected'),
    barText,
  )
  check(
    'Copy enabled with exactly one cluster selected',
    (await bar.getByRole('button', { name: 'Copy Configuration' }).isDisabled()) === false,
  )

  // Copy Electrical's policy, then paste it onto Mechanical.
  await bar.getByRole('button', { name: 'Copy Configuration' }).click()
  await page.waitForTimeout(300)
  await electrical.locator('.col-select input').evaluate((el) => el.click()) // deselect
  await mechanical.locator('.col-select input').evaluate((el) => el.click())
  // The copy toast (bottom-right) overlaps the bar — click through it.
  await bar.getByRole('button', { name: 'More' }).evaluate((el) => el.click())
  await page.locator('.bulk-more-menu').getByText(/^Paste policy/).click()
  await page.getByRole('button', { name: 'Paste', exact: true }).click()
  await page.waitForTimeout(1400)
  const pasted = counters.lastClusters?.entries?.[MECH_KEY]
  check(
    'pasted policy landed on the Mechanical cluster (base + L1)',
    pasted?.policy?.base?.recipients?.includes('vijay@iosense.io') === true &&
      (pasted?.policy?.escalations ?? []).length === 1,
    pasted,
  )
  check(
    'pasted cluster got its own shortName',
    typeof pasted?.shortName === 'string' && pasted.shortName !== 'BOILEL1',
    pasted?.shortName,
  )

  // Select ALL via the header checkbox → bulk enable both.
  await table.locator('thead .col-select input').evaluate((el) => el.click())
  check('select-all counts both clusters', (await bar.textContent())?.includes('2 clusters selected') === true)
  await bar.getByRole('button', { name: 'Enable', exact: true }).click()
  await page.waitForTimeout(3200)
  const entries = counters.lastClusters?.entries ?? {}
  check(
    'bulk enable flips both policies on',
    entries[CLUSTER_KEY]?.policy?.enabled === true && entries[MECH_KEY]?.policy?.enabled === true,
    Object.keys(entries),
  )
  check(
    'sync created both platform clusters + 4 alerts',
    counters.clusterCreates === 2 && counters.clusterAlertCreates === 4,
    { clusters: counters.clusterCreates, alerts: counters.clusterAlertCreates },
  )

  // Bulk delete base → policies cleared (levels + enabled with it).
  await bar.getByRole('button', { name: 'More' }).evaluate((el) => el.click())
  await page.locator('.bulk-more-menu').getByText('Delete Base Limit').click()
  await page.getByRole('button', { name: 'Delete', exact: true }).click()
  await page.waitForTimeout(1400)
  const after = counters.lastClusters?.entries ?? {}
  check(
    'bulk delete base clears base, levels and enabled on both',
    [CLUSTER_KEY, MECH_KEY].every(
      (k) =>
        after[k]?.policy?.base == null &&
        (after[k]?.policy?.escalations ?? []).length === 0 &&
        after[k]?.policy?.enabled === false,
    ),
    after,
  )
  check('phase 7 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 8: progress + ETA cover the cluster phase ────────────────────
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  const MECH_KEY = 'Boiler|Mechanical|velocity|4.5/11.2'
  await stubPlatform(page, {
    // Two enabled cluster policies → 2 cluster creates + 4 alert creates.
    clustersConfig: {
      version: 1,
      entries: {
        [CLUSTER_KEY]: clusterEntry(),
        [MECH_KEY]: { ...clusterEntry(), shortName: 'BOILME1' },
      },
    },
    clusterDelayMs: 250,
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)

  const samples = []
  const sampler = setInterval(async () => {
    const label = await page
      .getByTestId('sync-progress')
      .locator('.sync-progress-label')
      .textContent()
      .catch(() => null)
    if (label) samples.push(label)
  }, 60)
  await page.getByRole('button', { name: /Sync now/i }).click()
  await page.waitForTimeout(4500)
  clearInterval(sampler)

  const counted = samples.filter((l) => /Syncing triggers \d+\/\d+ · \d+%/.test(l))
  check(
    'progress label shows done/total and a percentage during the cluster phase',
    counted.length > 0,
    samples.slice(0, 6),
  )
  check(
    'total counts the cluster units (2 clusters + 4 alerts = 6)',
    counted.some((l) => l.includes('/6')),
    counted.slice(0, 6),
  )
  check(
    'remaining-time estimate appears once enough writes landed',
    counted.some((l) => l.includes('left')),
    counted.slice(-6),
  )
  check('phase 8 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 9: our own docs on the platform — adopt, never collide ───────
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  const engine = createEngine()
  const slug = djb2(CLUSTER_KEY)
  // Scenario A (warning): our doc is listed WITHOUT loadEntityID (live
  // lists do not always inline it) — the marker alone must carry adoption.
  engine.clusterAlerts.set('cla-bare', {
    _id: 'cla-bare',
    state: 'on',
    title: 'Velocity Warn BOILEL1',
    message: 'Above 4.5 mm-s for 30min',
    description: `Velocity above the warning limit. Auto-managed by CBM Trigger Management (cluster/${slug}/velocity/warning) — do not edit manually.`,
    tags: ['hidden'],
    escalationMatrix: [],
  })
  // Scenario B (critical): a doc of ours written under an OLD key spelling
  // (marker slug unknown) but holding today's exact title — the preflight
  // cannot match it, so the CREATE collides and must adopt by title.
  engine.clusterAlerts.set('cla-oldkey', {
    _id: 'cla-oldkey',
    state: 'on',
    title: 'Velocity Crit BOILEL1',
    message: 'Above 11.2 mm-s for 30min',
    description: 'Velocity above the critical limit. Auto-managed by CBM Trigger Management (cluster/deadbeef/velocity/critical) — do not edit manually.',
    tags: ['hidden'],
    escalationMatrix: [],
  })
  // The platform cluster itself also already exists (tag + exact name).
  engine.clusters.set('clu-pre9', {
    _id: 'clu-pre9',
    name: 'CBM Boiler Electrical Velocity 4.5/11.2',
    unit: 'mm/s',
    tags: ['cbm-trigger-app'],
    devConfigs: MEMBERS.map((devID) => ({
      device: `oid-${devID}`,
      devType: 'CBM',
      sensor: 'D35',
      percentage: 100,
      isProductionDevice: false,
    })),
  })
  const counters = await stubPlatform(page, {
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
    enforceUniqueTitles: true,
    engine,
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /Sync now/i }).click()
  await page.waitForTimeout(3600)

  check(
    'no duplicate documents created (both adopted in place)',
    counters.clusterAlertCreates === 0 && engine.clusterAlerts.size === 2,
    { creates: counters.clusterAlertCreates, docs: [...engine.clusterAlerts.keys()] },
  )
  const refs = counters.lastClusters?.refs?.[CLUSTER_KEY]
  check(
    'refs point at the pre-existing ids (marker adopt + title adopt)',
    refs?.alerts?.warning?.id === 'cla-bare' && refs?.alerts?.critical?.id === 'cla-oldkey',
    refs,
  )
  check(
    'platform cluster adopted by name, not re-created',
    counters.clusterCreates === 0 && refs?.clusterId === 'clu-pre9',
    { creates: counters.clusterCreates, clusterId: refs?.clusterId },
  )
  check(
    'both docs brought in line by PUT',
    counters.clusterAlertPuts >= 2,
    counters.clusterAlertPuts,
  )
  const header = await page.textContent('header, .page-header').catch(() => '')
  check(
    'no failure chip left in the header',
    !(header ?? '').includes('failed'),
    header,
  )
  check('phase 9 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 10: create echoes without a usable id ────────────────────────
// 'nested': the id is there, one envelope deeper — extraction handles it.
// 'noid': success with an empty echo (live 2026-12-01) — the doc EXISTS,
// so the app adopts it from the list instead of pausing the whole sync
// with "references not saved".
{
  for (const echo of ['nested', 'noid']) {
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
    const errors = trackErrors(page)
    const engine = createEngine()
    const counters = await stubPlatform(page, {
      clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
      clusterAlertCreateEcho: echo,
      engine,
    })
    await page.goto(`${BASE_URL}/?token=one-time`)
    await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
    await page.waitForTimeout(1200)
    await page.getByRole('button', { name: /Sync now/i }).click()
    await page.waitForTimeout(3600)

    const refs = counters.lastClusters?.refs?.[CLUSTER_KEY]
    const engineIds = [...engine.clusterAlerts.keys()].sort()
    check(
      `[${echo}] both alert refs point at the engine's documents`,
      refs?.alerts?.warning?.id != null &&
        refs?.alerts?.critical?.id != null &&
        engineIds.includes(refs.alerts.warning.id) &&
        engineIds.includes(refs.alerts.critical.id),
      { refs: refs?.alerts, engineIds },
    )
    check(
      `[${echo}] no duplicate documents on the engine`,
      engine.clusterAlerts.size === 2,
      engineIds,
    )
    const headerText = await page.textContent('body').catch(() => '')
    check(
      `[${echo}] sync not paused ("references not saved" absent)`,
      !(headerText ?? '').includes('references not saved'),
    )
    check(`[${echo}] console clean`, errors.length === 0, errors)
    await page.close()
  }
}

// ─── Phase 11: title held by an INVISIBLE orphaned fan-out child ────────
// The platform page and the merged list both hide fan-out docs, so the
// user sees "the trigger does not exist" while every create collides.
// The sweep finds it on getTriggers, deletes it (it wears our marker),
// and retries the create.
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  const engine = createEngine()
  const slug = djb2(CLUSTER_KEY)
  engine.orphanFanOuts.set('fan-orphan-1', {
    _id: 'fan-orphan-1',
    devID: 'FLVM_A1811',
    loadEntityNotifExpID: 'cla-long-gone',
    state: 'on',
    title: 'Velocity Warn BOILEL1',
    message: 'Above 4.5 mm-s for 30min',
    description: `Velocity on cluster above the warning limit. Auto-managed by CBM Trigger Management (cluster/${slug}/velocity/warning) — do not edit manually.`,
    tags: ['hidden'],
  })
  const counters = await stubPlatform(page, {
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
    enforceUniqueTitles: true,
    engine,
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /Sync now/i }).click()
  await page.waitForTimeout(3600)

  check(
    'orphaned fan-out deleted (title freed)',
    engine.orphanFanOuts.size === 0,
    [...engine.orphanFanOuts.keys()],
  )
  const refs = counters.lastClusters?.refs?.[CLUSTER_KEY]
  check(
    'both alerts created after the sweep',
    counters.clusterAlertCreates >= 2 &&
      refs?.alerts?.warning?.id != null &&
      refs?.alerts?.critical?.id != null,
    { creates: counters.clusterAlertCreates, refs: refs?.alerts },
  )
  const body = await page.textContent('body').catch(() => '')
  check(
    'no "not managed by this app" complaint for our own debris',
    !(body ?? '').includes('not managed by this app'),
  )
  check(
    'no failure chip in the header',
    !(body ?? '').includes('update failed') && !(body ?? '').includes('references not saved'),
  )
  check('phase 11 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 12: ghost on NO listable surface → sticky title variant ──────
// getTriggers is createdBy-scoped, so another user's debris (or debris in
// an unexposed collection) blocks the title while being unfindable. The
// alert then creates under "-2" and the variant sticks on the ref.
{
  const page = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errors = trackErrors(page)
  const engine = createEngine()
  engine.orphanFanOuts.set('fan-ghost-1', {
    _id: 'fan-ghost-1',
    devID: 'FLVM_A1811',
    loadEntityNotifExpID: 'cla-long-gone',
    state: 'on',
    title: 'Velocity Warn BOILEL1',
    description: 'ghost — not even listed by getTriggers',
    tags: ['hidden'],
  })
  const counters = await stubPlatform(page, {
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
    enforceUniqueTitles: true,
    getTriggersOmitsOrphans: true,
    engine,
  })
  await page.goto(`${BASE_URL}/?token=one-time`)
  await page.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await page.waitForTimeout(1200)
  await page.getByRole('button', { name: /Sync now/i }).click()
  await page.waitForTimeout(3600)

  const titles = [...engine.clusterAlerts.values()].map((a) => a.title).sort()
  check(
    'warning created under the -2 variant, critical under its own title',
    titles.includes('Velocity Warn BOILEL1-2') && titles.includes('Velocity Crit BOILEL1'),
    titles,
  )
  const refs = counters.lastClusters?.refs?.[CLUSTER_KEY]
  check(
    'variant persisted on the ref (sticky for future updates)',
    refs?.alertTitles?.warning === 'Velocity Warn BOILEL1-2' &&
      refs?.alerts?.warning?.id != null,
    refs,
  )
  const body = await page.textContent('body').catch(() => '')
  check('run reports synced, not failed', !(body ?? '').includes('update failed'), '')
  check(
    'ghost untouched (not ours to see, not ours to delete here)',
    engine.orphanFanOuts.size === 1,
  )

  // Policy change → the UPDATE must reuse the stored variant title, not
  // collide with the ghost again.
  await openClusterView(page)
  const row = page
    .getByTestId('cluster-table')
    .locator('tbody tr', { hasText: 'Boiler Electrical Velocity 4.5/11.2' })
  await row.locator('.col-base .esc-card').click()
  const popover = page.locator('.escalation-popover')
  await popover.waitFor()
  await popover.locator('.buffer-row input').fill('45')
  await popover.getByRole('button', { name: 'Save' }).click()
  await page.waitForTimeout(3000)
  const updated = [...engine.clusterAlerts.values()].find((a) => a.title?.includes('Warn'))
  check(
    'update kept the variant title and landed in place',
    updated?.title === 'Velocity Warn BOILEL1-2' && updated?.message?.includes('45min'),
    { title: updated?.title, message: updated?.message },
  )
  const body2 = await page.textContent('body').catch(() => '')
  check('no failure after the update either', !(body2 ?? '').includes('update failed'), '')
  check('phase 12 console clean', errors.length === 0, errors)
  await page.close()
}

// ─── Phase 13: echo drift + list lag never strand a created alert ───────
{
  // (a) _id serialized as {$oid: …} — the deep scan must resolve it.
  const pageA = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errorsA = trackErrors(pageA)
  const countersA = await stubPlatform(pageA, {
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
    clusterAlertCreateEcho: 'oid',
  })
  await pageA.goto(`${BASE_URL}/?token=one-time`)
  await pageA.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await pageA.waitForTimeout(1200)
  await pageA.getByRole('button', { name: /Sync now/i }).click()
  await pageA.waitForTimeout(3200)
  const refsA = countersA.lastClusters?.refs?.[CLUSTER_KEY]
  check(
    '[oid echo] ids resolved straight from the wrapped echo (no adoption PUTs)',
    refsA?.alerts?.warning?.id != null &&
      refsA?.alerts?.critical?.id != null &&
      countersA.clusterAlertPuts === 0,
    { refs: refsA?.alerts, puts: countersA.clusterAlertPuts },
  )
  check('[oid echo] console clean', errorsA.length === 0, errorsA)
  await pageA.close()

  // (b) empty echo AND the new doc lags the next list read — the delayed
  // second look adopts it instead of reporting "nothing adoptable".
  const pageB = await browser.newPage({ viewport: { width: 1600, height: 900 } })
  const errorsB = trackErrors(pageB)
  const engineB = createEngine()
  const countersB = await stubPlatform(pageB, {
    clustersConfig: { version: 1, entries: { [CLUSTER_KEY]: clusterEntry() } },
    clusterAlertCreateEcho: 'noid',
    clusterAlertListLagReads: 1,
    engine: engineB,
  })
  await pageB.goto(`${BASE_URL}/?token=one-time`)
  await pageB.getByTestId('view-tabs').waitFor({ timeout: 10000 })
  await pageB.waitForTimeout(1200)
  await pageB.getByRole('button', { name: /Sync now/i }).click()
  await pageB.waitForTimeout(7000)
  const refsB = countersB.lastClusters?.refs?.[CLUSTER_KEY]
  const bodyB = await pageB.textContent('body').catch(() => '')
  check(
    '[lagged list] both alerts adopted on the delayed second look',
    refsB?.alerts?.warning?.id != null &&
      refsB?.alerts?.critical?.id != null &&
      engineB.clusterAlerts.size === 2,
    { refs: refsB?.alerts, docs: [...engineB.clusterAlerts.keys()] },
  )
  check(
    '[lagged list] no "nothing adoptable" complaint',
    !(bodyB ?? '').includes('nothing adoptable'),
  )
  check('[lagged list] console clean', errorsB.length === 0, errorsB)
  await pageB.close()
}

await browser.close()
